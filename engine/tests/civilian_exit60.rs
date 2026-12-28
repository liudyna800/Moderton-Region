//! Civilian building availability and real resident identity QA.
//! All room state is assigned directly; no incident generation is used.
use moderton_engine::{catalog::kind::{PANEL_FIVE,FIRE},map::terrain,
    services::Duty,types::{Act,Damage,Handle,State,slot},world::World};

fn town(staffed:bool) -> (World,Handle,Vec<Handle>) {
    let mut w=World::new(128,60);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.0);
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    let country=w.add_country().unwrap();assert_eq!(w.found_city(country,84,84,0),Some(1));
    w.draw_road(10,20,68,20);w.roads.rebuild(&w.map);
    let home=w.place(PANEL_FIVE,31,21,1,1.0).unwrap();
    let seed=(0..100).find(|&s|moderton_engine::rng::hash(s)%3!=0).unwrap();
    w.b_mut(home).unwrap().seed=seed;
    if staffed {
        let station=w.place(FIRE,42,21,1,1.0).unwrap();
        for k in 1..=8 {
            let i=w.spawn(1,35.,true,k).unwrap();w.people[i].job=station;
            w.put_inside(i,station,Act::Work,100_000);
        }
    }
    let mut residents=vec![];
    for k in 1..=3 {
        let i=w.spawn(1,30.,true,30+k).unwrap();let h=w.ph(i);
        w.people[i].home=home;
        w.people[i].has_car=false;
        w.people[i].health=1.0;
        // Known ground-floor flat; existing home/household identity is stored.
        w.flats.insert(h,(home,k as u16-1));
        w.put_inside(i,home,Act::Home,100_000);
        residents.push(h);
    }
    w.b_mut(home).unwrap().residents=residents.len() as u16;
    w.roads.rebuild(&w.map);
    (w,home,residents)
}
fn module_state(w:&mut World,home:Handle,closed_floor:usize,unavailable_entry:bool){
    let g=w.b(home).unwrap().grid();let layer=g.nx*g.nz;let n=layer*g.floors;
    let mut hp=vec![255;n];let mut scars=vec![0;n];
    // The ordinary room-use status is manually unavailable. Existing
    // positive grid tiles still define the normal route in the first case.
    for k in closed_floor*layer..(closed_floor+1)*layer {hp[k]=160;scars[k]=2;}
    if unavailable_entry{hp[..layer].fill(0);}
    w.b_mut(home).unwrap().damage=Some(Box::new(Damage{whole:n as u32*255,hp,glass:vec![0;n],glaze:0}));
    w.scars.insert(slot(home)as u32,scars);
}
fn identity(w:&World,home:Handle,ids:&[Handle],population:u32){
    assert_eq!(w.population,population);
    for &h in ids {let p=w.p(h).expect("same original resident handle remains valid");assert!(p.alive);assert_eq!(p.home,home);assert_eq!(p.health,1.0);}
}

#[test]
fn unavailable_home_room_with_existing_route_leaves_by_real_door(){
    let (mut w,home,ids)=town(false);let original=w.population;
    module_state(&mut w,home,0,false);
    if let Ok(path)=std::env::var("CIVILIAN60_FIXTURE"){
        std::fs::write(path,w.save()).unwrap();
        eprintln!("old civilian room closure home={home}, residents={ids:?}, center={:?}, doorway={:?}",w.center_of(slot(home)),w.door_approach(w.b(home).unwrap()));
    }
    w=World::load(&w.save()).unwrap();
    let door=w.door_approach(w.b(home).unwrap());
    let mut scheduled=false;let mut left=vec![];let mut roundtrip=false;
    for _ in 0..1800 {
        w.tick+=1;w.update_people();
        for &h in &ids {
            let p=w.p(h).unwrap();
            if let Some(j)=w.indoor_journeys.get(&h).filter(|j|matches!(j.phase,2|3)){
                scheduled=true;assert!(j.end>=w.tick);
            }
            if p.place!=home&&!left.contains(&h){
                let dist=(p.x-door.0).hypot(p.z-door.1);
                assert!(dist<1.0,"exit is through ordinary doorway, observed {dist}");
                assert_eq!(p.state,State::Moving);left.push(h);
            }
        }
        if scheduled&&!roundtrip {assert_eq!(left.len(),0,"journey must have real duration");w=World::load(&w.save()).unwrap();roundtrip=true;}
        identity(&w,home,&ids,original);
        if left.len()==ids.len(){break;}
    }
    eprintln!("closed room: scheduled={scheduled}, actual door departures={left:?}, occupants={}",w.b(home).unwrap().occupants);
    assert!(scheduled&&roundtrip);
    assert_eq!(left.len(),ids.len());
    assert_eq!(w.b(home).unwrap().occupants,0);
}

#[test]
fn unavailable_internal_route_waits_and_requests_civilian_assistance_then_exits_after_reopening(){
    let (mut w,home,ids)=town(true);let original=w.population;
    module_state(&mut w,home,0,true);
    if let Ok(path)=std::env::var("CIVILIAN60_BLOCKED_FIXTURE"){
        std::fs::write(path,w.save()).unwrap();
        eprintln!("old blocked room home={home}, residents={ids:?}, center={:?}",w.center_of(slot(home)));
    }
    w=World::load(&w.save()).unwrap();
    // Explicit normal building evacuation requests must not transport
    // anybody through a missing game doorway.
    w.evacuate_building(slot(home));
    let mut assigned=false;
    for _ in 0..500 {
        w.tick+=1;w.update_people();w.update_services();
        assigned|=w.services.fleet.iter().any(|t|t.duty==Duty::Fire&&t.target==home);
        assert!(ids.iter().all(|&h|w.p(h).unwrap().state==State::Inside&&w.p(h).unwrap().place==home),"resident crossed unavailable interior route");
        identity(&w,home,&ids,original);
        if assigned {break;}
    }
    assert!(assigned,"ordinary service must recognize healthy waiting occupants");
    assert_eq!(w.b(home).unwrap().occupants,ids.len()as u16);
    w=World::load(&w.save()).unwrap();
    // Restore ordinary module availability, while rooms remain unavailable
    // for the former activity and must continue their real exit journey.
    module_state(&mut w,home,0,false);
    let door=w.door_approach(w.b(home).unwrap());let mut left=vec![];
    for _ in 0..1800 {
        w.tick+=1;w.update_people();w.update_services();
        for &h in &ids {let p=w.p(h).unwrap();if p.place!=home&&!left.contains(&h){
            assert!((p.x-door.0).hypot(p.z-door.1)<1.0,"real departure after route restoration");left.push(h);
        }}
        identity(&w,home,&ids,original);
        if left.len()==ids.len(){break;}
    }
    eprintln!("restored route: assigned={assigned}, departed={left:?}, occupants={}",w.b(home).unwrap().occupants);
    assert_eq!(left.len(),ids.len());
}

#[test]
fn ordinary_minor_room_wear_does_not_displace_real_residents(){
    let (mut w,home,ids)=town(false);let original=w.population;
    let g=w.b(home).unwrap().grid();let n=g.nx*g.nz*g.floors;
    let mut scars=vec![0;n];scars[0]=1;
    w.scars.insert(slot(home)as u32,scars);
    w=World::load(&w.save()).unwrap();
    for _ in 0..180 {w.tick+=1;w.update_people();}
    identity(&w,home,&ids,original);
    assert!(ids.iter().all(|&id|w.p(id).unwrap().state==State::Inside&&w.p(id).unwrap().place==home&&!w.indoor_journeys.contains_key(&id)));
}

fn upper_residents(w:&mut World,home:Handle,ids:&[Handle],floor:u16){
    let b=w.b(home).unwrap();let per=b.w as u16*b.d as u16;
    for (j,&id) in ids.iter().enumerate(){w.flats.insert(id,(home,floor*per+j as u16));}
}

#[test]
fn unavailable_upper_home_rooms_use_normal_existing_stairs(){
    let (mut w,home,ids)=town(false);let population=w.population;
    upper_residents(&mut w,home,&ids,3);
    module_state(&mut w,home,3,false);
    let door=w.door_approach(w.b(home).unwrap());
    let mut left=vec![];let mut routed=false;let mut reloaded=false;
    for _ in 0..1800 {
        w.tick+=1;w.update_people();
        for &id in &ids {
            if let Some(j)=w.indoor_journeys.get(&id).filter(|j|matches!(j.phase,2|3)){
                assert_eq!(j.floor,3);assert!(j.end>=w.tick);routed=true;
            }
            let p=w.p(id).unwrap();if p.place!=home&&!left.contains(&id){
                assert!((p.x-door.0).hypot(p.z-door.1)<1.0);left.push(id);
            }
        }
        if routed&&!reloaded {assert!(left.is_empty());w=World::load(&w.save()).unwrap();reloaded=true;}
        identity(&w,home,&ids,population);
        if left.len()==ids.len(){break;}
    }
    assert!(routed&&reloaded);assert_eq!(left.len(),ids.len());
}

#[test]
fn missing_upper_stair_module_waits_for_route_restoration(){
    let (mut w,home,ids)=town(true);let population=w.population;
    upper_residents(&mut w,home,&ids,3);
    module_state(&mut w,home,3,false);
    let b=w.b(home).unwrap();assert_eq!(b.side,0);let g=b.grid();
    // Exact planned mesh stair module for this full 4x4, side-0 fixture;
    // compared against the shared planned stair helper by the team.
    let stair=g.index(0,1,3);
    w.b_mut(home).unwrap().damage.as_mut().unwrap().hp[stair]=0;
    if let Ok(path)=std::env::var("CIVILIAN60_UPPER_FIXTURE"){
        std::fs::write(path,w.save()).unwrap();
        eprintln!("old upper closure home={home}, residents={ids:?}, center={:?}, floor=3, door={:?}",w.center_of(slot(home)),w.door_approach(w.b(home).unwrap()));
    }
    w=World::load(&w.save()).unwrap();
    w.evacuate_building(slot(home));
    // Let the schedule run longer than a normal upper-storey exit. No
    // citizen can leave while this abstract room route is unavailable.
    let mut assigned=false;
    for _ in 0..600 {w.tick+=1;w.update_people();w.update_services();
        assigned|=w.services.fleet.iter().any(|t|t.duty==Duty::Fire&&t.target==home);
        assert!(ids.iter().all(|&h|w.p(h).unwrap().state==State::Inside&&w.p(h).unwrap().place==home));
        identity(&w,home,&ids,population);
    }
    assert!(assigned);
    w=World::load(&w.save()).unwrap();
    w.b_mut(home).unwrap().damage.as_mut().unwrap().hp[stair]=255;
    let door=w.door_approach(w.b(home).unwrap());let mut left=vec![];
    for _ in 0..1800 {
        w.tick+=1;w.update_people();w.update_services();
        for &id in &ids {let p=w.p(id).unwrap();if p.place!=home&&!left.contains(&id){
            assert!((p.x-door.0).hypot(p.z-door.1)<1.0);left.push(id);
        }}
        identity(&w,home,&ids,population);if left.len()==ids.len(){break;}
    }
    assert_eq!(left.len(),ids.len());
}
