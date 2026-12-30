//! Mid-trip parking changes must not force a tow when a usable alternative exists.
use moderton_engine::{catalog::kind,map::terrain,traffic::{Owner,PARKING},types::{slot,Act,Handle,State},world::World};

fn town(alternate:bool)->(World,Handle,Handle,Handle,usize,usize,usize) {
    let mut w=World::new(128,42);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    w.draw_road(8,20,70,20);w.roads.rebuild(&w.map);
    let home=w.place(kind::HOUSE,13,21,1,1.).unwrap();
    let office=w.place(kind::OFFICE,55,21,1,1.).unwrap();
    let a=w.place(PARKING,13,18,1,1.).unwrap();
    let b=w.place(PARKING,56,18,1,1.).unwrap();
    let alt=if alternate{w.place(PARKING,49,18,1,1.).unwrap()}else{0};
    let mut worker=||{
        let i=w.spawn(1,30.,true,1).unwrap();
        w.people[i].has_car=false;w.people[i].home=home;w.people[i].job=office;
        w.b_mut(office).unwrap().workers+=1;
        w.put_inside(i,home,Act::Home,5000);i
    };
    let driver=worker();let passenger=worker();let h=w.ph(driver);
    let id=w.add_vehicle(Owner::Citizen(h),a).unwrap();
    w.go(driver,office,Act::Work);w.go(passenger,office,Act::Work);
    let passed=w.map.center(w.map.idx(23,20).unwrap()).0;
    for _ in 0..2000{
        if w.is_road_trip(h)&&w.traffic.vehicles[id].x>=passed{break;}
        w.update_people();w.tick+=1;
    }
    assert!(w.is_road_trip(h)&&w.traffic.vehicles[id].x>=passed);
    assert_eq!(w.active_car(w.ph(passenger)),Some(id));
    assert_eq!(w.parking_count(b),1,"original reservation is actually the closest lot");
    if alt!=0{assert_eq!(w.parking_count(alt),0);}
    (w,office,b,alt,driver,passenger,id)
}

fn rerouted(close_driveway:bool) {
    let (mut w,office,b,alt,driver,rider,id)=town(true);
    let goal=w.b(office).unwrap().access;
    let gate=w.b(b).unwrap().access;
    if close_driveway{assert_ne!(goal,gate);assert!(w.set_road(gate as usize,false));}
    else{w.remove_building(slot(b),false);}
    let bytes=w.save();w=World::load(&bytes).expect("ordinary in-flight parking change");
    assert!(bytes==w.save());
    let mut prev=(w.traffic.vehicles[id].x,w.traffic.vehicles[id].z);
    let gate_x=w.map.center(w.b(alt).unwrap().access as usize).0;
    let mut length=0.;let mut arrived=false;let mut parked=false;
    for t in 0..3500{
        w.update_people();w.tick+=1;
        let car=&w.traffic.vehicles[id]; let step=(car.x-prev.0).hypot(car.z-prev.1);
        assert!(step<=1.351,"vehicle must not be towed/teleported: {step}");
        if prev.0<gate_x-5. {assert!(car.x>=prev.0-0.001,"no backward turn toward an already-passed anchor on a straight");}
        prev=(car.x,car.z);length+=step;
        if t==0{
            assert!(w.is_road_trip(w.ph(driver)),"lost destination bay should be replaced without emptying a moving car");
            assert_eq!(w.active_car(w.ph(rider)),Some(id));
            assert_eq!(w.parking_count(b),0);
            assert_eq!(w.parking_count(alt),1);
        }
        if car.trip.is_none(){
            assert!(car.bay.is_some());
            assert_eq!(w.parking_count(alt),1);
            let k=w.map.at(car.x,car.z).unwrap();
            assert_eq!(w.map.building[k],slot(alt) as u32+1);
            parked=true;
        }
        if [driver,rider].iter().all(|&i|w.people[i].state==State::Inside&&w.people[i].place==office){
            eprintln!("close={close_driveway}: {length:.2}m after reroute, arrival {} ticks",t+1);
            arrived=true;break;
        }
    }
    assert!(parked&&arrived&&length>100.);
    assert_eq!(w.traffic.rules.towed,0);assert_eq!(w.traffic.vehicles.len(),1);
    assert_eq!(w.traffic.vehicles[id].owner,Owner::Citizen(w.ph(driver)));
}
#[test]fn demolished_destination_lot_is_replaced_in_motion_after_reload(){rerouted(false);}
#[test]fn closed_destination_driveway_is_replaced_in_motion_after_reload(){rerouted(true);}
#[test]fn no_replacement_parking_retains_safe_abort_and_releases_old_reservation(){
    let (mut w,_,b,_,driver,rider,id)=town(false);
    w.remove_building(slot(b),false);
    for _ in 0..320 {
        w.update_people();w.tick+=1;
        if w.traffic.vehicles[id].trip.is_none(){break;}
    }
    assert!(w.traffic.vehicles[id].trip.is_none());
    assert_eq!(w.active_car(w.ph(driver)),None);assert_eq!(w.active_car(w.ph(rider)),None);
    assert_eq!(w.parking_count(b),0);assert_eq!(w.traffic.vehicles.len(),1);
}

// A road closure can isolate a still perfectly usable lot. Rebooking before
// reaching the dead end keeps a forward-moving car on the available route.
#[test]
fn split_network_rebooks_carpool_before_passing_the_last_reachable_lot() {
    let (mut w,office,b,alt,driver,rider,id)=town(true);
    let cut=w.map.idx(53,20).unwrap();let old_gate=w.b(b).unwrap().access as usize;
    assert_ne!(old_gate,cut);assert!(w.set_road(cut,false));assert!(w.map.road[old_gate]);
    assert!(w.roads.dirty);
    let bytes=w.save();w=World::load(&bytes).unwrap();assert_eq!(bytes,w.save());
    let mut previous=(w.traffic.vehicles[id].x,w.traffic.vehicles[id].z);
    let mut length=0.;let mut exited=false;let mut rebooked=false;
    let last_lot_x=w.map.center(w.b(alt).unwrap().access as usize).0;
    for tick in 0..4000{
        w.update_people();w.tick+=1;
        let car=&w.traffic.vehicles[id];let pos=(car.x,car.z);
        let step=(pos.0-previous.0).hypot(pos.1-previous.1);
        assert!(step<=1.351,"a replan is not a tow");length+=step;previous=pos;
        assert_ne!(w.map.at(car.x,car.z),Some(cut));
        if w.parking_count(alt)==1{
            assert_eq!(w.parking_count(b),0,"release the now-isolated original reservation");
            rebooked=true;
        }
        assert!(rebooked || pos.0<last_lot_x,"do not drive past the last usable parking entrance");
        if w.is_road_trip(w.ph(driver)){assert_eq!(w.active_car(w.ph(rider)),Some(id));}
        if car.trip.is_none(){exited=true;assert_eq!(w.map.building[w.map.at(car.x,car.z).unwrap()],slot(alt)as u32+1);}
        if [driver,rider].iter().all(|&i|w.people[i].place==office&&w.people[i].state==State::Inside){
            assert!(exited&&rebooked&&length>100.);assert_eq!(w.traffic.rules.towed,0);eprintln!("rerouted after split: {:.2}m, {} ticks",length,tick+1);return;
        }
    }
    panic!("both residents must finish the commute");
}

#[test]
fn split_behind_the_car_does_not_change_a_still_reachable_reservation() {
    let (mut w,office,b,alt,driver,rider,id)=town(true);
    let cut=w.map.idx(18,20).unwrap();assert!(w.set_road(cut,false));
    w=World::load(&w.save()).unwrap();
    let mut prev=(w.traffic.vehicles[id].x,w.traffic.vehicles[id].z);let mut travelled=0.;
    for _ in 0..4000{
        w.update_people();w.tick+=1;
        let car=&w.traffic.vehicles[id];
        let step=(car.x-prev.0).hypot(car.z-prev.1);
        assert!(step<=1.351);travelled+=step;prev=(car.x,car.z);
        assert_eq!(w.parking_count(b),1,"the route ahead remains connected");
        assert_eq!(w.parking_count(alt),0);
        if [driver,rider].iter().all(|&i|w.people[i].state==State::Inside&&w.people[i].place==office){
            assert!(car.trip.is_none()&&travelled>100.);assert_eq!(w.traffic.rules.towed,0);return;
        }
    }
    panic!("a cut behind the car must not prevent the commute");
}

#[test]
fn split_without_a_commute_bay_recovers_only_the_empty_car_on_its_own_side() {
    let (mut w,_,b,_,driver,rider,id)=town(false);
    let cut=w.map.idx(53,20).unwrap();assert!(w.set_road(cut,false));
    w=World::load(&w.save()).unwrap();
    let mut previous=(w.traffic.vehicles[id].x,w.traffic.vehicles[id].z);
    for _ in 0..1000{
        let aboard=[driver,rider].iter().any(|&i|w.active_car(w.ph(i)).is_some());
        w.update_people();w.tick+=1;
        let v=&w.traffic.vehicles[id];
        if v.trip.is_some() && aboard{
            assert!((v.x-previous.0).hypot(v.z-previous.1)<=1.351);
        }
        previous=(v.x,v.z);
        if v.trip.is_none(){
            assert!([driver,rider].iter().all(|&i|w.active_car(w.ph(i)).is_none()));
            assert!(v.bay.is_some());assert_eq!(w.parking_count(b),0,"a tow cannot cross the split either");
            assert!(w.map.xz(w.map.at(v.x,v.z).unwrap()).0<53);
            assert_eq!(w.traffic.rules.towed,1);return;
        }
    }
    panic!("both occupants must disembark before recovery");
}
