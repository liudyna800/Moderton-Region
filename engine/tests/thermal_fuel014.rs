//! A civilian combined heat and power plant buys fuel from its city's market.
//! Exercise a normal grid tick, not plant internals or a scripted event.
use moderton_engine::{catalog::{kind, FUEL}, map::terrain, world::World};

fn town() -> World {
    let mut w = World::new(128, 114);
    w.frontier = true;
    w.cfg.auto_growth = false;
    w.cfg.auto_war = false;
    w.cfg.day_ticks = 16_000;
    w.map.kind.fill(terrain::GRASS);
    w.map.height.fill(4.);
    let country = w.add_country().unwrap();
    w.found_city(country, 84, 84, 0).unwrap();
    w.draw_road(10, 20, 54, 20);
    w.place(kind::CHP, 18, 21, 1, 1.).unwrap();
    w.place(kind::HOUSE, 32, 21, 1, 1.).unwrap();
    for x in [37, 42] { w.place(kind::FACTORY, x, 21, 1, 1.).unwrap(); }
    w.roads.rebuild(&w.map);
    w.cities[0].price[FUEL] = 10.;
    w.cities[0].stock[FUEL] = 8.;
    w
}

fn run(w: &mut World, cash: f64) -> (f32, f64, f32) {
    // Identical full-load demand across the four branches. Each tick
    // requires exactly 0.125 units, fully funded at a cost of 1.25.
    w.cities[0].stats.demand = w.defs[kind::CHP as usize].supply;
    w.cities[0].cash = cash;
    let (stock, market, total, minted) = (w.cities[0].stock[FUEL], w.cities[0].market, w.total_money(), w.minted);
    w.tick += 10;
    w.update_power();
    let c = &w.cities[0];
    assert_eq!(w.minted, minted);
    assert!(c.cash >= 0.);
    assert!((total-w.total_money()).abs()<1e-7);
    assert!((cash-c.cash-(c.market-market)).abs()<1e-8);
    (stock-c.stock[FUEL], c.market-market, c.stats.supply)
}

#[test]
fn an_unfunded_thermal_grid_keeps_the_coal_and_only_runs_its_reserve() {
    let mut w = town();
    let mut funded = World::load(&w.save()).unwrap();
    let (full_coal, full_payment, full_output) = run(&mut funded, 10.);
    assert_eq!((full_coal, full_payment), (0.125, 1.25));
    assert!(full_output>0.);
    assert!(funded.buildings.iter().filter(|b| b.kind == kind::FACTORY).all(|b| b.powered));
    let mut no_coal = World::load(&w.save()).unwrap();
    no_coal.cities[0].stock[FUEL] = 0.;
    let (_, _, reserve) = run(&mut no_coal, 10.);
    assert!((reserve/full_output-0.2).abs()<1e-6);
    let result = run(&mut w, 0.);
    assert_eq!(result, (0., 0., reserve), "empty municipal purse bought coal at full output");
    assert!(w.buildings.iter().any(|b| b.kind == kind::FACTORY && !b.powered), "the reserve cannot power both factories");
}

#[test]
fn a_partially_funded_thermal_grid_draws_only_its_paid_share_and_resumes_after_reload() {
    let mut w = town();
    let mut funded = World::load(&w.save()).unwrap();
    let (_, _, full_output) = run(&mut funded, 1.25);
    let (coal, payment, partial_output) = run(&mut w, 0.625);
    assert_eq!((coal, payment), (0.0625, 0.625), "half the price cannot buy the full shipment");
    assert!((partial_output/full_output-0.5).abs()<1e-6);
    let mut restored = World::load(&w.save()).unwrap();
    assert_eq!(run(&mut restored, 1.25), run(&mut w, 1.25));
    assert_eq!(restored.cities[0].stats.supply, full_output);
}
