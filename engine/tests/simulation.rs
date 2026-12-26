use moderton_engine::catalog::{kind::*, Role};
use moderton_engine::export::View;
use moderton_engine::types::*;
use moderton_engine::world::World;

fn world(countries: u32, cities: u32, people: u32) -> World {
    let mut w = World::new(192, 7);
    w.cfg.auto_war = false;
    assert!(w.populate(countries, cities, people) >= countries, "every country gets a city");
    w
}
fn run(w: &mut World, ticks: u32) -> Vec<Event2> {
    let mut seen = vec![];
    for _ in 0..ticks {
        w.step();
        seen.extend(w.events.drain(..).map(|e| (e[0] as u8, [e[1], e[2], e[3], e[4], e[5], e[6]])));
    }
    seen
}
type Event2 = (u8, [f32; 6]);
fn count(seen: &[Event2], e: Event) -> usize {
    seen.iter().filter(|s| s.0 == e as u8).count()
}
fn find(w: &World, kind: u8) -> Handle {
    let i = w.buildings.iter().position(|b| b.alive && b.kind == kind).expect("building exists");
    w.bh(i)
}

/// Every counter that is updated incrementally must match a full recount.
fn audit(w: &World) {
    let mut residents = vec![0u32; w.buildings.len()];
    let mut workers = residents.clone();
    let mut occupants = residents.clone();
    let mut alive = 0;
    for (i, c) in w.people.iter().enumerate().filter(|(_, c)| c.alive && c.state != State::Corpse) {
        alive += 1;
        if w.b(c.home).is_some() {
            residents[slot(c.home)] += 1;
        }
        if w.b(c.job).is_some() {
            workers[slot(c.job)] += 1;
        }
        if c.state == State::Inside {
            assert!(w.b(c.place).is_some(), "nobody is inside a missing building");
            assert!(c.wake > w.tick, "{i} never wakes up");
            occupants[slot(c.place)] += 1;
        } else {
            assert_eq!(w.movers.iter().filter(|&&m| m == i as u32).count(), 1, "outdoors exactly once: {i} {:?}", c.state);
        }
        assert!(c.x.is_finite() && c.z.is_finite() && c.money > -0.01);
    }
    assert_eq!(alive, w.population);
    for (i, b) in w.buildings.iter().enumerate().filter(|(_, b)| b.alive) {
        assert_eq!(residents[i], b.residents as u32, "residents of {i}");
        assert_eq!(workers[i], b.workers as u32, "workers of {i}");
        assert_eq!(occupants[i], b.occupants as u32, "occupants of {i}");
    }
    let (have, minted) = (w.total_money(), w.minted);
    assert!((have - minted).abs() < 0.01, "money appeared from nowhere: {have} vs {minted}");
}

#[test]
fn people_live_through_a_year_without_famine() {
    let mut w = world(2, 1, 500);
    let start = w.population;
    run(&mut w, 14_400 * 12);
    audit(&w);
    assert!(w.population as f32 > start as f32 * 0.93, "{} of {start}", w.population);
    let hungry = w.people.iter().filter(|c| c.alive && c.hunger > 1.5).count();
    assert!(hungry * 50 < w.population as usize, "hungry: {hungry}");
    assert!(w.births > 0 && w.deaths > 0);
    assert!(w.countries.iter().all(|c| w.p(c.president).is_some_and(|p| p.rank == Rank::President)));
    assert!(w.cities.iter().all(|c| w.p(c.mayor).is_some()));
}

#[test]
fn same_seed_gives_the_same_world_and_saves_resume_exactly() {
    let mut a = world(2, 1, 300);
    let mut b = world(2, 1, 300);
    a.set_war(0, 1, true);
    b.set_war(0, 1, true);
    run(&mut a, 6000);
    run(&mut b, 6000);
    assert_eq!(a.checksum(), b.checksum());
    let mut c = World::load(&a.save()).expect("own save loads");
    run(&mut a, 5000);
    run(&mut c, 5000);
    assert_eq!(a.checksum(), c.checksum());
    assert!(World::load(b"garbage").is_err());
    let save = a.save();
    assert!(World::load(&save[..save.len() / 2]).is_err());
}

#[test]
fn war_moves_armies_and_takes_cities() {
    let mut w = world(2, 1, 1500);
    w.set_war(0, 1, true);
    let seen = run(&mut w, 14_400 * 5);
    audit(&w);
    assert!(count(&seen, Event::Shot) > 0, "soldiers met");
    assert!(count(&seen, Event::Alarm) > 0);
    assert!(count(&seen, Event::Launch) > 0, "drones were launched");
    assert!(count(&seen, Event::Explosion) > 0);
    println!(
        "shots {} launches {} intercepts {} explosions {} captured {} deaths {}",
        count(&seen, Event::Shot),
        count(&seen, Event::Launch),
        count(&seen, Event::Intercept),
        count(&seen, Event::Explosion),
        count(&seen, Event::CityCaptured),
        w.deaths
    );
    if w.countries.iter().filter(|c| c.alive).count() == 2 {
        w.set_war(0, 1, false);
        run(&mut w, 200);
        assert!(w.people.iter().all(|c| !c.alive || c.state != State::Army), "armies go home after peace");
        audit(&w);
    }
}

#[test]
fn glass_breaks_further_than_walls_and_upper_floors_need_support() {
    let mut w = world(1, 1, 700);
    let h = find(&w, APARTMENT);
    let (x, z) = w.center_of(slot(h));
    let y = w.b(h).unwrap().y;
    w.explode(x + 22.0, y + 5.0, z, 8.0, 300.0);
    w.step();
    w.step();
    let d = w.b(h).unwrap().damage.as_ref().expect("windows broke").clone();
    assert!(d.glass.iter().any(|&g| g != 0));
    assert_eq!(d.hp.iter().map(|&h| h as u32).sum::<u32>(), d.whole, "walls are intact");
    // Remove the whole ground floor: everything above has to come down.
    let layer = w.b(h).unwrap().w as usize * 2 * w.b(h).unwrap().d as usize * 2;
    w.b_mut(h).unwrap().damage.as_mut().unwrap().hp[..layer].fill(0);
    w.unstable.insert(slot(h) as u32);
    let seen = run(&mut w, 200);
    assert!(w.b(h).is_none(), "the block collapsed");
    assert!(count(&seen, Event::Collapse) > 2, "storey by storey");
    audit(&w);
}

#[test]
fn a_corner_hit_leaves_the_rest_standing() {
    let mut w = world(1, 1, 700);
    let h = find(&w, APARTMENT);
    let b = w.b(h).unwrap();
    let g = b.grid();
    let (x, y, z) = (g.x0, b.y + 10.0, g.z0);
    w.explode(x, y, z, 7.0, 330.0);
    run(&mut w, 100);
    let b = w.b(h).expect("still standing");
    assert!((0.5..0.999).contains(&b.integrity()), "{}", b.integrity());
}

#[test]
fn losing_the_plant_blacks_the_city_out() {
    let mut w = world(1, 1, 500);
    run(&mut w, 20);
    let homes = |w: &World| w.buildings.iter().filter(|b| b.alive && b.powered && w.def(b).role == Role::Home).count();
    assert!(homes(&w) > 0);
    let plant = find(&w, CHP);
    w.remove_building(slot(plant), true);
    let seen = run(&mut w, 30);
    assert_eq!(homes(&w), 0);
    assert_eq!(count(&seen, Event::Blackout), 1);
    audit(&w);
}

#[test]
fn shortage_is_shared_by_rolling_blackouts() {
    let mut w = world(1, 1, 900);
    w.cfg.auto_growth = false;
    w.defs[CHP as usize].supply = 900.0;
    let dark = |w: &World| -> Vec<bool> { w.buildings.iter().map(|b| b.powered).collect() };
    run(&mut w, 20);
    let a = dark(&w);
    assert!(a.contains(&true) && a.contains(&false));
    let hospital = find(&w, HOSPITAL);
    assert!(w.b(hospital).unwrap().powered, "hospitals are cut last");
    run(&mut w, 1400);
    assert_ne!(a, dark(&w), "districts take turns");
}

#[test]
fn reactor_survives_normal_work_and_melts_without_coolant() {
    let mut w = world(1, 1, 300);
    let k = w.cities[0].clone();
    let spot = (0..192i32 * 192)
        .map(|i| (i % 192, i / 192))
        .find(|&(x, z)| {
            (x - k.cx).abs() > 30 && w.fits(x, z, 4, 4).is_none() && (0..16).all(|j| w.map.idx(x + j % 4, z + j / 4).is_some_and(|c| w.map.buildable(c)))
                && w.map.idx(x, z + 4).is_some_and(|c| w.map.buildable(c))
                && (0..16).all(|j| (w.map.cell_height(w.map.idx(x + j % 4, z + j / 4).unwrap()) - w.map.cell_height(w.map.idx(x, z).unwrap())).abs() < 2.0)
        })
        .expect("room for a plant");
    w.draw_road(spot.0, spot.1 + 4, spot.0 + 3, spot.1 + 4);
    w.roads.rebuild(&w.map);
    let h = w.place(NPP, spot.0, spot.1, 1, 1.0).expect("plant placed");
    run(&mut w, 14_400);
    let r = w.b(h).unwrap().reactor.clone().unwrap();
    assert!(!r.melted && r.temp < 700.0, "steady state, {}", r.temp);
    let (x, z) = w.center_of(slot(h));
    let y = w.b(h).unwrap().y;
    w.explode(x, y + 3.0, z + 10.0, 22.0, 900.0);
    w.cfg.auto_growth = false;
    w.cities[0].stock[moderton_engine::catalog::MATERIALS] = 0.0;
    let seen = run(&mut w, 14_400);
    assert_eq!(count(&seen, Event::Meltdown), 1);
    assert!(w.map.radiation.iter().any(|&r| r > 100));
}

#[test]
fn air_defence_shoots_drones_down() {
    let mut w = world(1, 1, 900);
    let aa = find(&w, AIR_DEFENSE);
    let (x, z) = w.center_of(slot(aa));
    for k in 0..12 {
        w.launch(Shot::Drone, u16::MAX, [x - 700.0, 60.0, z + k as f32 * 40.0 - 240.0], [x, 2.0, z]);
    }
    let seen = run(&mut w, 900);
    let hits = seen.iter().filter(|s| s.0 == Event::Intercept as u8 && s.1[3] > 0.0).count();
    assert!(hits >= 4, "intercepted {hits}");
    assert!(w.projectiles.is_empty(), "every drone was hit or arrived");
    assert_eq!(hits + count(&seen, Event::Explosion), 12);
}

#[test]
fn routes_stay_on_streets_and_cars_keep_their_distance() {
    let mut w = world(1, 1, 1500);
    run(&mut w, 1500);
    let mut driving = 0;
    for _ in 0..200 {
        w.step();
        let mut cells = std::collections::BTreeMap::new();
        for &i in &w.movers {
            let c = &w.people[i as usize];
            if c.alive && c.state == State::Moving && c.ride == Ride::Car {
                driving += 1;
                assert!(w.map.at(c.x, c.z).is_some_and(|k| w.map.road[k]), "cars only on roads");
                if c.lane != 0 {
                    *cells.entry(c.lane).or_insert(0) += 1;
                }
            }
        }
        assert!(cells.values().filter(|&&n| n > 1).count() <= 1, "one car per lane cell");
    }
    assert!(driving > 0);
}

#[test]
fn player_can_live_as_a_citizen() {
    let mut w = world(1, 1, 200);
    let h = w.ph(5);
    assert!(w.possess(h));
    run(&mut w, 50);
    let (x, z) = (w.p(h).unwrap().x + 1.0, w.p(h).unwrap().z);
    w.drive(h, x, z, 1.0, false);
    w.drive(h, f32::NAN, z, 1.0, false);
    assert_eq!(w.p(h).unwrap().x, x);
    let mut out = vec![];
    w.snapshot(&View { x, z, dx: 0.0, dz: 0.0, near: 50.0, far: 500.0, follow: h, limit: 5000 }, &mut out);
    assert_eq!(out[15], 1 + State::Possessed as u32);
    w.unpossess(h);
    run(&mut w, 3000);
    assert!(w.p(h).is_none_or(|c| c.state != State::Possessed));
    audit(&w);
}

#[test]
fn commands_reject_nonsense() {
    let mut w = world(1, 1, 200);
    for op in 0..40 {
        for v in [f64::NAN, -1.0, 1e12, 0.0, f64::INFINITY] {
            // World generation with huge counts is legal but slow, skip it here.
            if op != 1 && op != 3 {
                w.command(&[op as f64, v, v, v, v, v, v, v, v]);
            }
        }
    }
    run(&mut w, 100);
    audit(&w);
}

#[test]
fn blast_wave_arrives_late_and_broken_windows_persist_without_a_crew() {
    let mut w = world(1, 1, 1200);
    w.cfg.auto_growth = false;
    for i in 0..w.buildings.len() {
        if w.buildings[i].kind == BUILDERS { w.remove_building(i,false); }
    }
    run(&mut w, 1500);
    let count = |w: &World, state: u8| -> usize {
        w.buildings.iter().filter(|b| b.alive).filter_map(|b| b.damage.as_ref()).flat_map(|d| d.glass.iter()).map(|g| (0..4).filter(|s| g >> (s * 2) & 3 == state).count()).sum()
    };
    let b = w.buildings.iter().find(|b| b.alive && b.kind == APARTMENT && b.progress >= 1.0).unwrap();
    let (x, y, z) = (b.x as f32 * 12.0 + 12.0, b.y, b.z as f32 * 12.0 + 12.0);
    w.explode(x, y + 28.0, z, 20.0, 500.0);
    assert_eq!(count(&w, 2), 0, "the wave needs time");
    run(&mut w, 1);
    let first = count(&w, 1) + count(&w, 2);
    run(&mut w, 5);
    assert!(count(&w, 1) + count(&w, 2) > first && count(&w, 1) > 0 && count(&w, 2) > 0);
    assert!(w.waves.is_empty());
    let broken = count(&w, 2);
    run(&mut w, 14_400 * 12);
    assert_eq!(count(&w, 3), 0, "no automatic boarding");
    assert_eq!(count(&w, 2), broken, "broken panes stay broken");
}

#[test]
fn a_near_miss_wrecks_rooms_and_a_direct_hit_tears_walls() {
    let mut w = world(1, 1, 700);
    let mut old = w.save();
    assert_eq!(old.pop(), Some(0), "no widths yet");
    old[4] = 4;
    assert_eq!(World::load(&old).unwrap().checksum(), w.checksum());
    assert_eq!(old.pop(), Some(0), "no scars yet");
    old[4] = 3;
    assert_eq!(World::load(&old).expect("saves of 0.0.3 still load").checksum(), w.checksum());
    let h = find(&w, APARTMENT);
    let g = w.b(h).unwrap().grid();
    let y = w.b(h).unwrap().y;
    let scars = |w: &World, bits: u8| w.scars.get(&(slot(h) as u32)).map_or(0, |s| s.iter().filter(|&&v| v & bits != 0).count());
    w.explode(g.x0 - 11.0, y + 3.0, g.z0 + 3.0, 13.0, 480.0);
    run(&mut w, 5);
    assert_eq!(scars(&w, !3), 0, "walls stand");
    let near = scars(&w, 3);
    assert!(near > 3, "{near} rooms in disorder");
    w.explode(g.x0 - 1.0, y + 4.0, g.z0 + 3.0, 13.0, 480.0);
    assert!(w.b(h).unwrap().fire > 0.0);
    run(&mut w, 60);
    let b = w.b(h).expect("the block stands");
    assert!(b.integrity() > 0.6, "{}", b.integrity());
    assert!((2..40).contains(&scars(&w, 0b11_1100)), "{} walls torn", scars(&w, 0b11_1100));
    assert_eq!(scars(&w, 128), 0);
    let widths = w.openings[&(slot(h) as u32)].clone();
    assert!(widths.iter().any(|&v| v > 0));
    assert_eq!(World::load(&w.save()).unwrap().openings, w.openings);
    // Remove the construction bases. No passive restoration after clearance.
    w.cfg.auto_growth = false;
    for i in 0..w.buildings.len() {
        if w.buildings[i].kind == BUILDERS { w.remove_building(i,false); }
    }
    let damage = scars(&w, 60);
    run(&mut w, 14_400 * 14);
    assert_eq!(scars(&w, 60), damage, "residential damage persists");
}

#[test]
fn residential_modules_survive_repeated_hits_and_fire() {
    let mut w = world(1, 1, 700);
    let h = find(&w, APARTMENT);
    let (x, z) = w.center_of(slot(h));
    let y = w.b(h).unwrap().y + 4.0;
    w.explode(x, y, z, 18.0, 1.0);
    let mask = |w: &World| {
        w.b(h).expect("home remains").damage.as_ref().unwrap().hp.iter().map(|&hp| hp > 0).collect::<Vec<_>>()
    };
    let before = mask(&w);
    assert!(before.iter().any(|&occupied| occupied));
    for _ in 0..3 {
        w.explode(x, y, z, 18.0, 1000.0);
        assert_eq!(mask(&w), before);
    }
    assert!(w.b(h).unwrap().fire > 0.0);
    assert!(w.b(h).unwrap().integrity() < 1.0);
    for _ in 0..26 {
        run(&mut w, 20);
        assert_eq!(mask(&w), before);
    }
    assert_eq!(mask(&World::load(&w.save()).unwrap()), before);
}

#[test]
fn impact_affects_occupants_and_drops_debris_outside() {
    let mut w = world(1, 1, 1200);
    let i = w.buildings.iter().enumerate()
        .filter(|(_, b)| b.alive && b.kind == APARTMENT)
        .max_by_key(|(_, b)| b.occupants).unwrap().0;
    let h = w.bh(i);
    let inside: Vec<_> = w.people.iter().enumerate()
        .filter(|(_, c)| c.alive && c.state == State::Inside && c.place == h)
        .map(|(id, c)| (id, c.health)).collect();
    assert!(!inside.is_empty());
    let g = w.buildings[i].grid();
    w.explode(g.x0 - 1.0, w.buildings[i].y + 4.0, g.z0 + 3.0, 13.0, 480.0);
    let injured = inside.iter().filter(|&&(id, old)| w.people[id].health < old).count();
    assert!(injured * 2 >= inside.len());
    run(&mut w, 70);
    assert!(w.debris.iter().filter(|d| d.rest && d.pos[0] < g.x0).count() >= 8);
}

#[test]
fn loading_old_damage_preserves_the_plan_and_opens_only_outer_walls() {
    let mut w = world(1, 1, 700);
    let h = find(&w, APARTMENT);
    let g = w.b(h).unwrap().grid();
    let p = g.center(1, 1, 0, w.b(h).unwrap().y);
    w.explode(p[0], p[1], p[2], 4.0, 1.0);
    let k = g.index(1, 1, 0);
    let d = w.b_mut(h).unwrap().damage.as_mut().unwrap();
    let plan: Vec<_> = d.hp.iter().map(|&v| v > 0).collect();
    d.hp[k] = 0;
    w.unstable.insert(slot(h) as u32);
    let mut restored = World::load(&w.save()).unwrap();
    run(&mut restored, 30);
    let d = restored.b(h).unwrap().damage.as_ref().unwrap();
    assert_eq!(plan, d.hp.iter().map(|&v| v > 0).collect::<Vec<_>>());
    assert_eq!(d.hp[k], 1);
    assert_eq!(restored.scars[&(slot(h) as u32)][k] & 60, 4);
}
