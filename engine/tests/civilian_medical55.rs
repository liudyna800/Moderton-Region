//! Manual civilian medical incidents only; no damage, weapons or combat setup.
use moderton_engine::{catalog::kind::{APARTMENT,HOSPITAL},map::terrain, services::{Duty,Phase},types::{Act,State,Handle,slot},world::World};

fn clinic_fixture() -> (World, Handle, Handle, Vec<usize>) {
    let mut w = World::new(128, 42);
    w.map.kind.fill(terrain::GRASS);
    w.map.height.fill(4.0);
    let c = w.add_country().unwrap();
    assert_eq!(w.found_city(c, 84, 84, 0), Some(1));
    w.draw_road(10, 20, 60, 20);
    w.roads.rebuild(&w.map);
    let hospital = w.place(HOSPITAL, 39, 21, 1, 1.0).unwrap();
    let home = w.place(APARTMENT, 31, 21, 1, 1.0).unwrap();
    // Dedicated staff so failure is not attributable to an unstaffed hospital.
    for k in 1..=8 {
        let i = w.spawn(1, 25., true, k).unwrap();
        w.people[i].job = hospital;
        w.put_inside(i, hospital, Act::Work, 100_000);
    }
    let mut patients = vec![];
    for k in 9..=11 {
        let i = w.spawn(1, 27., true, k).unwrap();
        w.people[i].home = home;
        w.put_inside(i, home, Act::Home, 100_000);
        w.people[i].health = 0.36;
        patients.push(i);
    }
    w.roads.rebuild(&w.map);
    (w, hospital, home, patients)
}

#[test]
fn multiple_civilian_patients_leave_door_without_stacking_and_receive_medical_help() {
    let (mut w, hospital, home, patients) = clinic_fixture();
    assert_eq!(w.evacuate_building(slot(home)), patients.len());
    if let Ok(path) = std::env::var("CIVILIAN_MEDICAL_FIXTURE") { std::fs::write(path, w.save()).unwrap(); }
    let handles: Vec<_> = patients.iter().map(|&i| w.ph(i)).collect();
    let mut seen_outside = [false;3];
    let mut seen_assigned = [false;3];
    let mut seen_treated = [false;3];
    let mut seen_work = false;
    let mut reloaded = false;
    let mut closest = f32::INFINITY;
    let mut overlaps = 0;
    for _ in 0..9_000 {
        w.tick += 1;
        w.update_people();
        w.update_services();
        for (k,&i) in patients.iter().enumerate() {
            let p = &w.people[i];
            seen_outside[k] |= p.state == State::Hurt;
            seen_assigned[k] |= w.services.fleet.iter().any(|t| t.duty == Duty::Medic && t.target == handles[k]);
            seen_treated[k] |= p.health >= 0.55 || p.state == State::Inside && p.place == hospital && p.act == Act::Heal;
            for &j in &patients[..k] {
                let q = &w.people[j];
                if p.alive && q.alive && p.state == State::Hurt && q.state == State::Hurt {
                    let d = (p.x-q.x).hypot(p.z-q.z);
                    closest = closest.min(d);
                    if d < 0.45 {
                        overlaps += 1;
                        eprintln!("OVERLAP tick={} i={} j={} at ({:.3},{:.3})/({:.3},{:.3}) poses {:?}/{:?} fleet {:?}",w.tick,i,j,p.x,p.z,q.x,q.z,w.services.poses.get(&(i as u32)),w.services.poses.get(&(j as u32)),w.services.fleet.iter().filter(|t|t.target==w.ph(i)||t.target==w.ph(j)).map(|t|(t.id,t.duty,t.phase,t.target,t.x,t.z)).collect::<Vec<_>>());
                    }
                }
            }
        }
        seen_work |= w.services.fleet.iter().any(|t| t.duty == Duty::Medic && t.phase == Phase::Work);
        if !reloaded && seen_outside.iter().all(|&v|v) {
            w = World::load(&w.save()).unwrap();
            reloaded = true;
        }
        if seen_treated.iter().all(|&v|v) {break;}
    }
    eprintln!("outside={seen_outside:?} assigned={seen_assigned:?} treated={seen_treated:?} count={} closest={closest:.3} overlap samples={overlaps}; work={seen_work} reloaded={reloaded}", w.services.treated);
    for &i in &patients {
        let p=&w.people[i];
        eprintln!("patient {i}: {:?} health={} at ({},{}), place={}",p.state,p.health,p.x,p.z,p.place);
    }
    assert!(seen_outside.iter().all(|&v|v), "every original patient actually exits");
    assert_eq!(overlaps, 0, "recumbent residents cannot occupy identical spots");
    assert!(seen_assigned.iter().all(|&v|v), "every original patient needs an ambulance assignment");
    assert!(seen_work && reloaded);
    assert!(seen_treated.iter().all(|&v|v), "ambulances must reach and treat all original patients");
    assert!(w.services.treated >= patients.len() as u32);
}

#[test]
fn medical_assignment_survives_old_injury_wake_and_reload() {
    let (mut w, hospital, home, patients) = clinic_fixture();
    // Keep two uninjured residents safely indoors; dispatch must treat the
    // actual ill resident, not just increment a global metric.
    for &j in &patients[1..] { w.people[j].health = 1.0; }
    let i=patients[0];
    let h=w.ph(i);
    let door=w.door_approach(w.b(home).unwrap());
    w.leave(i);
    w.people[i].state=State::Moving;
    (w.people[i].x,w.people[i].z)=door;
    w.movers.push(i as u32);
    w.people[i].health=0.28;
    w.collapse_person(i);
    assert_eq!(w.people[i].state,State::Hurt);
    // A saved older injury has very little time left on its old ground timer.
    // The nearest ambulance is several city blocks away, even if free now.
    w.tick += (29 + 30 - w.tick % 30) % 30;
    w.people[i].wake=w.tick+15;
    w.tick+=1;
    w.update_people();
    w.update_services();
    assert!(w.services.fleet.iter().any(|t|t.duty==Duty::Medic&&t.target==h),"call has been accepted");
    if let Ok(path) = std::env::var("CIVILIAN_MEDICAL_LATE_FIXTURE") { std::fs::write(path, w.save()).unwrap(); eprintln!("late fixture handle={h}; door={door:?} tick={}", w.tick); }
    w=World::load(&w.save()).unwrap();
    let mut received_care=false;
    for _ in 0..6000 {
        w.tick+=1;
        w.update_people();
        w.update_services();
        let p=&w.people[i];
        if p.health >= 0.55 || p.state == State::Inside && p.place == hospital && p.act == Act::Heal {
            received_care=true;
            break;
        }
    }
    eprintln!("late patient {:?} health={} treated={}",w.people[i].state,w.people[i].health,w.services.treated);
    assert!(received_care && w.services.treated>=1,"accepted medical call must survive patient's old wake timestamp and reloading");
}

#[test]
fn two_deceased_residents_on_same_street_receive_physical_collection() {
    let (mut w, _hospital, home, patients) = clinic_fixture();
    let p=w.door_approach(w.b(home).unwrap());
    // Manually stage two independent ordinary deaths outdoors on the same
    // road cell, but not at the same location.
    let a=(p.0-2.0,p.1);
    let b=(p.0+2.0,p.1);
    assert_eq!(w.nearest_road(a.0,a.1),w.nearest_road(b.0,b.1));
    for (&i,q) in patients.iter().zip([a,b]) {
        w.leave(i);
        w.people[i].state=State::Moving;
        (w.people[i].x,w.people[i].z)=q;
        w.movers.push(i as u32);
        w.kill(i);
        assert_eq!(w.people[i].state,State::Corpse);
    }
    w.people[patients[2]].health=1.0;
    let mut physically_collected=[false;2];
    for _ in 0..5000 {
        w.tick+=1;
        w.update_people();
        w.update_services();
        for (k,(&i,q)) in patients.iter().zip([a,b]).enumerate() {
            // A body must leave the actual point with real service action,
            // instead of being marked as collected while remaining visible.
            let c=&w.people[i];
            physically_collected[k] |= (q.0-c.x).hypot(q.1-c.z)>1.0 || !c.alive;
        }
        if physically_collected.iter().all(|&v|v) {break;}
    }
    eprintln!("physical body collection: {physically_collected:?}");
    assert!(physically_collected.iter().all(|&v|v));
}

#[test]
fn old_save_with_overlapping_deceased_civilians_is_repaired() {
    let (mut w, _hospital, home, patients) = clinic_fixture();
    let p=w.door_approach(w.b(home).unwrap());
    for &i in &patients[..2] {
        w.leave(i);
        w.people[i].state=State::Moving;
        (w.people[i].x,w.people[i].z)=p;
        w.movers.push(i as u32);
        w.kill(i);
        assert_eq!(w.people[i].state,State::Corpse);
    }
    // Reproduce the previously saved invalid actor positions independently
    // of whatever separation is now performed at new medical incidents.
    for &i in &patients[..2] { (w.people[i].x,w.people[i].z)=p; }
    w.people[patients[2]].health=1.0;
    w=World::load(&w.save()).unwrap();
    for _ in 0..31 {
        w.tick+=1;
        w.update_people();
        w.update_services();
    }
    let (a,b)=(&w.people[patients[0]],&w.people[patients[1]]);
    assert!(a.alive && b.alive && a.state==State::Corpse && b.state==State::Corpse);
    let dist=(a.x-b.x).hypot(a.z-b.z);
    eprintln!("legacy corpses separation={dist:.3}");
    assert!(dist>=0.45,"must repair old duplicate actors without deleting either body");
}
