//! Ordinary residents with a common stairway reserve a crossing time and
//! wait in their assigned rooms until the real route's travel slot.
use moderton_engine::{
    catalog::kind::{OFFICE,POINT_TOWER},map::terrain,people::IndoorJourney,
    types::{Act,Handle,State},world::World,
};

const PER_FLOOR:usize=24;
fn ordinary_tower()->(World,Handle,Handle,Vec<(Handle,u8)>){ ordinary_tower_layout(false) }
fn ordinary_tower_layout(opposite:bool)->(World,Handle,Handle,Vec<(Handle,u8)>){
    let mut w=World::new(128,63);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.0);
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    let c=w.add_country().unwrap();w.found_city(c,84,84,0).unwrap();
    w.draw_road(10,20,68,20);w.roads.rebuild(&w.map);
    w.tick=12*w.hour_ticks();
    let home=w.place(POINT_TOWER,31,21,1,1.).unwrap();
    let office=if opposite{w.place(OFFICE,32,18,1,1.)}else{w.place(OFFICE,46,21,1,1.)}.unwrap();
    let b=w.b(home).unwrap();assert_eq!(b.floors,18);
    let per=b.w as u16*b.d as u16;
    let mut ids=Vec::new();
    for floor in [0u8,5,11,17]{
        for k in 0..PER_FLOOR{
            let i=w.spawn(1,30.,true,777+ids.len()as u32).unwrap();
            let id=w.ph(i);let p=&mut w.people[i];
            p.home=home;p.job=office;p.has_car=false;p.health=1.;
            w.flats.insert(id,(home,floor as u16*per+(k as u16)%per));
            w.put_inside(i,home,Act::Home,100_000);ids.push((id,floor));
        }
    }
    w.b_mut(home).unwrap().residents=ids.len()as u16;
    (w,home,office,ids)
}

fn check_slots(w:&World,home:Handle,ids:&[(Handle,u8)],now:u32){
    let b=w.b(home).unwrap();let mut ends=Vec::new();
    for floor in [0u8,5,11,17]{
        let mut starts=Vec::new();
        let duration=22+(b.w as u32+b.d as u32)*8+floor as u32*48;
        for &(id,y) in ids.iter().filter(|(_,y)|*y==floor){
            let j=w.indoor_journeys[&id];
            assert_eq!(j.phase,2);assert_eq!(j.floor,y);assert_eq!(j.from,1.);
            assert!(j.start>=now);
            assert_eq!(j.end-j.start,duration,"scheduled waiting must not stretch traversal duration");
            assert_eq!(j.progress(now),1.);assert_eq!(j.progress(j.start),1.);
            assert!((j.progress(j.start+duration/2)-0.5).abs()<0.011);
            assert_eq!(j.progress(j.end),0.);
            let p=w.p(id).unwrap();assert_eq!(p.place,home);assert_eq!(p.state,State::Inside);
            assert_eq!(p.wake,j.end);starts.push(j.start);ends.push(j.end);
        }
        starts.sort_unstable();starts.dedup();
        assert_eq!(starts.len(),PER_FLOOR,"same-floor residents must have separate route starts");
        assert!(starts.windows(2).all(|s|s[1]-s[0]>=9));
    }
    ends.sort_unstable();assert!(ends.windows(2).all(|r|r[1]-r[0]>=9));
    assert_eq!(w.b(home).unwrap().occupants,ids.len()as u16);
}

#[test]
fn ordinary_multifloor_work_departures_wait_before_travel_and_survive_reload(){
    let(mut w,home,office,ids)=ordinary_tower();let now=w.tick;
    for &(id,_) in &ids{w.go(moderton_engine::types::slot(id),office,Act::Work);}
    check_slots(&w,home,&ids,now);
    let expected:Vec<_>=ids.iter().map(|&(id,_)|{let j=w.indoor_journeys[&id];(j.start,j.end,j.floor,j.from.to_bits())}).collect();
    let save=w.save();w=World::load(&save).unwrap();assert_eq!(save,w.save());
    check_slots(&w,home,&ids,now);
    for (k,&(id,_)) in ids.iter().enumerate(){let j=w.indoor_journeys[&id];assert_eq!(expected[k],(j.start,j.end,j.floor,j.from.to_bits()));}
    // Cancelling an errand before its delayed start does not invent a
    // partly completed descent or remove the citizen from their own flat.
    let &(cancelled,_)=ids.iter().find(|(h,_)|w.indoor_journeys[h].start>now).unwrap();
    w.go(moderton_engine::types::slot(cancelled),home,Act::Home);
    let returned=w.indoor_journeys[&cancelled];
    assert_eq!(returned.phase,1);assert_eq!(returned.from,1.);assert_eq!(w.p(cancelled).unwrap().place,home);
    let door=w.door_approach(w.b(home).unwrap());let mut departed=std::collections::BTreeSet::new();
    while w.tick<now+12000{
        w.update_people();
        for &(id,_) in &ids{
            if id==cancelled||departed.contains(&id){continue;}
            let p=w.p(id).unwrap();
            if p.place!=home {
                assert!(p.alive);assert_eq!(p.home,home);assert_eq!(p.state,State::Moving);
                assert!((p.x-door.0).hypot(p.z-door.1)<1.1,"ordinary exit crossed the actual doorway");
                departed.insert(id);
            }
        }
        if departed.len()==ids.len()-1{break;}
        w.tick+=1;
    }
    assert_eq!(departed.len(),ids.len()-1,"all scheduled ordinary residents left through their real doorway");
    eprintln!("ordinary 18-storey residence: {} residents, {} actual departures across four floors",ids.len(),departed.len());
}

#[test]
fn formerly_unavailable_passage_reserves_separate_starts_on_reopening(){
    let(mut w,home,office,ids)=ordinary_tower();let now=w.tick+1;
    for &(id,floor) in &ids{
        let i=moderton_engine::types::slot(id);
        // Old/suspended journey marker is assigned directly; this tests the
        // ordinary available passage scheduling, not an incident system.
        w.indoor_journeys.insert(id,IndoorJourney{phase:2,start:now,end:now,from:1.,floor});
        w.people[i].goal=office;w.people[i].leg=Act::Work as u16;
        w.schedule(i,now);
    }
    w.tick=now;w.update_people();
    check_slots(&w,home,&ids,now);
}

#[test]
fn simultaneous_returns_and_departures_clear_the_same_tower_door(){
    for opposite in [false,true]{
    let(mut w,home,office,ids)=ordinary_tower_layout(opposite);let now=w.tick;
    let mut inbound=Vec::new();
    for k in 0..32{
        let i=w.spawn(1,30.,true,800+k).unwrap();
        let id=w.ph(i);
        w.people[i].home=home;w.people[i].job=office;w.people[i].has_car=false;
        w.put_inside(i,office,Act::Work,100_000);w.go(i,home,Act::Home);
        inbound.push(id);
    }
    for &(id,_) in &ids{w.go(moderton_engine::types::slot(id),office,Act::Work);}
    let door=w.door_approach(w.b(home).unwrap());let mut closest=f32::INFINITY;
    let mut departed=std::collections::BTreeSet::new();
    let mut arrivals=std::collections::BTreeSet::new();
    for _ in 0..6000 {
        w.update_people();
        for &(id,_) in &ids{if w.p(id).unwrap().place!=home {departed.insert(id);}}
        for &id in &inbound{if w.p(id).unwrap().place==home{arrivals.insert(id);}}
        let near:Vec<_>=w.people.iter().filter(|p|p.alive&&p.state==State::Moving&&(p.x-door.0).hypot(p.z-door.1)<4.).collect();
        for (i,p) in near.iter().enumerate(){for q in &near[i+1..]{closest=closest.min((p.x-q.x).hypot(p.z-q.z));}}
        if departed.len()==ids.len()&&arrivals.len()==inbound.len(){break;}
        w.tick+=1;
    }
    eprintln!("departed {}/{}; arrived {}/{} in {} ticks",departed.len(),ids.len(),arrivals.len(),inbound.len(),w.tick-now);
    for id in inbound.iter().filter(|id|!arrivals.contains(id)){let p=w.p(*id).unwrap();eprintln!("inbound {id}: {:?} pos {:.2} {:.2}, leg {} pathlen {}, goal {} waited {}",p.state,p.x,p.z,p.leg,p.path.len(),p.goal,p.waited);}
    eprintln!("minimum separation at tower doorway: {closest:.3} m");
    assert!(closest>=0.49); assert_eq!(departed.len(),ids.len());assert_eq!(arrivals.len(),inbound.len());
    }
}
