use moderton_engine::{world::World,types::{Act,State},catalog::{Role,kind},map::terrain,signals::{signal_phase,SIGNAL_CYCLE},types::Ride};
#[test]
fn foot_commuters_on_irregular_city() {
 for seed in [7,19,42] {
  let mut w=World::new(192,seed);w.cfg.auto_growth=false;w.cfg.auto_war=false;
  assert_eq!(w.populate(1,1,500),1);
  let group:Vec<_>=w.people.iter().enumerate().filter(|(_,p)|p.alive&&p.home!=0&&p.job!=0&&p.job!=p.home&&w.b(p.job).is_some_and(|b|matches!(w.def(b).role,Role::Producer|Role::Shop|Role::Meal|Role::School|Role::Hospital|Role::CityHall|Role::Home))).take(40).map(|(i,p)|(i,p.job)).collect();
  for &(i,job) in &group {w.people[i].has_car=false;w.go(i,job,Act::Work);}
  let start=w.tick;let mut arrived=std::collections::BTreeSet::new();
  for _ in 0..7200{
    w.update_people();w.tick+=1;
    for &(i,goal) in &group {if w.people[i].state==State::Inside&&w.people[i].place==goal{arrived.insert(i);}}
    if arrived.len()==group.len(){break;}
  }
  eprintln!("seed {seed} arrived {}/{} ticks {}",arrived.len(),group.len(),w.tick-start);
  for &(i,goal) in &group{if !arrived.contains(&i){let p=&w.people[i];eprintln!("miss {i}: state {:?}, goal {} want {}, x {:.2} z {:.2} leg {} wait {} path {:?}",p.state,p.goal,goal,p.x,p.z,p.leg,p.waited,p.path);}}
  assert_eq!(arrived.len(),group.len());
 }
}

fn junction_city(corner:bool)->(World,usize,u32,u32){
    let mut w=World::new(128,42);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.0);
    let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    w.draw_road(if corner{30}else{10},20,60,20);w.draw_road(30,10,30,20);w.roads.rebuild(&w.map);
    let cell=w.map.idx(30,20).unwrap();
    let home=w.place(kind::HOUSE,if corner{31}else{21},if corner{13}else{21},1,1.0).unwrap();
    let job=w.place(kind::OFFICE,39,21,1,1.0).unwrap();
    (w,cell,home,job)
}
fn phase(w:&mut World,k:usize,t:u32){
    let(x,z)=w.map.xz(k);let old=signal_phase(w.tick,x,z);
    w.tick+=(SIGNAL_CYCLE+t-old)%SIGNAL_CYCLE;
}
fn step(w:&mut World){w.update_people();w.tick+=1;}

fn junction_crowd(corner:bool){
    let (mut w,k,home,job)=junction_city(corner);
    let(cx,cz)=w.map.center(k);
    let north=if corner{home}else{w.place(kind::OFFICE,31,10,1,1.).unwrap()};
    let goals=[north,job,home]; let arms=if corner{2}else{3};
    let dirs=[(0.,-1.),(1.,0.),(-1.,0.)];
    let mut ids=vec![];
    for arm in 0..arms {
        let incoming=dirs[arm];
        for n in 0..32 {
            // Both opposing turns at a corner, or all three directions at a T.
            let out=(arm+1+n%(arms-1))%arms;
            let (x,z)=w.map.xz(k);
            let from=w.map.idx(x+incoming.0 as i32,z+incoming.1 as i32).unwrap();
            let dir=dirs[out];
            let to=w.map.idx(x+dir.0 as i32,z+dir.1 as i32).unwrap();
            let i=w.spawn(1,25.,true,0).unwrap();
            let p=&mut w.people[i];p.has_car=false;p.home=if goals[out]==home{home}else{0};p.state=State::Moving;p.ride=Ride::Foot;p.act=Act::Work;p.goal=goals[out];
            p.path=vec![from as u32,k as u32,to as u32];p.leg=1;
            let r=6.7+n as f32*0.65;let lane=4.35;
            p.x=cx+incoming.0*r+incoming.1*lane;p.z=cz+incoming.1*r-incoming.0*lane;
            p.heading=(-incoming.0).atan2(-incoming.1);
            ids.push((i,out));
        }
    }
    phase(&mut w,k,0);
    let mut completed=std::collections::BTreeSet::new();
    let mut min_distance=f32::INFINITY;
    let mut elapsed=0;
    for _ in 0..2200{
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
fn ninety_six_residents_clear_three_way_crossing_from_red(){junction_crowd(false);}
#[test]
fn sixty_four_residents_clear_unsignalized_corner(){junction_crowd(true);}
