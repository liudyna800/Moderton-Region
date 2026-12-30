use moderton_engine::{signals::*,world::World};

fn cross()->(World,usize){
    let mut w=World::new(64,3);
    let cell=w.map.idx(25,27).unwrap();
    w.map.road[cell]=true;
    for d in 0..4{let a=w.map.step(cell,d).unwrap();w.map.road[a]=true;}
    (w,cell)
}
fn at_phase(w:&mut World,k:usize,phase:u32){
    let (x,z)=w.map.xz(k);let off=signal_phase(0,x,z);w.tick=(SIGNAL_CYCLE+phase-off)%SIGNAL_CYCLE;
}

#[test]
fn phases_are_conflict_free_and_have_amber_and_clearance() {
    for t in 0..SIGNAL_CYCLE{
        let ns=vehicle_signal(t,false);let ew=vehicle_signal(t,true);let walk=pedestrian_signal(t);
        assert!(!(ns!=Signal::Red&&ew!=Signal::Red));
        assert!(!(walk==Signal::Green&&(ns!=Signal::Red||ew!=Signal::Red)));
    }
    assert_eq!(vehicle_signal(0,false),Signal::Green);
    assert_eq!(vehicle_signal(80,false),Signal::Amber);
    assert_eq!(vehicle_signal(95,false),Signal::Red);
    assert_eq!(vehicle_signal(105,true),Signal::Green);
    assert_eq!(vehicle_signal(185,true),Signal::Amber);
    assert_eq!(pedestrian_signal(210),Signal::Green);
    assert_eq!(pedestrian_signal(340),Signal::Red);
    assert_ne!(signal_phase(0,25,27),signal_phase(0,26,27));
    assert_eq!(signal_phase(0,25,27),signal_phase(SIGNAL_CYCLE,25,27));
}

#[test]
fn cars_stop_before_the_crosswalk_and_finish_a_started_turn(){
    let (mut w,k)=cross();let (x,z)=w.map.center(k);
    // Nose just enters the monitored cell although the car centre is
    // still almost eight metres from the junction centre.
    let from=(x,z-8.1);let to=(x,z-7.8);
    let east_from=(x-8.1,z);let east_to=(x-7.8,z);
    at_phase(&mut w,k,0);
    assert!(w.vehicle_signal_open(from,to,(0.,1.)));
    assert!(!w.vehicle_signal_open(east_from,east_to,(1.,0.)));
    at_phase(&mut w,k,80);
    assert!(!w.vehicle_signal_open(from,to,(0.,1.)));
    at_phase(&mut w,k,105);
    assert!(w.vehicle_signal_open(east_from,east_to,(1.,0.)));
    assert!(!w.vehicle_signal_open(from,to,(0.,1.)));
    at_phase(&mut w,k,220);
    assert!(!w.vehicle_signal_open(from,to,(0.,1.)));
    assert!(!w.vehicle_signal_open(east_from,east_to,(1.,0.)));
    assert!(w.vehicle_signal_open((x,z-5.),(x,z-4.5),(0.,1.)), "do not freeze inside");
    assert!(w.vehicle_signal_open((x,z),(x+1.,z),(1.,0.)));
}

#[test]
fn pedestrians_wait_on_the_kerb_but_clear_the_road_on_red(){
    let (mut w,k)=cross();let (x,z)=w.map.center(k);
    // Cross the north arm, just inside the zebra.
    let pavement=(x-3.65,z-5.65);let road=(x-3.45,z-5.65);
    at_phase(&mut w,k,0);
    assert!(!w.pedestrian_signal_open(pavement,road));
    assert!(w.pedestrian_signal_open((x-4.9,z-5.65),(x-4.7,z-5.65)),"walking along pavement allowed");
    at_phase(&mut w,k,220);
    assert!(w.pedestrian_signal_open(pavement,road));
    at_phase(&mut w,k,345);
    assert!(w.pedestrian_signal_open(road,(x-3.25,z-5.65)),"already crossing");
    assert!(!w.pedestrian_signal_open(pavement,road));
    // Simple roads and a corner without three arms are not signalized.
    let north=w.map.step(k,0).unwrap();
    assert!(!signalized(&w.map,north));
    assert!(w.pedestrian_signal_open((x-3.65,z-7.),(x-3.45,z-7.)));
}

#[test]
fn crossing_owns_both_sides_of_the_junction_cell_seam() {
    let (mut w,k)=cross();let (x,z)=w.map.center(k);
    let outside=(x-3.45,z-6.08);
    let inside=(x-3.45,z-5.92);
    assert_ne!(w.map.at(outside.0,outside.1),w.map.at(inside.0,inside.1));
    at_phase(&mut w,k,345);
    // A single crossing spans both cells: no freeze or retreat in traffic
    // merely because the light changed at the map-cell boundary.
    assert!(w.pedestrian_signal_open(outside,inside));
    assert!(w.pedestrian_signal_open(inside,outside));
    // The same cell seam cannot grant a longitudinal road-centre entry.
    assert!(!w.pedestrian_signal_open((x,z-6.1),(x,z-5.9)));
    // Coupled sideways and longitudinal steps during a real zebra crossing
    // can span the seam; crossing laterally does not become a red trap.
    assert!(w.pedestrian_signal_open((x,z-6.08),(x+0.2,z-5.92)));
    // Approaching the controlled arm from ordinary roadway cannot use
    // that unrelated roadway as authorization to enter on red.
    let ordinary=(x-3.45,z-7.08);let monitored=(x-3.45,z-6.91);
    assert!(!w.pedestrian_signal_open(ordinary,monitored));
    assert!(!w.pedestrian_signal_open((x-3.75,z-6.08),outside));
    at_phase(&mut w,k,220);
    assert!(w.pedestrian_signal_open(ordinary,monitored));
}

#[test]
fn a_real_commuter_waits_on_red_and_drives_across_on_green(){
    use moderton_engine::{catalog::kind,map::terrain,traffic::{Owner,PARKING},types::{Act,State}};
    let mut w=World::new(128,42);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    w.draw_road(10,20,60,20);w.draw_road(30,10,30,30);w.roads.rebuild(&w.map);
    let k=w.map.idx(30,20).unwrap();let (cx,cz)=w.map.center(k);
    let home=w.place(kind::HOUSE,21,21,1,1.).unwrap();
    let work=w.place(kind::OFFICE,39,21,1,1.).unwrap();
    let home_lot=w.place(PARKING,21,18,1,1.).unwrap();
    w.place(PARKING,39,18,1,1.).unwrap();
    let i=w.spawn(1,30.,true,1).unwrap();w.people[i].has_car=false;w.people[i].home=home;
    w.put_inside(i,home,Act::Home,5000);
    let h=w.ph(i);let id=w.add_vehicle(Owner::Citizen(h),home_lot).unwrap();
    w.go(i,work,Act::Work);
    // Let the car reach the approach during its regular journey.
    for _ in 0..1000{
        if w.is_road_trip(h)&&w.traffic.vehicles[id].x>cx-30.0{break;}
        w.update_people();w.tick+=1;
    }
    assert!(w.is_road_trip(h));
    // Keep the red phase throughout this short controlled motion sample.
    let (x,z)=w.map.xz(k);let off=signal_phase(w.tick,x,z);
    w.tick+= (SIGNAL_CYCLE+210-off)%SIGNAL_CYCLE;
    for _ in 0..35{w.update_people();w.tick+=1;}
    let car=&w.traffic.vehicles[id];
    assert!(car.x<=cx-7.7&&car.x>=cx-10.0,"red position: {}",car.x-cx);
    assert!((car.z-cz).abs()<4.);
    assert!(w.is_road_trip(h));
    let before=car.x;
    for _ in 0..30{w.update_people();w.tick+=1;}
    assert_eq!(w.traffic.vehicles[id].x,before,"car must wait on red");
    let off=signal_phase(w.tick,x,z);w.tick+=(SIGNAL_CYCLE+105-off)%SIGNAL_CYCLE;
    for _ in 0..75{w.update_people();w.tick+=1;}
    assert!(w.traffic.vehicles[id].x>cx+6.0,"car must clear crossing");
    for _ in 0..1200{
        if w.people[i].state==State::Inside&&w.people[i].place==work{break;}
        w.update_people();w.tick+=1;
    }
    assert_eq!(w.people[i].place,work);
    assert_eq!(w.traffic.vehicles[id].owner,Owner::Citizen(h));
}

#[test]
fn commuter_waits_before_zebra_when_exit_lane_is_blocked() {
    use moderton_engine::{catalog::kind,map::terrain,traffic::{Owner,PARKING},types::Act};
    let mut w=World::new(128,42);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    w.draw_road(10,20,60,20);w.draw_road(30,10,30,30);w.roads.rebuild(&w.map);
    let k=w.map.idx(30,20).unwrap();let (cx,cz)=w.map.center(k);
    let home=w.place(kind::HOUSE,21,21,1,1.).unwrap();
    let work=w.place(kind::OFFICE,39,21,1,1.).unwrap();
    let lot=w.place(PARKING,21,18,1,1.).unwrap();
    w.place(PARKING,39,18,1,1.).unwrap();
    let i=w.spawn(1,30.,true,1).unwrap();w.people[i].has_car=false;w.people[i].home=home;
    w.put_inside(i,home,Act::Home,5000);
    let h=w.ph(i);let id=w.add_vehicle(Owner::Citizen(h),lot).unwrap();
    w.go(i,work,Act::Work);
    for _ in 0..1000{
        if w.is_road_trip(h)&&w.traffic.vehicles[id].x>cx-30.0{break;}
        w.update_people();w.tick+=1;
    }
    assert!(w.is_road_trip(h));
    // A stationary downstream reservation represents a queue beyond the crossing.
    let j=w.spawn(1,35.,true,9).unwrap();w.put_inside(j,work,Act::Work,5000);
    let exit=w.map.step(k,1).unwrap();
    let key=exit*4+1;
    w.people[j].lane=key as u32+1;w.lanes[key]=j as u32+1;
    let (x,z)=w.map.xz(k);let off=signal_phase(w.tick,x,z);
    w.tick+=(SIGNAL_CYCLE+105-off)%SIGNAL_CYCLE;
    for _ in 0..65 {w.update_people();w.tick+=1;}
    let car=&w.traffic.vehicles[id];
    assert!(car.x<=cx-8.42,"vehicle front blocked zebra at {}",car.x-cx);
    assert!((car.z-cz).abs()<4.);
    let before=car.x;
    let off=signal_phase(w.tick,x,z);w.tick+=(SIGNAL_CYCLE+220-off)%SIGNAL_CYCLE;
    for _ in 0..20 {w.update_people();w.tick+=1;}
    assert_eq!(w.traffic.vehicles[id].x,before,"must not move onto pedestrian green");
    w.people[j].lane=0;w.lanes[key]=0;
    let off=signal_phase(w.tick,x,z);w.tick+=(SIGNAL_CYCLE+105-off)%SIGNAL_CYCLE;
    for _ in 0..75 {w.update_people();w.tick+=1;}
    assert!(w.traffic.vehicles[id].x>cx+8.42,"clear junction when space is available");
}

#[test]
fn commuter_committed_on_green_clears_after_amber() {
    use moderton_engine::{catalog::kind,map::terrain,traffic::{Owner,PARKING},types::Act};
    let mut w=World::new(128,42);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    w.draw_road(10,20,60,20);w.draw_road(30,10,30,30);w.roads.rebuild(&w.map);
    let k=w.map.idx(30,20).unwrap();let (cx,_)=w.map.center(k);
    let home=w.place(kind::HOUSE,21,21,1,1.).unwrap();
    let work=w.place(kind::OFFICE,39,21,1,1.).unwrap();
    let lot=w.place(PARKING,21,18,1,1.).unwrap();
    w.place(PARKING,39,18,1,1.).unwrap();
    let i=w.spawn(1,30.,true,1).unwrap();w.people[i].has_car=false;w.people[i].home=home;
    w.put_inside(i,home,Act::Home,5000);
    let h=w.ph(i);let id=w.add_vehicle(Owner::Citizen(h),lot).unwrap();
    w.go(i,work,Act::Work);
    for _ in 0..1000{
        if w.is_road_trip(h)&&w.traffic.vehicles[id].x>cx-30.0{break;}
        w.update_people();w.tick+=1;
    }
    assert!(w.is_road_trip(h));
    let (x,z)=w.map.xz(k);let off=signal_phase(w.tick,x,z);
    w.tick+=(SIGNAL_CYCLE+105-off)%SIGNAL_CYCLE;
    for _ in 0..65{
        if w.traffic.vehicles[id].x>cx-8.35{break;}
        w.update_people();w.tick+=1;
    }
    let before=w.traffic.vehicles[id].x;
    assert!(before>cx-8.42&&before<cx-6.0,"front committed, centre still outside: {}",before-cx);
    let saved=w.save();
    let mut loaded=World::load(&saved).unwrap();
    assert_eq!(loaded.save(),saved,"bumper reservation must survive save and reload");
    for world in [&mut w,&mut loaded] {
        let off=signal_phase(world.tick,x,z);world.tick+=(SIGNAL_CYCLE+185-off)%SIGNAL_CYCLE;
        for _ in 0..40 {world.update_people();world.tick+=1;}
        assert!(world.traffic.vehicles[id].x>cx+6.0,"committed front must clear zebra, stopped at {}",world.traffic.vehicles[id].x-cx);
    }
}
