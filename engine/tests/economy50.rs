use moderton_engine::{catalog::{kind,FOOD,GOODS,SERVICE,BASE_PRICE},map::terrain,types::Handle,world::World};

fn city() -> (World, Handle, Handle, Handle, usize) {
    let mut w=World::new(128,42);
    w.map.kind.fill(terrain::GRASS);
    w.map.height.fill(4.);
    let country=w.add_country().unwrap();
    w.found_city(country,84,84,0).unwrap();
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
    w.tick=12*w.hour_ticks();
    let shop=w.place(kind::SHOP,20,21,1,1.).unwrap();
    let cafe=w.place(kind::RESTAURANT,25,21,1,1.).unwrap();
    let farm=w.place(kind::FARM,30,21,1,1.).unwrap();
    let p=w.spawn(1,30.,true,1).unwrap();
    w.people[p].money=500.;
    w.people[p].meals=29;
    w.people[p].hunger=1.;
    w.cities[0].stats.people=100;
    w.cities[0].stock[FOOD]=500.;
    w.cities[0].stock[GOODS]=100.;
    w.cities[0].stock[SERVICE]=100.;
    (w,shop,cafe,farm,p)
}

#[test]
fn groceries_use_real_pantry_space_never_overcharge_and_conserve_money() {
    let (mut w,shop,_,_,p)=city();
    let total=w.total_money();
    w.buy(p,shop,FOOD,14.,1.25);
    assert_eq!(w.people[p].meals,30);
    assert_eq!(w.cities[0].stock[FOOD],499.);
    assert!((w.people[p].money-(500.-5.25)).abs()<0.0001);
    assert!((w.total_money()-total).abs()<1e-7);
    let money=w.people[p].money;
    w.buy(p,shop,FOOD,14.,1.25);
    assert_eq!(w.people[p].money,money);
    assert_eq!(w.cities[0].stock[FOOD],499.);
    // A poor customer may buy only one meal, without borrowing or losing all cash.
    w.people[p].meals=0;
    w.people[p].money=5.26;
    w.buy(p,shop,FOOD,10.,1.25);
    assert_eq!(w.people[p].meals,1);
    assert!(w.people[p].money>=0. && w.people[p].money<0.02);
    // Fractional stock cannot be sold as a whole meal.
    w.cities[0].stock[FOOD]=0.7;
    let cash=w.people[p].money;
    w.buy(p,shop,FOOD,10.,1.25);
    assert_eq!(cash,w.people[p].money);
}

#[test]
fn cafes_serve_one_meal_and_invalid_venues_never_charge() {
    let (mut w,shop,cafe,_,p)=city();
    let total=w.total_money();
    let cash=w.people[p].money;
    w.buy(p,shop,FOOD,3.,2.2); // Not a restaurant.
    w.buy(p,cafe,GOODS,1.,1.25); // Not a retail store.
    assert_eq!(w.people[p].money,cash);
    w.buy(p,cafe,FOOD,3.,2.2);
    assert_eq!(w.people[p].meals,29);
    assert_eq!(w.cities[0].stock[FOOD],499.);
    assert!(w.people[p].hunger<0.3);
    assert!((w.total_money()-total).abs()<1e-7);
    let cash=w.people[p].money;
    w.b_mut(cafe).unwrap().progress=0.5;
    w.buy(p,cafe,FOOD,1.,2.2);
    assert_eq!(w.people[p].money,cash);
}

#[test]
fn civilian_prices_rise_on_shortage_and_return_to_normal_when_supply_recovers() {
    let (mut w,_,_,_,_)=city();
    w.cities[0].stock[FOOD]=0.;
    let initial=w.cities[0].price[FOOD];
    for _ in 0..20 {w.market_day(0);}
    let shortage=w.cities[0].price[FOOD];
    assert!(shortage>initial*1.5 && shortage<=BASE_PRICE[FOOD]*2.5);
    w.cities[0].stock[FOOD]=1000.;
    for _ in 0..20 {w.market_day(0);}
    assert!((w.cities[0].price[FOOD]-BASE_PRICE[FOOD]).abs()<BASE_PRICE[FOOD]*0.06);
    let w2=World::load(&w.save()).unwrap();
    assert_eq!(w2.cities[0].price,w.cities[0].price);
    assert_eq!(w2.cities[0].stock,w.cities[0].stock);
}

#[test]
fn farms_match_shipments_to_paying_wholesale_market() {
    let (mut w,_,_,farm,p)=city();
    w.found_company(moderton_engine::types::slot(farm),w.ph(p));
    w.people[p].job=farm;
    w.people[p].skill=1.;
    w.cities[0].stock[FOOD]=0.;
    w.b_mut(farm).unwrap().powered=true;
    // Only enough market cash for ten units at 85% of wholesale price.
    w.cities[0].market=34.;
    let total=w.total_money();
    w.pay_shift(p,farm);
    assert!((w.cities[0].stock[FOOD]-10.).abs()<0.001);
    assert!(w.cities[0].market.abs()<0.001);
    assert!((w.total_money()-total).abs()<1e-7);
    w.pay_shift(p,farm);
    assert!((w.cities[0].stock[FOOD]-10.).abs()<0.001);
}
