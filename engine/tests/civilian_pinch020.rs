//! Four real starting streets and four real work destinations, dense streamed
//! arrivals, two parked footprints pinching the receiving bank, live signals.
use moderton_engine::{catalog::kind,map::terrain,signals::{signal_phase,SIGNAL_CYCLE},
    traffic::{Owner,Vehicle},types::{Act,Ride,State},world::World};

#[test]
fn four_approaches_clear_two_pinched_landings_under_normal_route_planner(){
    let mut w=World::new(128,1623);
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
    w.draw_road(10,25,52,25);w.draw_road(30,10,30,43);w.roads.rebuild(&w.map);
    let k=w.map.idx(30,25).unwrap();let(cx,cz)=w.map.center(k);
    let dirs=[(0.,-1.),(1.,0.),(0.,1.),(-1.,0.)];
    let destinations=[(31,12),(43,26),(31,36),(15,26)].map(|(x,z)|w.place(kind::OFFICE,x,z,1,1.).unwrap());
    // These bodies are downstream of the crossing, not on top of the
    // queue's initial bodies. A usable path is left around each bumper.
    for z in 20..=30{for x in 25..=35{
        let j=w.map.idx(x,z).unwrap();if !w.map.road[j]&&w.map.building[j]==0{w.map.kind[j]=terrain::SHALLOW;}
    }}
    let obstacles=[(cx+5.85,cz+7.12,0.0),(cx-5.85,cz-7.12,0.0)];
    for &(x,z,heading) in &obstacles{
        w.traffic.vehicles.push(Vehicle{owner:Owner::City(1),x,z,heading,bay:None,trip:None,shown:(0.,0.,0)});
    }
    let mut ids=vec![];
    for arm in 0..4{
        let(dirx,dirz)=dirs[arm];
        for row in 0..18{
            for col in 0..2{
                let out=(arm+1+(row+col)%3)%4;
                let dest=destinations[out];
                let seed=100+(arm*36+row*2+col) as u32;
                let i=w.spawn(1,29.,col==0,seed).unwrap();
                let c=&mut w.people[i];c.has_car=false;c.job=dest;c.ride=Ride::Foot;
                let radial=17.4+row as f32*0.64;let lane=4.31+0.76*col as f32;
                c.x=cx+dirx*radial+dirz*lane;c.z=cz+dirz*radial-dirx*lane;
                c.heading=(-dirx).atan2(-dirz);
                w.go(i,dest,Act::Work);
                assert_eq!(w.people[i].goal,dest);
                assert!(w.people[i].path.contains(&(k as u32)),"real itinerary must include this crossing: {:?}",w.people[i].path);
                ids.push((i,out));
            }
        }
    }
    // Deliberately block the first 40 ticks by signal to distinguish dynamic
    // permission from a permanently stuck body; do not skip simulation time.
    w.tick=11*w.hour_ticks();let(x,z)=w.map.xz(k);
    w.tick+=(SIGNAL_CYCLE+170-signal_phase(w.tick,x,z))%SIGNAL_CYCLE;
    let start=w.tick;let mut gap=f32::MAX;let mut budget=0.0f32;
    let mut reached=vec![false;ids.len()];let mut first=0;let mut penultimate=0;
    for elapsed in 1..=4500{
        let old:Vec<_>=ids.iter().map(|&(i,_)|(w.people[i].x,w.people[i].z)).collect();
        w.update_people();
        for (a,&(i,out)) in ids.iter().enumerate(){
            let p=&w.people[i];
            if reached[a]||p.state!=State::Moving{continue;}
            let pos=(p.x,p.z);
            let step=(p.x-old[a].0).hypot(p.z-old[a].1);
            budget=budget.max(step);
            assert!(w.pedestrian_signal_open(old[a],pos),"entered red at t={elapsed} i={i}");
            for &(x,z,yaw) in &obstacles{assert!(World::car_clearance(pos,(x,z),yaw)>=-0.001);}
            for &(j,_) in &ids[a+1..]{
                let q=&w.people[j];if q.state==State::Moving{gap=gap.min((p.x-q.x).hypot(p.z-q.z));}
            }
            let(dirx,dirz)=dirs[out];
            if (p.x-cx)*dirx+(p.z-cz)*dirz>13.0{
                reached[a]=true;
                let n=reached.iter().filter(|&&v|v).count();
                if n==1{first=elapsed;}if n==ids.len()-1{penultimate=elapsed;}
            }
        }
        w.tick+=1;if reached.iter().all(|&v|v){break;}
    }
    let n=reached.iter().filter(|&&v|v).count();
    eprintln!("CIVILIAN_PINCH reached={n}/{} first={first} penultimate={penultimate} ticks={} min_gap_m={gap:.5} max_step_m={budget:.5}",ids.len(),w.tick-start);
    assert!(gap>=0.499);assert!(budget<=0.3005);
    assert_eq!(n,ids.len(),"a pedestrian never reached the assigned, open, downstream pavement");
}
