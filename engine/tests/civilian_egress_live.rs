//! Civilian passage availability, preserving actual occupants and saved route
//! fractions. All fixtures assign room accessibility directly; no incident
//! or damage-causing systems are used by these tests.
use moderton_engine::{catalog::kind::{PANEL_FIVE,OFFICE,HOSPITAL},map::terrain,
    people::IndoorJourney,types::{Act,Damage,Handle,State,Ride},world::World};

fn city() -> (World,Handle,Handle) {
    let mut w=World::new(128,137);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.0);
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    let c=w.add_country().unwrap();assert_eq!(w.found_city(c,84,84,0),Some(1));
    w.draw_road(10,20,72,20);w.roads.rebuild(&w.map);
    w.tick=12*w.hour_ticks();
    let home=w.place(PANEL_FIVE,31,21,1,1.).unwrap();
    let office=w.place(OFFICE,46,21,1,1.).unwrap();
    let seed=(0..100).find(|&s|moderton_engine::rng::hash(s)%3!=0).unwrap();
    w.b_mut(home).unwrap().seed=seed;
    assert_eq!(w.b(home).unwrap().side,0);
    (w,home,office)
}
fn resident(w:&mut World,home:Handle,job:Handle,floor:u8,k:u32)->usize {
    let i=w.spawn(1,30.,true,1000+k).unwrap();let id=w.ph(i);
    let b=w.b(home).unwrap();let per=b.w as u16*b.d as u16;
    let p=&mut w.people[i];p.home=home;p.job=job;p.has_car=false;p.health=1.;
    w.flats.insert(id,(home,floor as u16*per+(k as u16)%per));
    w.put_inside(i,home,Act::Home,100_000);
    w.b_mut(home).unwrap().residents+=1;i
}
fn missing(w:&mut World,h:Handle,k:usize) {
    let g=w.b(h).unwrap().grid();let n=g.nx*g.nz*g.floors;
    let mut hp=vec![255;n];hp[k]=0;
    w.b_mut(h).unwrap().damage=Some(Box::new(Damage{whole:255*n as u32,hp,glass:vec![0;n],glaze:0}));
}
fn get_stair(w:&World,h:Handle)->usize {w.b(h).unwrap().grid().index(0,1,3)}
fn restore(w:&mut World,h:Handle) {w.b_mut(h).unwrap().damage=None;}
fn advance(w:&mut World){w.tick+=1;w.update_people();}

#[test]
fn a_route_closed_mid_descent_freezes_without_rewinding_or_false_crossing() {
    let (mut w,home,office)=city();let i=resident(&mut w,home,office,3,1);let id=w.ph(i);
    let n=w.population;w.go(i,office,Act::Work);
    let original=w.indoor_journeys[&id];assert_eq!(original.phase,2);assert!(original.end>original.start+100);
    for _ in 0..65{advance(&mut w);}
    let reached=original.progress(w.tick);assert!(reached>0.3&&reached<0.9);
    let stair=get_stair(&w,home);missing(&mut w,home,stair);
    advance(&mut w);
    let frozen=w.indoor_journeys[&id];assert_eq!(frozen.phase,2);assert_eq!(frozen.start,frozen.end);
    assert!((frozen.from-reached).abs()<1e-5,"descent moved or backtracked after passage closed: {:?}",frozen);
    for _ in 0..210 {advance(&mut w);let j=w.indoor_journeys[&id];assert_eq!(j.from.to_bits(),frozen.from.to_bits());assert_eq!(j.progress(w.tick).to_bits(),frozen.from.to_bits());assert_eq!(w.p(id).unwrap().place,home);}
    let saved=w.save();w=World::load(&saved).unwrap();assert_eq!(saved,w.save());assert_eq!(w.indoor_journeys[&id].from.to_bits(),frozen.from.to_bits());
    restore(&mut w,home);advance(&mut w);
    let resumed=w.indoor_journeys[&id];assert_eq!(resumed.from.to_bits(),frozen.from.to_bits());assert!(resumed.end>resumed.start);
    let expected=((original.end-original.start)as f32*frozen.from).ceil().max(4.0)as u32;
    assert_eq!(resumed.end-resumed.start,expected);
    let door=w.door_approach(w.b(home).unwrap());let mut exited=false;
    for _ in 0..expected+250 {advance(&mut w);let p=w.p(id).unwrap();if p.place!=home {assert_eq!(p.state,State::Moving);assert!((p.x-door.0).hypot(p.z-door.1)<1.0);exited=true;break;}}
    assert!(exited);assert_eq!(w.population,n);assert_eq!(w.b(home).unwrap().occupants,0);
}

#[test]
fn suspended_upper_floor_rechecks_are_not_physical_door_reservations() {
    let(mut w,home,office)=city();let mut trapped=vec![];
    let stair=get_stair(&w,home);missing(&mut w,home,stair);
    for n in 0..18 {let i=resident(&mut w,home,office,3,n);w.go(i,office,Act::Work);let j=w.indoor_journeys[&w.ph(i)];assert_eq!(j.start,j.end);trapped.push(w.ph(i));}
    // A ground departure in the same building is a reachable ordinary
    // trip; upper-floor rechecks may not occupy its launch timeslot.
    let clear=resident(&mut w,home,office,0,500);let id=w.ph(clear);
    let expected=22+(w.b(home).unwrap().w as u32+w.b(home).unwrap().d as u32)*8;
    w.go(clear,office,Act::Work);let j=w.indoor_journeys[&id];assert_eq!(j.start,w.tick);assert_eq!(j.end,w.tick+expected);
    w=World::load(&w.save()).unwrap();
    while w.tick<j.end{advance(&mut w);}
    assert_ne!(w.p(id).unwrap().place,home);assert!(trapped.iter().all(|&x|w.p(x).unwrap().place==home));
    assert_eq!(w.b(home).unwrap().occupants,trapped.len()as u16);
}

#[test]
fn closed_public_entry_rejects_ordinary_destination_before_and_at_threshold() {
    let(mut w,_,_)=city();let clinic=w.place(HOSPITAL,54,21,1,1.).unwrap();
    let b=w.b(clinic).unwrap();let g=b.grid();let layer=g.nx*g.nz;let n=layer*g.floors;
    let mut hp=vec![255;n];hp[..layer].fill(0); // direct simulated closure of all ground access
    w.b_mut(clinic).unwrap().damage=Some(Box::new(Damage{whole:n as u32*255,hp,glass:vec![0;n],glaze:0}));
    let p=w.door_approach(w.b(clinic).unwrap());let i=w.spawn(1,30.,true,888).unwrap();let id=w.ph(i);let c=&mut w.people[i];c.x=p.0;c.z=p.1;c.has_car=false;c.health=0.8;
    w.go(i,clinic,Act::Heal);assert_ne!(w.people[i].goal,clinic,"closed public route accepted");
    // An old route can already point at the unavailable venue. Arrival
    // should cancel rather than manufacture an occupant or a room visit.
    let c=&mut w.people[i];c.state=State::Moving;c.ride=Ride::Foot;c.goal=clinic;c.act=Act::Heal;c.path.clear();c.leg=1;c.x=p.0;c.z=p.1;
    w.update_people();assert_eq!(w.p(id).unwrap().state,State::Moving);assert_ne!(w.p(id).unwrap().place,clinic);
    assert_eq!(w.b(clinic).unwrap().occupants,0);assert!(!w.indoor_journeys.contains_key(&id));
}

#[test]
fn blocked_legacy_marker_is_stationary_even_when_its_clock_is_overdue() {
    let j=IndoorJourney{phase:2,start:25,end:25,from:0.42,floor:2};
    assert_eq!(j.progress(10),0.42);assert_eq!(j.progress(25),0.42);assert_eq!(j.progress(900),0.42);
}

#[test]
fn isolated_upper_corridor_waits_at_original_floor_while_lower_route_remains_open() {
    let(mut w,home,office)=city();let upper=resident(&mut w,home,office,3,1);let lower=resident(&mut w,home,office,0,2);
    let uid=w.ph(upper);let lid=w.ph(lower);let g=w.b(home).unwrap().grid();
    // Side-0 full 4x4 residential plan: original corridor is row 2,
    // landing x=0, stair (0,3). The x=1 corridor bay upstairs is
    // unavailable; the entire stair column and ground hall are intact.
    assert_eq!((g.nx,g.nz),(4,4));missing(&mut w,home,g.index(1,3,2));
    w.go(upper,office,Act::Work);w.go(lower,office,Act::Work);
    let wait=w.indoor_journeys[&uid];let leave=w.indoor_journeys[&lid];
    assert_eq!(wait.floor,3);assert_eq!(wait.start,wait.end,"upper room cannot cross the absent corridor");
    assert!(leave.end>leave.start,"unrelated ground route stays usable");
    for _ in 0..220{advance(&mut w);assert_eq!(w.p(uid).unwrap().place,home);assert_eq!(w.indoor_journeys[&uid].progress(w.tick),1.0);}
    assert_ne!(w.p(lid).unwrap().place,home);
    w=World::load(&w.save()).unwrap();restore(&mut w,home);advance(&mut w);
    let resumed=w.indoor_journeys[&uid];assert!(resumed.end>resumed.start);assert_eq!(resumed.floor,3);assert_eq!(resumed.from,1.0);
    while w.tick<resumed.end{advance(&mut w);}
    assert_ne!(w.p(uid).unwrap().place,home);
}

#[test]
fn fire_in_an_entered_building_reverses_current_route_without_finishing_arrival() {
    let(mut w,home,office)=city();let i=resident(&mut w,home,office,3,7);let id=w.ph(i);
    let start=w.tick-20;let end=w.tick+150;
    // A real person saved midway into a residence. The ordinary arrival
    // route is already underway; no artificial event emitter is involved.
    w.indoor_journeys.insert(id,IndoorJourney{phase:1,start,end,from:0.,floor:3});
    w.schedule(i,end+2000);let original=w.indoor_journeys[&id];
    w.b_mut(home).unwrap().fire=0.5; // Direct unsafe-building condition only.
    advance(&mut w);let j=w.indoor_journeys[&id];
    assert_eq!(j.phase,3);assert!((j.from-original.progress(w.tick)).abs()<1e-5);
    assert_eq!(w.p(id).unwrap().place,home);assert_eq!(w.b(home).unwrap().occupants,1);
    assert!(j.end>w.tick&&j.end<end);
    while w.tick<j.end{advance(&mut w);}
    assert_ne!(w.p(id).unwrap().place,home);assert_eq!(w.b(home).unwrap().occupants,0);
}
