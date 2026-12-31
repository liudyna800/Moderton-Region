use moderton_engine::{catalog::FOOD, map::terrain, world::World};

// Two peaceful countries. Only the west has surplus food.
fn valley() -> (World, usize) {
    let mut w = World::new(128, 7);
    w.cfg.auto_growth = false;
    w.map.kind.fill(terrain::GRASS);
    w.map.height.fill(2.0);
    for z in 0..128 {
        let i = w.map.idx(64, z).unwrap();
        w.map.kind[i] = terrain::DEEP;
    }
    for x in [20, 96] {
        let id = w.add_country().unwrap();
        w.found_city(id, x, 60, 0).unwrap();
    }
    let span = (0..128).map(|z| w.map.idx(64,z).unwrap()).find(|&i| w.map.is_bridge(i)).unwrap();
    for c in &mut w.cities {
        c.stats.people = 10;
        c.market = 5000.;
    }
    w.cities[0].stock[FOOD] = 1000.;
    w.cities[1].stock[FOOD] = 0.;
    w.cities[0].price[FOOD] = 1.;
    w.cities[1].price[FOOD] = 2.;
    (w, span)
}

#[test]
fn broken_span_stops_imports_but_detour_restores_them() {
    let (mut w, i) = valley();
    let money = w.total_money();
    w.trade_day();
    assert!(w.cities[1].stock[FOOD] > 0.);
    w.cities[1].stock[FOOD] = 0.;
    let west = w.cities[0].stock[FOOD];
    w.set_road(i, false);
    assert!(w.map.is_water(i));
    w.trade_day();
    assert_eq!(w.cities[0].stock[FOOD], west);
    assert_eq!(w.food_aid(2, 1.), 0);
    assert!(w.describe(4, 1).contains(r#""foodShortages":1"#));
    assert!(w.describe(3, 1).contains(r#""supplyLinks":0"#));
    let (_, z) = w.map.xz(i);
    w.draw_road(63, z, 63, z+1);
    w.draw_road(63, z+1, 65, z+1);
    w.draw_road(65, z+1, 65, z);
    w.trade_day();
    assert!(w.cities[1].stock[FOOD] > 0.);
    assert_eq!(w.cities[0].stock[FOOD] + w.cities[1].stock[FOOD], west);
    assert!((w.total_money()-money).abs() < 0.001);
    w.countries[0].war[1] = true;
    w.countries[1].war[0] = true;
    let east = w.cities[1].stock[FOOD];
    w.trade_day();
    assert_eq!(w.cities[1].stock[FOOD], east);
}

#[test]
fn explosion_and_repair_survive_reload() {
    let (w, i) = valley();
    let mut w = World::load(&w.save()).unwrap();
    assert!(w.map.is_bridge(i));
    let (x,z) = w.map.center(i);
    w.explode(x, w.map.ground(x,z)+4., z, 13., 480.);
    let mut w = World::load(&w.save()).unwrap();
    assert!(w.map.is_water(i));
    let due = w.road_repairs[&(i as u32)];
    assert_eq!(due - w.tick, 7 * w.cfg.day_ticks);
    w.trade_day();
    assert_eq!(w.cities[1].stock[FOOD], 0.);
    let mut manual = World::load(&w.save()).unwrap();
    manual.set_road(i,true);
    assert!(manual.map.is_bridge(i) && !manual.road_repairs.contains_key(&(i as u32)));
    w.tick = due.next_multiple_of(100);
    w.update_cities();
    assert!(w.map.is_bridge(i));
    w.trade_day();
    assert!(w.cities[1].stock[FOOD] > 0.);
}
