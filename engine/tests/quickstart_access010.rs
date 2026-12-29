//! Neutral prebuilt city regression: ordinary streets must serve real city lots.
use moderton_engine::{catalog::Role, map::terrain, world::World};
use std::collections::{BTreeMap,BTreeSet};

fn ordinary(role:Role)->bool {
    matches!(role,Role::Home|Role::Shop|Role::Meal|Role::Producer|Role::ThermalPower|Role::NuclearPower|Role::Hospital|Role::School|Role::Fire|Role::Police|Role::CityHall|Role::Government|Role::Park|Role::Depot)
}

fn check_access(w:&World, seed:u32, requested:u32) {
    let mut roads = vec![BTreeSet::new();w.cities.len()];
    let mut by_kind=BTreeMap::new();
    let mut errors=vec![];
    for b in w.buildings.iter().filter(|b|b.alive && b.city>0 && ordinary(w.def(b).role)) {
        *by_kind.entry(b.kind).or_insert(0u32)+=1;
        let access=b.access as usize;
        let net=w.roads.net.get(access).copied().unwrap_or(0);
        if !w.map.road.get(access).copied().unwrap_or(false) || net==0 {
            errors.push((b.city,b.kind,b.x,b.z,b.access));
        }
        roads[b.city as usize-1].insert(net);
    }
    let mut housing=0;
    let mut jobs=0;
    for (k,city) in w.cities.iter().enumerate(){
        assert_eq!(roads[k].len(),1,"seed {seed}: city {k} split across road networks {:?}",roads[k]);
        assert!(city.stats.housing>=city.stats.people,"seed {seed}: insufficient housing in city {k}");
        assert_eq!(city.stats.homeless,0,"seed {seed}: homes inaccessible or insufficient in city {k}");
        housing+=city.stats.housing;
        jobs+=city.stats.jobs;
    }
    let jobless:u32=w.cities.iter().map(|c|c.stats.jobless).sum();
    let adults:u32=w.cities.iter().map(|c|c.stats.adults).sum();
    eprintln!("seed={seed} requested={requested} cities={} population={} housing={housing} jobs={jobs} unemployment={jobless}/{adults} ordinary buildings={} kinds={} roads={} access errors={errors:?}",w.cities.len(),w.population,by_kind.values().sum::<u32>(),by_kind.len(),w.map.road.iter().filter(|&&r|r).count());
    assert!(errors.is_empty());
    assert_eq!(w.population,requested,"seed {seed}: street layout must not reduce requested population");
    assert!(jobs>=adults*3/4,"seed {seed}: not enough workplaces");
    for p in w.people.iter().filter(|p|p.alive) {
        let home=w.b(p.home).expect("actual home");
        if let Some(job)=w.b(p.job).filter(|b|ordinary(w.def(b).role)) {
            assert_eq!(w.roads.net[home.access as usize],w.roads.net[job.access as usize],"ordinary commute must be connected");
        }
    }
    assert!(w.roadworks.is_empty(),"prebuilt city should not schedule phantom road construction");
}

#[test]
fn prebuilt_city_layout_preserves_civilian_access_and_capacity() {
    for seed in [7,42,93] {
        let mut w=World::new(256,seed);
        w.cfg.auto_war=false;
        let cities=w.populate(3,2,900);
        assert_eq!(cities,6,"seed {seed}: full world generation");
        w.refresh_stats();
        check_access(&w,seed,5400);
        let save=w.save();
        let loaded=World::load(&save).unwrap();
        check_access(&loaded,seed,5400);
        assert_eq!(loaded.save(),save,"seed {seed}: generated world roundtrips");
    }
}

#[test]
fn empty_frontier_still_starts_with_real_small_street() {
    let mut w=World::new(128,42);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    w.frontier=true;w.cfg.auto_war=false;
    let c=w.add_country().unwrap();
    assert_eq!(w.found_city(c,32,32,24),Some(1));
    assert_eq!(w.population,24);
    assert_eq!(w.map.road.iter().filter(|&&r|r).count(),9);
    assert!(w.roadworks.is_empty());
    assert_eq!(w.buildings.len(),2);
    assert!(w.buildings.iter().all(|b|b.progress<1.0 && w.map.road[b.access as usize]));
    let saved=w.save();
    assert_eq!(World::load(&saved).unwrap().save(),saved);
}

#[test]
fn adding_prebuilt_cities_never_erases_existing_streets() {
    let mut w=World::new(256,19);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    w.cfg.auto_war=false;
    let existing=w.add_country().unwrap();
    assert_eq!(w.found_city(existing,64,64,120),Some(1));
    // A manually created road crosses unused land before more cities exist.
    w.draw_road(25,40,200,40);
    w.roads.rebuild(&w.map);
    let old_roads=w.map.road.clone();
    let old_access:Vec<_>=w.buildings.iter().filter(|b|b.alive&&ordinary(w.def(b).role)).map(|b|b.access as usize).collect();
    assert_eq!(w.populate(1,1,900),1);
    assert!(old_roads.iter().zip(&w.map.road).all(|(&old,&new)|!old||new));
    assert!(old_access.iter().all(|&i|w.map.road[i]&&w.roads.net[i]!=0));
}
