use moderton_engine::{
    catalog::kind, map::terrain,
    signals::{signal_phase, EAST_WEST_GREEN_END, EAST_WEST_GREEN_START, SIGNAL_CYCLE},
    traffic::{Owner, PARKING}, types::Act, world::World,
};

fn at_phase(w: &mut World, cell: usize, phase: u32) {
    let (x, z) = w.map.xz(cell);
    w.tick += (SIGNAL_CYCLE + phase - signal_phase(w.tick, x, z)) % SIGNAL_CYCLE;
}

fn advance(w: &mut World) {
    w.update_people();
    w.tick += 1;
}

/// Approach from the west with a real driver, road route and parking reservations.
fn approach() -> (World, usize, usize) {
    let mut w = World::new(128, 42);
    w.map.kind.fill(terrain::GRASS);
    w.map.height.fill(4.);
    let country = w.add_country().unwrap();
    w.found_city(country, 84, 84, 0).unwrap();
    w.cfg.auto_growth = false;
    w.cfg.auto_war = false;
    w.draw_road(10, 20, 60, 20);
    w.draw_road(30, 10, 30, 30);
    w.roads.rebuild(&w.map);
    let k = w.map.idx(30, 20).unwrap();
    let home = w.place(kind::HOUSE, 21, 21, 1, 1.).unwrap();
    let work = w.place(kind::OFFICE, 39, 21, 1, 1.).unwrap();
    let lot = w.place(PARKING, 21, 18, 1, 1.).unwrap();
    w.place(PARKING, 39, 18, 1, 1.).unwrap();
    let i = w.spawn(1, 30., true, 1).unwrap();
    w.people[i].has_car = false;
    w.people[i].home = home;
    w.put_inside(i, home, Act::Home, 5000);
    let id = w.add_vehicle(Owner::Citizen(w.ph(i)), lot).unwrap();
    w.go(i, work, Act::Work);
    let (cx, _) = w.map.center(k);
    for _ in 0..1000 {
        if w.traffic.vehicles[id].x > cx - 30. && w.is_road_trip(w.ph(i)) {
            at_phase(&mut w, k, EAST_WEST_GREEN_START);
            return (w, k, id);
        }
        advance(&mut w);
    }
    panic!("driver never approached the junction");
}

#[test]
fn front_bumper_entering_on_last_green_does_not_freeze_on_amber_even_after_reload() {
    let (mut w, k, id) = approach();
    let cx = w.map.center(k).0;
    while w.traffic.vehicles[id].x <= cx - 8.42 {
        advance(&mut w);
        assert!(signal_phase(w.tick, 30, 20) < EAST_WEST_GREEN_END);
    }
    assert!(w.traffic.vehicles[id].x < cx - 6.);
    at_phase(&mut w, k, EAST_WEST_GREEN_END);
    let mut w = World::load(&w.save()).unwrap();
    for _ in 0..24 {
        let before = w.traffic.vehicles[id].x;
        advance(&mut w);
        assert!(w.traffic.vehicles[id].x > before, "frozen at {}", before - cx);
        if w.traffic.vehicles[id].x > cx + 8.42 { return; }
    }
    panic!("car did not clear both stripes before pedestrian green");
}

#[test]
fn wait_before_entry_for_someone_still_crossing_the_exit_lane() {
    let (mut w, k, id) = approach();
    let (x, z) = w.map.center(k);
    let walker = w.spawn(1, 30., true, 0).unwrap();
    assert!(w.possess(w.ph(walker)));
    w.drive(w.ph(walker), x + 4.8, z + 1.8, 0., false);
    for _ in 0..45 { advance(&mut w); }
    assert!(w.traffic.vehicles[id].x <= x - 8.42, "blocked the exit stripe");
    w.drive(w.ph(walker), x + 4.8, z + 4.8, 0., false);
    for _ in 0..30 { advance(&mut w); }
    assert!(w.traffic.vehicles[id].x > x + 8.42, "pavement should not block traffic");
}

#[test]
fn a_sidestep_just_outside_the_zebra_cannot_bypass_red() {
    let (mut w, k, _) = approach();
    let (x, z) = w.map.center(k);
    for (dx, dz) in [(1., 0.), (0., 1.), (-1., 0.), (0., -1.)] {
        let pos = |u: f32| (x + dx * 6.15 - dz * u, z + dz * 6.15 + dx * u);
        at_phase(&mut w, k, 0);
        assert!(!w.pedestrian_signal_open(pos(3.68), pos(3.52)));
        assert!(w.pedestrian_signal_open(pos(3.45), pos(3.65)));
        at_phase(&mut w, k, 210);
        assert!(w.pedestrian_signal_open(pos(3.68), pos(3.52)));
    }
}

#[test]
fn turning_or_approaching_driver_waits_for_both_halves_of_the_stripe() {
    let (mut w, k, id) = approach();
    let (x, z) = w.map.center(k);
    let other = w.spawn(1, 30., true, 0).unwrap();
    let h = w.ph(other);
    assert!(w.possess(h));
    w.drive(h, x - 4.9, z - 1.7, 0., false);
    for _ in 0..40 { advance(&mut w); }
    assert!(w.traffic.vehicles[id].x <= x - 8.42);
    w.drive(h, x - 4.9, z + 4.3, 0., false);
    for _ in 0..35 { advance(&mut w); }
    assert!(w.traffic.vehicles[id].x > x + 8.42);
}
