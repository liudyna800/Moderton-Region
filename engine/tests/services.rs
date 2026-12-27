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

#[test]
fn a_damaged_house_is_repaired_stage_by_stage() {
    let mut w = town();
    let i = flat(&w);
    let h = w.bh(i);
    let (x, z) = w.center_of(i);
    w.explode(x + 9.0, w.buildings[i].y + 5.0, z, 14.0, 620.0);
    let (mut seen, mut crane, mut brick) = (vec![], false, false);
    for t in 0..90_000 {
        w.step();
        let s = w.repair_state(i);
        if seen.last().is_none_or(|&(l, _)| l != s) {
            seen.push((s, t));
        }
        crane |= w.services.fleet.iter().any(|t| t.duty == Duty::Crane && t.target == h && t.phase == Phase::Work);
        brick |= w.services.works.get(&h).is_some_and(|v| v.iter().any(|&b| (2..=5).contains(&b)));
        if t % 5000 == 700 {
            w = World::load(&w.save()).unwrap();
        }
        if t > 500 && s == 0 {
            break;
        }
    }
    println!("{seen:?} crane {crane}");
    let first = |s: u8| seen.iter().position(|v| v.0 == s).unwrap_or_else(|| panic!("no stage {s}"));
    for (a, b) in [(1, 2), (2, 4), (4, 5), (5, 6), (6, 7), (7, 9), (9, 10)] {
        assert!(first(a) < first(b), "{a} before {b}");
    }
    assert!(crane && brick && w.buildings[i].damage.is_none() && !w.services.works.contains_key(&h));
}

#[test]
fn service_vehicles_do_not_overlap() {
    let mut w = town();
    for n in 0..4 {
        let i = w.buildings.iter().enumerate().filter(|(_, b)| b.alive && b.kind == APARTMENT).nth(n).unwrap().0;
        let (x, z) = w.center_of(i);
        w.explode(x + 9.0, w.buildings[i].y + 5.0, z, 14.0, 620.0);
    }
    let (mut close, mut all) = (0, 0);
    for _ in 0..12_000 {
        w.step();
        let f: Vec<_> = w.services.fleet.iter().filter(|t| t.duty != Duty::Loader && t.duty != Duty::Demolish && t.phase != Phase::Unload).collect();
        for (k, a) in f.iter().enumerate() {
            all += 1;
            close += f[..k].iter().any(|b| (a.x - b.x).hypot(a.z - b.z) < 2.0) as u32;
            let car = |c: &&u32| { let c = &w.people[**c as usize]; c.alive && c.state == State::Moving && c.ride == Ride::Car && (a.x - c.x).hypot(a.z - c.z) < 2.0 };
            close += w.movers.iter().filter(car).count() as u32;
        }
    }
    println!("overlaps {close} of {all}");
    assert!(close * 50 < all);
}
