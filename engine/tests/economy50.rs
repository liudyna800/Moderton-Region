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

#[test]
fn civilian_shops_and_cafes_pay_for_available_electricity_only() {
    let (mut w,shop,cafe,_,p)=city();
    for place in [shop,cafe] {
        w.found_company(moderton_engine::types::slot(place),w.ph(p));
        let firm=w.b(place).unwrap().company as usize-1;
        w.companies[firm].cash=500.;w.companies[firm].income=0.;w.companies[firm].spent=0.;
        let fee=w.def(w.b(place).unwrap()).demand as f64*0.1;
        assert!(fee>0.);
        // Ordinary grid-disconnected storefront: healthy and finished but
        // no electricity is currently being provided by a power network.
        w.b_mut(place).unwrap().powered=false;
        let money=w.total_money();let city_cash=w.cities[0].cash;
        w.company_day(firm);
        assert_eq!(w.companies[firm].cash,500.,"no active power means no power fee");
        assert_eq!(w.cities[0].cash,city_cash);
        assert_eq!(w.companies[firm].losses,0);
        assert!((w.total_money()-money).abs()<1e-7);
        // Once connected, the existing rate and money transfer still apply.
        w.b_mut(place).unwrap().powered=true;
        w.company_day(firm);
        assert!((w.companies[firm].cash-(500.-fee)).abs()<1e-7);
        assert!((w.cities[0].cash-city_cash-fee).abs()<1e-7);
        assert_eq!(w.companies[firm].losses,1);
        assert!((w.total_money()-money).abs()<1e-7);
        // An older saved unfinished premise may retain a stale power flag.
        // It does not consume grid power regardless of that flag.
        w.b_mut(place).unwrap().progress=0.5;
        w.company_day(firm);
        assert!((w.companies[firm].cash-(500.-fee)).abs()<1e-7);
        assert_eq!(w.companies[firm].losses,0);
        assert!((w.total_money()-money).abs()<1e-7);
    }
    let loaded=World::load(&w.save()).unwrap();
    for place in [shop,cafe] {
        let firm=w.b(place).unwrap().company as usize-1;
        assert_eq!(loaded.companies[firm].cash,w.companies[firm].cash);
        assert_eq!(loaded.companies[firm].losses,w.companies[firm].losses);
    }
    assert!((loaded.total_money()-w.total_money()).abs()<1e-7);
}

#[test]
fn full_company_registry_does_not_withdraw_unallocated_startup_capital() {
    let (mut w,shop,cafe,_,p)=city();
    w.found_company(moderton_engine::types::slot(shop),w.ph(p));
    let mut placeholder=w.companies[0].clone();
    placeholder.cash=0.;
    placeholder.buildings.clear();
    // A city region at the company registry limit. Existing companies have
    // no assets to transfer: an unallocated launch must not issue a loan.
    w.companies.resize(60_000,placeholder);
    let country=w.cities[0].country as usize;
    for treasury in [5000.,0.] {
        w.countries[country].cash=treasury;
        let money=w.total_money();
        let minted=w.minted;
        for _ in 0..2 {
            w.found_company(moderton_engine::types::slot(cafe),w.ph(p));
            assert_eq!(w.b(cafe).unwrap().company,0);
            assert_eq!(w.total_money(),money);
            assert_eq!(w.minted,minted,"registry rejection must not create unfunded money");
            assert_eq!(w.countries[country].cash,treasury);
        }
    }
    let money=w.total_money();
    let minted=w.minted;
    // Reusing a legitimately released slot should still fund the new shop.
    w.companies[30_001].alive=false;
    w.found_company(moderton_engine::types::slot(cafe),w.ph(p));
    assert_eq!(w.b(cafe).unwrap().company,30_002);
    assert!(w.companies[30_001].alive);
    let issued=w.minted-minted;
    assert!(issued>0.);
    assert!((w.total_money()-money-issued).abs()<1e-7);
}

#[test]
fn civilian_producers_pay_for_available_electricity_only() {
    let (mut w,_,_,farm,p)=city();
    let factory=w.place(kind::FACTORY,40,21,1,1.).unwrap();
    let office=w.place(kind::OFFICE,48,21,1,1.).unwrap();
    for place in [farm,factory,office] {
        w.found_company(moderton_engine::types::slot(place),w.ph(p));
        let firm=w.b(place).unwrap().company as usize-1;
        w.companies[firm].cash=500.;
        let fee=w.def(w.b(place).unwrap()).demand as f64*0.1;
        assert!(fee>0.);
        w.b_mut(place).unwrap().powered=false;
        let money=w.total_money();
        let city_cash=w.cities[0].cash;
        w=World::load(&w.save()).unwrap();
        w.company_day(firm);
        assert_eq!(w.companies[firm].cash,500.,"disconnected producer must not pay for absent power");
        assert_eq!(w.cities[0].cash,city_cash);
        assert_eq!(w.companies[firm].losses,0);
        assert!((w.total_money()-money).abs()<1e-7);
        w.b_mut(place).unwrap().powered=true;
        w.company_day(firm);
        assert!((w.companies[firm].cash-(500.-fee)).abs()<1e-7);
        assert!((w.cities[0].cash-city_cash-fee).abs()<1e-7);
        assert_eq!(w.companies[firm].losses,1);
        w.b_mut(place).unwrap().progress=0.5;
        w.company_day(firm);
        assert!((w.companies[firm].cash-(500.-fee)).abs()<1e-7);
        assert_eq!(w.companies[firm].losses,0);
        assert!((w.total_money()-money).abs()<1e-7);
    }
}

#[test]
fn bankrupt_civilian_shop_releases_jobs_without_touching_other_employers() {
    let (mut w,shop,cafe,_,p)=city();
    for place in [shop,cafe] {
        w.found_company(moderton_engine::types::slot(place),w.ph(p));
    }
    let firm=w.b(shop).unwrap().company as usize-1;
    let other=w.spawn(1,32.,false,2).unwrap();
    w.people[p].job=shop;
    w.people[other].job=cafe;
    w.b_mut(shop).unwrap().workers=1;
    w.b_mut(cafe).unwrap().workers=1;
    w.companies[firm].cash=100.;
    w.companies[firm].losses=7;
    w.companies[firm].spent=1.;
    w.company_day(firm);
    assert!(!w.companies[firm].alive);
    assert_eq!(w.b(shop).unwrap().company,0);
    assert_eq!(w.people[p].job,0,"bankrupt shop employees must be available for a new employer");
    assert_eq!(w.b(shop).unwrap().workers,0);
    assert_eq!(w.people[other].job,cafe);
    assert_eq!(w.b(cafe).unwrap().workers,1);
    let restored=World::load(&w.save()).unwrap();
    assert_eq!(restored.people[p].job,0);
    assert_eq!(restored.b(shop).unwrap().workers,0);
    // A late completion of the former shift cannot dismiss or pay the
    // employee who has already accepted another ordinary job.
    w.people[p].job=cafe;
    w.b_mut(cafe).unwrap().workers+=1;
    let money=w.people[p].money;
    w.pay_shift(p,shop);
    assert_eq!(w.people[p].job,cafe);
    assert_eq!(w.b(cafe).unwrap().workers,2);
    assert_eq!(w.people[p].money,money);
}

#[test]
fn bankrupt_civilian_producers_release_workers_and_old_shifts() {
    let (mut w,shop,_,farm,p)=city();
    let factory=w.place(kind::FACTORY,40,21,1,1.).unwrap();
    let office=w.place(kind::OFFICE,48,21,1,1.).unwrap();
    w.found_company(moderton_engine::types::slot(shop),w.ph(p));
    for place in [farm,factory,office] {
        w.found_company(moderton_engine::types::slot(place),w.ph(p));
        let firm=w.b(place).unwrap().company as usize-1;
        w.people[p].job=place;
        w.b_mut(place).unwrap().workers=1;
        w.companies[firm].cash=100.;
        w.companies[firm].losses=7;
        w.companies[firm].spent=1.;
        w.company_day(firm);
        assert!(!w.companies[firm].alive);
        assert_eq!(w.b(place).unwrap().company,0);
        assert_eq!(w.people[p].job,0,"bankrupt civilian producer must release its employee");
        assert_eq!(w.b(place).unwrap().workers,0);
        let mut restored=World::load(&w.save()).unwrap();
        assert_eq!(restored.people[p].job,0);
        // Former employee has already found a replacement job when an
        // obsolete work activity completes. It cannot change the new job.
        restored.people[p].job=shop;
        restored.b_mut(shop).unwrap().workers=1;
        let money=restored.people[p].money;
        let stock=restored.cities[0].stock;
        restored.pay_shift(p,place);
        assert_eq!(restored.people[p].job,shop);
        assert_eq!(restored.b(shop).unwrap().workers,1);
        assert_eq!(restored.people[p].money,money);
        assert_eq!(restored.cities[0].stock,stock);
    }
}

#[test]
fn available_shop_job_is_not_missed_by_random_sampling() {
    let mut w=World::new(128,58);
    w.map.kind.fill(terrain::GRASS);
    w.map.height.fill(4.0);
    let country=w.add_country().unwrap();
    w.found_city(country,64,64,0).unwrap();
    w.draw_road(5,20,120,20);
    let p=w.spawn(1,35.,true,3).unwrap();
    let jobs:Vec<_>=(0..12).map(|j|w.place(kind::SHOP,8+j*8,21,0,1.0).unwrap()).collect();
    for &h in &jobs {
        w.b_mut(h).unwrap().city=1;
        w.found_company(moderton_engine::types::slot(h),w.ph(p));
        let cap=w.def(w.b(h).unwrap()).jobs;
        w.b_mut(h).unwrap().workers=cap;
    }
    w.cities[0].stats.open_jobs=jobs.clone();
    for &vacancy in &jobs {
        let cap=w.b(vacancy).unwrap().workers;
        w.b_mut(vacancy).unwrap().workers-=1;
        w.find_job(p);
        assert_eq!(w.people[p].job,vacancy,"a real civilian job must not be missed");
        assert_eq!(w.b(vacancy).unwrap().workers,cap);
        w.quit_job(p);
        w.b_mut(vacancy).unwrap().workers=cap;
    }
}

#[test]
fn public_health_and_school_vacancies_are_not_missed() {
    let mut w=World::new(128,58);
    w.map.kind.fill(terrain::GRASS);
    w.map.height.fill(4.0);
    let country=w.add_country().unwrap();
    w.found_city(country,64,64,0).unwrap();
    w.draw_road(5,20,120,20);
    let p=w.spawn(1,35.,true,3).unwrap();
    let jobs:Vec<_>=(0..12).map(|j|w.place(if j%2==0 {kind::HOSPITAL}else{kind::SCHOOL},8+j*8,21,0,1.0).unwrap()).collect();
    for &h in &jobs {
        w.b_mut(h).unwrap().city=1;
        let cap=w.def(w.b(h).unwrap()).jobs;
        assert!(cap>0 && w.def(w.b(h).unwrap()).public);
        w.b_mut(h).unwrap().workers=cap;
    }
    w.cities[0].stats.open_jobs=jobs.clone();
    for &vacancy in &jobs {
        let cap=w.b(vacancy).unwrap().workers;
        w.b_mut(vacancy).unwrap().workers-=1;
        w.find_job(p);
        assert_eq!(w.people[p].job,vacancy,"a real public health or school vacancy must not be missed");
        assert_eq!(w.b(vacancy).unwrap().workers,cap);
        w.quit_job(p);
        w.b_mut(vacancy).unwrap().workers=cap;
    }
}

#[test]
fn reassigned_public_worker_cannot_collect_an_old_shift_twice() {
    let (mut w,_,_,_,p)=city();
    let school=w.place(kind::SCHOOL,34,21,1,1.).unwrap();
    let hospital=w.place(kind::HOSPITAL,44,21,1,1.).unwrap();
    assert!(w.def(w.b(school).unwrap()).public);
    w.people[p].job=hospital;
    let wallet=w.people[p].money;
    let treasury=w.cities[0].cash;
    let money=w.total_money();
    let skill=w.people[p].skill;
    w.pay_shift(p,school);
    assert_eq!(w.people[p].money,wallet,"old public shift must not pay reassigned employee");
    assert_eq!(w.cities[0].cash,treasury);
    assert_eq!(w.people[p].skill,skill);
    assert_eq!(w.people[p].job,hospital);
    assert_eq!(w.total_money(),money);
    w.pay_shift(p,hospital);
    assert!(w.people[p].money>wallet);
    assert_eq!(w.people[p].job,hospital);
}

#[test]
fn bankrupt_construction_company_releases_workers_and_cannot_cancel_new_job() {
    use moderton_engine::types::{Act,State};
    let (mut w,shop,_,_,p)=city();
    let home=w.place(kind::HOUSE,40,21,1,1.).unwrap();
    let builder=w.place(kind::BUILDERS,47,21,1,1.).unwrap();
    w.found_company(moderton_engine::types::slot(builder),w.ph(p));
    w.found_company(moderton_engine::types::slot(shop),w.ph(p));
    let firm=w.b(builder).unwrap().company as usize-1;
    w.people[p].home=home;w.b_mut(home).unwrap().residents+=1;
    w.people[p].job=builder;w.b_mut(builder).unwrap().workers=1;
    w.people[p].has_car=false;
    w.people[p].hunger=0.1;
    w.people[p].energy=0.9;
    w.put_inside(p,home,Act::Home,10000);
    w.go(p,builder,Act::Work);
    let mut walked=false;
    for _ in 0..2500 {
        w.tick+=1;w.update_people();
        walked|=w.people[p].state==State::Moving;
        if w.people[p].state==State::Inside && w.people[p].place==builder && !w.indoor_journeys.contains_key(&w.ph(p)) {break;}
    }
    assert!(walked && w.people[p].state==State::Inside && w.people[p].place==builder);
    assert_eq!(w.people[p].act,Act::Work);
    w.companies[firm].cash=100.;
    w.companies[firm].losses=7;
    w.companies[firm].spent=1.;
    w.company_day(firm);
    assert!(!w.companies[firm].alive);
    assert_eq!(w.b(builder).unwrap().company,0);
    assert_eq!(w.people[p].job,0,"bankrupt construction company must release actual employee");
    assert_eq!(w.b(builder).unwrap().workers,0);
    let bytes=w.save();
    w=World::load(&bytes).unwrap();
    assert_eq!(w.save(),bytes);
    w.cities[0].stats.open_jobs=vec![shop];
    w.find_job(p);
    assert_eq!(w.people[p].job,shop);
    let money=w.people[p].money;
    let stock=w.cities[0].stock;
    w.pay_shift(p,builder);
    assert_eq!(w.people[p].job,shop,"old shift must not erase replacement work");
    assert_eq!(w.b(shop).unwrap().workers,1);
    assert_eq!(w.people[p].money,money);
    assert_eq!(w.cities[0].stock,stock);
}

#[test]
fn unpowered_builder_yard_does_not_go_bankrupt_or_displace_workers_over_phantom_grid_fees() {
    use moderton_engine::types::{Act, State, slot};
    let (mut w,_,_,_,worker)=city();
    let home=w.place(kind::HOUSE,40,21,1,1.).unwrap();
    let yard=w.place(kind::BUILDERS,48,21,1,1.).unwrap();
    let plant=w.place(kind::CHP,12,21,1,1.).unwrap();
    w.found_company(slot(yard),0);
    let firm=w.b(yard).unwrap().company as usize-1;
    w.people[worker].home=home;
    w.b_mut(home).unwrap().residents+=1;
    w.people[worker].has_car=false;
    w.people[worker].hunger=0.1;
    w.people[worker].energy=0.9;
    w.put_inside(worker,home,Act::Home,10000);
    w.cities[0].stats.open_jobs=vec![yard];w.find_job(worker);
    assert_eq!(w.people[worker].job,yard);
    w.go(worker,yard,Act::Work);
    let mut walked=false;
    for _ in 0..2500 {
        w.tick+=1;w.update_people();
        walked |= w.people[worker].state==State::Moving;
        if w.people[worker].state==State::Inside && w.people[worker].place==yard {break;}
    }
    assert!(walked && w.people[worker].state==State::Inside && w.people[worker].place==yard);
    assert_eq!(w.people[worker].act,Act::Work);
    let fee=w.def(w.b(yard).unwrap()).demand as f64*0.1;
    assert!(fee>0.);
    let feeder=w.map.idx(37,20).unwrap();
    w.roads.rebuild(&w.map);w.update_power();
    assert!(w.b(plant).unwrap().powered && w.b(yard).unwrap().powered);
    // Disconnect just this street branch; the source remains online.
    assert!(w.set_road(feeder,false));w.roads.rebuild(&w.map);w.update_power();
    assert!(w.b(plant).unwrap().powered && !w.b(yard).unwrap().powered);
    // A cash-poor yard has finished six loss days. Today's books have no
    // revenue, wages or purchases. A fictitious seventh loss would close it.
    w.companies[firm].cash=100.;w.companies[firm].losses=6;
    w.companies[firm].income=0.;w.companies[firm].spent=0.;
    let saved=w.save();w=World::load(&saved).unwrap();assert_eq!(w.save(),saved);
    let total=w.total_money();let budget=w.cities[0].cash;
    w.company_day(firm);
    assert!(w.companies[firm].alive,"power was not supplied: a phantom bill closed the builder yard");
    assert_eq!(w.companies[firm].cash,100.);assert_eq!(w.companies[firm].losses,0);
    assert_eq!(w.cities[0].cash,budget);assert_eq!(w.people[worker].job,yard);
    assert_eq!(w.b(yard).unwrap().workers,1);assert!((w.total_money()-total).abs()<1e-7);
    // Actual restoration of the connection must restore normal billing.
    assert!(w.set_road(feeder,true));w.roads.rebuild(&w.map);w.update_power();
    assert!(w.b(yard).unwrap().powered);let budget=w.cities[0].cash;let total=w.total_money();
    w.company_day(firm);
    assert!((w.companies[firm].cash-(100.-fee)).abs()<1e-7);
    assert!((w.cities[0].cash-budget-fee).abs()<1e-7);
    assert_eq!(w.companies[firm].losses,1);
    assert!((w.total_money()-total).abs()<1e-7);
    // An unfinished building in an older snapshot can carry a stale true
    // display flag, but the construction site can't yet consume grid power.
    w.b_mut(yard).unwrap().progress=0.5;
    let saved=w.save();w=World::load(&saved).unwrap();assert_eq!(w.save(),saved);
    let budget=w.cities[0].cash;let cash=w.companies[firm].cash;
    w.company_day(firm);
    assert_eq!(w.companies[firm].cash,cash);assert_eq!(w.cities[0].cash,budget);
    assert_eq!(w.companies[firm].losses,0);
}
