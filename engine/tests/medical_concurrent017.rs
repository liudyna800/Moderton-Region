//! Two ordinary ambulances leaving a tower can reach the same lane at once.
#[path="support/medical_kerb_world014.rs"] mod fixture;
use moderton_engine::{catalog::kind,services::{Duty,Phase},types::{Act,State},world::World};
use std::collections::BTreeSet;

#[test]
fn returning_crews_complete_all_four_real_deliveries() {
    let (mut w,house,clinic,family,patients,door)=fixture::setup(kind::POINT_TOWER,18);
    let mut exited=BTreeSet::new();
    let mut healed=BTreeSet::new();
    let mut simultaneous=false;
    let mut driven=0.0;
    for _ in 0..13000 {
        w.tick+=1;w.update_people();
        let before:Vec<_>=w.services.fleet.iter().filter(|t|t.duty==Duty::Medic&&t.phase==Phase::Back&&t.load==1)
            .map(|t|(t.id,t.x,t.z)).collect();
        w.update_services();
        for &(id,x,z) in &before {
            if let Some(t)=w.services.fleet.iter().find(|t|t.id==id) {
                let step=(x-t.x).hypot(z-t.z);
                assert!(step<=1.701,"must not teleport a loaded ambulance");
                driven+=step;
            }
        }
        for &i in &family {
            let p=&w.people[i];
            if (p.state!=State::Inside||p.place!=house)&&exited.insert(i) {
                assert!((p.x-door.0).hypot(p.z-door.1)<1.0,"must leave via the door");
            }
        }
        for &i in &patients {
            let p=&w.people[i];if p.state==State::Inside&&p.act==Act::Heal&&p.place==clinic { healed.insert(i); }
        }
        if !simultaneous&&before.len()>=2 {
            w=World::load(&w.save()).unwrap();simultaneous=true;
        }
        if exited.len()==128&&healed.len()==4 {break;}
    }
    assert!(simultaneous,"exercise two returning crews with real patients aboard");
    assert_eq!(exited.len(),128);
    assert_eq!(healed.len(),4,"loaded ambulances must not abandon their patients during simultaneous departures");
    assert_eq!(w.services.treated,4);assert!(driven>1000.0);
}
