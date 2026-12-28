// Ordinary doorway occupancy: stationary people on the ground still have
// physical space. No combat/event fixtures are needed for these checks.
use moderton_engine::{catalog::kind,map::{terrain,DIRS},types::{Act,State,Ride},world::World};

fn town()->(World,u32,u32){
    let mut w=World::new(128,42);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
    w.tick=12*w.hour_ticks();
    let h=w.place(kind::HOUSE,20,21,1,1.).unwrap();
    let to=w.place(kind::HOUSE,28,21,1,1.).unwrap();
    w.b_mut(h).unwrap().floors=1;
    (w,h,to)
}

#[test]
fn downed_doorway_occupant_cannot_overlap_departures_across_reload(){
    for state in [State::Hurt,State::Corpse]{
        let (mut w,h,to)=town();
        let point=w.door_approach(w.b(h).unwrap());
        let departing=w.spawn(1,30.,false,0).unwrap();
        w.people[departing].home=to;
        w.people[departing].has_car=false;
        w.put_inside(departing,h,Act::Home,5000);w.go(departing,to,Act::Home);
        let due=w.indoor_journeys[&w.ph(departing)].end;
        // Stage a stationary occupant at the actual scheduled crossing,
        // using ordinary health states rather than any impact simulation.
        while w.tick<due{w.update_people();w.tick+=1;}
        let patient=w.spawn(1,50.,true,0).unwrap();
        let p=&mut w.people[patient];
        p.state=state;p.ride=Ride::Foot;p.has_car=false;p.health=if state==State::Hurt{0.3}else{0.};
        (p.x,p.z)=point;p.wake=w.tick+4000;
        for n in 0..24{
            w.update_people();w.tick+=1;
            let p=&w.people[departing];let q=&w.people[patient];
            if p.state==State::Inside{
                assert_eq!(w.b(h).unwrap().occupants,1);
            }else{
                assert_eq!(w.b(h).unwrap().occupants,0);
                assert!((p.x-q.x).hypot(p.z-q.z)>=0.499,"{state:?} is a real obstruction; crossing must wait or safely clear it");
            }
            // Transient occupancy data must be recreated correctly.
            if n==4{w=World::load(&w.save()).unwrap();}
        }
        let (nx,nz)=DIRS[w.b(h).unwrap().side as usize];
        // In an older save with a blocked door, medical pickup or a safe
        // relocation clears the occupied entrance; normal exits then resume.
        w.people[patient].x=point.0-nz as f32*3.;
        w.people[patient].z=point.1+nx as f32*3.;
        for _ in 0..30{w.update_people();w.tick+=1;}
        assert_ne!(w.people[departing].state,State::Inside);
        assert_eq!(w.b(h).unwrap().occupants,0);
        let p=&w.people[departing];let q=&w.people[patient];
        assert!((p.x-q.x).hypot(p.z-q.z)>=0.49);
    }
}

#[test]
fn walking_resident_steers_around_stationary_people_on_the_ground(){
    let (mut w,h,_)=town();
    let to=w.place(kind::OFFICE,39,21,1,1.).unwrap();
    let (cx,cz)=w.map.center(w.map.idx(30,20).unwrap());
    let patient=w.spawn(1,50.,true,0).unwrap();
    let body=w.spawn(1,60.,false,0).unwrap();
    for (i,state,x) in [(patient,State::Hurt,cx-0.5),(body,State::Corpse,cx+0.5)]{
        let p=&mut w.people[i];
        p.state=state;p.ride=Ride::Foot;p.health=if state==State::Hurt{0.3}else{0.};
        p.has_car=false;p.x=x;p.z=cz+4.76;p.wake=w.tick+4000;
    }
    let i=w.spawn(1,25.,true,0).unwrap();
    let p=&mut w.people[i];
    p.seed=9;p.has_car=false;p.home=h;p.goal=to;p.act=Act::Work;
    p.state=State::Moving;p.ride=Ride::Foot;p.x=cx-6.;p.z=cz+4.8;
    p.path=vec![w.map.idx(21,20).unwrap() as u32,w.map.idx(39,20).unwrap() as u32];p.leg=1;
    let mut passed=false;
    for _ in 0..360{
        w.update_people();w.tick+=1;
        let p=&w.people[i];
        for j in [patient,body]{
            let q=&w.people[j];
            assert!((p.x-q.x).hypot(p.z-q.z)>=0.499,"walker crossed a stationary person's occupied spot");
        }
        if p.x>cx+4.{passed=true;break;}
    }
    assert!(passed,"walker failed to pass two stationary occupants");
}
