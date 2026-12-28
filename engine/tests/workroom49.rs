use moderton_engine::{catalog::kind,map::terrain,types::{slot,Act,Handle,State,Ride},world::World};
fn setup()->(World,Handle,Handle){
    let mut w=World::new(128,42);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
    w.tick=12*w.hour_ticks();
    let home=w.place(kind::HOUSE,20,21,1,1.).unwrap();
    let office=w.place(kind::OFFICE,25,21,1,1.).unwrap();
    (w,home,office)
}
fn employee(w:&mut World,home:Handle,office:Handle)->usize{
    let (x,z)=w.door_approach(w.b(office).unwrap());
    let i=w.spawn(1,30.,true,1).unwrap();
    let p=&mut w.people[i];p.home=home;p.job=office;p.shift=8;p.x=x;p.z=z;p.has_car=false;p.hunger=0.2;p.energy=0.9;
    i
}
fn mark(w:&mut World,h:Handle,scar:u8){
    let b=w.b(h).unwrap();let n=b.w as usize*b.d as usize*4*b.floors as usize;
    let mut scars=vec![0;n];scars[0]=scar;
    w.scars.insert(slot(h) as u32,scars);
}
#[test]
fn unsafe_workplace_rejects_new_and_already_inbound_workers_then_reopens(){
    let (mut w,home,office)=setup();
    let i=employee(&mut w,home,office);
    mark(&mut w,office,2);
    assert!(!w.on_shift(i));
    w.go(i,office,Act::Work);assert_ne!(w.people[i].goal,office);
    let p=&mut w.people[i];p.state=State::Moving;p.ride=Ride::Foot;p.goal=office;p.act=Act::Work;p.path.clear();p.leg=1;
    let data=w.save();let mut w=World::load(&data).unwrap();
    w.update_people();
    assert_ne!(w.people[i].place,office);assert_eq!(w.b(office).unwrap().occupants,0);
    assert_eq!(w.people[i].job,office);
    w.scars.remove(&(slot(office) as u32));
    assert!(w.on_shift(i));
    w.go(i,office,Act::Work);assert_eq!(w.people[i].goal,office);
    mark(&mut w,office,1);assert!(w.on_shift(i),"minor untidiness must not close venue");
}
#[test]
fn employees_in_closed_workplace_leave_via_scheduled_door_without_quitting(){
    let (mut w,home,office)=setup();
    let i=employee(&mut w,home,office);
    w.put_inside(i,office,Act::Work,20_000);
    assert_eq!(w.b(office).unwrap().on_duty,1);
    mark(&mut w,office,64);
    let data=w.save();let mut w=World::load(&data).unwrap();
    w.tick+=30-w.tick%30;
    w.update_people();
    let j=w.indoor_journeys[&w.ph(i)];
    assert_eq!(j.phase,2);assert!(j.end>w.tick);
    assert_eq!(w.b(office).unwrap().occupants,1);
    while w.tick<j.end {w.tick+=1;w.update_people();}
    assert_eq!(w.b(office).unwrap().occupants,0);assert_eq!(w.b(office).unwrap().on_duty,0);
    assert_eq!(w.people[i].state,State::Moving);assert_eq!(w.people[i].job,office);
}
