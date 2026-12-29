//! Ordinary civilian room availability and scheduling regressions.
use moderton_engine::{catalog::kind::PANEL_FIVE,map::terrain,types::{Act,Damage,State},world::World};
fn home_fixture()->(World,usize,u32){
    let mut w=World::new(128,63);w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.0);
    let c=w.add_country().unwrap();w.found_city(c,84,84,0).unwrap();
    w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
    let h=w.place(PANEL_FIVE,31,21,1,1.).unwrap();
    let seed=(0..100).find(|&s|moderton_engine::rng::hash(s)%3!=0).unwrap();w.b_mut(h).unwrap().seed=seed;
    let i=w.spawn(1,33.,true,777).unwrap();let person=w.ph(i);w.people[i].home=h;
    w.flats.insert(person,(h,0));w.put_inside(i,h,Act::Home,100_000);w.b_mut(h).unwrap().residents=1;
    (w,i,h)
}
#[test]
fn emergency_declared_home_exits_even_without_room_metadata(){
    let(mut w,i,h)=home_fixture();let id=w.ph(i);let door=w.door_approach(w.b(h).unwrap());
    // Declared ordinary home emergency; no event-producing system is run.
    w.b_mut(h).unwrap().fire=1.;
    let mut scheduled=false;let mut crossed=false;
    for _ in 0..500 {w.tick+=1;w.update_people();
        scheduled|=w.indoor_journeys.get(&id).is_some_and(|j|j.phase==3);
        let p=w.p(id).unwrap();assert_eq!(p.home,h);assert!(p.alive);
        if p.place!=h {assert_eq!(p.state,State::Moving);assert!((p.x-door.0).hypot(p.z-door.1)<1.);crossed=true;break;}
    }
    assert!(scheduled&&crossed);assert_eq!(w.services.rescued,1,"an actual fire evacuation, not a routine errand");
}
#[test]
fn old_stale_wake_does_not_strand_an_ordinary_departure(){
    let(mut w,i,h)=home_fixture();let id=w.ph(i);let g=w.b(h).unwrap().grid();let n=g.nx*g.nz*g.floors;
    let mut hp=vec![255;n];hp[..g.nx*g.nz].fill(128);
    let mut scar=vec![0;n];scar[..g.nx*g.nz].fill(2);
    w.b_mut(h).unwrap().damage=Some(Box::new(Damage{whole:n as u32*255,hp,glass:vec![0;n],glaze:0}));
    w.scars.insert(moderton_engine::types::slot(h)as u32,scar);
    for _ in 0..60 {w.tick+=1;w.update_people();if w.indoor_journeys.get(&id).is_some_and(|j|j.phase==2){break;}}
    assert_eq!(w.indoor_journeys.get(&id).unwrap().phase,2);
    // A legacy save has a journey completion and mismatched wake tick.
    w.schedule(i,w.tick+9_000);w=World::load(&w.save()).unwrap();
    let door=w.door_approach(w.b(h).unwrap());let mut crossed=false;
    for _ in 0..500 {w.tick+=1;w.update_people();let p=w.p(id).unwrap();assert_eq!(p.home,h);assert!(p.alive);
        if p.place!=h {assert!((p.x-door.0).hypot(p.z-door.1)<1.);crossed=true;break;}
    }
    assert!(crossed);
}
