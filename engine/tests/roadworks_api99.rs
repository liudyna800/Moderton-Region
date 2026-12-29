//! Read-only ordinary municipal road works describe contract.
use moderton_engine::{map::terrain, world::World};

#[test]
fn roadworks_report_is_null_for_invalid_city_and_read_only_for_a_live_city() {
    let mut world = World::new(128,42);
    world.map.kind.fill(terrain::GRASS);
    world.map.height.fill(4.0);
    assert_eq!(world.describe(12,0),"null");
    let country = world.add_country().unwrap();
    assert_eq!(world.found_city(country,84,84,0),Some(1));
    let report = world.describe(12,0);
    assert!(report.starts_with('{') && report.ends_with('}'));
    assert!(report.contains("\"city\":0"));
    assert!(report.contains("\"pending\":"));
    assert!(report.contains("\"completed\":"));
    assert!(report.contains("\"plots\":["));
    assert_eq!(world.describe(12,1),"null");
    assert_eq!(world.describe(12,u32::MAX),"null");
    let saved=world.save();
    assert_eq!(world.describe(12,0),report);
    assert_eq!(world.save(),saved);
    let loaded=World::load(&saved).unwrap();
    assert_eq!(loaded.describe(12,0),report);
    world.cities[0].alive=false;
    assert_eq!(world.describe(12,0),"null");
}
