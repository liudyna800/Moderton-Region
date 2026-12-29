//! Neutral medical incidents across two adjacent municipalities.
use moderton_engine::{catalog::kind::{HOSPITAL,FUNERAL},map::terrain,services::Duty,types::{Act,State,Ride,Handle},world::World};

fn visitor_fixture() -> (World, Handle, usize) {
    let mut w=World::new(128,42);
    w.map.kind.fill(terrain::GRASS); w.map.height.fill(4.0);
    let c=w.add_country().unwrap();
    assert_eq!(w.found_city(c,35,35,0),Some(1));
    assert_eq!(w.found_city(c,84,84,0),Some(2));
    // City 1 owns no hospital. The resident is visiting city 2, whose
    // fully staffed hospital is on the street beside the incident.
    let to_remove:Vec<_>=w.buildings.iter().enumerate().filter(|(_,b)|b.alive&&b.city==1&&matches!(b.kind,HOSPITAL|FUNERAL)).map(|(i,_)|i).collect();
    for i in to_remove {w.remove_building(i,false);}
    w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
    let hospital=w.place(HOSPITAL,39,21,2,1.).unwrap();
    w.roads.rebuild(&w.map);
    w.tick=9*w.hour_ticks();
    for k in 0..6 {
        let i=w.spawn(2,30.,true,100+k).unwrap();
        w.people[i].job=hospital;
        w.put_inside(i,hospital,Act::Work,100_000);
    }
    let i=w.spawn(1,30.,false,200).unwrap();
    let at=w.map.center(w.map.idx(30,20).unwrap());
    {let p=&mut w.people[i];p.state=State::Moving;p.ride=Ride::Foot;(p.x,p.z)=(at.0,at.1+6.5);p.health=0.32;p.has_car=false;}
    (w,hospital,i)
}

#[test]
fn visiting_citizen_without_local_hospital_enters_medical_queue_after_reload() {
    let (mut w,hospital,i)=visitor_fixture();
    let h=w.ph(i);
    w.collapse_person(i);
    assert_eq!(w.people[i].state,State::Hurt,"a visitor without a local hospital needs access to staffed neighbouring services");
    let save=w.save();let mut w=World::load(&save).unwrap();
    let mut assigned=false;
    for _ in 0..4000 {
        w.tick+=1;w.update_people();w.update_services();
        assigned|=w.services.fleet.iter().any(|t|t.duty==Duty::Medic&&t.target==h&&t.base==hospital);
        if w.people[i].health>=0.55||w.people[i].state==State::Inside&&w.people[i].place==hospital&&w.people[i].act==Act::Heal {break;}
    }
    assert!(assigned,"same-country neighbouring hospital accepts the patient after reload");
    assert!(w.services.treated>=1,"actual patient receives care, not just a dispatch counter");
}

#[test]
fn deceased_visitor_without_local_hospital_is_collected_after_reload() {
    let (mut w,hospital,i)=visitor_fixture();
    let h=w.ph(i);
    w.kill(i);
    assert_eq!(w.people[i].state,State::Corpse);
    let mut w=World::load(&w.save()).unwrap();
    let mut assigned=false;
    for _ in 0..5000 {
        w.tick+=1;w.update_people();w.update_services();
        assigned|=w.services.fleet.iter().any(|t|t.duty==Duty::Morgue&&t.target==h&&t.base==hospital);
        if !w.people[i].alive {break;}
    }
    assert!(assigned,"a connected neighbouring hospital accepts the body collection call");
    assert!(!w.people[i].alive,"the real deceased resident is physically collected before the old 6000-tick timeout");
}

#[test]
fn visitor_without_authorized_connected_hospital_keeps_old_no_service_behaviour() {
    let (mut w,_hospital,i)=visitor_fixture();
    let foreign=w.add_country().unwrap();
    w.cities[1].country=foreign;
    w.collapse_person(i);
    assert_eq!(w.people[i].state,State::Moving,"foreign hospital must not create unreachable patient call");
}

#[test]
fn visiting_patient_scheduled_to_leave_building_enters_queue() {
    let (mut w,hospital,i)=visitor_fixture();
    let h=w.ph(i);
    let house=w.place(moderton_engine::catalog::kind::HOUSE,30,21,2,1.).unwrap();
    w.roads.rebuild(&w.map);
    w.people[i].home=house;
    w.put_inside(i,house,Act::Home,100_000);
    assert_eq!(w.evacuate_building(moderton_engine::types::slot(house)),1);
    // Save on the last tick of the ordinary, already scheduled walk to
    // the door. The resident finishes that exit before a dispatch scan.
    w.tick=w.people[i].wake-1;
    if let Ok(path)=std::env::var("CIVILIAN_VISITOR_FIXTURE") {
        std::fs::write(path,w.save()).unwrap();
        eprintln!("visitor fixture handle={h}, hospital={hospital}, tick={}",w.tick);
    }
    let mut w=World::load(&w.save()).unwrap();
    w.tick+=1;w.update_people();w.update_services();
    assert_eq!(w.people[i].state,State::Hurt,"the scheduled ordinary exit must register the weak visitor for help");
    let mut reached=false;
    for _ in 0..4000 {
        w.tick+=1;w.update_people();w.update_services();
        reached|=w.services.fleet.iter().any(|t|t.duty==Duty::Medic&&t.target==h&&t.base==hospital);
        if w.services.treated>0 {break;}
    }
    assert!(reached&&w.services.treated>0);
}
