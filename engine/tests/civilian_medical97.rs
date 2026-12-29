//! Neutral medical incidents across two adjacent municipalities.
use moderton_engine::{catalog::kind::{HOSPITAL,FUNERAL},map::terrain,services::Duty,types::{Act,State,Ride,Handle},world::World};

fn visitor_fixture() -> (World, Handle, usize) {
    let mut w=World::new(128,42);
    w.map.kind.fill(terrain::GRASS); w.map.height.fill(4.0);
    let c=w.add_country().unwrap();
    assert_eq!(w.found_city(c,35,35,0),Some(1));
    assert_eq!(w.found_city(c,84,84,0),Some(2));
    // City 1 owns no hospital. The resident is visiting city 2, whose
    // fully staffed hospital is on the street beside the incident.
    let to_remove:Vec<_>=w.buildings.iter().enumerate().filter(|(_,b)|b.alive&&b.city==1&&matches!(b.kind,HOSPITAL|FUNERAL)).map(|(i,_)|i).collect();
    for i in to_remove {w.remove_building(i,false);}
    w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
    let hospital=w.place(HOSPITAL,39,21,2,1.).unwrap();
    w.roads.rebuild(&w.map);
    w.tick=9*w.hour_ticks();
    for k in 0..6 {
        let i=w.spawn(2,30.,true,100+k).unwrap();
        w.people[i].job=hospital;
        w.put_inside(i,hospital,Act::Work,100_000);
    }
    let i=w.spawn(1,30.,false,200).unwrap();
    let at=w.map.center(w.map.idx(30,20).unwrap());
    {let p=&mut w.people[i];p.state=State::Moving;p.ride=Ride::Foot;(p.x,p.z)=(at.0,at.1+6.5);p.health=0.32;p.has_car=false;}
    (w,hospital,i)
}

#[test]
fn visiting_citizen_without_local_hospital_enters_medical_queue_after_reload() {
    let (mut w,hospital,i)=visitor_fixture();
    let h=w.ph(i);
    w.collapse_person(i);
    assert_eq!(w.people[i].state,State::Hurt,"a visitor without a local hospital needs access to staffed neighbouring services");
    let save=w.save();let mut w=World::load(&save).unwrap();
    let mut assigned=false;
    for _ in 0..4000 {
        w.tick+=1;w.update_people();w.update_services();
        assigned|=w.services.fleet.iter().any(|t|t.duty==Duty::Medic&&t.target==h&&t.base==hospital);
        if w.people[i].health>=0.55||w.people[i].state==State::Inside&&w.people[i].place==hospital&&w.people[i].act==Act::Heal {break;}
    }
    assert!(assigned,"same-country neighbouring hospital accepts the patient after reload");
    assert!(w.services.treated>=1,"actual patient receives care, not just a dispatch counter");
}

#[test]
fn deceased_visitor_without_local_hospital_is_collected_after_reload() {
    let (mut w,hospital,i)=visitor_fixture();
    let h=w.ph(i);
    w.kill(i);
    assert_eq!(w.people[i].state,State::Corpse);
    let mut w=World::load(&w.save()).unwrap();
    let mut assigned=false;
    for _ in 0..5000 {
        w.tick+=1;w.update_people();w.update_services();
        assigned|=w.services.fleet.iter().any(|t|t.duty==Duty::Morgue&&t.target==h&&t.base==hospital);
        if !w.people[i].alive {break;}
    }
    assert!(assigned,"a connected neighbouring hospital accepts the body collection call");
    assert!(!w.people[i].alive,"the real deceased resident is physically collected before the old 6000-tick timeout");
}

#[test]
fn visitor_without_authorized_connected_hospital_keeps_old_no_service_behaviour() {
    let (mut w,_hospital,i)=visitor_fixture();
    let foreign=w.add_country().unwrap();
    w.cities[1].country=foreign;
    w.collapse_person(i);
    assert_eq!(w.people[i].state,State::Moving,"foreign hospital must not create unreachable patient call");
}

#[test]
fn visiting_patient_scheduled_to_leave_building_enters_queue() {
    let (mut w,hospital,i)=visitor_fixture();
    let h=w.ph(i);
    let house=w.place(moderton_engine::catalog::kind::HOUSE,30,21,2,1.).unwrap();
    w.roads.rebuild(&w.map);
    w.people[i].home=house;
    w.put_inside(i,house,Act::Home,100_000);
    assert_eq!(w.evacuate_building(moderton_engine::types::slot(house)),1);
    // Save on the last tick of the ordinary, already scheduled walk to
    // the door. The resident finishes that exit before a dispatch scan.
    w.tick=w.people[i].wake-1;
    if let Ok(path)=std::env::var("CIVILIAN_VISITOR_FIXTURE") {
        std::fs::write(path,w.save()).unwrap();
        eprintln!("visitor fixture handle={h}, hospital={hospital}, tick={}",w.tick);
    }
    let mut w=World::load(&w.save()).unwrap();
    w.tick+=1;w.update_people();w.update_services();
    assert_eq!(w.people[i].state,State::Hurt,"the scheduled ordinary exit must register the weak visitor for help");
    let mut reached=false;
    for _ in 0..4000 {
        w.tick+=1;w.update_people();w.update_services();
        reached|=w.services.fleet.iter().any(|t|t.duty==Duty::Medic&&t.target==h&&t.base==hospital);
        if w.services.treated>0 {break;}
    }
    assert!(reached&&w.services.treated>0);
}

fn river_clinics()->(World,Handle,Handle,usize) {
    let mut w=World::new(128,42);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    let country=w.add_country().unwrap();
    w.found_city(country,84,84,0).unwrap();
    // A quiet ordinary river separates two disconnected local streets.
    for x in 0..w.map.n as i32 {
        let cell=w.map.idx(x,19).unwrap();w.map.kind[cell]=terrain::DEEP;
    }
    w.draw_road(10,18,60,18);
    w.draw_road(10,23,60,23);
    w.roads.rebuild(&w.map);
    let wrong=w.place(HOSPITAL,36,16,1,1.).unwrap();
    let reachable=w.place(HOSPITAL,36,24,1,1.).unwrap();
    w.roads.rebuild(&w.map);
    w.tick=9*w.hour_ticks();
    for (base,seed) in [(wrong,100),(reachable,200)] {
        for j in 0..4 {
            let i=w.spawn(1,30.,true,seed+j).unwrap();
            w.people[i].job=base;
            w.put_inside(i,base,Act::Work,100_000);
        }
    }
    let i=w.spawn(1,28.,true,300).unwrap();
    let cell=w.map.idx(30,20).unwrap();let at=w.map.center(cell);
    w.people[i].state=State::Moving;w.people[i].ride=Ride::Foot;
    (w.people[i].x,w.people[i].z)=at;w.people[i].health=0.25;
    w.collapse_person(i);
    assert_eq!(w.people[i].state,State::Hurt);
    let start=w.map.at(w.people[i].x,w.people[i].z).unwrap();
    let close=w.nearest_road(w.people[i].x,w.people[i].z).unwrap();
    assert_eq!(w.roads.net[close],w.roads.net[w.b(wrong).unwrap().access as usize]);
    assert!(w.map.detour(start,close,1,2).is_none(),"nearest road is across the river");
    assert!(w.map.detour(start,w.map.idx(30,23).unwrap(),1,2).is_some());
    (w,wrong,reachable,i)
}

#[test]
fn ambulance_uses_walkable_bank_when_nearest_road_is_across_water() {
    let (w,_wrong,reachable,i)=river_clinics();
    let h=w.ph(i);
    let saved=w.save();let mut w=World::load(&saved).unwrap();
    let normalized=w.save();
    assert!(World::load(&normalized).unwrap().save()==normalized);
    let mut dispatched=false;let mut loaded=false;
    for _ in 0..9000 {
        w.tick+=1;w.update_people();w.update_services();
        for t in w.services.fleet.iter().filter(|t|t.duty==Duty::Medic&&t.target==h) {
            assert_eq!(t.base,reachable,"ambulance must reach the actual patient without crossing unbridged water");
            dispatched=true;loaded|=t.load>0;
        }
        if loaded&&w.people[i].state==State::Inside&&w.people[i].place==reachable&&w.people[i].act==Act::Heal {break;}
    }
    eprintln!("medical bank: dispatched={dispatched} loaded={loaded} patient={:?} health={} place={}",w.people[i].state,w.people[i].health,w.people[i].place);
    assert!(dispatched&&loaded,"real crew must physically pick up the patient");
    assert_eq!(w.people[i].place,reachable);
    assert_eq!(w.people[i].act,Act::Heal);
}


#[test]
fn unreachable_medical_bank_does_not_consume_crew_and_can_retry_after_reopening() {
    let (mut w,wrong,reachable,i)=river_clinics();
    let h=w.ph(i);
    // The local clinic is temporarily closed, so the only active hospital
    // is across the unbridged river. No crew should be sent on a futile trip.
    w.b_mut(reachable).unwrap().progress=0.8;
    for _ in 0..180 {
        w.tick+=1;w.update_people();w.update_services();
        assert!(!w.services.fleet.iter().any(|t|t.duty==Duty::Medic&&t.target==h));
    }
    let saved=w.save();let mut w=World::load(&saved).unwrap();
    assert_eq!(w.people[i].state,State::Hurt);
    w.b_mut(reachable).unwrap().progress=1.;
    // Explicitly start the available local hospital shift after it reopens.
    for j in 0..2 {
        let p=w.spawn(1,30.,true,900+j).unwrap();w.people[p].job=reachable;
        w.put_inside(p,reachable,Act::Work,100_000);
    }
    let mut assigned=false;
    for _ in 0..300 {
        w.tick+=1;w.update_people();w.update_services();
        for t in w.services.fleet.iter().filter(|t|t.duty==Duty::Medic&&t.target==h){
            assert_eq!(t.base,reachable);assert_ne!(t.base,wrong);assigned=true;
        }
        if assigned{break;}
    }
    assert!(assigned,"the same resident must remain eligible when the local clinic reopens");
}

fn parallel_clinics(staffed_near:usize,staffed_far:usize)->(World,Handle,Handle,usize) {
    let mut w=World::new(128,42);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    let country=w.add_country().unwrap();
    w.found_city(country,84,84,0).unwrap();
    // Two quiet disconnected streets within walking distance of a patient.
    w.draw_road(10,18,60,18);
    w.draw_road(10,22,60,22);
    w.roads.rebuild(&w.map);
    let near=w.place(HOSPITAL,36,16,1,1.).unwrap();
    let far=w.place(HOSPITAL,36,23,1,1.).unwrap();
    w.roads.rebuild(&w.map);
    assert_ne!(w.roads.net[w.b(near).unwrap().access as usize],w.roads.net[w.b(far).unwrap().access as usize]);
    w.tick=9*w.hour_ticks();
    for (base,seed,count) in [(near,100,staffed_near),(far,200,staffed_far)] {
        for j in 0..count {
            let i=w.spawn(1,30.,true,seed+j as u32).unwrap();
            w.people[i].job=base;
            w.put_inside(i,base,Act::Work,100_000);
        }
    }
    let i=w.spawn(1,28.,true,300).unwrap();
    let cell=w.map.idx(30,20).unwrap();
    let at=w.map.center(cell);
    w.people[i].state=State::Moving;w.people[i].ride=Ride::Foot;
    (w.people[i].x,w.people[i].z)=(at.0,at.1-5.);
    w.people[i].health=0.25;
    w.collapse_person(i);
    assert_eq!(w.people[i].state,State::Hurt);
    let start=w.map.at(w.people[i].x,w.people[i].z).unwrap();
    let close=w.nearest_road(w.people[i].x,w.people[i].z).unwrap();
    assert_eq!(w.roads.net[close],w.roads.net[w.b(near).unwrap().access as usize]);
    assert!(w.map.detour(start,close,1,2).is_some());
    assert!(w.map.detour(start,w.map.idx(30,22).unwrap(),1,2).is_some());
    (w,near,far,i)
}

#[test]
fn ambulance_uses_staffed_street_when_nearer_clinic_cannot_send_medics() {
    for staffed_near in [0,1] {
        let (w,near,far,i)=parallel_clinics(staffed_near,4);
        let h=w.ph(i);
        let mut w=World::load(&w.save()).unwrap();
        let mut assigned=false;let mut loaded=false;
        for _ in 0..9000 {
            w.tick+=1;w.update_people();w.update_services();
            for t in w.services.fleet.iter().filter(|t|t.duty==Duty::Medic&&t.target==h){
                assert_ne!(t.base,near);assert_eq!(t.base,far);
                assigned=true;loaded|=t.load>0;
            }
            if loaded && w.people[i].state==State::Inside && w.people[i].place==far && w.people[i].act==Act::Heal {break;}
        }
        eprintln!("staff={staffed_near}: assigned={assigned} loaded={loaded} state={:?} health={}",w.people[i].state,w.people[i].health);
        assert!(assigned&&loaded,"an available team on a different nearby street must not be ignored");
        assert_eq!(w.people[i].place,far);
        assert_eq!(w.people[i].act,Act::Heal);
    }
}

#[test]
fn simultaneous_patients_use_free_alternate_gate_without_double_booking() {
    let (mut w,near,far,first)=parallel_clinics(4,2);
    // Three requests, each in range of both streets. The first patient
    // gets the normal near clinic. Its gate is now occupied during this
    // same dispatch scan; the second should use the distant team. Neither
    // gate may accept a third van until it is physically available.
    w.people[first].health=0.21;
    let mut patients=vec![w.ph(first)];
    for (x,health) in [(27,0.25),(33,0.30)] {
        let i=w.spawn(1,30.,true,800+x as u32).unwrap();
        let q=w.map.center(w.map.idx(x,20).unwrap());
        w.people[i].state=State::Moving;
        w.people[i].ride=Ride::Foot;
        (w.people[i].x,w.people[i].z)=(q.0,q.1-5.);
        w.people[i].health=health;
        w.collapse_person(i);
        assert_eq!(w.people[i].state,State::Hurt);
        patients.push(w.ph(i));
    }
    let mut w=World::load(&w.save()).unwrap();
    w.tick+=30-w.tick%30;
    w.update_services();
    let claims:Vec<_>=w.services.fleet.iter().filter(|t|t.duty==Duty::Medic)
        .map(|t|(t.target,t.base)).collect();
    eprintln!("first medical scan: {claims:?}");
    assert_eq!(claims,vec![(patients[0],near),(patients[1],far)]);
    let mut loaded=[false;2];
    let mut delivered=[false;2];
    for _ in 0..9000 {
        w.tick+=1;w.update_people();w.update_services();
        let mut claims=std::collections::BTreeSet::new();
        let mut staff=std::collections::BTreeSet::new();
        for t in w.services.fleet.iter().filter(|t|t.duty==Duty::Medic){
            for crew in &t.crew {assert!(staff.insert(crew.who),"same medic booked onto two vehicles");}
            if t.load>0 {
                assert!(claims.insert(t.target),"same patient loaded onto two vehicles");
                for j in 0..2 {if t.target==patients[j]{loaded[j]=true;}}
            }
        }
        for j in 0..2 {
            let p=w.p(patients[j]).unwrap();
            delivered[j]|=p.state==State::Inside&&p.act==Act::Heal&&p.place==[near,far][j];
        }
        if delivered==[true,true]{break;}
    }
    assert_eq!(loaded,[true,true]);
    assert_eq!(delivered,[true,true]);
}

#[test]
fn empty_clinics_leave_patient_queued_until_a_real_pair_reports_for_work() {
    let (mut w,near,far,i)=parallel_clinics(1,0);
    let h=w.ph(i);
    for _ in 0..120 {
        w.tick+=1;w.update_people();w.update_services();
        assert!(!w.services.fleet.iter().any(|t|t.duty==Duty::Medic&&t.target==h));
    }
    assert_eq!(w.people[i].state,State::Hurt);
    for k in 0..2 {
        let j=w.spawn(1,30.,true,910+k).unwrap();
        w.people[j].job=far;
        w.put_inside(j,far,Act::Work,100_000);
    }
    for _ in 0..180 {
        w.tick+=1;w.update_people();w.update_services();
        if let Some(t)=w.services.fleet.iter().find(|t|t.duty==Duty::Medic&&t.target==h) {
            assert_eq!(t.base,far);
            assert_ne!(t.base,near);
            assert_eq!(t.crew.len(),2);
            return;
        }
    }
    panic!("a real available pair must be dispatched after the shift starts");
}

#[test]
fn nearby_unstaffed_clinic_must_not_mask_a_reachable_morgue_crew() {
    for near_staff in [0,1] {
        let (mut w,near,far,i)=parallel_clinics(near_staff,4);
        // A recorded ordinary death on a pavement between two connected-
        // internally but separate streets, not a simulated cause of injury.
        let who=w.ph(i);w.kill(i);assert_eq!(w.people[i].state,State::Corpse);
        let initial=(w.people[i].x,w.people[i].z);
        let mut w=World::load(&w.save()).unwrap();
        let mut assigned=false;
        let mut moved=false;
        let mut loaded=false;
        for _ in 0..4000 {
            w.tick+=1;w.update_people();w.update_services();
            for trip in w.services.fleet.iter().filter(|t|t.target==who) {
                assert_ne!(trip.base,near);
                if trip.duty==Duty::Morgue {assert_eq!(trip.base,far);assigned=true;loaded|=trip.load==1;}
            }
            if w.people[i].alive {
                let p=&w.people[i];moved|=(p.x-initial.0).hypot(p.z-initial.1)>0.5;
            }
            if loaded {break;}
        }
        assert!(assigned,"staffed local clinic can walk to the same casualty and must receive the call");
        assert!(moved&&loaded, "crew must physically move this exact person onto its van");
    }
}
