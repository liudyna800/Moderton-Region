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
fn trucks_carry_the_rubble_away_within_days() {
    let mut w = town();
    let i = flat(&w);
    let h = w.bh(i);
    let (x, z) = w.center_of(i);
    w.explode(x + 9.0, w.buildings[i].y + 5.0, z, 14.0, 620.0);
    for _ in 0..100 { w.step(); }
    let heap = w.services.waste[&h].left;
    let (mut trips, mut last, mut saved, mut inside, mut t) = (0, 0, false, 0, 0u32);
    while w.services.waste.get(&h).is_some_and(|q| q.left > 0) && t < 200_000 {
        w.step();
        t += 1;
        if w.services.dumped > last {
            assert!(w.services.dumped - last <= CAPACITY + 2);
            trips += 1;
            last = w.services.dumped;
        }
        for q in w.services.fleet.iter().filter(|t| t.duty == Duty::Haul && t.phase == Phase::Work) {
            inside += q.crew.iter().filter(|c| w.p(c.who).is_some_and(|c| c.state == State::Transit)).count();
        }
        if !saved && inside > 50 {
            w = World::load(&w.save()).unwrap();
            saved = true;
        }
    }
    let days = t as f32 / 14_400.0;
    println!("heap {heap}, trips {trips}, cleared after {days} days, {inside} ticks indoors");
    assert!(saved && inside > 500 && (0.3..5.5).contains(&days));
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
fn a_damaged_house_is_boarded_in_days_and_rebuilt_in_months() {
    for (off, power, least, most, poor) in [(26.0, 260.0, 1.0, 12.0, false), (12.0, 260.0, 1.0, 36.0, false), (9.0, 620.0, 10.0, 36.0, false), (9.0, 620.0, 14.0, 36.0, true)] {
        let mut w = town();
        let i = flat(&w);
        let h = w.bh(i);
        let (x, z) = w.center_of(i);
        w.explode(x + off, w.buildings[i].y + 5.0, z, 14.0, power);
        for _ in 0..400 { w.step(); }
        if poor {
            w.people.iter_mut().for_each(|p| p.money = 0.0);
            w.cities[0].cash = 0.0;
        }
        println!("{:?} {:?} cost {:.0}", w.owner(i), w.decision(i), w.repair_cost(i));
        println!("power {power}: integrity {:.2} plan {:?} {} {} strain {:.2} cash {:.0} left {:.1}", w.buildings[i].integrity(), w.services.plans.get(&h).map(|p| p.days), w.services.plans.get(&h).map_or(0, |p| p.total), w.services.plans.get(&h).map_or(0.0, |p| p.first), w.strain(0), w.cities[0].cash, w.repair_days(i));
        let (mut seen, mut crane, mut visits, mut here, mut standing) = (vec![], 0, 0, false, 0);
        let sum = |w: &World| -> (u32, u32) { let d = w.buildings[i].damage.as_ref(); (d.map_or(0, |d| d.hp.iter().map(|&v| v as u32).sum()), w.scars.get(&(i as u32)).map_or(0, |s| s.iter().filter(|&&v| v > 0).count() as u32)) };
        let (mut before, mut jump, mut alone) = (sum(&w), 0, 0);
        for t in 0..400 * 14_400 {
            w.step();
            let s = w.repair_state(i);
            if seen.last().is_none_or(|&(l, _)| l != s) {
                seen.push((s, (t / 144) as f32 / 100.0));
            }
            let work = |d: Duty| w.services.fleet.iter().any(|t| t.duty == d && t.target == h && t.phase == Phase::Work);
            crane += work(Duty::Crane) as u32;
            let now = work(Duty::Repair);
            visits += (now && !here) as u32;
            standing += now as u32;
            here = now;
            let after = sum(&w);
            if t > 1000 && (after.0 > before.0 || after.1 < before.1) {
                alone += !now as u32;
                jump = jump.max(after.1.abs_diff(before.1));
            }
            before = after;
            if t == 500_000 { w = World::load(&w.save()).unwrap(); }
            if t > 500 && s == 0 { break; }
        }
        let days = seen.last().unwrap().1;
        println!("{seen:?} plan days {days} visits {visits} standing {:.2} crane {crane} cash {:.0}", standing as f32 / 14_400.0 / days, w.cities[0].cash);
        assert_eq!(seen.last().unwrap().0, 0);
        assert!(alone == 0 && jump <= 2, "repaired without builders: {alone}, {jump} bays at once");
        assert!((least..most).contains(&days) && visits > 3);
        assert!(w.buildings[i].damage.is_none() && !w.services.works.contains_key(&h));
    }
}

#[test]
fn service_vehicles_steer_smoothly_and_do_not_overlap() {
    let mut w = town();
    // The housing catalog now includes several apartment designs. Pick
    // four distinct apartment blocks before the first incident changes them.
    let sites: Vec<_> = w.buildings.iter().enumerate()
        .filter(|(_, b)| b.alive && w.def(b).role == moderton_engine::catalog::Role::Home && b.floors >= 4)
        .map(|(i, _)| i).take(4).collect();
    assert_eq!(sites.len(), 4);
    for i in sites {
        let (x, z) = w.center_of(i);
        w.explode(x + 9.0, w.buildings[i].y + 5.0, z, 14.0, 620.0);
        w.ignite(i, 100.0);
    }
    let (mut close, mut all, mut sharp, mut leap, mut stuck, mut done) = (0, 0, 0, 0.0f32, 0u32, 0);
    let mut civilians = 0;
    let mut old: std::collections::BTreeMap<u32, (f32, f32, f32, Phase, u32)> = Default::default();
    for _ in 0..60_000 {
        w.step();
        let f: Vec<_> = w.services.fleet.iter().filter(|t| t.phase != Phase::Unload).collect();
        let at = |x: f32, z: f32, yaw: f32, half: f32| [-1.0, -0.33, 0.33, 1.0].map(|k| (x + yaw.sin() * k * (half - 1.1), z + yaw.cos() * k * (half - 1.1)));
        let touch = |a: [(f32, f32); 4], b: [(f32, f32); 4]| a.iter().any(|p| b.iter().any(|q| (p.0 - q.0).hypot(p.1 - q.1) < 1.9));
        let mut next = std::collections::BTreeMap::new();
        for (k, a) in f.iter().enumerate() {
            all += 1;
            let me = at(a.x, a.z, a.yaw, World::half(a.duty));
            close += f[..k].iter().any(|b| touch(me, at(b.x, b.z, b.yaw, World::half(b.duty)))) as u32;
            let private = w.movers.iter().filter(|&&c| { let c = &w.people[c as usize]; c.alive && c.state == State::Moving && c.ride == Ride::Car && (a.x - c.x).abs() < 9.0 && (a.z - c.z).abs() < 9.0 && touch(me, at(c.x, c.z, c.heading, 2.2)) }).count() as u32;
            civilians += private;
            close += private;
            if let Some(&(x, z, yaw, phase, since)) = old.get(&a.id) {
                let yaw: f32 = yaw;
                let turn = ((a.yaw - yaw + 9.42477796f32).rem_euclid(6.2831853) - 3.14159265).abs();
                sharp += (turn > 0.2) as u32;
                leap = leap.max((a.x - x).hypot(a.z - z));
                let since: u32 = if phase == a.phase { since + 1 } else { 0 };
                if matches!(a.phase, Phase::Out | Phase::Back) { stuck = stuck.max(since); }
                next.insert(a.id, (a.x, a.z, a.yaw, a.phase, since));
            } else { done += 1; next.insert(a.id, (a.x, a.z, a.yaw, a.phase, 0u32)); }
        }
        old = next;
    }
    println!("overlaps {close} of {all} ({civilians} civilian), sharp turns {sharp}, longest step {leap}, longest drive {stuck}, trips {done}");
    assert!(close * 100 < all && sharp == 0 && leap < 1.8 && stuck < 6000);
}
