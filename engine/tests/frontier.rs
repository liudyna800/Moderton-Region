use moderton_engine::{types::Act, world::World};

#[test]
fn frontier_grows_from_sites_and_survives_reload() {
    let mut w = World::new(256, 7);
    assert_eq!(w.command(&[22.]), 1.);
    assert!(w.pioneers(-1, 0, 24).is_none());
    assert!(w.countries.is_empty());
    let (x, z) = w.city_site(30).unwrap();
    let k = w.pioneers(x + 4, z + 4, 24).unwrap();
    assert_eq!(w.population, 24);
    assert!(w.buildings.iter().all(|b| b.progress < 1.));
    let mut saw_builder = false;
    for _ in 0..1200 {
        w.step();
        saw_builder |= w.people.iter().any(|p| p.act == Act::Build);
    }
    assert!(saw_builder);
    let mut w = World::load(&w.save()).unwrap();
    assert!(w.frontier);
    for _ in 0..22 {
        for _ in 0..14_400 {
            w.step();
        }
    }
    assert!(w.population > 2500 && w.cities[k].blocks.len() > 20);
    assert!(w.buildings.iter().any(|b| b.floors >= 10 && b.progress >= 1.0));
    let n = w.population;
    assert_eq!(w.pioneers(x + 4, z + 4, 12), Some(k));
    assert_eq!(w.population, n + 12);
}
