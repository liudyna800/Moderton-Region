use moderton_engine::{
    catalog::kind,
    map::terrain,
    signals::{signal_phase, SIGNAL_CYCLE},
    types::{Act,State,Ride},
    traffic::{Owner,Vehicle},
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
fn step(w:&mut World){w.update_people();w.tick+=1;}

fn trial(ox:f32,oz:f32,yaw:f32){
    let (mut w,k,home,job)=city();
    let(cx,cz)=w.map.center(k);
    let north=w.place(kind::OFFICE,31,10,1,1.).unwrap();
    let south=w.place(kind::OFFICE,31,28,1,1.).unwrap();
    let goals=[north,job,south,home];
    let dirs=[(0.,-1.),(1.,0.),(0.,1.),(-1.,0.)];
    let mut ids=vec![];
    for arm in 0..4 {
        let incoming=dirs[arm];
        for n in 0..24 {
            // Each incoming approach has a real straight, left and right turn.
            let out=(arm+1+n%3)%4;
            let (x,z)=w.map.xz(k);
            let from=w.map.idx(x+incoming.0 as i32,z+incoming.1 as i32).unwrap();
            let dir=dirs[out];
            let to=w.map.idx(x+dir.0 as i32,z+dir.1 as i32).unwrap();
            let i=w.spawn(1,25.,true,0).unwrap();
            let p=&mut w.people[i];p.has_car=false;p.home=if out==3{home}else{0};p.state=State::Moving;p.ride=Ride::Foot;p.act=Act::Work;p.goal=goals[out];
            p.path=vec![from as u32,k as u32,to as u32];p.leg=1;
            let r=6.7+n as f32*0.65;let lane=4.35;
            p.x=cx+incoming.0*r+incoming.1*lane;p.z=cz+incoming.1*r-incoming.0*lane;
            p.heading=(-incoming.0).atan2(-incoming.1);
            ids.push((i,out));
        }
    }
    // A stopped car nose partially occupies one zebra, leaving paths around it.
    w.traffic.vehicles.push(Vehicle{owner:Owner::City(1),x:cx+ox,z:cz+oz,heading:yaw,bay:None,trip:None,shown:(0.0,0.0,0)});
    w.traffic.vehicles.push(Vehicle{owner:Owner::City(1),x:cx-ox,z:cz-oz,heading:yaw,bay:None,trip:None,shown:(0.0,0.0,0)});
    assert!(ids.iter().all(|&(i,_)| {let p=&w.people[i]; World::car_clearance((p.x,p.z),(cx+ox,cz+oz),yaw)>=0.0 && World::car_clearance((p.x,p.z),(cx-ox,cz-oz),yaw)>=0.0}));
    phase(&mut w,k,210);
    let mut completed=std::collections::BTreeSet::new();
    let mut min_distance=f32::INFINITY;
    let mut elapsed=0;
    for _ in 0..2200{
        step(&mut w);elapsed+=1;
        for (a,&(i,_)) in ids.iter().enumerate(){
            let p=&w.people[i];
            if p.state!=State::Moving||!((p.x-cx).abs()<13.0&&(p.z-cz).abs()<13.0){continue;}
            assert!(World::car_clearance((p.x,p.z),(cx+ox,cz+oz),yaw)>=-0.001);
            assert!(World::car_clearance((p.x,p.z),(cx-ox,cz-oz),yaw)>=-0.001);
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
fn green_crowd_walks_around_two_stopped_cars_across_zebras(){
    trial(0.,5.5,std::f32::consts::FRAC_PI_2);
    trial(0.,6.75,0.);
}
