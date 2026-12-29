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
    // This scenario needs an on-duty shift before the city switches to shelter routines.
    let base = find(&w, DRONE_BASE);
    let city = w.b(base).unwrap().city;
    let worker = w.people.iter().position(|p| p.alive && p.job == base)
        .or_else(|| w.people.iter().position(|p| p.alive && p.city == city && w.age(p) >= 18.0))
        .expect("operator");
    w.put_inside(worker, base, Act::Work, w.hour_ticks() * 4);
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
            if c.alive && c.state == State::Moving && c.ride == Ride::Car && w.is_road_trip(w.ph(i as usize)) {
                driving += 1;
                assert!(w.map.at(c.x, c.z).is_some_and(|k| w.map.road[k]), "cars only on roads");
                if c.lane != 0 {
                    *cells.entry(c.lane).or_insert(0) += 1;
                }
            }
        }
        let shared = cells.values().filter(|&&n| n > 1).count();
        assert!(shared * 10 <= cells.len().max(10), "one car per lane cell except in a jam");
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
    // A fire may break *additional* panes after the pressure wave.
    // Check the identity of every originally broken pane. A city-wide
    // total could mask one repair if a different pane broke in its place.
    let mut broken = Vec::new();
    for (i, b) in w.buildings.iter().enumerate().filter(|(_, b)| b.alive) {
        let Some(damage) = &b.damage else { continue; };
        for (module, &glass) in damage.glass.iter().enumerate() {
            for shift in [0, 2, 4, 6] {
                if (glass >> shift) & 3 == 2 { broken.push((w.bh(i), module, shift)); }
            }
        }
    }
    assert_eq!(broken.len(), count(&w, 2));
    run(&mut w, 14_400 * 12);
    assert_eq!(count(&w, 3), 0, "no automatic boarding");
    for (home, module, shift) in broken {
        let d = w.b(home).and_then(|b| b.damage.as_ref()).expect("damage persists");
        assert_eq!((d.glass[module] >> shift) & 3, 2, "pane {home}/{module}/{shift}");
    }
}

#[test]
fn a_near_miss_wrecks_rooms_and_a_direct_hit_tears_walls() {
    let mut w = world(1, 1, 700);
    // Legacy saves contain the world before services and vehicle records were appended.
    let mut old = b"MDRE\x05".to_vec();
    old.extend(postcard::to_allocvec(&w).unwrap());
    assert_eq!(old.pop(), Some(0), "no widths yet");
    old[4] = 4;
    assert_eq!(World::load(&old).unwrap().population, w.population);
    assert_eq!(old.pop(), Some(0), "no scars yet");
    old[4] = 3;
    assert_eq!(World::load(&old).expect("saves of 0.0.3 still load").population, w.population);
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
fn a_country_never_appears_without_a_capital() {
    let mut w = World::new(128, 7);
    assert_eq!(w.command(&[3.0, -1.0, -50.0, -50.0, 100.0]), -1.0);
    assert!(w.countries.is_empty());
    for _ in 0..60 {
        w.add_country();
    }
    let (x, z) = w.city_site(20).unwrap();
    assert!(w.command(&[3.0, -1.0, x as f64, z as f64, 100.0]) >= 0.0);
    assert_eq!((w.countries.len(), w.countries[0].capital), (60, 1));
}

#[test]
fn a_loaded_resident_lives_without_the_player() {
    let mut w = World::new(128, 7);
    w.populate(1, 1, 300);
    let i = (0..w.people.len()).find(|&i| w.possess(w.ph(i))).unwrap();
    let mut w = World::load(&w.save()).unwrap();
    assert_ne!(w.people[i].state, State::Possessed);
    for _ in 0..3000 {
        w.step();
    }
    assert!(w.people[i].place != 0 || w.people[i].goal != 0);
}

#[test]
fn trucks_keep_their_speed_and_rubble_stays_after_reload() {
    let mut w = World::new(256, 7);
    w.populate(1, 1, 900);
    w.cfg.auto_war = false;
    run(&mut w, 2400);
    let i = w.buildings.iter().position(|b| b.alive && b.floors >= 3).unwrap();
    let (x, z) = w.center_of(i);
    let cell = w.map.at(x, z).unwrap();
    w.remove_building(i, true);
    w.brush(x, z, 40.0, 3, 0.0);
    let (cx, cz) = w.map.xz(cell);
    assert_eq!(w.draw_road(cx, cz, cx, cz), 0);
    for _ in 0..6000 {
        w.step();
        if w.motion().iter().any(|m| m.0 > 0.3) {
            break;
        }
    }
    assert!(w.motion().iter().any(|m| m.0 > 0.3));
    let mut c = World::load(&w.save()).unwrap();
    assert_eq!(c.motion(), w.motion());
    w.step();
    c.step();
    let at = |w: &World| w.services.fleet.iter().map(|t| (t.x, t.z)).collect::<Vec<_>>();
    assert_eq!(at(&c), at(&w));
}

#[test]
fn a_removed_road_is_not_rebuilt_by_an_old_order() {
    let mut w = World::new(128, 7);
    w.populate(1, 1, 300);
    w.step();
    let c = (0..w.map.road.len()).find(|&c| w.map.road[c]).unwrap();
    w.road_repairs.insert(c as u32, w.tick + 10);
    let (x, z) = w.map.xz(c);
    w.command(&[6.0, x as f64, z as f64]);
    assert!(!w.map.road[c] && w.road_repairs.is_empty());
}

#[test]
fn an_unfinished_plant_gives_no_power_and_people_walk_around_houses() {
    let mut w = World::new(256, 7);
    w.populate(1, 1, 900);
    w.cfg.auto_war = false;
    run(&mut w, 200);
    let (p, before) = (w.buildings.iter().position(|b| b.alive && w.def(b).role == Role::ThermalPower).unwrap(), w.cities[0].stats.supply);
    let mut site = w.buildings[p].clone();
    site.progress = 0.02;
    w.buildings.push(site);
    w.update_power();
    assert!((w.cities[0].stats.supply - before).abs() < before * 0.2);
    w.buildings.pop();
    let homes: Vec<usize> = w.buildings.iter().filter(|b| b.alive).map(|b| b.access as usize).collect();
    let path = w.map.detour(homes[0], homes[homes.len() / 2], 1, 2).unwrap();
    assert!(path.iter().all(|&c| w.map.building[c as usize] == 0));
}

#[test]
fn walkers_never_cross_a_strange_house() {
    let mut w = World::new(256, 7);
    w.populate(1, 1, 1500);
    (w.cfg.auto_war, w.cfg.auto_growth) = (false, false);
    run(&mut w, 1500);
    let roads: Vec<usize> = w.buildings.iter().filter(|b| b.alive).step_by(3).map(|b| b.access as usize).collect();
    for c in roads {
        let (x, z) = w.map.xz(c);
        w.command(&[6.0, x as f64, z as f64]);
    }
    for _ in 0..40 {
        run(&mut w, 50);
        for p in w.people.iter().filter(|p| p.alive && p.state == State::Moving && p.ride == Ride::Foot) {
            let Some(goal) = w.b(p.goal) else { continue };
            let Some(house) = w.map.at(p.x, p.z).and_then(|c| w.map.building[c].checked_sub(1)) else { continue };
            let house = &w.buildings[house as usize];
            // A building tile includes the open 2.5 m apron around its actual facade. A detour may
            // use it, but must never cross the other building's physical walls.
            let inset=2.5; let x0=house.x as f32*12.0+inset; let z0=house.z as f32*12.0+inset;
            let x1=(house.x as f32+house.w as f32)*12.0-inset;let z1=(house.z as f32+house.d as f32)*12.0-inset;
            let apron=p.x<x0 || p.x>x1 || p.z<z0 || p.z>z1;
            assert!(apron || house.floors == 0 || p.leg == 0 || (house.x, house.z) == (goal.x, goal.z));
        }
    }
}

#[test]
fn residents_use_doors_and_survive_near_misses() {
    let mut w = World::new(256, 7);
    w.populate(1, 1, 1500);
    (w.cfg.auto_war, w.cfg.auto_growth) = (false, false);
    run(&mut w, 1500);
    let mut old: Vec<(f32, f32, u16, State)> = vec![];
    for _ in 0..1500 {
        w.step();
        for (p, o) in w.people.iter().zip(&old) {
            if p.alive && p.gen == o.2 && p.ride == Ride::Foot && p.state != State::Transit && o.3 != State::Transit {
                assert!((p.x - o.0).hypot(p.z - o.1) < 6.0, "{:?} -> {:?}", o.3, p.state);
            }
        }
        old = w.people.iter().map(|p| (p.x, p.z, p.gen, p.state)).collect();
    }
    let hit = w.movers.iter().map(|&i| i as usize).find(|&i| w.people[i].state == State::Moving && w.people[i].ride == Ride::Foot).unwrap();
    let (x, z) = (w.people[hit].x, w.people[hit].z);
    let (mut close, mut dead) = (0, 0);
    let near: Vec<usize> = w.movers.iter().map(|&i| i as usize).filter(|&i| (w.people[i].x - x).hypot(w.people[i].z - z) < 40.0).collect();
    w.explode(x + 12.0, 1.0, z, 14.0, 160.0);
    for i in near {
        close += 1;
        dead += (!w.people[i].alive || w.people[i].state == State::Corpse) as u32;
    }
    assert!(close > 0 && dead < close, "{dead} of {close}");
    for &i in &w.movers {
        let p = &w.people[i as usize];
        if p.act == Act::Shelter && p.state == State::Moving {
            assert!(w.b(p.goal).is_some_and(|b| (b.door.0 - x - 12.0).hypot(b.door.1 - z) >= 30.0));
        }
    }
}

#[test]
fn families_have_flats_and_offices_close_for_the_night() {
    let mut w = World::new(256, 7);
    w.populate(1, 1, 1500);
    (w.cfg.auto_war, w.cfg.auto_growth) = (false, false);
    let homes: Vec<usize> = (0..w.people.len()).filter(|&i| w.people[i].alive && w.people[i].home != 0).collect();
    for &i in &homes {
        w.flat(i);
    }
    for &i in &homes {
        let (flat, c) = (w.flat(i), w.people[i].clone());
        for k in [c.spouse, c.mother] {
            if let Some(k) = w.p(k).filter(|k| k.home == c.home && (w.age(&c) < 25.0 || c.spouse == w.ph(slot(c.spouse)))).map(|_| slot(k)) {
                if k != slot(c.mother) || w.age(&c) < 25.0 {
                    assert_eq!(w.flat(k), flat);
                }
            }
        }
    }
    let (mut visits, mut dark, mut shut, mut night) = (0, 0, 0, 0);
    for t in 0..w.cfg.day_ticks {
        w.step();
        if t % 600 == 0 {
            visits += w.people.iter().filter(|p| p.alive && p.act == Act::Visit).count();
            if (1.0..5.0).contains(&w.hour()) {
                let (offices, open): (Vec<_>, Vec<_>) = w.buildings.iter().filter(|b| b.alive && b.progress >= 1.0 && w.def(b).jobs > 0 && b.floors > 0).partition(|b| !w.runs_nights(b));
                dark += offices.len();
                shut += offices.iter().filter(|b| w.locked(b)).count();
                night += open.iter().filter(|b| b.on_duty > 0).count();
            }
        }
    }
    assert!(visits > 0 && night > 0, "visits {visits}, night shifts {night}");
    assert!(shut * 10 >= dark * 8, "{shut} of {dark} locked");
    assert_eq!(World::load(&w.save()).unwrap().flats, w.flats);
}

#[test]
fn people_stop_to_talk_and_go_on() {
    let mut w = World::new(256, 7);
    w.populate(1, 1, 1500);
    let mut met = 0;
    for _ in 0..8000 {
        w.step();
        met = met.max(w.talks.len());
        for (a, t) in &w.talks {
            assert_eq!(w.talks[&t.0].0, *a);
            assert!(t.2 + 2 >= w.tick || t.2 - t.1 <= 300);
        }
    }
    assert!(met >= 4, "{met}");
    assert!(w.describe(10, 0).starts_with('['));
}

#[test]
fn conversations_end_on_death_injury_distance_and_explicit_close() {
    let mut w = world(1, 1, 200);
    let a = w.ph(5); let b = w.ph(6);
    assert!(w.possess(a) && w.possess(b));
    let p = w.p(a).unwrap(); let (x,z) = (p.x,p.z);
    w.drive(b, x + 1.0, z, 0.0, false);
    assert!(w.greet(a,b,100));
    assert_eq!(w.talks.len(),2);
    assert!(w.greet(a,0,0)); assert!(w.talks.is_empty());
    assert!(w.greet(a,b,100));
    w.kill(slot(b));
    assert!(w.talks.is_empty()); assert_eq!(w.describe(10,0),"[]");
    assert!(!w.greet(a,b,100));
    // A damaged legacy save could contain lingering records after a death.
    w.talks.insert(a,(b,w.tick,w.tick+50)); w.talks.insert(b,(a,w.tick,w.tick+50));
    assert_eq!(w.describe(10,0),"[]");
    assert!(World::load(&w.save()).unwrap().talks.is_empty());
    let c = w.ph(7); assert!(w.possess(c)); w.drive(c,x+1.0,z,0.0,false);
    assert!(w.greet(a,c,100)); w.p_mut(c).unwrap().state = State::Hurt;
    w.update_people(); assert!(w.talks.is_empty());
    w.p_mut(c).unwrap().state = State::Possessed;
    assert!(w.greet(a,c,100)); w.drive(c,x+20.0,z,0.0,false);
    w.update_people(); assert!(w.talks.is_empty()); assert!(!w.greet(a,c,100));
}

#[test]
fn pedestrians_cannot_enter_parked_car_but_can_leave_existing_overlap() {
    let w = world(1, 1, 600);
    let car = w.traffic.vehicles.first().expect("starting car");
    let center=(car.x,car.z); let (s,c)=car.heading.sin_cos();
    let side=|d:f32| (car.x+c*d, car.z-s*d);
    assert!(World::car_clearance(side(1.5),center,car.heading)>0.0);
    assert!(World::car_clearance(center,center,car.heading)<0.0);
    assert!(!w.pedestrian_clear(side(1.5),side(1.0)));
    assert!(w.pedestrian_clear(side(0.8),side(1.0)));
    assert!(!w.pedestrian_clear(side(0.8),side(0.6)));
    assert!(w.pedestrian_clear(side(1.4),side(1.5)));
}

#[test]
fn evacuation_preserves_real_people_and_drains_through_the_front_door() {
    let mut w=world(1,1,600);
    w.cfg.auto_growth=false;
    let i=w.buildings.iter().position(|b|b.alive && b.floors>=3).expect("multistorey building");
    let h=w.bh(i);
    for k in 0..32 {w.put_inside(k,h,Act::Home,5000);}
    let occupants:Vec<_>=w.people.iter().enumerate().filter(|(_,p)|p.alive&&p.state==State::Inside&&p.place==h).map(|(k,_)|w.ph(k)).collect();
    assert_eq!(w.buildings[i].occupants as usize,occupants.len());
    w.buildings[i].fire=20.0; // Standing building: test the evacuation alone, not fire damage.
    assert_eq!(w.evacuate_building(i),occupants.len());
    assert_eq!(w.evacuate_building(i),0,"scheduling twice must not duplicate people");
    let first=occupants.iter().map(|h|w.indoor_journeys[h].end).min().unwrap();
    let last=occupants.iter().map(|h|w.indoor_journeys[h].end).max().unwrap();
    assert!(last>first); assert!(first>w.tick);
    let mut w=World::load(&w.save()).unwrap();
    assert_eq!(w.indoor_journeys.len(),occupants.len());
    while w.tick+1<first {w.tick+=1;w.update_people();}
    assert!(occupants.iter().all(|&h|w.p(h).is_some_and(|p|p.state==State::Inside&&p.place==w.bh(i))));
    let mut released=std::collections::BTreeSet::new();
    while w.tick<last {
        w.tick+=1;w.update_people();
        for &h in &occupants {if w.p(h).is_some_and(|p|p.state!=State::Inside || p.place!=w.bh(i)){released.insert(h);}}
    }
    assert_eq!(released.len(),occupants.len());
    assert!(occupants.iter().all(|&h|!w.indoor_journeys.contains_key(&h)||w.p(h).is_some_and(|p|p.place!=w.bh(i))));
    assert_eq!(w.buildings[i].occupants,0);
    for h in released {let k=slot(h) as u32;assert!(w.movers.iter().filter(|&&x|x==k).count()<=1);}
}

#[test]
fn indoor_snapshot_has_every_resident_even_above_old_380_limit() {
    let mut w=world(1,1,600);
    let i=w.buildings.iter().position(|b|b.alive && b.floors>=3).unwrap();let h=w.bh(i);
    for k in 0..420 {w.put_inside(k,h,Act::Home,5000);}
    let p=w.ph(0); let (x,z)=w.buildings[i].door;
    let mut out=vec![];let view=View{x,z,dx:0.0,dz:0.0,near:100.0,far:300.0,follow:p,limit:10000};
    w.snapshot(&view,&mut out);
    assert!(out[26]>=420);
    let at=out.len()-out[26] as usize*moderton_engine::export::OCCUPANT_WORDS;
    let rows=out[at..].chunks_exact(moderton_engine::export::OCCUPANT_WORDS);
    let ids:std::collections::BTreeSet<_>=rows.clone().map(|r|r[0]).collect();
    assert_eq!(ids.len(),out[26] as usize);
    // Nearby stationary occupants are now included too. Every streamed
    // building must contain its entire actual roster, including the focus.
    let mut counts=std::collections::BTreeMap::new();
    for row in rows {*counts.entry(row[3] as usize-1).or_insert(0usize)+=1;}
    assert_eq!(counts[&i],w.buildings[i].occupants as usize);
    for (j,n) in counts {assert_eq!(n,w.buildings[j].occupants as usize);}
}

#[test]
fn mid_entry_evacuation_reverses_the_same_progress() {
    use moderton_engine::people::IndoorJourney;
    let enter=IndoorJourney{phase:1,start:100,end:200,from:0.0,floor:4};
    assert_eq!(enter.progress(150),0.5);
    let exit=IndoorJourney{phase:3,start:150,end:180,from:enter.progress(150),floor:4};
    assert_eq!(exit.progress(150),0.5);assert_eq!(exit.progress(165),0.25);assert_eq!(exit.progress(180),0.0);
}

#[test]
fn cooldown_elapses_during_quiet_intervals_across_a_save() {
    let mut w = world(1, 1, 900);
    let i = slot(find(&w, AIR_DEFENSE));
    w.buildings[i].cooldown = 3;
    run(&mut w, 5);
    assert_eq!(w.buildings[i].cooldown, 2);
    let mut w = World::load(&w.save()).unwrap();
    run(&mut w, 10);
    assert_eq!(w.buildings[i].cooldown, 0);
}
