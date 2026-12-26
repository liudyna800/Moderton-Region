use moderton_engine::{
    catalog::kind::*,
    services::{Duty, Phase},
    types::*,
    world::World,
};
fn town() -> World {
    let mut w = World::new(256, 7);
    w.populate(1, 1, 620);
    w.cfg.auto_war = false;
    w.cfg.auto_growth = false;
    for kind in [
        HOSPITAL, FIRE, POLICE, DUMP, CEMETERY, FUNERAL, FACTORY, WAREHOUSE, BUILDERS,
    ] {
        assert!(w.buildings.iter().any(|b| b.kind == kind), "missing {kind}");
    }
    w
}
#[test]
fn truck_makes_round_trips_before_repair() {
    let mut w = town();
    let i = w
        .buildings
        .iter()
        .position(|b| b.kind == APARTMENT)
        .unwrap();
    let h = w.bh(i);
    w.add_waste(i, 14);
    w.scars.insert(
        i as u32,
        vec![
            3;
            w.buildings[i].grid().nx * w.buildings[i].grid().nz * w.buildings[i].floors as usize
        ],
    );
    let mut loads = vec![];
    let mut saved = false;
    for _ in 0..15000 {
        let old = w.services.dumped;
        w.step();
        if w.services.dumped != old {
            loads.push(w.services.dumped - old);
        }
        if w.services.waste[&h].left > 0 {
            assert!(w.scars.contains_key(&(i as u32)));
            assert_eq!(w.buildings[i].fault, u32::MAX);
        }
        if !saved
            && w.services
                .fleet
                .iter()
                .any(|t| t.duty == Duty::Haul && t.phase == Phase::Back)
        {
            w = World::load(&w.save()).unwrap();
            saved = true;
        }
        if !w.scars.contains_key(&(i as u32)) {
            break;
        }
    }
    assert!(saved);
    assert_eq!(loads, vec![6, 6, 2]);
    assert_eq!(w.buildings[i].fault, 0);
    assert!(!w.scars.contains_key(&(i as u32)));
}
#[test]
fn first_response_and_delivery() {
    let mut w = town();
    let i = w
        .buildings
        .iter()
        .position(|b| b.kind == APARTMENT)
        .unwrap();
    let h = w.bh(i);
    w.put_inside(0, h, Act::Shelter, 3000);
    w.put_inside(1, h, Act::Shelter, 3000);
    w.people[0].health = 0.36;
    w.kill(1);
    w.ignite(i, 200.);
    let j = w.buildings.iter().position(|b| b.kind == FACTORY).unwrap();
    w.buildings[j].progress = 0.02;
    let mut on_scene = false;
    for _ in 0..5000 {
        w.step();
        if w.services.fire_crews(h) > 0 {
            on_scene = true;
        }
        if w.services.shipments == 0 {
            assert_eq!(w.buildings[j].progress, 0.02);
        }
    }
    assert!(on_scene);
    assert!(w.services.rescued > 0);
    assert!(w.services.treated > 0);
    assert!(w.services.buried > 0);
    assert!(w.services.shipments > 0 && w.buildings[j].progress > 0.02);
    assert_eq!(w.buildings[i].fire, 0.);
}

#[test]
fn boards_precede_glazing_and_wiring_needs_a_visit() {
    let mut w = town();
    let i = w
        .buildings
        .iter()
        .position(|b| b.kind == APARTMENT)
        .unwrap();
    let h = w.bh(i);
    let g = w.buildings[i].grid();
    let pos = g.center(0, 0, 0, w.buildings[i].y);
    w.explode(pos[0], pos[1], pos[2], 2., 0.1);
    w.buildings[i].damage.as_mut().unwrap().glass[0] = pane::BROKEN;
    w.buildings[i].fault = u32::MAX;
    let mut boarded = None;
    for _ in 0..8000 {
        w.step();
        let pane = w.buildings[i].damage.as_ref().map_or(0, |d| d.glass[0] & 3);
        if pane == pane::BOARDED && boarded.is_none() {
            boarded = Some(w.tick);
        }
        if let Some(t) = boarded {
            if w.tick < t + w.hour_ticks() * 3 {
                assert_eq!(pane, pane::BOARDED);
            }
            if pane == 0 {
                break;
            }
        }
    }
    assert!(boarded.is_some());
    assert_eq!(w.b(h).unwrap().fault, 0);
    assert!(w
        .b(h)
        .unwrap()
        .damage
        .as_ref()
        .is_none_or(|d| d.glass[0] == 0));
}

#[test]
fn unsafe_house_requires_crews_and_a_final_dump_trip() {
    let mut w = town();
    let i = w
        .buildings
        .iter()
        .position(|b| b.kind == APARTMENT && b.floors > 1)
        .unwrap();
    let h = w.bh(i);
    let pos = w.buildings[i].grid().center(0, 0, 0, w.buildings[i].y);
    w.explode(pos[0], pos[1], pos[2], 2., 0.1);
    assert!(!w.condemned(i));
    for v in &mut w.buildings[i].damage.as_mut().unwrap().hp {
        if *v > 0 {
            *v = 1
        }
    }
    assert!(w.condemned(i));
    let lot = w.buildings[i].z as usize * w.map.n + w.buildings[i].x as usize;
    w.ignite(i, 40.);
    let mut started = false;
    for _ in 0..15000 {
        w.step();
        if w.services.cuts.contains_key(&h) {
            started = true;
            assert_eq!(w.buildings[i].fire, 0.);
        }
        if w.services.demolished > 0 {
            assert!(started);
            if !w.services.waste.contains_key(&h) {
                assert!(w.map.buildable(lot));
                assert!(w.services.dumped > 0);
                return;
            }
            assert!(!w.map.buildable(lot));
        }
    }
    panic!("demolition or hauling stalled");
}
