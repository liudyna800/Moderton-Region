use moderton_engine::{catalog::kind::*, services::{Duty, Phase, CAPACITY}, types::*, world::World};

fn town() -> World {
    let mut w = World::new(256, 7);
    w.populate(1, 1, 620);
    w.cfg.auto_war = false;
    w.cfg.auto_growth = false;
    // Working hours, everybody has had time to arrive.
    for _ in 0..2400 {
        w.step();
    }
    w
}
fn flat(w: &World) -> usize {
    w.buildings.iter().position(|b| b.alive && b.kind == APARTMENT).unwrap()
}

#[test]
fn a_town_has_every_service() {
    let w = town();
    for kind in [HOSPITAL, FIRE, POLICE, DUMP, CEMETERY, FUNERAL, WAREHOUSE, BUILDERS] {
        assert!(w.buildings.iter().any(|b| b.alive && b.kind == kind), "missing {kind}");
    }
}

#[test]
fn trucks_carry_the_rubble_away_before_the_builders_repair() {
    let mut w = town();
    let i = flat(&w);
    let h = w.bh(i);
    let (x, z) = w.center_of(i);
    let y = w.buildings[i].y;
    w.explode(x + 9.0, y + 5.0, z, 14.0, 620.0);
    for _ in 0..100 { w.step(); }
    assert!(w.b(h).is_some());
    let heap = w.services.waste[&h].left;
    assert!(heap > 0);
    let (mut trips, mut last, mut done, mut saved) = (0, 0, 0, false);
    for k in 0..60_000 {
        w.step();
        if w.services.dumped > last {
            assert!(w.services.dumped - last <= CAPACITY + 2);
            trips += 1;
            last = w.services.dumped;
        }
        if !saved && w.services.fleet.iter().any(|t| t.duty == Duty::Haul && t.phase == Phase::Work && t.load > 0) {
            // People really stand next to the truck.
            let t = w.services.fleet.iter().find(|t| t.duty == Duty::Haul && t.phase == Phase::Work).unwrap();
            assert!(t.crew.iter().filter_map(|c| w.p(c.who)).all(|c| (c.x - t.x).hypot(c.z - t.z) < 14.0));
            w = World::load(&w.save()).unwrap();
            saved = true;
        }
        if w.services.waste.get(&h).is_some_and(|q| q.left > 0) {
            assert!(!w.services.fleet.iter().any(|t| t.duty == Duty::Repair && t.target == h));
        }
        if w.b(h).is_none() || !w.scars.contains_key(&(i as u32)) && w.buildings[i].damage.is_none() {
            done = k;
            break;
        }
    }
    println!("heap {heap}, trips {trips}, whole again after {done} ticks, dumped {last}, demolished {}", w.services.demolished);
    assert!(saved && done > 0 && trips as u32 >= heap / (CAPACITY + 2));
}

#[test]
fn firefighters_and_ambulances_save_people() {
    let mut w = town();
    let i = flat(&w);
    let h = w.bh(i);
    for k in 0..3 { w.put_inside(k, h, Act::Shelter, 9000); }
    w.people[0].health = 0.36;
    w.people[1].health = 0.3;
    w.ignite(i, 200.0);
    let mut hose = false;
    let mut out = 0;
    for k in 0..12_000 {
        w.step();
        hose |= w.services.hoses(h) > 0;
        if out == 0 && w.b(h).is_none_or(|b| b.fire <= 0.0) { out = k; }
    }
    println!("out after {out}, rescued {}, treated {}, buried {}", w.services.rescued, w.services.treated, w.services.buried);
    assert!(hose && w.services.rescued > 0 && w.services.treated > 0);
}

#[test]
fn the_dead_end_up_in_the_cemetery() {
    let mut w = town();
    let k = w.movers.iter().copied().find(|&k| w.people[k as usize].state == State::Moving).unwrap() as usize;
    w.kill(k);
    let mut t = 0;
    while w.services.buried == 0 && t < 30_000 { w.step(); t += 1; }
    println!("buried after {t}");
    assert!(w.services.buried > 0);
}

#[test]
fn a_site_waits_for_pallets_from_the_warehouse() {
    let mut w = town();
    let j = w.buildings.iter().position(|b| b.alive && b.kind == FACTORY || b.alive && b.kind == SCHOOL).unwrap();
    w.buildings[j].progress = 0.02;
    let mut t = 0;
    while w.buildings[j].progress < 1.0 && t < 60_000 {
        w.step();
        t += 1;
        assert!(w.buildings[j].progress <= w.supplied(j).max(0.03).min(1.0) || w.buildings[j].progress >= 1.0);
    }
    println!("built after {t}, shipments {}", w.services.shipments);
    assert!(w.services.shipments > 0 && w.buildings[j].progress >= 1.0);
}

#[test]
fn a_ruin_is_cleared_and_can_be_built_on() {
    let mut w = town();
    let i = flat(&w);
    let h = w.bh(i);
    let c = w.buildings[i].z as usize * w.map.n + w.buildings[i].x as usize;
    w.remove_building(i, true);
    assert!(!w.map.buildable(c));
    let heap = w.services.waste[&h].left;
    let mut t = 0;
    while w.services.waste.contains_key(&h) && t < 90_000 { w.step(); t += 1; }
    println!("heap {heap} cleared after {t}, dumped {}", w.services.dumped);
    assert!(w.map.buildable(c));
}
