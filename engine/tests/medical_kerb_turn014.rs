//! Both crews must carry their patients through the real loading area and deliver them.
#[path="support/medical_kerb_world014.rs"] mod fixture;
use moderton_engine::{catalog::kind,services::{Duty,Phase},types::{Act,State},world::World};
use std::collections::BTreeSet;

fn run(building_kind:u8,floors:u8,vertical:bool) {
    let (mut w,house,clinic,family,patients,door)=fixture::setup_oriented(building_kind,floors,vertical);
    let watch = patients[1];
    let handle = w.ph(watch);
    let mut exited = BTreeSet::new();
    let mut healed = BTreeSet::new();
    let mut reloaded = false;
    let mut carried = 0.;
    let mut driven = 0.;
    for _ in 0..13000 {
        w.tick += 1;
        w.update_people();
        let old = w.services.fleet.iter().find(|t| t.duty == Duty::Medic && t.target == handle)
            .map(|t| (t.id,t.phase,t.load,t.x,t.z));
        let old_pos = (w.people[watch].x,w.people[watch].z);
        w.update_services();
        if let Some(t) = w.services.fleet.iter().find(|t| t.duty == Duty::Medic && t.target == handle) {
            let p=&w.people[watch];
            if t.phase == Phase::Work && t.load == 0 && w.services.poses.get(&(watch as u32)).is_some_and(|p|p.0==moderton_engine::services::pose::CARRIED) {
                let step=(old_pos.0-p.x).hypot(old_pos.1-p.z);
                assert!(step<=0.201,"the stretcher must move physically");
                carried+=step;
            }
            if let Some((_,Phase::Back,1,x,z))=old.filter(|s|s.0==t.id) {
                let step=(x-t.x).hypot(z-t.z);
                assert!(step<=1.701,"a blocked ambulance must not jump to a free bay");
                driven+=step;
            }
            // Freeze just after physical pickup, before the two workers have
            // reboarded the cab. A load must preserve patient and position.
            if !reloaded && t.phase==Phase::Board && t.load==1 {
                let id=t.id; let xy=(t.x,t.z);
                assert_eq!(p.state,State::Transit); w=World::load(&w.save()).unwrap();
                let t=w.services.fleet.iter().find(|t|t.id==id).unwrap();
                assert_eq!((t.target,t.phase,t.load,t.x,t.z),(handle,Phase::Board,1,xy.0,xy.1));
                assert_eq!(w.people[watch].state,State::Transit);
                reloaded=true;
            }
        }
        let before = exited.len();
        for &i in &family {
            let p=&w.people[i];
            if (p.state!=State::Inside || p.place!=house) && exited.insert(i) {
                assert!((p.x-door.0).hypot(p.z-door.1)<1.,"must leave through the real door");
            }
        }
        assert!(exited.len()-before<=1,"no simultaneous mass exit");
        for &i in &patients {
            let p=&w.people[i];
            if p.place==clinic && p.state==State::Inside && p.act==Act::Heal {healed.insert(i);}
        }
        if exited.len()==128 && healed.len()==4 {break;}
    }
    assert_eq!(exited.len(),128);
    assert!(reloaded && carried>12.,"pickup and pre-departure reload were exercised");
    assert_eq!(healed.len(),4,"each of the four reachable patients must actually enter the clinic");
    assert_eq!(w.services.treated,4);
    assert!(driven>300.,"a loaded ambulance must physically return to the clinic");
}

#[test] fn twelve_storey_panel_two_medical_crews_return_after_reload(){run(kind::PANEL_TWELVE,12,false);}
#[test] fn sixteen_storey_complex_two_medical_crews_return_after_reload(){run(kind::COMPLEX_TOWER,16,false);}

#[test] fn vertical_sixteen_storey_ambulances_return_after_reload(){run(kind::COMPLEX_TOWER,16,true);}
#[test] fn vertical_eighteen_storey_ambulances_return_after_reload(){run(kind::POINT_TOWER,18,true);}
