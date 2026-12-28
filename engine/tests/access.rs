use moderton_engine::{catalog::kind,map::terrain,types::{Act,Handle,State,Ride},world::World};
use std::collections::BTreeMap;

fn town()->World{
    let mut w=World::new(128,42);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
    w.tick=12*w.hour_ticks();
    w
}
fn home(w:&mut World,x:i32)->Handle{w.place(kind::HOUSE,x,21,1,1.).unwrap()}
fn spawn_at(w:&mut World,x:f32,z:f32)->usize{
    let i=w.spawn(1,30.,true,1).unwrap();
    let p=&mut w.people[i];p.x=x;p.z=z;p.has_car=false;i
}
fn near_door(w:&mut World,h:Handle)->usize{
    let (x,z)=w.door_approach(w.b(h).unwrap());spawn_at(w,x,z)
}
fn move_to_door(w:&mut World,i:usize,h:Handle,act:Act){
    let (x,z)=w.door_approach(w.b(h).unwrap());
    let p=&mut w.people[i];p.x=x;p.z=z;p.state=State::Moving;p.ride=Ride::Foot;p.goal=h;p.act=act;p.path.clear();p.leg=1;
}
#[test]
fn strangers_cannot_plan_or_enter_a_private_house_but_residents_can(){
    let mut w=town();let h=home(&mut w,20);let other=home(&mut w,30);
    let i=near_door(&mut w,h);w.people[i].home=other;
    let start=(w.people[i].x,w.people[i].z);
    w.go(i,h,Act::Shelter);assert_eq!(w.people[i].goal,0);
    w.go(i,h,Act::Home);assert_eq!(w.people[i].goal,0);
    // A route in an old save may already be heading to an unauthorized door.
    move_to_door(&mut w,i,h,Act::Shelter);
    let save=w.save();let mut w=World::load(&save).unwrap();
    assert_eq!(w.save(),save);
    w.update_people();
    assert_eq!(w.people[i].state,State::Moving);assert_ne!(w.people[i].goal,h);
    assert_eq!(w.b(h).unwrap().occupants,0);
    assert_eq!((w.people[i].x,w.people[i].z),start);
    let owner=near_door(&mut w,h);w.people[owner].home=h;
    move_to_door(&mut w,owner,h,Act::Shelter);
    w.tick+=5;w.update_people();
    assert_eq!(w.people[owner].place,h);assert_eq!(w.people[owner].state,State::Inside);
    assert_eq!(w.indoor_journeys[&w.ph(owner)].phase,1);
}
#[test]
fn real_invitations_work_but_expired_invitations_do_not_admit_guests(){
    let mut w=town();let h=home(&mut w,20);let other=home(&mut w,30);
    let host=near_door(&mut w,h);w.people[host].home=h;w.put_inside(host,h,Act::Home,5000);
    let guest=near_door(&mut w,h);w.people[guest].home=other;
    w.hosts.insert(w.ph(guest),w.ph(host));w.go(guest,h,Act::Visit);
    assert_eq!(w.people[guest].goal,h);
    move_to_door(&mut w,guest,h,Act::Visit);w.update_people();
    assert_eq!(w.people[guest].place,h);
    let next=near_door(&mut w,h);w.people[next].home=other;
    w.hosts.insert(w.ph(next),w.ph(host));w.go(next,h,Act::Visit);
    assert_eq!(w.people[next].goal,h);
    move_to_door(&mut w,next,h,Act::Visit);
    w.people[host].act=Act::Sleep;
    w.tick+=5;w.update_people();
    assert_eq!(w.people[next].state,State::Moving);assert_ne!(w.people[next].goal,h);
    assert_eq!(w.b(h).unwrap().occupants,2);
}
#[test]
fn large_crowd_reserves_public_spaces_not_private_homes_and_keeps_accepted_routes(){
    let mut w=town();
    let h=home(&mut w,20);
    let venues=[w.place(kind::SHOP,22,21,1,1.).unwrap(),w.place(kind::RESTAURANT,25,21,1,1.).unwrap(),w.place(kind::CITY_HALL,29,21,1,1.).unwrap(),w.place(kind::SCHOOL,34,21,1,1.).unwrap()];
    let (x,z)=w.map.center(w.b(h).unwrap().access as usize);
    let mut group=Vec::new();
    for n in 0..150{
        let i=spawn_at(&mut w,x+(n%10) as f32*0.4,z+(n/10) as f32*0.4);
        w.take_cover(i,None);group.push(i);
    }
    let mut counts=BTreeMap::new();
    for &i in &group{let p=&w.people[i];if p.goal!=0{assert!(venues.contains(&p.goal));*counts.entry(p.goal).or_insert(0u32)+=1;}}
    assert!(counts.len()>=3,"{counts:?}");
    assert!(counts.values().sum::<u32>()>=120,"{counts:?}");
    for (&h,&n) in &counts{
        let b=w.b(h).unwrap();assert_eq!(w.def(b).housing,0);assert!(n+b.occupants as u32<=16*b.w as u32*b.d as u32*b.floors as u32);
    }
    // More than one request in the same event must not re-route people already assigned.
    for i in group{let goal=w.people[i].goal;let route=w.people[i].path.clone();w.take_cover(i,None);if goal!=0{assert_eq!(w.people[i].goal,goal);assert_eq!(w.people[i].path,route);}}
}
#[test]
fn closed_destination_is_not_used_and_old_unauthorized_occupants_leave_by_door(){
    let mut w=town();let h=home(&mut w,20);let other=home(&mut w,30);
    let shop=w.place(kind::SHOP,24,21,1,1.).unwrap();w.tick=23*w.hour_ticks();
    let guest=near_door(&mut w,h);w.people[guest].home=other;
    // Closed shop and foreign home cannot pull in strangers.
    w.take_cover(guest,None);assert_eq!(w.people[guest].goal,other);
    let homeless=near_door(&mut w,shop);w.people[homeless].home=0;
    w.take_cover(homeless,None);assert_eq!(w.people[homeless].goal,0);
    // Model an old save where a crowd actually entered a stranger's house.
    w.put_inside(guest,h,Act::Shelter,1);w.cities[0].alarm=w.tick+5000;
    let save=w.save();let mut w=World::load(&save).unwrap();
    assert_eq!(w.b(h).unwrap().occupants,1);
    w.tick+=1;w.update_people();
    assert_eq!(w.people[guest].place,h);assert_eq!(w.people[guest].state,State::Inside);
    let j=w.indoor_journeys[&w.ph(guest)];assert_eq!(j.phase,2);assert!(j.end>w.tick);
    while w.tick<j.end-1{w.tick+=1;w.update_people();}
    assert_eq!(w.b(h).unwrap().occupants,1);
    w.tick+=1;w.update_people();
    assert_eq!(w.b(h).unwrap().occupants,0);assert_eq!(w.people[guest].state,State::Moving);assert_eq!(w.people[guest].goal,other);
}

#[test]
fn failed_route_releases_same_tick_reservation_without_overbooking(){
    use moderton_engine::types::slot;
    let mut w=town();
    let blocker=home(&mut w,20);
    let shop=w.place(kind::SHOP,22,21,1,1.).unwrap();
    let unreachable=w.place(kind::RESTAURANT,28,21,1,1.).unwrap();
    let (x,z)=w.map.center(w.b(shop).unwrap().access as usize);
    let i=spawn_at(&mut w,x,z);w.take_cover(i,None);assert_eq!(w.people[i].goal,shop);
    let isolated=w.map.idx(22,27).unwrap();
    let (x,z)=w.map.center(isolated);w.people[i].x=x;w.people[i].z=z;
    let mut saved=Vec::new();
    for d in 0..4{let k=w.map.step(isolated,d).unwrap();saved.push((k,w.map.building[k],w.map.road[k]));w.map.building[k]=slot(blocker)as u32+1;w.map.road[k]=false;}
    w.map.road[isolated]=false;w.roads.rebuild(&w.map);
    w.go(i,unreachable,Act::Shelter);assert_eq!(w.people[i].goal,0,"failed route should release its old destination");
    for (k,b,road) in saved{w.map.building[k]=b;w.map.road[k]=road;}
    w.roads.rebuild(&w.map);w.b_mut(unreachable).unwrap().progress=0.5;
    let (x,z)=w.map.center(w.b(shop).unwrap().access as usize);
    let cap=16*w.b(shop).unwrap().w as u32*w.b(shop).unwrap().d as u32*w.b(shop).unwrap().floors as u32;
    let mut n=0;
    for _ in 0..cap{let j=spawn_at(&mut w,x,z);w.take_cover(j,None);n+=u32::from(w.people[j].goal==shop);}
    assert_eq!(n,cap,"a failed route must not leave phantom reservations");
    let j=spawn_at(&mut w,x,z);w.take_cover(j,None);assert_ne!(w.people[j].goal,shop);
}

#[test]
fn invited_guest_already_inside_can_stay_with_resident_after_reload(){
    let mut w=town();let h=home(&mut w,20);let other=home(&mut w,30);
    let host=near_door(&mut w,h);w.people[host].home=h;w.put_inside(host,h,Act::Sleep,5000);
    let guest=near_door(&mut w,h);w.people[guest].home=other;
    w.hosts.insert(w.ph(guest),w.ph(host));w.put_inside(guest,h,Act::Shelter,1);
    w.cities[0].alarm=w.tick+1500;let save=w.save();let mut w=World::load(&save).unwrap();
    w.tick+=1;w.update_people();
    assert_eq!(w.people[guest].state,State::Inside);assert_eq!(w.people[guest].place,h);
    assert_eq!(w.people[guest].goal,0);assert!(!w.indoor_journeys.contains_key(&w.ph(guest)));
}

#[test]
fn simultaneous_ordinary_departures_use_distinct_door_crossings_after_reload(){
    let mut w=town();let from=home(&mut w,20);let to=home(&mut w,30);
    let mut people=Vec::new();
    for _ in 0..12{
        let i=near_door(&mut w,from);w.people[i].home=to;
        w.put_inside(i,from,Act::Home,5000);w.go(i,to,Act::Home);people.push(i);
    }
    people.sort_by_key(|&i|w.indoor_journeys[&w.ph(i)].end);
    let ends:Vec<_>=people.iter().map(|&i|w.indoor_journeys[&w.ph(i)].end).collect();
    assert!(ends.windows(2).all(|v|v[1]>=v[0]+9));
    let mut w=World::load(&w.save()).unwrap();
    for (&i,&end) in people.iter().zip(&ends){
        while w.tick+1<end{w.tick+=1;w.update_people();}
        assert_eq!(w.people[i].place,from);
        w.tick+=1;w.update_people();
        assert_ne!(w.people[i].place,from);
    }
    assert_eq!(w.b(from).unwrap().occupants,0);
}

#[test]
fn legacy_overlapping_door_departures_are_requeued_and_preserve_people(){
    let mut w=town();let from=home(&mut w,20);let to=home(&mut w,30);
    w.b_mut(from).unwrap().floors=1;let mut people=Vec::new();
    for _ in 0..3{
        let i=near_door(&mut w,from);w.people[i].home=to;
        w.put_inside(i,from,Act::Home,5000);w.go(i,to,Act::Home);people.push(i);
    }
    let due=w.indoor_journeys[&w.ph(people[0])].end;
    for &i in &people[1..]{
        let id=w.ph(i);w.indoor_journeys.get_mut(&id).unwrap().end=due;
        w.schedule(i,due);
    }
    let mut w=World::load(&w.save()).unwrap();
    while w.tick<due{w.tick+=1;w.update_people();}
    assert_eq!(w.b(from).unwrap().occupants,2);
    let mut ends:Vec<_>=people[1..].iter().map(|&i|w.indoor_journeys[&w.ph(i)].end).collect();ends.sort_unstable();
    assert!(ends[0]>=due+9&&ends[1]>=ends[0]+9);
    while w.tick<ends[1]{w.tick+=1;w.update_people();}
    assert_eq!(w.b(from).unwrap().occupants,0);
    assert!(people.iter().all(|&i|w.people[i].alive&&w.people[i].place!=from));
}

#[test]
fn canceled_exit_releases_its_door_reservation_same_tick(){
    let mut w=town();let from=home(&mut w,20);let to=home(&mut w,30);
    let shop=w.place(kind::SHOP,24,21,1,1.).unwrap();
    w.b_mut(from).unwrap().floors=1;
    let i=near_door(&mut w,from);w.people[i].home=from;w.put_inside(i,from,Act::Home,5000);
    w.go(i,shop,Act::Shop);let due=w.indoor_journeys[&w.ph(i)].end;
    w.go(i,from,Act::Home);
    assert_eq!(w.indoor_journeys[&w.ph(i)].phase,1);
    let j=near_door(&mut w,from);w.people[j].home=to;w.put_inside(j,from,Act::Home,5000);w.go(j,to,Act::Home);
    assert_eq!(w.indoor_journeys[&w.ph(j)].end,due);
}

#[test]
fn incoming_queue_yields_door_and_departures_wait_for_actual_bodies(){
    let mut w=town();let h=home(&mut w,20);let to=home(&mut w,28);
    w.b_mut(h).unwrap().floors=1;
    let point=w.door_approach(w.b(h).unwrap());
    let side=w.b(h).unwrap().side as usize;
    let (nx,nz)=moderton_engine::map::DIRS[side];
    let tangent=(-nz as f32,nx as f32);
    let mut leaving=vec![];
    for _ in 0..5{
        let i=near_door(&mut w,h);w.people[i].home=to;
        w.put_inside(i,h,Act::Home,5000);w.go(i,to,Act::Home);
        leaving.push(i);
    }
    let due=w.indoor_journeys[&w.ph(leaving[0])].end;
    // Legacy saves can already have a walker on the threshold at the
    // very moment the first outbound resident is scheduled to appear.
    while w.tick+1<due{w.tick+=1;w.update_people();}
    let mut arriving=vec![];
    for (side,out) in [(0.,0.),(0.82,0.6),(-0.82,0.6),(1.65,0.6),(-1.65,0.6)]{
        let i=near_door(&mut w,h);w.people[i].home=h;
        move_to_door(&mut w,i,h,Act::Home);
        w.people[i].x=point.0+tangent.0*side+nx as f32*out;
        w.people[i].z=point.1+tangent.1*side+nz as f32*out;
        arriving.push(i);
    }
    w.tick+=1;w.update_people();
    assert_eq!(w.people[leaving[0]].state,State::Inside,"the outbound person must not materialize over the incoming pedestrian");
    assert_eq!(w.b(h).unwrap().occupants,5);
    let mut departed=std::collections::BTreeSet::new();
    let mut entered=std::collections::BTreeSet::new();
    let population=w.population;
    let ids:Vec<_>=leaving.iter().chain(&arriving).copied().collect();
    for t in 0..500{
        let mut before=BTreeMap::new();
        for &i in &ids{if w.people[i].state==State::Moving{before.insert(i,(w.people[i].x,w.people[i].z));}}
        if t==15{let save=w.save();w=World::load(&save).unwrap();assert_eq!(save,w.save());}
        w.tick+=1;w.update_people();
        for &i in &leaving{if w.people[i].state!=State::Inside||w.people[i].place!=h{departed.insert(i);}}
        for &i in &arriving{if w.people[i].state==State::Inside&&w.people[i].place==h{entered.insert(i);}}
        let walkers:Vec<_>=ids.iter().copied().filter(|&i|w.people[i].state==State::Moving).collect();
        for (n,&i) in walkers.iter().enumerate(){
            let p=&w.people[i];
            if let Some(&(x,z))=before.get(&i){assert!((p.x-x).hypot(p.z-z)<=0.45,"walker jumps in a single tick");}
            for &j in &walkers[n+1..]{
                let q=&w.people[j];
                assert!((p.x-q.x).hypot(p.z-q.z)>=0.49,"people overlap: {i} and {j}, tick {}",w.tick);
            }
        }
        if departed.len()==leaving.len()&&entered.len()==arriving.len(){break;}
    }
    assert_eq!(departed.len(),leaving.len(),"all departing residents must leave the building");
    assert_eq!(entered.len(),arriving.len(),"the queued arrivals must still get through");
    assert_eq!(w.population,population);
    assert_eq!(w.b(h).unwrap().occupants,arriving.len() as u32 as u16);
}
