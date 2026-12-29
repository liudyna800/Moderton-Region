use std::collections::BTreeSet;
use moderton_engine::{catalog::{self,kind::*,Role},map::terrain,world::World};

#[test]
fn catalog_appends_twelve_exact_floorplans_and_old_ids_are_not_reordered() {
    let mut w=World::new(128,42);
    assert_eq!(w.defs.len(),42);
    assert!(catalog::has_housing_catalog(&w.defs));
    assert_eq!(w.defs[HOUSE as usize].housing,5);
    assert_eq!(w.defs[APARTMENT as usize].style,1);
    assert_eq!(w.defs[TOWER as usize].style,2);
    w.map.kind.fill(terrain::GRASS);
    w.map.height.fill(4.0);
    w.draw_road(5,20,120,20);
    for (j,k) in (COTTAGE..=PANORAMA).enumerate() {
        let (nw,nd,nf,capacity)={
            let d=&w.defs[k as usize];
            assert_eq!(d.role,Role::Home);
            assert_eq!(d.jobs,0);
            assert!(d.housing>0);
            (d.w,d.d,d.floors,d.housing)
        };
        let x=8+j as i32*8;
        let h=w.place(k,x,21,0,1.0).expect("new home fits a road-front lot");
        let b=w.b(h).unwrap();
        assert_eq!((b.kind,b.w,b.d,b.floors),(k,nw,nd,nf));
        assert!(w.has_room(h));
        w.b_mut(h).unwrap().residents=capacity;
        assert!(!w.has_room(h));
    }
    let before=w.save();
    let loaded=World::load(&before).unwrap();
    assert_eq!(before,loaded.save());
    assert!(loaded.describe(0,0).contains("\"housingKinds\":[30,31,32,33,34,35,36,37,38,39,40,41]"));
}

#[test]
fn legacy_defaults_gain_housing_but_custom_catalogue_stays_at_its_own_ids(){
    let mut old=World::new(128,17);
    old.defs.truncate(30);
    let loaded=World::load(&old.save()).unwrap();
    assert_eq!(loaded.defs.len(),42);
    assert!(catalog::has_housing_catalog(&loaded.defs));
    old.defs.push(old.defs[HOUSE as usize].clone());
    old.defs[30].housing=7;
    let before=old.save();
    let custom=World::load(&before).unwrap();
    assert_eq!(custom.defs.len(),31);
    assert_eq!(custom.defs[30].housing,7);
    assert_eq!(before,custom.save());
    assert!(custom.describe(0,0).contains("\"housingKinds\":[]"));
}

#[test]
fn normal_six_city_generation_uses_residential_variety_without_losing_residents(){
    let mut w=World::new(384,7);
    w.cfg.auto_growth=false;
    w.cfg.auto_war=false;
    assert_eq!(w.populate(1,6,900),6);
    assert_eq!(w.population,5400);
    let kinds=w.buildings.iter().filter(|b|b.alive&&b.kind>=COTTAGE&&b.kind<=PANORAMA).map(|b|b.kind).collect::<BTreeSet<_>>();
    eprintln!("new residential kinds: {:?}; households {}",kinds,w.people.iter().filter(|p|p.home!=0).count());
    assert!(kinds.len()>=8, "a six-city world should have a genuinely varied housing stock, got {kinds:?}");
    assert_eq!(w.people.iter().filter(|p|p.alive&&p.home!=0).count(),5400);
}

#[test]
fn available_home_is_not_missed_by_random_sampling_of_cached_vacancies() {
    let mut w=World::new(128,57);
    w.map.kind.fill(terrain::GRASS);
    w.map.height.fill(4.0);
    let country=w.add_country().unwrap();
    w.found_city(country,64,64,0).unwrap();
    w.draw_road(5,20,120,20);
    let homes:Vec<_>=(0..12).map(|j|w.place(HOUSE,8+j*8,21,0,1.0).unwrap()).collect();
    for &h in &homes {
        let b=w.b(h).unwrap();
        let d=w.def(b);
        let cap=d.housing as u32*b.floors as u32/d.floors.max(1) as u32;
        w.b_mut(h).unwrap().residents=cap as u16;
    }
    w.cities[0].stats.open_homes=homes.clone();
    let p=w.spawn(1,35.,true,3).unwrap();
    // The cache may list recently occupied houses. Exactly one vacancy
    // exists at any moment; a home search must not leave the resident homeless.
    for &vacancy in &homes {
        w.b_mut(vacancy).unwrap().residents-=1;
        w.find_home(p);
        assert_eq!(w.people[p].home,vacancy,"real vacancy must be selected");
        assert!(!w.has_room(vacancy));
        w.leave_home(p);
        w.b_mut(vacancy).unwrap().residents+=1;
    }
}
