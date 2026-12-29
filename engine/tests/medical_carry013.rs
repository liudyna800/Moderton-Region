//! An ordinary municipal clinic, one apartment entrance, a crowd and four
//! manually placed patients. No saved user data or impact events.
use moderton_engine::{catalog::kind,map::{terrain,DIRS},types::{Act,Ride,State,slot},services::{Duty,Phase,pose},world::World};
use std::collections::BTreeSet;

fn run(reload_during_pickup:bool){
    let mut w=World::new(128,13);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(3.);
    let country=w.add_country().unwrap();w.found_city(country,88,88,0).unwrap();
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    // Keep exactly one four-person clinic, with enough space and time for
    // two crews to collect all four patients.
    let clinics:Vec<_>=w.buildings.iter().enumerate()
        .filter(|(_,b)|b.alive&&b.kind==kind::HOSPITAL).map(|(i,_)|i).collect();
    for i in clinics{w.remove_building(i,false);}
    w.draw_road(8,25,85,25);w.roads.rebuild(&w.map);
    w.tick=10*w.hour_ticks();
    let house=w.place(kind::PANEL_FIVE,40,26,1,1.).unwrap();
    for x in [10,17,26,54,61,67,80]{w.place(kind::SHOP,x,26,1,1.).unwrap();}
    let clinic=w.place(kind::HOSPITAL,70,26,1,1.).unwrap();
    for k in 0..4{
        let i=w.spawn(1,29.,true,250+k).unwrap();
        w.people[i].job=clinic;w.b_mut(clinic).unwrap().workers+=1;
        w.put_inside(i,clinic,Act::Work,10000);
    }
    let mut family=Vec::new();
    for k in 0..128 {
        let i=w.spawn(1,26.,true,1000+k).unwrap();
        w.people[i].home=house;w.people[i].has_car=false;
        let b=w.b_mut(house).unwrap();b.residents+=1;
        let flat=k as u16%5*(b.w*b.d)as u16;
        w.flats.insert(w.ph(i),(house,flat));w.put_inside(i,house,Act::Home,10000);
        family.push(i);
    }
    let door=w.door_approach(w.b(house).unwrap());let side=DIRS[w.b(house).unwrap().side as usize];
    let normal=(side.0 as f32,side.1 as f32);let tangent=(-normal.1,normal.0);
    let mut hurt=Vec::new();
    for(n,l)in [0.,4.,-4.,9.].into_iter().enumerate(){
        let i=w.spawn(1,35.,true,300+n as u32).unwrap();let p=&mut w.people[i];
        (p.x,p.z)=(door.0+tangent.0*l,door.1+tangent.1*l);p.state=State::Hurt;p.ride=Ride::Foot;
        p.health=if n==3{0.18}else{0.37};p.goal=0;p.wake=w.tick;hurt.push(i);
    }
    let mut incoming=0;
    for row in 0..4{for col in -6..=6{
        if incoming==46{break;}
        let i=w.spawn(1,32.,true,400+incoming).unwrap();let access=w.b(house).unwrap().access;
        let p=&mut w.people[i];p.home=house;p.has_car=false;p.goal=house;p.act=Act::Eat;p.ride=Ride::Foot;
        p.path=vec![access];p.leg=2;
        let t=col as f32*0.7;let n=1.75+row as f32*0.66;
        (p.x,p.z)=(door.0+tangent.0*t+normal.0*n,door.1+tangent.1*t+normal.1*n);incoming+=1;
    }}
    let watch=hurt[1];let handle=w.ph(watch);
    assert_eq!(w.b(house).unwrap().fire,0.);
    assert_eq!(w.evacuate_building(slot(house)),128);
    w=World::load(&w.save()).unwrap();
    let begin=w.tick;
    let mut left=BTreeSet::new();
    let mut healed=BTreeSet::new();let mut boarded=None;let mut discharged=None;
    let (mut travelled,mut min_gap,mut max_step)=(0.0_f32,f32::INFINITY,0.0_f32);
    let mut blocked_intermediate=false;let mut reloaded=false;
    let coords=|w:&World,i:usize|(w.people[i].x,w.people[i].z);
    let distance=|a:(f32,f32),b:(f32,f32)|(a.0-b.0).hypot(a.1-b.1);
    for _ in 0..13000 {
        w.tick+=1;w.update_people();
        let before=w.services.fleet.iter().find(|t|t.duty==Duty::Medic && t.phase==Phase::Work && t.target==handle && t.load==0 && t.crew.len()==2)
            .map(|t|[watch,slot(t.crew[0].who),slot(t.crew[1].who)].map(|i|(i,coords(&w,i))));
        w.update_services();
        let mut save_now=false;
        if let (Some(group),Some(t))=(before,w.services.fleet.iter().find(|t|t.duty==Duty::Medic && t.target==handle)){
            let (sin,cos)=t.yaw.sin_cos();let half=World::half(Duty::Medic);
            let rear=(t.x-sin*(half+1.25),t.z-cos*(half+1.25));
            // Independent chassis check at intermediate points along the
            // patient AND both bearers' paths, not just a destination test.
            let gap=|p:(f32,f32)|(((p.0-t.x)*cos-(p.1-t.z)*sin).abs()-1.55)
                .max(((p.0-t.x)*sin+(p.1-t.z)*cos).abs()-half-0.32);
            if t.load>0 {
                assert!(distance(group[0].1,rear)<=1.12+0.201,"can only board from a real loading point");
                boarded.get_or_insert(w.tick-begin);
            }else if w.services.poses.get(&(watch as u32)).is_some_and(|p|p.0==pose::CARRIED){
                for &(i,a) in &group {
                    let b=coords(&w,i);let length=distance(a,b);max_step=max_step.max(length);
                    if i==watch{travelled+=length;}
                    for f in [0.,0.25,0.5,0.75,1.]{min_gap=min_gap.min(gap((a.0+(b.0-a.0)*f,a.1+(b.1-a.1)*f)));}
                }
                let a=group[0].1;let dist=distance(a,rear);
                if dist>12.{let via=(a.0+8.*(rear.0-a.0)/dist,a.1+8.*(rear.1-a.1)/dist);
                    blocked_intermediate|=gap(via)<0.;}
                if reload_during_pickup&&!reloaded&&travelled>0.25 {save_now=true;}
            }
        }
        if save_now {
            let pos=coords(&w,watch);w=World::load(&w.save()).unwrap();
            assert_eq!(coords(&w,watch),pos,"loading cannot move a held patient");reloaded=true;
        }
        for &i in &hurt {let p=&w.people[i];if p.place==clinic && p.state==State::Inside && p.act==Act::Heal{
            healed.insert(i);if i==watch{discharged.get_or_insert(w.tick-begin);}
        }}
        let previous=left.len();
        let evacuating=family.iter().any(|&i|w.indoor_journeys.get(&w.ph(i)).is_some_and(|j|j.phase==3));
        for &i in &family {
            let p=&w.people[i];
            if p.state==State::Inside&&p.place==house{
                assert!(!evacuating||!left.contains(&i),"returned while others still evacuating");
            }else if left.insert(i){
                assert!((p.x-door.0).hypot(p.z-door.1)<1.,"must visibly leave at the real door");
            }
        }
        assert!(left.len()-previous<=1,"no simultaneous release of the building population");
        if left.len()==family.len() && healed.len()==4{break;}
    }
    assert_eq!(left.len(),128,"a goal-less healthy person cannot permanently block the porch");
    eprintln!("reload={reload_during_pickup} actual exits={}, treated={}, watched transit={boarded:?} clinic={discharged:?}, distance={travelled:.3}, max step={max_step:.4}, min chassis gap={min_gap:.4}",left.len(),w.services.treated);
    assert_eq!(healed.len(),4,"each reachable patient must actually be delivered to the clinic");
    assert_eq!(w.services.treated,4);assert!(boarded.is_some()&&discharged>boarded);
    assert!(blocked_intermediate,"the original eight-metre waypoint must lie inside this ambulance");
    assert!(travelled>12. && max_step<=0.201 && min_gap>=-0.001,"carry must go around, not through the van");
    assert_eq!(reloaded,reload_during_pickup);
}

#[test]
fn real_crew_carries_patient_around_front_of_its_parked_ambulance(){run(false);}

#[test]
fn real_crew_keeps_its_clear_route_after_a_mid_carry_reload(){run(true);}
