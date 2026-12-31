//! Civilian-only crosswalk QA: real destination routing and long opposing
//! approach queues at one intersection, including a narrow obstructed exit.
use moderton_engine::{
    catalog::kind, map::{terrain, Map}, signals::{pedestrian_signal,signal_phase,Signal},
    traffic::{Owner,Vehicle}, types::{Act,Handle,Ride,State}, world::World,
};

const X:i32=42;
const Z:i32=36;
fn step(w:&mut World){w.update_people();w.tick+=1;}
fn scene(seed:u32)->(World,usize,[[Handle;2];2]){
    let mut w=World::new(128,seed);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    w.cfg.auto_war=false;w.cfg.auto_growth=false;
    let c=w.add_country().unwrap();w.found_city(c,89,89,0).unwrap();
    w.tick=11*w.hour_ticks();
    w.draw_road(16,Z,72,Z);w.draw_road(X,17,X,56);w.roads.rebuild(&w.map);
    let se=w.place(kind::OFFICE,52,Z+1,1,1.).unwrap();
    let sw=w.place(kind::OFFICE,30,Z+1,1,1.).unwrap();
    let ne=w.place(kind::OFFICE,52,Z-2,1,1.).unwrap();
    let nw=w.place(kind::OFFICE,30,Z-2,1,1.).unwrap();
    let k=w.map.idx(X,Z).unwrap();
    let phase=signal_phase(w.tick,X,Z);
    w.tick+=(360+210-phase)%360;
    (w,k,[[sw,se],[nw,ne]])
}
fn road_body(map:&Map,p:(f32,f32))->bool {
    let Some(k)=map.at(p.0,p.1)else{return false};if !map.road[k]{return false}
    let (x,z)=map.center(k);let u=p.0-x;let v=p.1-z;let a=u.abs();let b=v.abs();
    if a<3.6&&b<3.6{return true}
    if a>=5.2&&b>=3.6||b>=5.2&&a>=3.6{return false}
    let m=map.road_mask(k);
    let h=m&if u>0.{2}else{8}!=0;let q=m&if v>0.{4}else{1}!=0;
    if a<3.6{return q}if b<3.6{return h}
    h&&q&&a<5.2&&b<5.2&&(a-5.2).powi(2)+(b-5.2).powi(2)>1.6f32.powi(2)
}
#[derive(Clone,Copy)]
struct Trip { i:usize, goal:Handle, direction:f32, side:f32 }
fn snapshot(w:&World,ids:&[Trip])->Vec<(u32,State,u32,usize,u16,f32,f32)> {
    ids.iter().map(|t|{let p=&w.people[t.i];(w.ph(t.i),p.state,p.goal,p.path.len(),p.leg,p.x,p.z)}).collect()
}
fn stress(n:usize,pinch:bool){
    let (mut w,k,ends)=scene(731+n as u32);
    let (cx,cz)=w.map.center(k);
    let car=(cx+9.3,cz+5.83);
    if pinch {
        // The exit remains walkable beside a car whose body narrows the
        // sidewalk. Immediately beyond the apron is water, not an imaginary
        // alternate pavement or a removable blocker.
        w.traffic.vehicles.push(Vehicle{owner:Owner::City(1),x:car.0,z:car.1,heading:std::f32::consts::FRAC_PI_2,bay:None,trip:None,shown:(0.,0.,0)});
        for x in X+1..=X+4{
            let k=w.map.idx(x,Z+1).unwrap();w.map.kind[k]=terrain::SHALLOW;
        }
    }
    let mut trips=Vec::new();
    for (s,dests) in ends.into_iter().enumerate(){
        let side=if s==0{1.}else{-1.};
        for (a,sign) in [1.,-1.].into_iter().enumerate(){
            let goal=dests[1-a];
            assert!(w.map.xz(w.b(goal).unwrap().access as usize).0*sign as i32>X*sign as i32);
            for j in 0..n/4 {
                let i=w.spawn(1,27.,j%2==0,(i32::try_from(trips.len()).unwrap()+50_000)as u32).unwrap();
                let p=&mut w.people[i];
                // Distinct 0.70 m slots in two real approach rows; after
                // initialization normal movement alone owns the coordinates.
                p.x=cx-sign*(14.3+(j/2)as f32*0.70);
                p.z=cz+side*(4.44+(j%2)as f32*0.72);
                p.heading=sign*std::f32::consts::FRAC_PI_2;
                p.seed=(i as u32+7)*3+1;p.has_car=false;p.job=goal;p.home=dests[a];
                w.go(i,goal,Act::Work);
                assert_eq!(w.people[i].goal,goal);
                assert!(w.people[i].path.contains(&(k as u32)), "ordinary route bypassed the tested crossing");
                trips.push(Trip{i,goal,direction:sign,side});
            }
        }
    }
    let population=w.population;
    let mut arrived=vec![false;n];
    let mut crossed=vec![false;n];
    let mut moved=vec![0u32;n];
    let mut max_wait=0u32;
    let mut gap=f32::INFINITY;
    let mut max_step=0f32;
    let mut all_phases=Vec::new();
    let mut crossed_count=0;
    let mut arrived_count=0;
    let mut illegal_red=0;
    let mut car_gap=f32::INFINITY;
    let mut frame=0;
    let started=std::time::Instant::now();
    for t in 0..5200 {
        frame=t+1;
        if t==275 {
            let before=snapshot(&w,&trips);
            w=World::load(&w.save()).unwrap();
            assert_eq!(before,snapshot(&w,&trips),"reload changed pedestrians or routes");
        }
        let light=pedestrian_signal(signal_phase(w.tick,X,Z));
        let old=snapshot(&w,&trips);
        step(&mut w);
        let mut near=Vec::<(f32,f32)>::new();
        for (a,trip) in trips.iter().enumerate(){
            let p=&w.people[trip.i];
            assert!(p.alive&&p.x.is_finite()&&p.z.is_finite());
            if p.state==State::Inside&&p.place==trip.goal&&!arrived[a]{
                arrived[a]=true;arrived_count+=1;
            }
            if (p.x-cx)*trip.direction>6.8&&!crossed[a]{
                crossed[a]=true;crossed_count+=1;
            }
            if p.state!=State::Moving||p.ride!=Ride::Foot||arrived[a]{continue}
            let cell=w.map.at(p.x,p.z).expect("outside terrain");
            assert!(w.map.road[cell]||!w.map.is_water(cell),"water crossing without roadway");
            let previous=(old[a].5,old[a].6);
            let now=(p.x,p.z);
            let in_junction=(p.x-cx).abs()<=6.0&&(p.z-cz).abs()<=6.0;
            if old[a].1==State::Moving {
                let stride=(p.x-previous.0).hypot(p.z-previous.1);max_step=max_step.max(stride);
                if light==Signal::Red&&in_junction&&!road_body(&w.map,previous)&&road_body(&w.map,now){
                    illegal_red+=1;
                }
                // Consecutive eligible non-motion within the approach.
                // A red-light wait on safe pavement is legal and pauses it.
                if (p.x-cx).abs()<=13.0&&(p.z-cz).abs()<6.05
                    &&p.goal==trip.goal {
                    if stride>0.012{moved[a]=0}
                    else if light==Signal::Green||road_body(&w.map,now){moved[a]+=1;}
                    max_wait=max_wait.max(moved[a]);
                }
            }
            if pinch {car_gap=car_gap.min(World::car_clearance(now,car,std::f32::consts::FRAC_PI_2));}
            if (p.x-cx).abs()<16.0&&(p.z-cz).abs()<7.0{
                for &(x,z) in &near{gap=gap.min((p.x-x).hypot(p.z-z));}
                near.push(now);
            }
        }
        assert_eq!(w.population,population);
        if signal_phase(w.tick,X,Z)==340 {all_phases.push((frame,crossed_count,arrived_count));}
        if arrived_count==n{break}
    }
    for (a,t) in trips.iter().enumerate().filter(|(a,_)|!arrived[*a]).take(12) {
        let p=&w.people[t.i];
        eprintln!("unresolved actor={} side={} crossed={} state={:?} goal={} leg={}/{} xyz=({:.2},{:.2}) waited={}",t.i,t.side,crossed[a],p.state,p.goal,p.leg,p.path.len(),p.x-cx,p.z-cz,p.waited);
    }
    eprintln!("watch QA n={n} pinch={pinch} crossed={crossed_count}/{n} arrived={arrived_count}/{n} ticks={frame} eligible_idle_ticks={max_wait} min_distance_m={gap:.4} max_step_m={max_step:.4} illegal_red_entries={illegal_red} car_gap_m={car_gap:.4} phases={all_phases:?} wall_ms={:.1}",started.elapsed().as_secs_f64()*1000.);
    assert!(gap>=0.49,"people overlapped at crossing: {gap}");
    assert!(max_step<=0.301,"movement jumped: {max_step}");
    assert_eq!(illegal_red,0,"entered a controlled roadway on red");
    if pinch {assert!(car_gap>=-0.001,"walked into a vehicle: {car_gap}");}
    assert_eq!(crossed_count,n,"some residents never cleared the approaching crossing");
    assert_eq!(arrived_count,n,"arrival must be into the actual destination");
}
#[test]fn ninety_six_real_routes_in_both_directions(){stress(96,false);}
#[test]fn one_hundred_sixty_real_routes_in_both_directions(){stress(160,false);}
#[test]fn two_hundred_forty_real_routes_cross_a_pinched_curb_after_reload(){stress(240,true);}
