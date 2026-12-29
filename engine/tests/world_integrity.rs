use moderton_engine::{catalog::kind, map::terrain, types::Act, world::World};

fn resident() -> (World, usize) {
    let mut w = World::new(128, 42);
    w.map.kind.fill(terrain::GRASS);
    w.map.height.fill(4.);
    let country = w.add_country().unwrap();
    w.found_city(country, 84, 84, 0).unwrap();
    w.draw_road(10, 20, 60, 20);
    w.roads.rebuild(&w.map);
    let home = w.place(kind::HOUSE, 21, 21, 1, 1.).unwrap();
    let i = w.spawn(1, 30., true, 1).unwrap();
    w.put_inside(i, home, Act::Home, 5000);
    (w, i)
}

#[test]
fn first_person_can_start_indoors_without_changing_map_selection() {
    let (mut w, i) = resident();
    let (x, z) = (w.people[i].x as f64, w.people[i].z as f64);
    assert_eq!(w.command(&[21., x, z, 10.]), 0.);
    assert_eq!(w.command(&[21., x, z, 10., 1.]), w.ph(i) as f64);
    let j = w.spawn(1, 25., true, 2).unwrap();
    w.people[j].x = x as f32 + 2.;
    w.people[j].z = z as f32;
    assert_eq!(w.command(&[21., x, z, 10., 1.]), w.ph(j) as f64);
    assert_eq!(w.command(&[21., x + 200., z, 10., 1.]), 0.);
}

#[test]
fn reject_inconsistent_but_decodable_saves_before_resuming() {
    let (w, i) = resident();
    let valid = w.save();
    let load = || World::load(&valid).unwrap();
    let mut w = load();
    w.map.height.pop();
    assert!(World::load(&w.save()).is_err());
    let mut w = load();
    w.people[i].path.push(u32::MAX);
    assert!(World::load(&w.save()).is_err());
    let mut w = load();
    w.wheel[0].push(u32::MAX);
    assert!(World::load(&w.save()).is_err());
    let mut w = load();
    w.cfg.day_ticks = 0;
    assert!(World::load(&w.save()).is_err());
    let mut w = load();
    w.lanes[0] = u32::MAX;
    assert!(World::load(&w.save()).is_err());
    let mut w = load();
    w.buildings[0].side = 9;
    assert!(World::load(&w.save()).is_err());
    load().step();
}
