use moderton_engine::{catalog::kind,map::terrain,types::{Act,State,Ride},world::World};

fn test_city()->(World,u32,u32){
    let mut w=World::new(128,42);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.0);
    let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
    let home=w.place(kind::HOUSE,21,21,1,1.0).unwrap();let work=w.place(kind::OFFICE,39,21,1,1.0).unwrap();
    (w,home,work)
}
fn walker(w:&mut World,home:u32,goal:u32,seed:u32,x:f32,z:f32)->usize{
    let i=w.spawn(1,25.0,true,seed).unwrap();
    w.people[i].has_car=false;w.people[i].seed=seed;w.people[i].home=home;
    w.people[i].state=State::Moving;w.people[i].ride=Ride::Foot;
    w.people[i].goal=goal;w.people[i].act=Act::Work;
    w.people[i].x=x;w.people[i].z=z;
    w.people[i].path=vec![w.map.idx(21,20).unwrap() as u32,w.map.idx(39,20).unwrap() as u32];w.people[i].leg=1;
    i
}
fn step(w:&mut World){w.update_people();w.tick+=1;}

#[test]
fn real_pedestrian_passes_two_stationary_talking_people_without_overlap_or_spin(){
    let(mut w,home,work)=test_city();
    let(cx,cz)=w.map.center(w.map.idx(30,20).unwrap());
    let a=walker(&mut w,home,work,1,cx-0.5,cz+4.76);
    let b=walker(&mut w,home,work,2,cx+0.5,cz+4.76);
    let walker=walker(&mut w,home,work,9,cx-6.,cz+4.8);
    let (ah,bh)=(w.ph(a),w.ph(b));
    assert!(w.greet(ah,bh,1000));
    let (a0,b0)=((w.people[a].x,w.people[a].z),(w.people[b].x,w.people[b].z));
    let mut passed=false;let mut turns=0;let mut prev=w.people[walker].x;
    for _ in 0..360{
        step(&mut w);
        let (x,z)=(w.people[walker].x,w.people[walker].z);
        for (px,pz) in [a0,b0]{assert!((x-px).hypot(z-pz)>=0.499,"walker entered a talking person's body");}
        assert_eq!((w.people[a].x,w.people[a].z),a0);
        assert_eq!((w.people[b].x,w.people[b].z),b0);
        if x<prev-0.08{turns+=1;}
        prev=x;
        if x>cx+4.0{passed=true;break;}
    }
    assert!(passed,"walker stuck at {:.2},{:.2}",w.people[walker].x-cx,w.people[walker].z-cz);
    assert!(turns<12,"too much backtracking: {turns}");
}

#[test]
fn expired_conversation_does_not_restart_at_the_same_location(){
    let(mut w,home,work)=test_city();let(cx,cz)=w.map.center(w.map.idx(30,20).unwrap());
    let a=walker(&mut w,home,work,4,cx-0.55,cz+4.75);
    let b=walker(&mut w,home,work,4,cx+0.55,cz+4.75);
    let (ah,bh)=(w.ph(a),w.ph(b));
    assert!(w.greet(ah,bh,20));
    // Exactly when the talk expires, automatic meet() also runs.
    w.tick=(w.tick/20)*20;
    let end=w.tick+20;
    w.talks.insert(ah,(bh,w.tick,end));w.talks.insert(bh,(ah,w.tick,end));
    for _ in 0..=20{step(&mut w);}
    assert!(!w.talks.contains_key(&ah)&&!w.talks.contains_key(&bh));
    assert!(w.people[a].x>cx-0.55||w.people[b].x>cx+0.55,"one resumes its route");
}
