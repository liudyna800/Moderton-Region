use moderton_engine::catalog::{kind, MATERIALS};
use moderton_engine::map::terrain;
use moderton_engine::traffic::{Owner, DEALER, FACTORY, PARKING};
use moderton_engine::types::{slot, Act, Handle, State};
use moderton_engine::world::World;

fn test_city() -> World {
    let mut w = World::new(128, 42);
    w.map.kind.fill(terrain::GRASS);
    w.map.height.fill(4.0);
    let country = w.add_country().unwrap();
    w.found_city(country, 84, 84, 0).unwrap();
    w.cfg.auto_growth = false;
    w.cfg.auto_war = false;
    w.draw_road(10, 20, 60, 20);
    w.roads.rebuild(&w.map);
    w
}

fn wait_until(w: &mut World, done: impl Fn(&World) -> bool) {
    for _ in 0..2200 {
        if done(w) {
            return;
        }
        w.update_people();
        w.tick += 1;
    }
    panic!("transport operation did not finish");
}

fn resident(w: &mut World, home: Handle) -> usize {
    let i = w.spawn(1, 30.0, true, 1).unwrap();
    w.people[i].has_car = false;
    w.people[i].home = home;
    w.put_inside(i, home, Act::Home, 5000);
    i
}

#[test]
fn carpool_drives_to_a_reserved_space_and_back_after_reload() {
    let mut w = test_city();
    let home = w.place(kind::HOUSE, 21, 21, 1, 1.0).unwrap();
    let work = w.place(kind::OFFICE, 39, 21, 1, 1.0).unwrap();
    let home_lot = w.place(PARKING, 21, 18, 1, 1.0).unwrap();
    let work_lot = w.place(PARKING, 39, 18, 1, 1.0).unwrap();
    let driver = resident(&mut w, home);
    let rider = resident(&mut w, home);
    let h = w.ph(driver);
    let id = w.add_vehicle(Owner::Citizen(h), home_lot).unwrap();
    let original = (w.traffic.vehicles[id].x, w.traffic.vehicles[id].z);
    w.go(driver, work, Act::Work);
    w.go(rider, work, Act::Work);
    wait_until(&mut w, |w| {
        w.people[rider].state == State::Transit && w.is_road_trip(h)
    });
    let save = w.save();
    w = World::load(&save).unwrap();
    assert_eq!(save, w.save());
    assert_eq!(w.active_car(w.ph(rider)), Some(id));
    wait_until(&mut w, |w| {
        [driver, rider]
            .iter()
            .all(|&i| w.people[i].state == State::Inside && w.people[i].place == work)
    });
    let car = &w.traffic.vehicles[id];
    assert!(car.bay.is_some() && car.trip.is_none());
    let cell = w.map.at(car.x, car.z).unwrap();
    assert!(!w.map.road[cell], "a parked car must be off the street");
    let parking = w.map.building[cell] as usize - 1;
    assert_eq!(w.def(&w.buildings[parking]).style, PARKING);
    assert!((car.x - original.0).abs() > 120.0);
    assert!(w.parking_count(work_lot) <= 1);
    w.go(driver, home, Act::Home);
    w.go(rider, home, Act::Home);
    wait_until(&mut w, |w| {
        [driver, rider]
            .iter()
            .all(|&i| w.people[i].state == State::Inside && w.people[i].place == home)
    });
    assert_eq!(w.traffic.vehicles.len(), 1);
    assert!((w.traffic.vehicles[id].x - original.0).abs() < 35.0);
    assert_eq!(w.traffic.vehicles[id].owner, Owner::Citizen(h));
}

#[test]
fn factory_delivery_and_retail_keep_the_same_registration_and_money() {
    let mut w = test_city();
    // The ordinary market runs during the dealership's business hours.
    w.tick = 9 * w.hour_ticks();
    let factory = w.place(FACTORY, 24, 21, 1, 1.0).unwrap();
    let dealer = w.place(DEALER, 34, 21, 1, 1.0).unwrap();
    let home = w.place(kind::HOUSE, 45, 21, 1, 1.0).unwrap();
    for x in [24, 34, 45] {
        w.place(PARKING, x, 18, 1, 1.0).unwrap();
    }
    let customer = resident(&mut w, home);
    let employee = resident(&mut w, home);
    let buyer = w.ph(customer);
    let worker = w.ph(employee);
    w.found_company(slot(factory), worker);
    w.found_company(slot(dealer), buyer);
    w.buildings[slot(factory)].workers = 1;
    w.buildings[slot(dealer)].workers = 1;
    w.people[customer].money = 800.0;
    w.minted += 800.0;
    w.put_inside(employee, factory, Act::Work, 5000);
    let materials = w.cities[0].stock[MATERIALS];
    let money = w.total_money();
    w.vehicle_market(true);
    assert_eq!(w.cities[0].stock[MATERIALS], materials - 12.0);
    assert_eq!(w.traffic.vehicles.len(), 1);
    assert_eq!(w.traffic.vehicles[0].owner, Owner::Business(factory));
    wait_until(&mut w, |w| {
        w.traffic.vehicles[0].owner == Owner::Business(dealer)
    });
    let parked = (w.traffic.vehicles[0].x, w.traffic.vehicles[0].z);
    w.go(customer, dealer, Act::Shop);
    wait_until(&mut w, |w| {
        w.people[customer].state == State::Inside && w.people[customer].place == dealer
    });
    w.buy_vehicle(customer, dealer);
    assert_eq!(w.traffic.owned.get(&buyer), Some(&0));
    assert_eq!((w.traffic.vehicles[0].x, w.traffic.vehicles[0].z), parked);
    assert_eq!(w.traffic.vehicles.len(), 1);
    assert!((w.total_money() - money).abs() < 1e-5);
    w.kill(customer);
    assert_eq!(w.traffic.vehicles[0].owner, Owner::City(1));
    assert_eq!(w.traffic.vehicles.len(), 1);
}

#[test]
fn demolished_lot_leaves_its_cars_in_the_world() {
    let mut w = test_city();
    let home = w.place(kind::HOUSE, 11, 21, 1, 1.0).unwrap();
    let lot = w.place(PARKING, 11, 18, 1, 1.0).unwrap();
    let i = resident(&mut w, home);
    let id = w.add_vehicle(Owner::Citizen(w.ph(i)), lot).unwrap();
    let (x, z) = w.center_of(slot(lot));
    let (cx, cz) = (w.traffic.vehicles[id].x, w.traffic.vehicles[id].z);
    assert!((cx - x).abs() < 12.0 && (cz - z).abs() < 12.0);
    w.remove_building(slot(lot), false);
    assert_eq!(w.traffic.vehicles.len(), 1);
    assert_eq!(
        (w.traffic.vehicles[id].x, w.traffic.vehicles[id].z),
        (cx, cz)
    );
    assert!(w.traffic.vehicles[id].bay.is_none());
}

#[test]
fn opposing_commuters_share_one_driveway_without_an_everlasting_jam() {
    let mut w = test_city();
    w.draw_road(36, 15, 36, 26);
    w.roads.rebuild(&w.map);
    // The test uses mixed-use housing: the opposite block is a genuinely
    // assigned workplace, not a private apartment strangers can enter.
    w.defs[kind::APARTMENT as usize].jobs=12;
    let left = w.place(kind::APARTMENT, 20, 21, 1, 1.0).unwrap();
    let right = w.place(kind::APARTMENT, 51, 21, 1, 1.0).unwrap();
    let lots = [
        w.place(PARKING, 20, 18, 1, 1.0).unwrap(),
        w.place(PARKING, 51, 18, 1, 1.0).unwrap(),
    ];
    let mut commuters = Vec::new();
    for (home, job, lot) in [(left, right, lots[0]), (right, left, lots[1])] {
        for _ in 0..6 {
            let i = resident(&mut w, home);
            w.people[i].job=job;
            w.b_mut(job).unwrap().workers+=1;
            let h = w.ph(i);
            let id = w.add_vehicle(Owner::Citizen(h), lot).unwrap();
            w.leave(i);
            w.people[i].state = State::Moving;
            let access = w.b(home).unwrap().access as usize;
            (w.people[i].x, w.people[i].z) = w.map.center(access);
            w.movers.push(i as u32);
            commuters.push((i, job, id));
        }
    }
    // These are real workplaces. Without an employer a completed shift
    // fires the first arrivals while later commuters are still parking.
    for job in [left, right] {
        let &(i, _, _) = commuters.iter().find(|&&(_, to, _)| to == job).unwrap();
        w.found_company(slot(job), w.ph(i));
        let firm = w.b(job).unwrap().company;
        assert!(firm != 0 && w.companies[firm as usize - 1].cash > 0.0);
    }
    // Start both queues in the same tick, while each lot still has cars leaving.
    for &(i, job, id) in &commuters {
        w.go(i, job, Act::Work);
        assert!(w.traffic.vehicles[id].trip.is_some());
    }
    wait_until(&mut w, |w| {
        commuters
            .iter()
            .all(|&(i, job, _)| w.people[i].state == State::Inside && w.people[i].place == job)
    });
    for (i, _, id) in commuters {
        let car = &w.traffic.vehicles[id];
        assert_eq!(car.owner, Owner::Citizen(w.ph(i)));
        assert!(car.bay.is_some() && car.trip.is_none());
        assert!(!w.map.road[w.map.at(car.x, car.z).unwrap()]);
    }
    assert_eq!(w.traffic.rules.towed, 0);
}

#[test]
fn release_023_save_clears_stalled_cars_without_losing_their_registrations() {
    let mut w = test_city();
    let home = w.place(kind::HOUSE, 21, 21, 1, 1.0).unwrap();
    let lot = w.place(PARKING, 21, 18, 1, 1.0).unwrap();
    let i = resident(&mut w, home);
    let owner = w.ph(i);
    let id = w.add_vehicle(Owner::Citizen(owner), lot).unwrap();
    let mut legacy = b"MDRE\x0f".to_vec();
    let road = w.map.idx(22, 20).unwrap();
    let car = &mut w.traffic.vehicles[id];
    (car.x, car.z) = w.map.center(road);
    car.bay = None;
    legacy.extend(
        postcard::to_allocvec(&(
            &w,
            &w.services,
            &w.services.works,
            &w.services.plans,
            &w.traffic,
        ))
        .unwrap(),
    );
    let restored = World::load(&legacy).unwrap();
    assert_eq!(restored.traffic.owned.get(&owner), Some(&id));
    assert_eq!(restored.traffic.vehicles[id].owner, Owner::Citizen(owner));
    assert_eq!(restored.traffic.rules.towed, 1);
    assert!(restored.traffic.vehicles[id].bay.is_some());
    assert!(!restored.car_on_cell(road));
    let next = restored.save();
    assert_eq!(World::load(&next).unwrap().save(), next);
}

#[test]
fn dealerships_defer_night_orders_and_preserve_stock_until_open() {
    let mut w = test_city();
    let dealer = w.place(DEALER, 34, 21, 1, 1.0).unwrap();
    let home = w.place(kind::HOUSE, 45, 21, 1, 1.0).unwrap();
    w.place(PARKING, 34, 18, 1, 1.0).unwrap();
    w.place(PARKING, 45, 18, 1, 1.0).unwrap();
    let customer = resident(&mut w, home);
    let buyer = w.ph(customer);
    w.found_company(slot(dealer), buyer);
    w.buildings[slot(dealer)].workers = 1;
    w.buildings[slot(dealer)].powered = true;
    w.people[customer].money = 800.0;
    let vehicle = w.add_vehicle(Owner::Business(dealer), dealer).unwrap();
    let total = w.total_money();
    w.tick = 9 * w.hour_ticks();
    w.vehicle_market(false); // Existing stock offers a customer an order.
    w.tick = 23 * w.hour_ticks();
    assert!(!w.open_now(w.b(dealer).unwrap()));
    let before = w.people[customer].money;
    assert!(!w.visit_dealer(customer), "a closed shop must not draw customers from home");
    assert_eq!(w.people[customer].place, home);
    w.buy_vehicle(customer, dealer);
    assert_eq!(w.people[customer].money, before);
    assert_eq!(w.traffic.vehicles[vehicle].owner, Owner::Business(dealer));
    let mut w = World::load(&w.save()).unwrap();
    assert!((w.total_money() - total).abs() < 1e-5);
    w.tick = w.cfg.day_ticks + 9 * w.hour_ticks();
    assert!(w.open_now(w.b(dealer).unwrap()));
    assert!(w.visit_dealer(customer), "the still-valid order is available the next morning");
    assert_eq!(w.people[customer].goal, dealer, "the reopened dealership becomes the resident's goal");
    // The delivery-and-retail test above exercises the complete actual walk;
    // here test sale accounting directly after the accepted daytime order.
    w.buy_vehicle(customer, dealer);
    assert_eq!(w.traffic.vehicles[vehicle].owner, Owner::Citizen(buyer));
    assert_eq!(w.people[customer].money, before - 360.0);
    assert!((w.total_money() - total).abs() < 1e-5);
}

#[test]
fn dealership_slot_is_released_when_customer_buys_used_car_while_waiting() {
    let mut w = test_city();
    w.tick = 9 * w.hour_ticks();
    let dealer = w.place(DEALER, 34, 21, 1, 1.0).unwrap();
    let home = w.place(kind::HOUSE, 45, 21, 1, 1.0).unwrap();
    w.place(PARKING, 34, 18, 1, 1.0).unwrap();
    w.place(PARKING, 45, 18, 1, 1.0).unwrap();
    let first = resident(&mut w, home);
    let second = resident(&mut w, home);
    let first_id = w.ph(first);
    w.found_company(slot(dealer), first_id);
    w.buildings[slot(dealer)].workers = 1;
    w.buildings[slot(dealer)].powered = true;
    w.people[first].money = 800.0;
    w.people[second].money = 400.0; // not eligible for the first appointment
    let vehicle = w.add_vehicle(Owner::Business(dealer), dealer).unwrap();
    w.vehicle_market(false);
    // Overnight, before accepting the new-car order, the first resident
    // purchases a used car through ordinary household bills.
    w.tick = 23 * w.hour_ticks();
    let total = w.total_money();
    w.pay_bills(first, 1);
    assert!(w.people[first].has_car);
    let used = w.traffic.owned[&first_id];
    assert_ne!(used, vehicle);
    assert!((w.total_money() - total).abs() < 1e-5);
    w.people[second].money = 800.0;
    w = World::load(&w.save()).unwrap();
    w.tick = w.cfg.day_ticks + 9 * w.hour_ticks();
    w.vehicle_market(false);
    assert!(w.visit_dealer(second), "the used-car buyer's obsolete reservation must not block a new buyer");
    assert_eq!(w.people[second].goal, dealer);
    assert_eq!(w.traffic.vehicles[vehicle].owner, Owner::Business(dealer));
    assert_eq!(w.traffic.vehicles[used].owner, Owner::Citizen(first_id));
}

#[test]
fn dealership_stock_counts_customers_already_heading_to_shop() {
    let mut w = test_city();
    w.tick = 9 * w.hour_ticks();
    let dealer = w.place(DEALER, 34, 21, 1, 1.0).unwrap();
    let home = w.place(kind::HOUSE, 45, 21, 1, 1.0).unwrap();
    for x in [34,45] {w.place(PARKING,x,18,1,1.0).unwrap();}
    let first = resident(&mut w, home);
    let second = resident(&mut w, home);
    w.found_company(slot(dealer), w.ph(first));
    w.buildings[slot(dealer)].workers = 1;
    w.buildings[slot(dealer)].powered = true;
    w.people[first].money = 800.0;
    w.people[second].money = 400.0;
    w.add_vehicle(Owner::Business(dealer), dealer).unwrap();
    w.vehicle_market(false);
    assert!(w.visit_dealer(first));
    assert_eq!(w.people[first].goal,dealer);
    // The accepted customer is still descending the stairs. One car
    // must not generate a second appointment while the first is travelling.
    w.people[second].money = 800.0;
    w = World::load(&w.save()).unwrap();
    w.vehicle_market(false);
    assert!(!w.visit_dealer(first), "a descending customer must not receive a duplicate reservation");
    wait_until(&mut w,|w| w.people[first].state==State::Moving);
    w.vehicle_market(false);
    assert!(!w.visit_dealer(second), "the only car is reserved for a customer in transit");
    wait_until(&mut w,|w| w.people[first].state==State::Inside && w.people[first].place==dealer);
    w.vehicle_market(false);
    assert!(!w.visit_dealer(second), "the shopper has reached the dealership but not completed the sale");
    // A cancelled appointment frees the car for a different customer.
    w.people[first].money=0.0;
    w.go(first, home, Act::Home);
    w.vehicle_market(false);
    assert!(w.visit_dealer(second));
    assert_eq!(w.people[second].goal,dealer);
}

#[test]
fn closed_departure_driveway_cancels_pickup_without_boarding_or_moving_car() {
    let mut w = test_city();
    let home = w.place(kind::HOUSE, 21, 21, 1, 1.0).unwrap();
    let work = w.place(kind::OFFICE, 39, 21, 1, 1.0).unwrap();
    let lot = w.place(PARKING, 21, 18, 1, 1.0).unwrap();
    w.place(PARKING, 39, 18, 1, 1.0).unwrap();
    let driver = resident(&mut w, home);
    let id = w.add_vehicle(Owner::Citizen(w.ph(driver)), lot).unwrap();
    let at = (w.traffic.vehicles[id].x,w.traffic.vehicles[id].z);
    w.go(driver, work, Act::Work);
    wait_until(&mut w, |w| w.traffic.vehicles[id].trip.is_some());
    assert!(!w.traffic.vehicles[id].driving());
    let access = w.b(lot).unwrap().access as usize;
    assert!(w.set_road(access,false));
    w.roads.rebuild(&w.map);
    for _ in 0..20 {
        w.update_people();
        w.tick += 1;
        if w.traffic.vehicles[id].trip.is_none() { break; }
    }
    assert!(w.traffic.vehicles[id].trip.is_none(), "pickup remains registered after its driveway was removed");
    assert!(w.traffic.vehicles[id].bay.is_some());
    assert_eq!((w.traffic.vehicles[id].x,w.traffic.vehicles[id].z),at);
    assert!(!w.start_drive(driver,home,work,40), "a parked car cannot bypass its missing driveway");
    assert!(w.set_road(access,true));
    w.roads.rebuild(&w.map);
    assert!(w.start_drive(driver,home,work,40), "opening the driveway permits another trip");
}

#[test]
fn closing_driveway_after_boarding_stops_the_car_before_it_leaves_the_lot() {
    let mut w=test_city();
    let home=w.place(kind::HOUSE,21,21,1,1.0).unwrap();
    let work=w.place(kind::OFFICE,39,21,1,1.0).unwrap();
    let lot=w.place(PARKING,21,18,1,1.0).unwrap();
    w.place(PARKING,39,18,1,1.0).unwrap();
    let driver=resident(&mut w,home);
    let who=w.ph(driver);
    let id=w.add_vehicle(Owner::Citizen(who),lot).unwrap();
    w.go(driver,work,Act::Work);
    wait_until(&mut w,|w|w.traffic.vehicles[id].driving()&&!w.is_road_trip(who));
    let access=w.b(lot).unwrap().access as usize;
    assert_eq!(w.people[driver].path[0],access as u32);
    let stopped=(w.traffic.vehicles[id].x,w.traffic.vehicles[id].z);
    assert!(w.set_road(access,false));w.roads.rebuild(&w.map);
    for _ in 0..20 {
        w.update_people();w.tick+=1;
        assert!(!w.traffic.vehicles[id].driving(),"car continues reversing out of a closed driveway");
        if w.traffic.vehicles[id].trip.is_none(){break}
    }
    assert!(w.traffic.vehicles[id].trip.is_none());
    assert_eq!(w.active_car(who),None);
    let p=&w.people[driver];
    assert!((p.x-stopped.0).hypot(p.z-stopped.1)<6.0,"driver must leave from the actual stopped car, not the destination");
    let save=w.save();assert_eq!(World::load(&save).unwrap().save(),save);
}

#[test]
fn ordinary_car_detours_around_a_closed_street_and_can_return_after_reopening() {
    let mut w=test_city();
    let home=w.place(kind::HOUSE,21,21,1,1.0).unwrap();
    let work=w.place(kind::OFFICE,39,21,1,1.0).unwrap();
    let start=w.place(PARKING,21,18,1,1.0).unwrap();
    w.place(PARKING,39,18,1,1.0).unwrap();
    w.draw_road(28,20,28,25);
    w.draw_road(28,25,36,25);
    w.draw_road(36,25,36,20);
    w.roads.rebuild(&w.map);
    let driver=resident(&mut w,home);let h=w.ph(driver);
    let id=w.add_vehicle(Owner::Citizen(h),start).unwrap();
    w.go(driver,work,Act::Work);
    wait_until(&mut w,|w|w.is_road_trip(h));
    let missing=w.map.idx(32,20).unwrap();
    assert!(w.set_road(missing,false));w.roads.rebuild(&w.map);
    let mut detour=false;
    for _ in 0..4500 {
        w.update_people();w.tick+=1;
        let car=&w.traffic.vehicles[id];
        assert_ne!(w.map.at(car.x,car.z),Some(missing),"car entered closed road");
        detour|=w.map.at(car.x,car.z).is_some_and(|i|w.map.xz(i).1==25);
        if w.people[driver].state==State::Inside&&w.people[driver].place==work {break;}
    }
    assert!(detour,"car should actually use the real alternate road");
    assert_eq!(w.people[driver].place,work);
    assert!(w.set_road(missing,true));w.roads.rebuild(&w.map);
    w.go(driver,home,Act::Home);
    wait_until(&mut w,|w|w.people[driver].state==State::Inside&&w.people[driver].place==home);
    assert_eq!(w.traffic.vehicles.len(),1);
    assert_eq!(w.traffic.vehicles[id].owner,Owner::Citizen(h));
}

#[test]
fn deleting_reserved_destination_can_be_saved_before_the_next_tick() {
    let mut w=test_city();
    let home=w.place(kind::HOUSE,21,21,1,1.0).unwrap();
    let work=w.place(kind::OFFICE,39,21,1,1.0).unwrap();
    let start=w.place(PARKING,21,18,1,1.0).unwrap();
    let dest=w.place(PARKING,39,18,1,1.0).unwrap();
    let driver=resident(&mut w,home);let h=w.ph(driver);
    let id=w.add_vehicle(Owner::Citizen(h),start).unwrap();
    w.go(driver,work,Act::Work);
    wait_until(&mut w,|w|w.is_road_trip(h));
    w.remove_building(slot(dest),false);
    let save=w.save();let mut w=World::load(&save).expect("ordinary pending cancellation can be saved");
    assert_eq!(w.save(),save);
    wait_until(&mut w,|w|w.traffic.vehicles[id].trip.is_none());
    assert_eq!(w.active_car(h),None);
    assert_eq!(w.traffic.vehicles.len(),1);
}

#[test]
fn spouse_can_use_the_other_family_car_when_own_driveway_is_closed() {
    let mut w=test_city();
    let home=w.place(kind::HOUSE,21,21,1,1.0).unwrap();
    let work=w.place(kind::OFFICE,39,21,1,1.0).unwrap();
    let shared=w.place(PARKING,21,18,1,1.0).unwrap();
    let own=w.place(PARKING,25,18,1,1.0).unwrap();
    w.place(PARKING,39,18,1,1.0).unwrap();
    w.draw_road(24,20,24,25);
    w.draw_road(24,25,28,25);
    w.draw_road(28,25,28,20);
    w.roads.rebuild(&w.map);
    let a=resident(&mut w,home);let b=resident(&mut w,home);
    let (ah,bh)=(w.ph(a),w.ph(b));
    w.people[a].spouse=bh;w.people[b].spouse=ah;
    let own_id=w.add_vehicle(Owner::Citizen(ah),own).unwrap();
    let shared_id=w.add_vehicle(Owner::Citizen(bh),shared).unwrap();
    let before=(w.traffic.vehicles[own_id].x,w.traffic.vehicles[own_id].z);
    let closed=w.b(own).unwrap().access as usize;
    assert_ne!(closed,w.b(shared).unwrap().access as usize);
    assert!(w.set_road(closed,false));w.roads.rebuild(&w.map);
    w.go(a,work,Act::Work);
    wait_until(&mut w,|w|w.active_car(ah)==Some(shared_id)||w.people[a].place==work);
    assert_eq!(w.active_car(ah),Some(shared_id),"unused accessible family vehicle should be selected");
    wait_until(&mut w,|w|w.people[a].place==work&&w.people[a].state==State::Inside);
    assert_eq!((w.traffic.vehicles[own_id].x,w.traffic.vehicles[own_id].z),before);
    assert_eq!(w.traffic.vehicles[shared_id].owner,Owner::Citizen(bh));
}

#[test]
fn spouse_can_use_nearby_family_car_when_own_car_is_far_away() {
    let mut w=test_city();
    let home=w.place(kind::HOUSE,21,21,1,1.0).unwrap();
    let work=w.place(kind::OFFICE,39,21,1,1.0).unwrap();
    let shared=w.place(PARKING,21,18,1,1.0).unwrap();
    let own=w.place(PARKING,52,18,1,1.0).unwrap();
    w.place(PARKING,39,18,1,1.0).unwrap();
    let a=resident(&mut w,home);let b=resident(&mut w,home);
    let (ah,bh)=(w.ph(a),w.ph(b));
    w.people[a].spouse=bh;w.people[b].spouse=ah;
    let own_id=w.add_vehicle(Owner::Citizen(ah),own).unwrap();
    let shared_id=w.add_vehicle(Owner::Citizen(bh),shared).unwrap();
    let before=(w.traffic.vehicles[own_id].x,w.traffic.vehicles[own_id].z);
    w.go(a,work,Act::Work);
    wait_until(&mut w,|w|w.active_car(ah)==Some(shared_id)||w.people[a].place==work);
    assert_eq!(w.active_car(ah),Some(shared_id),"unused accessible family vehicle should be selected");
    wait_until(&mut w,|w|w.people[a].place==work&&w.people[a].state==State::Inside);
    assert_eq!((w.traffic.vehicles[own_id].x,w.traffic.vehicles[own_id].z),before);
    assert_eq!(w.traffic.vehicles[shared_id].owner,Owner::Citizen(bh));
}

#[test]
fn offstreet_resident_on_disconnected_land_must_not_reserve_car() {
    let mut w=test_city();
    let lot=w.place(PARKING,21,18,1,1.0).unwrap();
    w.place(PARKING,39,18,1,1.0).unwrap();
    let work=w.place(kind::OFFICE,39,21,1,1.0).unwrap();
    let i=w.spawn(1,30.0,true,1).unwrap();
    let h=w.ph(i);
    let id=w.add_vehicle(Owner::Citizen(h),lot).unwrap();
    // A person on a tiny ordinary island cannot reach the adjacent street.
    let at=w.map.idx(21,25).unwrap();
    for z in 24..=26 {for x in 20..=22 {
        let j=w.map.idx(x,z).unwrap();
        if j!=at {w.map.kind[j]=terrain::DEEP;}
    }}
    let (x,z)=w.map.center(at);
    w.people[i].x=x;w.people[i].z=z;
    assert!(w.map.detour(at,w.b(lot).unwrap().access as usize,1,2).is_none());
    assert!(!w.start_drive(i,0,work,40),"must not reserve a vehicle that cannot be reached on foot");
    assert_eq!(w.active_car(h),None);
    assert!(w.traffic.vehicles[id].trip.is_none());
    // Once an actual grassy foot route exists, the same trip is eligible.
    let j=w.map.idx(21,24).unwrap();w.map.kind[j]=terrain::GRASS;
    assert!(w.start_drive(i,0,work,40));
    assert!(w.traffic.vehicles[id].trip.is_some());
}

#[test]
fn resident_does_not_acquire_a_car_at_an_unreachable_parking_lot() {
    let mut w=test_city();
    // A normal river separates the home on the south bank from a lot
    // within nominal walking distance on the north bank.
    for x in 0..w.map.n as i32{
        let k=w.map.idx(x,18).unwrap();
        w.map.kind[k]=terrain::DEEP;
    }
    w.draw_road(10,17,60,17);
    w.roads.rebuild(&w.map);
    let home=w.place(kind::HOUSE,21,21,1,1.).unwrap();
    let lot=w.place(PARKING,21,15,1,1.).unwrap();
    let i=resident(&mut w,home);
    let h=w.ph(i);
    let (a,b)=(w.b(home).unwrap().access as usize,w.b(lot).unwrap().access as usize);
    assert!(w.map.detour(a,b,1,2).is_none());
    assert!(!w.settle_car(i),"resident must not be assigned a car across an unbridged river");
    assert!(!w.people[i].has_car);
    assert!(!w.traffic.owned.contains_key(&h));
    assert!(w.traffic.vehicles.is_empty());
    // The same ordinary lot becomes eligible after a real public bridge.
    w.draw_road(25,17,25,20);
    w.roads.rebuild(&w.map);
    assert!(w.map.detour(a,b,1,2).is_some());
    assert!(w.settle_car(i));
    let id=w.traffic.owned[&h];
    assert_eq!(w.traffic.vehicles[id].owner,Owner::Citizen(h));
    assert_eq!(w.parking_count(lot),1);
}

#[test]
fn a_car_commute_is_not_reserved_when_parking_requires_more_walking_than_the_direct_trip() {
    let mut w=test_city();
    let home=w.place(kind::HOUSE,21,21,1,1.).unwrap();
    let work=w.place(kind::OFFICE,34,21,1,1.).unwrap();
    let behind=w.place(PARKING,13,18,1,1.).unwrap();
    // The only other lot is much nearer home than work. Walking to the car
    // and back to work even without the driving time is worse than walking.
    let remote=w.place(PARKING,21,18,1,1.).unwrap();
    let i=resident(&mut w,home);
    let h=w.ph(i);
    let id=w.add_vehicle(Owner::Citizen(h),behind).unwrap();
    let initial=w.traffic.vehicles[id].bay;
    let old=(w.traffic.vehicles[id].x,w.traffic.vehicles[id].z);
    let cells=|w:&mut World,a:Handle,b:Handle| {
        let a=w.b(a).unwrap().access as usize;let b=w.b(b).unwrap().access as usize;
        w.roads.route(&w.map,a,b).unwrap().windows(2).map(|p|{
          let (ax,az)=w.map.xz(p[0] as usize);let (bx,bz)=w.map.xz(p[1] as usize);
          (ax-bx).abs()+(az-bz).abs()
        }).sum::<i32>()
    };
    let direct=cells(&mut w,home,work);
    let pickup=cells(&mut w,home,behind);
    let final_walk=cells(&mut w,remote,work);
    eprintln!("direct {direct} cells vs pickup {pickup} + final {final_walk} cells");
    assert!(direct>=10&&pickup+final_walk>=direct+3);
    w.go(i,work,Act::Work);
    let mut arrived=false;
    for _ in 0..2600 {
        w.update_people();w.tick+=1;
        assert!(w.traffic.vehicles[id].trip.is_none(),"autonomous trip reserved a car with more walking than direct route");
        if w.people[i].state==State::Inside&&w.people[i].place==work {arrived=true;break;}
    }
    assert!(arrived,"resident must physically arrive by the direct walk");
    assert_eq!(w.traffic.vehicles[id].bay,initial);
    assert_eq!((w.traffic.vehicles[id].x,w.traffic.vehicles[id].z),old);
}

#[test]
fn edited_bend_never_routes_through_a_closed_cell_before_the_next_tick() {
    let mut w=test_city();
    w.draw_road(30,20,30,30);
    w.draw_road(30,30,50,30);
    w.roads.rebuild(&w.map);
    let start=w.map.idx(20,20).unwrap();
    let end=w.map.idx(50,30).unwrap();
    let cut=w.map.idx(30,25).unwrap();
    assert!(w.roads.route(&w.map,start,end).is_some());
    assert!(w.set_road(cut,false));
    assert!(w.roads.dirty);
    // Saving a freshly edited map does not require a query/rebuild.
    let save=w.save();
    let mut w=World::load(&save).unwrap();
    assert_eq!(w.save(),save);
    assert!(w.roads.dirty);
    assert!(w.roads.route(&w.map,start,end).is_none(),
        "a compressed edge was still traversable after a real ordinary street closure");
    // Reopen the only connection; a query in this same tick sees it
    // without waiting for the periodic road update.
    assert!(w.set_road(cut,true));
    let path=w.roads.route(&w.map,start,end).expect("new connection must be usable now");
    let crosses=path.windows(2).any(|p|{
        let (a,b)=(w.map.xz(p[0] as usize),w.map.xz(p[1] as usize));
        let c=w.map.xz(cut);
        a.0==b.0&&a.0==c.0&&(a.1.min(b.1)..=a.1.max(b.1)).contains(&c.1)
    });
    assert!(crosses);
}

#[test]
fn trip_booking_respects_a_just_edited_connection_in_both_directions() {
    let mut w=test_city();
    w.draw_road(10,30,60,30);
    w.draw_road(30,20,30,30);
    w.roads.rebuild(&w.map);
    let home=w.place(kind::HOUSE,21,21,1,1.).unwrap();
    let work=w.place(kind::OFFICE,39,31,1,1.).unwrap();
    let lot=w.place(PARKING,21,18,1,1.).unwrap();
    let destination=w.place(PARKING,39,28,1,1.).unwrap();
    let i=resident(&mut w,home);
    let h=w.ph(i);
    let id=w.add_vehicle(Owner::Citizen(h),lot).unwrap();
    let initial=(w.traffic.vehicles[id].x,w.traffic.vehicles[id].z);
    let cut=w.map.idx(30,25).unwrap();
    assert!(w.set_road(cut,false));
    assert!(w.roads.dirty);
    assert!(!w.start_drive(i,home,work,30),
        "the car must not reserve a journey over a freshly disconnected graph");
    assert_eq!(w.active_car(h),None);
    assert!(w.traffic.vehicles[id].trip.is_none());
    assert_eq!(w.parking_count(destination),0);
    assert_eq!((w.traffic.vehicles[id].x,w.traffic.vehicles[id].z),initial);
    // A genuine reopening is available without an explicit rebuild.
    assert!(w.set_road(cut,true));
    w.go(i,work,Act::Work);
    wait_until(&mut w,|w|w.active_car(h)==Some(id)||w.people[i].place==work);
    assert_eq!(w.active_car(h),Some(id),"must choose legitimate new street connection");
    wait_until(&mut w,|w|w.people[i].place==work&&w.people[i].state==State::Inside);
    assert_eq!(w.parking_count(destination),1);
    assert!(w.traffic.vehicles[id].trip.is_none());
}

#[test]
fn offstreet_pickup_can_use_a_newly_connected_destination_lot() {
    let mut w=test_city();
    w.draw_road(10,30,60,30);
    w.roads.rebuild(&w.map);
    let work=w.place(kind::OFFICE,39,31,1,1.).unwrap();
    let lot=w.place(PARKING,21,18,1,1.).unwrap();
    let dest=w.place(PARKING,39,28,1,1.).unwrap();
    let i=w.spawn(1,30.,true,1).unwrap();
    let h=w.ph(i);
    let id=w.add_vehicle(Owner::Citizen(h),lot).unwrap();
    // A grassy pickup starts with a terrain route. There is no earlier
    // road query to refresh the compression graph during this booking.
    let at=w.map.idx(21,22).unwrap();
    assert!(!w.map.road[at]&&w.map.building[at]==0);
    (w.people[i].x,w.people[i].z)=w.map.center(at);
    let a=w.b(lot).unwrap().access as usize;
    let b=w.b(dest).unwrap().access as usize;
    assert_ne!(w.roads.net[a],w.roads.net[b]);
    assert!(!w.start_drive(i,0,work,30));
    w.draw_road(30,20,30,30);
    assert!(w.roads.dirty);
    assert_ne!(w.roads.net[a],w.roads.net[b]);
    assert!(w.start_drive(i,0,work,30),"bay selection must recognize the new connection before a route query");
    assert!(w.traffic.vehicles[id].trip.is_some());
    assert_eq!(w.roads.net[a],w.roads.net[b]);
}
