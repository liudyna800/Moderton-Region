//! A temporarily inaccessible stock car must not block usable stock.
use moderton_engine::{
    catalog::kind, map::terrain, traffic::{Owner, FACTORY, DEALER, PARKING},
    types::{slot, Act, State}, world::World,
};

fn fixture()->(World,usize,usize,usize,u32,u32) {
    let mut w=World::new(128,42);
    w.map.kind.fill(terrain::GRASS);
    w.map.height.fill(4.0);
    let country=w.add_country().unwrap();
    w.found_city(country,84,84,0).unwrap();
    w.cfg.auto_growth=false;
    w.cfg.auto_war=false;
    // Through street for actual deliveries plus a small branch for
    // overflow parking. Closing the branch entrance leaves the main road.
    w.draw_road(10,20,60,20);
    w.draw_road(26,10,26,20);
    w.roads.rebuild(&w.map);
    w.tick=9*w.hour_ticks();
    let factory=w.place(FACTORY,24,21,1,1.0).unwrap();
    let dealer=w.place(DEALER,42,21,1,1.0).unwrap();
    let home=w.place(kind::HOUSE,17,21,1,1.0).unwrap();
    let main=w.place(PARKING,22,18,1,1.0).unwrap();
    let overflow=w.place(PARKING,27,13,1,1.0).unwrap();
    w.place(PARKING,42,18,1,1.0).unwrap();
    let worker=w.spawn(1,30.,true,1).unwrap();
    w.people[worker].home=home;
    w.people[worker].job=factory;
    w.people[worker].has_car=false;
    w.found_company(slot(factory),w.ph(worker));
    w.found_company(slot(dealer),w.ph(worker));
    for h in [factory,dealer] {
        let b=w.b_mut(h).unwrap();
        b.workers=1;
        b.powered=true;
    }
    w.put_inside(worker,factory,Act::Work,5000);
    let accessible=w.add_vehicle(Owner::Business(factory),main).unwrap();
    let blocked=w.add_vehicle(Owner::Business(factory),overflow).unwrap();
    assert_eq!(w.parking_count(main),1);
    assert_eq!(w.parking_count(overflow),1);
    assert!(accessible<blocked);
    let gate=w.b(overflow).unwrap().access;
    assert_ne!(w.b(main).unwrap().access,gate);
    assert_ne!(w.b(factory).unwrap().access,gate);
    assert_ne!(w.b(dealer).unwrap().access,gate);
    eprintln!("main gate {:?}, overflow gate {:?}",w.map.xz(w.b(main).unwrap().access as usize),w.map.xz(gate as usize));
    (w,worker,accessible,blocked,gate,dealer)
}

#[test]
fn closed_stock_driveway_does_not_prevent_real_factory_delivery_after_reload() {
    let (mut w,worker,accessible,blocked,gate,dealer)=fixture();
    let original=(w.traffic.vehicles[blocked].x,w.traffic.vehicles[blocked].z);
    let origin=w.traffic.vehicles[blocked].owner;
    assert!(w.set_road(gate as usize,false));
    let saved=w.save();w=World::load(&saved).unwrap();
    assert_eq!(w.save(),saved);
    let money=w.total_money();
    w.vehicle_market(false);
    assert!(w.traffic.vehicles[accessible].trip.is_some(),"accessible stock must be dispatched even if the newest car is trapped");
    assert!(w.traffic.vehicles[blocked].trip.is_none());
    assert_eq!(w.traffic.vehicles[blocked].owner,origin);
    let mut previous=(w.traffic.vehicles[accessible].x,w.traffic.vehicles[accessible].z);
    let mut driven=0.;
    let mut completed=false;
    let mut max_step=0.0f32;
    let start_tick=w.tick;
    for _ in 0..2200 {
        w.update_people();w.tick+=1;
        let car=&w.traffic.vehicles[accessible];
        let step=(car.x-previous.0).hypot(car.z-previous.1);
        assert!(step<=1.35+0.001,"delivery movement must not teleport ({step})");
        driven+=step;max_step=max_step.max(step);previous=(car.x,car.z);
        assert_eq!((w.traffic.vehicles[blocked].x,w.traffic.vehicles[blocked].z),original);
        if car.owner==Owner::Business(dealer){completed=true;break;}
    }
    assert!(completed,"real vehicle delivery must complete");
    assert!(driven>100.);
    eprintln!("Factory stock delivered: {driven:.3}m through {} ticks, max step {max_step:.3}m",w.tick-start_tick);
    assert_eq!(w.traffic.vehicles[blocked].owner,origin);
    assert_eq!(w.traffic.vehicles.len(),2);
    assert_eq!(w.traffic.rules.towed,0);
    assert!((money-w.total_money()).abs()<1e-5);
    // A reopened gate becomes deliverable on a subsequent shift rather
    // than having silently lost its factory vehicle during the failed attempt.
    assert!(w.set_road(gate as usize,true));
    let factory=match origin {Owner::Business(h)=>h,_=>unreachable!()};
    w.go(worker,factory,Act::Work);
    let mut arrived=false;
    for _ in 0..2500 {
        if w.people[worker].state==State::Inside&&w.people[worker].place==factory {arrived=true;break;}
        w.update_people();w.tick+=1;
    }
    assert!(arrived,"employee must return physically to factory");
    w.vehicle_market(false);
    assert!(w.traffic.vehicles[blocked].trip.is_some(),"reopened driveway must enable its stock");
}

#[test]
fn no_dispatch_or_reservation_when_every_stock_driveway_is_closed() {
    let (mut w,worker,accessible,blocked,gate,dealer)=fixture();
    // Both real cars stay parked, no matter how often the market retries.
    let main_gate=w.map.idx(23,20).unwrap();
    assert!(w.set_road(main_gate,false));
    assert!(w.set_road(gate as usize,false));
    let saved=w.save();
    let mut w=World::load(&saved).unwrap();
    let money=w.total_money();
    let original:Vec<_>=w.traffic.vehicles.iter().map(|c| (c.x,c.z,c.owner,c.bay)).collect();
    for _ in 0..4 {
        w.vehicle_market(false);
        assert!(w.traffic.vehicles.iter().all(|c|c.trip.is_none()));
        assert_eq!(w.active_car(w.ph(worker)),None);
    }
    // No worker, car, destination space or funds are consumed by a failed attempt.
    assert_eq!(w.people[worker].state,State::Inside);
    let dealer_lot=w.map.idx(42,18).unwrap();
    assert_eq!(w.parking_count(w.bh(w.map.building[dealer_lot] as usize-1)),0);
    assert_eq!(w.traffic.vehicles.iter().map(|c|(c.x,c.z,c.owner,c.bay)).collect::<Vec<_>>(),original);
    assert_eq!(w.total_money(),money);
    assert_eq!(w.traffic.rules.towed,0);
    assert!(w.set_road(gate as usize,true));
    w.vehicle_market(false);
    assert_eq!(w.traffic.vehicles[blocked].trip.as_ref().map(|t|t.goal),Some(dealer));
    assert!(w.traffic.vehicles[accessible].trip.is_none());
}

#[test]
fn reachable_stock_keeps_original_newest_first_order() {
    let (mut w,_,accessible,blocked,_,dealer)=fixture();
    w.vehicle_market(false);
    assert_eq!(w.traffic.vehicles[blocked].trip.as_ref().map(|t|t.goal),Some(dealer));
    assert!(w.traffic.vehicles[accessible].trip.is_none());
}
