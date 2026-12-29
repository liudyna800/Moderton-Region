use moderton_engine::{
    catalog::kind,
    map::terrain,
    signals::{signal_phase, SIGNAL_CYCLE},
    traffic::{Owner,Vehicle},
    types::{Act,State,Ride},
    world::World,
};

fn city()->(World,usize,u32,u32){
    let mut w=World::new(128,42);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.0);
    let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    w.draw_road(10,20,60,20);w.draw_road(30,10,30,30);w.roads.rebuild(&w.map);
    let cell=w.map.idx(30,20).unwrap();
    let home=w.place(kind::HOUSE,21,21,1,1.0).unwrap();
    let job=w.place(kind::OFFICE,39,21,1,1.0).unwrap();
    (w,cell,home,job)
}
fn phase(w:&mut World,k:usize,t:u32){
    let(x,z)=w.map.xz(k);let old=signal_phase(w.tick,x,z);
    w.tick+=(SIGNAL_CYCLE+t-old)%SIGNAL_CYCLE;
}
fn walker(w:&mut World,home:u32,job:u32)->usize{
    let i=w.spawn(1,25.0,true,1).unwrap();
    w.people[i].has_car=false;
    w.people[i].seed=1;w.people[i].home=home;
    w.put_inside(i,home,Act::Home,5000);
    w.go(i,job,Act::Work);
    i
}
fn step(w:&mut World){w.update_people();w.tick+=1;}

#[test]
fn real_walker_waits_on_red_and_crosses_on_green_without_resetting_its_route(){
    let(mut w,k,home,job)=city();
    let(cx,cz)=w.map.center(k);let i=walker(&mut w,home,job);
    for _ in 0..1200{
        if w.people[i].state==State::Moving&&w.people[i].x>cx-10.0{break;}
        step(&mut w);
    }
    assert!(w.people[i].x<cx-6.0,"approach before crossing");
    phase(&mut w,k,0);
    for _ in 0..75{step(&mut w);}
    let old=w.people[i].x;
    let leg=w.people[i].leg;
    assert!((cx-4.8..cx-3.55).contains(&old),"red stop on kerb: dx={}",old-cx);
    assert!((w.people[i].z-cz-4.8).abs()<0.3,"aligned with zebra");
    for _ in 0..80{step(&mut w);}
    assert!((w.people[i].x-old).abs()<0.01,"still waiting at red");
    assert_eq!(w.people[i].leg,leg);
    assert_eq!(w.people[i].waited,0,"red isn't a failed route");
    phase(&mut w,k,210);
    let mut last=old;
    for _ in 0..100{
        step(&mut w);let x=w.people[i].x;
        assert!(x>=last-0.001,"walk must not reverse/oscillate");
        last=x;
    }
    assert!(last>cx+6.0,"crossed on the first green");
    for _ in 0..1500{if w.people[i].state==State::Inside&&w.people[i].place==job{break;}step(&mut w);}
    assert_eq!(w.people[i].place,job);
}

#[test]
fn repeated_conversations_cannot_hold_pedestrians_at_a_crossing(){
    let(mut w,k,home,job)=city();let(cx,cz)=w.map.center(k);
    let a=walker(&mut w,home,job);let b=walker(&mut w,home,job);
    // Reconstruct two legacy-save walkers stopped side by side at the curb.
    let path=vec![w.map.idx(21,20).unwrap() as u32,w.map.idx(39,20).unwrap() as u32];
    for(i,z) in [(a,cz+4.72),(b,cz+5.12)]{
        w.leave(i);
        w.people[i].state=State::Moving;
        w.people[i].ride=Ride::Foot;
        w.people[i].goal=job;w.people[i].act=Act::Work;
        w.people[i].path=path.clone();w.people[i].leg=1;
        w.people[i].x=cx-4.0;w.people[i].z=z;
        if !w.movers.contains(&(i as u32)){w.movers.push(i as u32);}
    }
    let (ah,bh)=(w.ph(a),w.ph(b));
    phase(&mut w,k,210);
    assert!(!w.greet(ah,bh,280),"don't start new chats in crossing");
    w.talks.insert(ah,(bh,w.tick,w.tick+280));
    w.talks.insert(bh,(ah,w.tick,w.tick+280));
    for _ in 0..105{step(&mut w);}
    assert!(!w.talks.contains_key(&ah)&&!w.talks.contains_key(&bh));
    assert!(w.people[a].x>cx+6.0&&w.people[b].x>cx+6.0,"both resumed without missing green");
}

#[test]
fn blocked_zebra_avoids_the_car_body_and_eventually_finishes_crossing(){
    let(mut w,k,home,job)=city();let(cx,cz)=w.map.center(k);
    let i=walker(&mut w,home,job);
    // Reproduce a vehicle's nose protruding into the crossing.
    let (carx,carz)=(cx-1.8,cz+6.75);
    w.traffic.vehicles.push(Vehicle{owner:Owner::City(1),x:carx,z:carz,heading:0.0,bay:None,trip:None,shown:(0.0,0.0,0)});
    for _ in 0..1200{if w.people[i].state==State::Moving&&w.people[i].x>cx-8.0{break;}step(&mut w);}
    phase(&mut w,k,210);
    let mut reached=false;
    for _ in 0..1100{
        step(&mut w);
        let p=&w.people[i];
        assert!(World::car_clearance((p.x,p.z),(carx,carz),0.0)>=-0.001,"pedestrian passed into car body at {},{}",p.x,p.z);
        if p.x>cx+6.5{reached=true;break;}
    }
    assert!(reached,"stalled at {},{} leg={} waited={}",w.people[i].x-cx,w.people[i].z-cz,w.people[i].leg,w.people[i].waited);
}

#[test]
fn being_on_another_street_does_not_permit_entering_a_red_crossing(){
    let(mut w,k,_,_)=city();let(cx,cz)=w.map.center(k);phase(&mut w,k,0);
    assert!(!w.pedestrian_signal_open((cx,cz-6.1),(cx,cz-5.9)));
    assert!(w.pedestrian_signal_open((cx,cz-5.9),(cx,cz-5.7)),"already across curb, continue");
}

#[test]
fn crowd_clears_intersection_with_diverse_turns_and_opposite_flows(){
    let (mut w,k,home,job)=city();
    let(cx,cz)=w.map.center(k);
    let north=w.place(kind::OFFICE,31,10,1,1.).unwrap();
    let south=w.place(kind::OFFICE,31,28,1,1.).unwrap();
    let goals=[north,job,south,home];
    let dirs=[(0.,-1.),(1.,0.),(0.,1.),(-1.,0.)];
    let mut ids=vec![];
    for arm in 0..4 {
        let incoming=dirs[arm];
        for n in 0..12 {
            // Each incoming approach has a real straight, left and right turn.
            let out=(arm+1+n%3)%4;
            let (x,z)=w.map.xz(k);
            let from=w.map.idx(x+incoming.0 as i32,z+incoming.1 as i32).unwrap();
            let dir=dirs[out];
            let to=w.map.idx(x+dir.0 as i32,z+dir.1 as i32).unwrap();
            let i=w.spawn(1,25.,true,0).unwrap();
            let p=&mut w.people[i];p.has_car=false;p.home=if out==3{home}else{0};p.state=State::Moving;p.ride=Ride::Foot;p.act=Act::Work;p.goal=goals[out];
            p.path=vec![from as u32,k as u32,to as u32];p.leg=1;
            let r=6.7+(n/2) as f32*0.8;let lane=4.35+(n%2) as f32*0.82;
            p.x=cx+incoming.0*r+incoming.1*lane;p.z=cz+incoming.1*r-incoming.0*lane;
            p.heading=(-incoming.0).atan2(-incoming.1);
            ids.push((i,out));
        }
    }
    phase(&mut w,k,210);
    let mut completed=std::collections::BTreeSet::new();
    let mut min_distance=f32::INFINITY;
    let mut elapsed=0;
    for _ in 0..1100{
        step(&mut w);elapsed+=1;
        for (a,&(i,_)) in ids.iter().enumerate(){
            let p=&w.people[i];
            if p.state!=State::Moving||!((p.x-cx).abs()<13.0&&(p.z-cz).abs()<13.0){continue;}
            for &(j,_) in &ids[a+1..]{
                let q=&w.people[j];
                if q.state!=State::Moving{continue;}
                min_distance=min_distance.min((p.x-q.x).hypot(p.z-q.z));
            }
        }
        for &(i,out) in &ids{
            let p=&w.people[i];let d=dirs[out];
            if p.leg>=2&&(p.x-cx)*d.0+(p.z-cz)*d.1>6.6 {completed.insert(i);}
        }
        if completed.len()==ids.len(){break;}
    }
    eprintln!("cleared: {}/{} in {elapsed} ticks; min separation {min_distance:.3} m",completed.len(),ids.len());
    assert!(min_distance>=0.49,"crossing residents overlapped by collision diameter: {min_distance}");
    for &(i,out) in &ids{if !completed.contains(&i){let p=&w.people[i];eprintln!("unresolved: id={i} out={out} x={:.2} z={:.2} leg={} waited={}",p.x-cx,p.z-cz,p.leg,p.waited);}}
    assert_eq!(completed.len(),ids.len());
}

#[test]
fn side_step_past_crossing_midpoint_does_not_make_walker_turn_back(){
    let(mut w,k,home,job)=city();let(cx,cz)=w.map.center(k);
    let i=walker(&mut w,home,job);
    w.leave(i);
    let p=&mut w.people[i];p.state=State::Moving;p.ride=Ride::Foot;p.goal=job;p.act=Act::Work;
    p.path=vec![w.map.idx(29,20).unwrap() as u32,k as u32,w.map.idx(31,20).unwrap() as u32];
    p.leg=1;p.x=cx+0.25;p.z=cz+3.75;p.heading=std::f32::consts::FRAC_PI_2;
    if !w.movers.contains(&(i as u32)){w.movers.push(i as u32);}
    // The resident has already passed the plane of the midpoint after
    // avoiding another body. The light changed meanwhile; a safe continuation
    // must not undo the progress and return to the old appointment point.
    phase(&mut w,k,345);
    step(&mut w);
    assert!(w.people[i].leg>=2,"walker targeted the midpoint again");
    assert!(w.people[i].x>cx+0.25,"walker turned back");
    for _ in 0..100{step(&mut w);}
    assert!(w.people[i].x>cx+6.0,"walker failed to clear road on red");
}

#[test]
fn crossing_approach_pavement_is_a_passage_not_a_chat_location(){
    let(mut w,k,_,_)=city();let(cx,cz)=w.map.center(k);
    let a=w.spawn(1,25.,true,0).unwrap(); let b=w.spawn(1,25.,true,0).unwrap();
    for (i,x) in [(a,cx-7.0),(b,cx-8.0)]{let p=&mut w.people[i];p.x=x;p.z=cz+4.8;p.ride=Ride::Foot;}
    assert!(!w.greet(w.ph(a),w.ph(b),100),"approach queue blocked by chat");
    w.people[a].x=cx-11.0;w.people[b].x=cx-12.0;
    assert!(w.greet(w.ph(a),w.ph(b),100),"ordinary pavement still permits chats");
}

#[test]
fn sidestepped_corner_walkers_keep_their_outgoing_direction_at_red(){
    // Left and right turns both use a paved corner as the point where
    // their zebra/sidewalk segments meet. Missing its exact coordinate
    // after a sidestep must not send a resident back through the crowd.
    for turn in [-1,1] {
        let(mut w,k,home,job)=city();let(cx,cz)=w.map.center(k);
        let i=walker(&mut w,home,job);w.leave(i);
        let lane=4.11+(moderton_engine::rng::hash(1)&255) as f32/255.0*1.44;
        let x=cx-turn as f32*lane;
        let z=cz+lane;
        let p=&mut w.people[i];p.state=State::Moving;p.ride=Ride::Foot;p.goal=job;p.act=Act::Work;
        p.path=vec![w.map.idx(29,20).unwrap() as u32,k as u32,w.map.idx(30,20+turn).unwrap() as u32];
        p.leg=1;p.x=x-turn as f32*0.8;p.z=z+turn as f32*0.24;
        p.heading=if turn==1 {0.0}else{std::f32::consts::PI};
        let old_z=p.z;
        if !w.movers.contains(&(i as u32)){w.movers.push(i as u32);}
        phase(&mut w,k,345);
        step(&mut w);
        assert!(w.people[i].leg>=2,"turn={turn}: walker returned to a corner already passed");
        assert!((w.people[i].z-old_z)*turn as f32>0.0,"turn={turn}: walker reversed");
    }
}

#[test]
fn a_walker_in_the_road_cannot_skip_a_turn_anchor(){
    let(mut w,k,home,job)=city();let(cx,cz)=w.map.center(k);
    let i=walker(&mut w,home,job);w.leave(i);
    let lane=4.11+(moderton_engine::rng::hash(1)&255) as f32/255.0*1.44;
    let p=&mut w.people[i];p.state=State::Moving;p.ride=Ride::Foot;p.goal=job;p.act=Act::Work;
    p.path=vec![w.map.idx(29,20).unwrap() as u32,k as u32,w.map.idx(30,19).unwrap() as u32];
    p.leg=1;p.x=cx+lane;p.z=cz+3.0;p.heading=0.;
    if !w.movers.contains(&(i as u32)){w.movers.push(i as u32);}
    phase(&mut w,k,345);
    step(&mut w);
    assert_eq!(w.people[i].leg,1,"roadway walker skipped the paved corner");
}

#[test]
fn passed_approach_anchor_does_not_make_walker_reverse_into_queue(){
    let(mut w,k,home,job)=city();let(cx,cz)=w.map.center(k);
    let i=walker(&mut w,home,job);w.leave(i);
    let lane=4.11+(moderton_engine::rng::hash(1)&255) as f32/255.0*1.44;
    let p=&mut w.people[i];p.state=State::Moving;p.ride=Ride::Foot;p.goal=job;p.act=Act::Work;
    p.path=vec![w.map.idx(28,20).unwrap() as u32,w.map.idx(29,20).unwrap() as u32,k as u32,w.map.idx(31,20).unwrap() as u32];
    p.leg=1;p.x=cx-12.0+0.9;p.z=cz+lane;p.heading=std::f32::consts::FRAC_PI_2;
    if !w.movers.contains(&(i as u32)){w.movers.push(i as u32);}
    phase(&mut w,k,0);
    let x=w.people[i].x;
    step(&mut w);
    assert!(w.people[i].leg>=2,"walker returned to the sidewalk anchor already passed");
    assert!(w.people[i].x>x,"walker reversed into approaching pedestrians");
    for _ in 0..100{step(&mut w);}
    assert!(w.people[i].x<cx-3.5,"still safely waiting for green");
    phase(&mut w,k,210);
    for _ in 0..100{step(&mut w);}
    assert!(w.people[i].x>cx+6.0,"cleared zebra after green");
}
