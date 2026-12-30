//! A pedestrian waiting on a small landing must keep a usable street
//! route when a temporary crowd causes a route retry.
use moderton_engine::{catalog::kind,map::terrain,types::{Act,Ride,State},world::World};

fn town()->(World,usize,u32,usize){
    let mut w=World::new(128,42);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
    for z in 5..=30{for x in 10..=60{let k=w.map.idx(x,z).unwrap();w.map.kind[k]=terrain::SHALLOW;}}
    let start=w.map.idx(30,21).unwrap();w.map.kind[start]=terrain::GRASS;
    let home_cell=w.map.idx(30,9).unwrap();w.map.kind[home_cell]=terrain::GRASS;
    w.draw_road(30,20,55,20);w.draw_road(55,20,55,10);w.draw_road(55,10,30,10);w.draw_road(30,22,36,22);
    w.roads.rebuild(&w.map);
    let home=w.place(kind::HOUSE,30,9,1,1.).unwrap();
    assert!(w.map.detour(start,w.b(home).unwrap().access as usize,1,2).is_none());
    let i=w.spawn(1,25.,true,1).unwrap();
    let (cx,cz)=w.map.center(start);
    let p=&mut w.people[i];p.x=cx;p.z=cz+3.9;p.home=home;p.has_car=false;p.seed=1;
    w.go(i,home,Act::Home);
    assert_eq!(w.people[i].goal,home);
    (w,i,home,start)
}

fn crowd(w:&mut World,i:usize)->Vec<usize>{
    let p=&w.people[i];let old=(p.x,p.z);
    // Standing people encircle the narrow approach for a short wait.
    // They are ordinary visible stationary walkers, not invisible walls.
    let mut blockers=Vec::new();
    for k in 0..6{
        let j=w.spawn(1,30.,true,100+k).unwrap();
        let a=k as f32*std::f32::consts::TAU/6.;
        let p=&mut w.people[j];p.x=old.0+0.60*a.cos();p.z=old.1+0.60*a.sin();
        p.ride=Ride::Foot;p.state=State::Duty;p.goal=0;p.has_car=false;
        blockers.push(j);
    }
    blockers
}

fn retry_then_arrive(change_street:bool){
    let (mut w,i,home,start)=town();
    let blockers=crowd(&mut w,i);
    if change_street{
        // The resident was already en route when roadworks closed the
        // original branch and opened another connected street.
        w.draw_road(36,22,55,22);w.draw_road(55,22,55,20);
        let closed=w.map.idx(40,20).unwrap();assert!(w.set_road(closed,false));assert!(w.roads.dirty);
        let save=w.save();w=World::load(&save).unwrap();assert!(w.roads.dirty);
    }
    let mut retry=false;
    for t in 0..500{
        let before=w.people[i].waited;
        w.update_people();w.tick+=1;
        let p=&w.people[i];
        assert_eq!(p.goal,home,"lost valid home route on landing at tick {t}, waited {before}");
        assert_eq!(w.map.at(p.x,p.z),Some(start));
        if before>=170 && p.waited<before {retry=true;break;}
    }
    assert!(retry,"actual crowd must trigger normal path retry, wait {}",w.people[i].waited);
    let expected=w.map.idx(30,if change_street{22}else{20}).unwrap() as u32;
    assert_eq!(w.people[i].path.first().copied(),Some(expected));
    let save=w.save();w=World::load(&save).unwrap();
    // Clear the temporary fixture obstruction onto a separate neutral
    // field, as when testing an entrance after a queue disperses. The
    // resident under test keeps their exact real position and route.
    let far=w.map.center(w.map.idx(64,32).unwrap());
    for (k,j) in blockers.into_iter().enumerate(){w.people[j].x=far.0+k as f32;w.people[j].z=far.1;}
    let mut prev=(w.people[i].x,w.people[i].z);
    for t in 0..5500{
        w.update_people();w.tick+=1;
        let p=&w.people[i];
        if p.state==State::Inside{
            assert_eq!(p.place,home);
            eprintln!("changed_street={change_street}: physically arrived after temporary crowd route retry in {} ticks",t+1);
            return;
        }
        assert_eq!(p.goal,home);
        assert!((p.x-prev.0).hypot(p.z-prev.1)<=0.3);
        prev=(p.x,p.z);
    }
    panic!("walker did not reach home");
}


#[test]
fn temporary_crowd_on_small_landing_can_retry_long_street_route(){retry_then_arrive(false);}

#[test]
fn retry_selects_current_connected_street_after_ordinary_roadworks(){retry_then_arrive(true);}

#[test]
fn no_reachable_street_after_road_closure_still_cancels_trip(){
    let (mut w,i,_home,start)=town();
    let _blockers=crowd(&mut w,i);
    let closed=w.map.idx(40,20).unwrap();assert!(w.set_road(closed,false));
    // Removing a road leaves its raised, walkable embankment. This test
    // is for a genuinely disconnected landing; restore the flooded cell.
    w.map.kind[closed]=terrain::SHALLOW;
    for _ in 0..500{
        w.update_people();w.tick+=1;
        let p=&w.people[i];assert_eq!(w.map.at(p.x,p.z),Some(start));
        if p.goal==0{assert!(p.path.is_empty());return;}
    }
    panic!("genuinely disconnected route was retained");
}
