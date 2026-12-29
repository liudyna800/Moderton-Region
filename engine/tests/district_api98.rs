//! On-demand civilian district report contract, including dead/invalid city IDs.
use moderton_engine::{map::terrain, world::World};

#[test]
fn district_report_has_safe_invalid_and_dead_city_boundaries() {
    let mut world = World::new(128,42);
    world.map.kind.fill(terrain::GRASS);
    world.map.height.fill(4.0);
    assert_eq!(world.describe(11,0),"null");
    let country = world.add_country().unwrap();
    assert_eq!(world.found_city(country,84,84,0),Some(1));
    let report = world.describe(11,0);
    assert!(report.starts_with('{') && report.ends_with('}'));
    assert!(report.contains("\"city\":0"));
    assert!(report.contains("\"blocks\":["));
    assert!(report.contains("\"districts\":["));
    assert!(report.contains("\"plots\":["));
    assert_eq!(world.describe(11,1),"null");
    assert_eq!(world.describe(11,u32::MAX),"null");
    let saved=world.save();
    assert_eq!(world.describe(11,0),report);
    assert_eq!(world.save(),saved);
    let loaded=World::load(&saved).unwrap();
    assert_eq!(loaded.describe(11,0),report);
    world.cities[0].alive=false;
    assert_eq!(world.describe(11,0),"null");
}
