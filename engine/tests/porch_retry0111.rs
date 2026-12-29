//! Ordinary doorway congestion: once the destination's actual gate is
//! reached, a foot arrival waits on the porch when the threshold is occupied.
use moderton_engine::{catalog::kind,map::{terrain,DIRS},types::{Act,Handle,Ride,State},world::World};

fn arrival(south_door:bool)->(World,usize,Handle,(f32,f32)){
    let mut w=World::new(128,42);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
    w.draw_road(8,20,60,20);w.roads.rebuild(&w.map);
    let home=w.place(kind::HOUSE,20,21,1,1.).unwrap();
    let work=w.place(kind::OFFICE,30,if south_door{18}else{21},1,1.).unwrap();
    let i=w.spawn(1,30.,true,1).unwrap();
    w.people[i].home=home;w.people[i].job=work;w.people[i].has_car=false;
    w.put_inside(i,home,Act::Home,10000);w.go(i,work,Act::Work);
    // Walk the actual full street route, rather than spawning a body on
    // its final leg. Use both ordinary front orientations.
    let door=w.door_approach(w.b(work).unwrap());
    for _ in 0..2800 {
        let p=&w.people[i];
        if p.state==State::Moving&&p.goal==work&&p.leg as usize>p.path.len(){return (w,i,work,door);}
        w.update_people();w.tick+=1;
    }
    panic!("worker never reached the actual lot entrance");
}

fn blocker(w:&mut World,at:(f32,f32),controlled:bool)->usize{
    let j=w.spawn(1,33.,true,4).unwrap();
    if controlled { assert!(w.possess(w.ph(j)));w.drive(w.ph(j),at.0,at.1,0.0,false); }
    else {let p=&mut w.people[j];(p.x,p.z)=at;p.ride=Ride::Foot;p.state=State::Duty;}
    j
}

fn wait_then_enter(south_door:bool,controlled:bool){
    let (mut w,i,work,door)=arrival(south_door);
    let j=blocker(&mut w,door,controlled);
    let mut stopped=None;let mut last=(w.people[i].x,w.people[i].z);
    for t in 0..520{
        // A user-controlled person loses possession on reload by design;
        // persist the independently stationed outdoor worker fixture only.
        if !controlled&&t==250 {let save=w.save();w=World::load(&save).unwrap();assert_eq!(w.save(),save);}
        w.update_people();w.tick+=1;
        let p=&w.people[i];let here=(p.x,p.z);let gap=(here.0-door.0).hypot(here.1-door.1);
        assert_eq!(p.state,State::Moving);assert_eq!(p.goal,work);
        assert!(p.leg as usize>p.path.len(),"blocked worker re-entered the street route at tick {t}");
        assert!((here.0-last.0).hypot(here.1-last.1)<=0.3);
        assert!(gap>=0.499,"stationary threshold occupant was intersected");
        assert_eq!(w.b(work).unwrap().occupants,0);
        if let Some(at)=stopped {assert_eq!(here,at,"worker orbited the person standing on the threshold");}
        else if gap<1.15 {stopped=Some(here);}
        last=here;
    }
    assert!(stopped.is_some(),"worker must wait near the entrance, not back on the street");
    // The doorway is genuinely cleared. Move the obstruction, never the
    // resident being tested, a few metres sideways on the same porch.
    let (dx,dz)=DIRS[w.b(work).unwrap().side as usize];
    let clear=(door.0+dz as f32*3.,door.1-dx as f32*3.);
    if controlled {w.drive(w.ph(j),clear.0,clear.1,0.0,false);}
    else {(w.people[j].x,w.people[j].z)=clear;}
    for t in 0..80 {
        w.update_people();w.tick+=1;let p=&w.people[i];
        let here=(p.x,p.z);
        assert!((here.0-last.0).hypot(here.1-last.1)<=0.3);
        if p.state==State::Inside{
            assert_eq!(p.place,work);assert_eq!(p.act,Act::Work);assert_eq!(w.b(work).unwrap().occupants,1);
            assert_eq!(w.indoor_journeys[&w.ph(i)].phase,1);
            eprintln!("south={south_door} controlled={controlled} entered after {} ticks from the waiting porch",t+1);
            return;
        }
        assert_eq!(p.goal,work);last=here;
    }
    panic!("worker did not enter the newly cleared door");
}
#[test]
fn occupied_threshold_does_not_restart_street_route_after_long_wait_and_reload(){wait_then_enter(false,false);}
#[test]
fn player_standing_at_opposite_facing_entrance_does_not_make_arrivals_orbit(){wait_then_enter(true,true);}
#[test]
fn a_bystander_on_the_side_of_the_porch_does_not_block_admission(){
    let (mut w,i,work,door)=arrival(false);
    let (dx,dz)=DIRS[w.b(work).unwrap().side as usize];
    let j=blocker(&mut w,(door.0+dz as f32*1.6,door.1-dx as f32*1.6),false);
    let occupied=(w.people[j].x,w.people[j].z);
    for _ in 0..150{
        w.update_people();w.tick+=1;let p=&w.people[i];
        assert!((p.x-occupied.0).hypot(p.z-occupied.1)>=0.499);
        if p.state==State::Inside {assert_eq!(p.place,work);return;}
    }
    panic!("a free door should admit normally even with someone beside it");
}
