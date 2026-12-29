//! Transport invariants on the actual quick-start generation entry point.
use moderton_engine::{
    map::DIRS, signals::{signalized, signal_phase, vehicle_signal, pedestrian_signal, Signal},
    traffic::PARKING, types::{Act,State,Ride}, world::World,
};

fn check_street_route(w:&mut World, a:usize,b:usize) {
    let route=w.roads.route(&w.map,a,b).expect("connected front doors have a street route");
    assert_eq!(route.first().copied(),Some(a as u32));
    assert_eq!(route.last().copied(),Some(b as u32));
    for pair in route.windows(2) {
        let (mut x, mut z)=w.map.xz(pair[0] as usize);
        let (ex,ez)=w.map.xz(pair[1] as usize);
        assert!(x==ex || z==ez,"compressed route must remain on cardinal grid");
        let (dx,dz)=((ex-x).signum(),(ez-z).signum());
        while (x,z)!=(ex,ez) {
            x+=dx; z+=dz;
            assert!(w.map.road[w.map.idx(x,z).unwrap()],"route traverses an unpaved cell");
        }
    }
}

#[test]
fn generated_streets_keep_civilian_entrances_connected_and_signals_conflict_free() {
    for seed in [7,19,42] {
        let mut w=World::new(192,seed);
        w.cfg.auto_growth=false; w.cfg.auto_war=false;
        assert_eq!(w.populate(1,2,300),2);
        assert_eq!(w.population,600);
        assert!(!w.roads.dirty,"generation must finish with the actual current graph");
        let mut counts=[0usize;5];
        for (k,&road) in w.map.road.iter().enumerate() {
            assert_eq!(road,w.roads.net[k]!=0,"map and graph agree at {k}");
            if !road {continue;}
            let n=w.map.road_mask(k).count_ones() as usize;
            counts[n]+=1;
            assert_eq!(signalized(&w.map,k),n>=3);
            if n>=3 {
                let (x,z)=w.map.xz(k);
                for tick in [0,80,105,185,210,340] {
                    let phase=signal_phase(tick,x,z);
                    let greens=[vehicle_signal(phase,true),vehicle_signal(phase,false),pedestrian_signal(phase)];
                    assert!(greens.into_iter().filter(|v|*v==Signal::Green).count()<=1);
                }
            }
        }
        let by_city:Vec<Vec<usize>>=w.cities.iter().map(|c|c.buildings.iter().filter_map(|&i|{
            let b=&w.buildings[i as usize];
            (b.alive&&b.progress>=1.).then_some(b.access as usize)
        }).collect()).collect();
        let mut checks=0;
        for accesses in &by_city {
            let first=accesses[0];
            for &access in accesses {check_street_route(&mut w,first,access);checks+=1;}
        }
        for b in w.buildings.iter().filter(|b|b.alive&&b.progress>=1.) {
            let cell=b.access as usize;
            let (x,z)=w.map.xz(cell);
            let (dx,dz)=DIRS[b.side as usize];
            let (nextx,nextz)=(x-dx,z-dz);
            assert!(nextx>=b.x as i32 && nextx<(b.x+b.w as u16) as i32
                &&nextz>=b.z as i32&&nextz<(b.z+b.d as u16) as i32,
                "building entrance side must face an actual adjacent road");
        }
        for car in &w.traffic.vehicles {
            let k=w.map.at(car.x,car.z).expect("finite parking coordinates");
            assert!(!w.map.road[k]);
            assert_ne!(w.map.building[k],0);
            let b=&w.buildings[(w.map.building[k]-1) as usize];
            assert_eq!(w.def(b).style,PARKING);
            assert!(w.map.road[b.access as usize]);
            assert!(car.bay.is_some());
        }
        assert!(w.traffic.vehicles.len()>0);
        let save=w.save();let loaded=World::load(&save).unwrap();
        assert!(save==loaded.save());
        eprintln!("seed={seed} degree={counts:?}, access routes={checks} vehicles={}",w.traffic.vehicles.len());
    }
}

fn check_commuters(seed:u32, count:usize, required_early:usize) {
    let mut w=World::new(192,seed);
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    assert_eq!(w.populate(1,1,500),1);
    let mut drivers=Vec::new();
    for (i,p) in w.people.iter().enumerate() {
        if !p.alive||!p.has_car||p.home==0||p.job==0||p.home==p.job {continue;}
        let (Some(a),Some(b))=(w.b(p.home),w.b(p.job))else{continue};
        let (ax,az)=w.map.xz(a.access as usize);
        let (bx,bz)=w.map.xz(b.access as usize);
        if (ax-bx).abs()+(az-bz).abs()>=10 {
            drivers.push((i,p.job));
        }
    }
    drivers.truncate(count);
    let distances=drivers.iter().map(|&(i,job)| {
      let a=w.b(w.people[i].home).unwrap().access as usize;
      let b=w.b(job).unwrap().access as usize;
      w.roads.route(&w.map,a,b).unwrap().windows(2).map(|p| {
         let (ax,az)=w.map.xz(p[0] as usize);let (bx,bz)=w.map.xz(p[1] as usize);
         (ax-bx).abs()+(az-bz).abs()
      }).sum::<i32>()
    }).collect::<Vec<_>>();
    eprintln!("seed {seed} route distance cells: {distances:?} total={}",distances.iter().sum::<i32>());
    assert!(drivers.len()>=3,"need real car owners with longer trips");
    for &(i,work) in &drivers {w.go(i,work,Act::Work);}
    let mut aboard=vec![false;drivers.len()];let mut arrived=vec![false;drivers.len()];
    let mut arrival_ticks=vec![0;drivers.len()];
    // Observe actual movement, not just a destination flag. Allow a full
    // signal cycle or parking queue, but reject prolonged stationary trips.
    let mut previous=drivers.iter().map(|&(i,_)|(w.people[i].x,w.people[i].z)).collect::<Vec<_>>();
    let mut stationary=vec![0;drivers.len()];
    let mut last_step=drivers.iter().map(|&(i,_)| {let p=&w.people[i];(p.x,p.z,p.state,p.ride)}).collect::<Vec<_>>();
    let (mut max_foot,mut max_car)=(0.0f32,0.0f32);
    for t in 0..7200 {
        if t==300 {let bytes=w.save();w=World::load(&bytes).unwrap();assert!(bytes==w.save());}
        w.update_people();w.tick+=1;
        for (n,&(i,work)) in drivers.iter().enumerate() {
            let p=&w.people[i];
            assert!(p.x.is_finite()&&p.z.is_finite());
            let (ox,oz,old_state,old_ride)=last_step[n];
            // Indoor entry/departure and boarding change representation. Within
            // an actual continuous outdoor walking/driving stage, however, the
            // resident cannot skip a street segment as a planner shortcut.
            if !arrived[n] && p.state==old_state && p.ride==old_ride && p.state==State::Moving {
                let step=(p.x-ox).hypot(p.z-oz);
                match p.ride {
                    Ride::Foot=>{max_foot=max_foot.max(step);assert!(step<=0.75,"seed {seed}: pedestrian {i} jumped {step}m in one update");},
                    Ride::Car=>{max_car=max_car.max(step);assert!(step<=1.6,"seed {seed}: driver {i} jumped {step}m in one update");},
                    _=>{},
                }
            }
            last_step[n]=(p.x,p.z,p.state,p.ride);
            aboard[n]|=p.ride==Ride::Car;
            if !arrived[n] && p.state==State::Inside&&p.place==work {arrived[n]=true;arrival_ticks[n]=t+1;}
        }
        if t%600==599 {
            for (n,&(i,_)) in drivers.iter().enumerate() {
                if arrived[n] {continue;}
                let p=&w.people[i];
                let moved=(p.x-previous[n].0).hypot(p.z-previous[n].1);
                stationary[n]=if moved<0.3 {stationary[n]+600}else{0};
                assert!(stationary[n]<=1200,"commuter {i} remained stationary for {} ticks",stationary[n]);
                previous[n]=(p.x,p.z);
            }
        }
        if arrived.iter().all(|a|*a) {break;}
    }
    let aboard_count=aboard.iter().filter(|&&v|v).count();
    let arrivals=arrived.iter().filter(|&&v|v).count();
    eprintln!("seed={seed} commuters={} aboard={aboard_count} arrived={arrivals} ticks={arrival_ticks:?}, by3600={} max_steps=(foot {max_foot:.3}, car {max_car:.3})",drivers.len(),arrival_ticks.iter().filter(|&&t|t>0&&t<=3600).count());
    assert!(aboard_count>=1,"at least one real commuter drove");
    eprintln!("remaining={:?}",drivers.iter().enumerate().filter(|(n,_)|!arrived[*n]).map(|(_, &(i,work))| (i,w.people[i].state,w.people[i].ride,w.people[i].goal,work,w.people[i].waited)).collect::<Vec<_>>());
    assert_eq!(arrivals,drivers.len(),"every selected commuter must reach work within the bounded test window");
    assert!(arrival_ticks.iter().filter(|&&t|t>0&&t<=3600).count()>=required_early,"most of the selected drivers must retain the original trip deadline");
    // Direct street distance is measured in 12-metre cells. A generous
    // 150 ticks per cell accounts for two walking/parking stages, plus
    // 2500 for boarding and signal queues on these actual mixed trips.
    for (&ticks,&distance) in arrival_ticks.iter().zip(&distances) {
        assert!(ticks<=2500+150*distance as usize,"commute exceeded route-scaled deadline");
    }
}

#[test]
fn generated_city_commuters_continue_after_save_reload() {
    check_commuters(7,12,9);
}

#[test]
fn generated_city_commutes_across_different_seeds_are_physical() {
    check_commuters(19,6,4);
    check_commuters(42,6,4);
}

#[test]
fn generated_connected_quarters_keep_ordinary_street_routes_direct() {
    // A road graph can be connected and still have awful detours if its
    // original street sections are severed. Measure real building-to-building
    // routes against their cardinal displacement, not exact grid patterns.
    for seed in [7,31,83] {
        for flat in [true,false] {
            let mut w=World::new(if flat {128}else{256},seed);
            w.cfg.auto_growth=false;w.cfg.auto_war=false;
            if flat {w.map.kind.fill(moderton_engine::map::terrain::GRASS);w.map.height.fill(4.);}
            let expected=if flat {1}else{6};
            assert_eq!(w.populate(if flat {1}else{2},if flat {1}else{3},900),expected);
            let mut extra=Vec::new();let mut stretch=Vec::new();
            for k in 0..w.cities.len(){
                let access=w.buildings.iter().filter(|b|b.alive&&b.city as usize==k+1)
                    .map(|b|b.access as usize).collect::<Vec<_>>();
                for ai in 0..access.len(){for bi in ai+1..access.len(){
                    let(a,b)=(access[ai],access[bi]);let(ax,az)=w.map.xz(a);let(bx,bz)=w.map.xz(b);
                    let direct=(ax-bx).abs()+(az-bz).abs();
                    // Stable sample of near and far pairs without quadratic
                    // runtime on all six cities. Ignore tiny 1-cell journeys.
                    if direct<6||(ai*13+bi*17)%7!=0{continue;}
                    let path=w.roads.route(&w.map,a,b).expect("connected access pair");
                    let actual=path.windows(2).map(|p|{
                        let (ax,az)=w.map.xz(p[0] as usize);let(bx,bz)=w.map.xz(p[1] as usize);
                        (ax-bx).abs()+(az-bz).abs()
                    }).sum::<i32>();
                    assert!(actual>=direct);
                    stretch.push(actual as f32/direct as f32);extra.push(actual-direct);
                }}
            }
            assert!(stretch.len()>=300,"enough real route pairs");
            stretch.sort_by(f32::total_cmp);extra.sort_unstable();let p90=stretch.len()*9/10;
            eprintln!("seed {seed} flat={flat} pairs={} p90 stretch {:.3} excess {} cells",stretch.len(),stretch[p90],extra[p90]);
            // Purposeful bends/large quarters are allowed. Avoid the very
            // long alternate routes seen after cutting the old square edges.
            assert!(stretch[p90]<=1.55&&extra[p90]<=8,"seed {seed} flat={flat}: ordinary entrance routes detour too far");
        }
    }
}
