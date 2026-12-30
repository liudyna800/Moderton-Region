//! Civilian construction display, business opening and ordinary shift
//! bookkeeping. Only ordinary catalogue fixtures and game-state flags.
use moderton_engine::{catalog::{kind,FOOD},map::terrain,world::World};

fn town()->World{
    let mut w=World::new(128,64);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    w.draw_road(10,20,68,20);w.roads.rebuild(&w.map);
    w.tick=12*w.hour_ticks();
    w
}

#[test]
fn unfinished_consumer_never_reports_powered_then_lights_when_completed(){
    let mut w=town();
    // A normal connected city and an unfinished ordinary house/shop.
    // Only the consumer's construction flag changes throughout the test.
    w.place(kind::CHP,18,21,1,1.).unwrap();
    let house=w.place(kind::HOUSE,31,21,1,1.).unwrap();
    let shop=w.place(kind::SHOP,36,21,1,1.).unwrap();
    let other=w.place(kind::HOUSE,42,21,1,1.).unwrap();
    w.roads.rebuild(&w.map);
    w.b_mut(house).unwrap().progress=0.5;
    w.b_mut(shop).unwrap().progress=0.75;
    w.update_power();
    assert!(w.b(other).unwrap().powered,"fixture has ordinary live service");
    assert!(!w.b(house).unwrap().powered);
    assert!(!w.b(shop).unwrap().powered);
    let old_demand=w.cities[0].stats.demand;
    w=World::load(&w.save()).unwrap();
    assert!(!w.b(house).unwrap().powered);
    assert!(!w.b(shop).unwrap().powered);
    w.b_mut(house).unwrap().progress=1.;
    w.b_mut(shop).unwrap().progress=1.;
    w.update_power();
    assert!(w.b(house).unwrap().powered&&w.b(shop).unwrap().powered);
    assert!(w.cities[0].stats.demand>old_demand);
    assert!(w.b(other).unwrap().powered);
}

#[test]
fn stale_saved_lamp_flags_are_cleared_only_on_non_street_cells(){
    let mut w=town();
    w.place(kind::CHP,18,21,1,1.).unwrap();
    w.place(kind::HOUSE,31,21,1,1.).unwrap();
    w.roads.rebuild(&w.map);
    w.tick=(w.tick/100+1)*100;
    let lamp=w.map.idx(31,20).unwrap();
    let empty=w.map.idx(90,90).unwrap();
    assert!(w.map.road[lamp]);assert!(!w.map.road[empty]);
    w.map.powered[empty]=true; // stale visual flag from an old saved map
    w=World::load(&w.save()).unwrap();
    assert!(w.map.powered[empty]);
    w.update_power();
    assert!(!w.map.powered[empty]);
    assert!(w.map.powered[lamp],"nearby ordinary street lamp retained its live display");
}

#[test]
fn ordinary_farm_shift_pay_and_stock_survive_roundtrip(){
    let mut w=town();
    let farm=w.place(kind::FARM,31,21,1,1.).unwrap();
    let i=w.spawn(1,30.,true,63).unwrap();let id=w.ph(i);
    w.found_company(moderton_engine::types::slot(farm),id);
    w.people[i].job=farm;w.people[i].skill=1.;
    w.b_mut(farm).unwrap().powered=true;
    w.cities[0].stock[FOOD]=0.;
    let money=w.people[i].money;let old_total=w.total_money();
    w.pay_shift(i,farm);
    let stock=w.cities[0].stock[FOOD];assert!(stock>0.&&w.people[i].money>money);
    assert!((w.total_money()-old_total).abs()<1e-7);
    let save=w.save();w=World::load(&save).unwrap();assert_eq!(save,w.save());
    w.pay_shift(i,farm);
    assert!(w.cities[0].stock[FOOD]>stock);
    assert!((w.total_money()-old_total).abs()<1e-7);
}

#[test]
fn thermal_trip_cuts_homes_and_lamps_unless_backup_runs(){
    let mut w=town();
    let a=w.place(kind::CHP,18,21,1,1.).unwrap();
    let b=w.place(kind::CHP,48,21,1,1.).unwrap();
    let house=w.place(kind::HOUSE,31,21,1,1.).unwrap();
    w.roads.rebuild(&w.map);
    let road=w.b(house).unwrap().access as usize;
    w.b_mut(a).unwrap().fire=10.;
    w.update_power();
    assert!(w.b(house).unwrap().powered && w.map.powered[road]);
    w.b_mut(b).unwrap().floors=0;
    let fuel=w.cities[0].stock[moderton_engine::catalog::FUEL];
    w.update_power();
    assert!(!w.b(house).unwrap().powered && !w.map.powered[road]);
    assert_eq!(fuel,w.cities[0].stock[moderton_engine::catalog::FUEL]);
    w.b_mut(a).unwrap().fire=0.;
    w.update_power();
    assert!(w.b(house).unwrap().powered && w.map.powered[road]);
}
