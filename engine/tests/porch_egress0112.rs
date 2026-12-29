//! A packed but non-overlapping, saved queue on the legal exterior apron.
//! Door reservations alone cannot clear a pedestrian standing in the launch lane.
use moderton_engine::{catalog::kind,map::{terrain,DIRS},types::{Act,State},world::World};
use std::collections::BTreeSet;

#[test]
fn physical_outflow_is_not_starved_by_a_tight_incoming_crowd(){
  for south in [false,true]{
    let mut w=World::new(128,13);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
    w.draw_road(8,20,60,20);w.roads.rebuild(&w.map);
    w.tick=11*w.hour_ticks();
    let room=w.place(kind::OFFICE,34,if south{18}else{21},1,1.).unwrap();
    let home=w.place(kind::HOUSE,45,21,1,1.).unwrap();
    let mut leaving=Vec::new();let mut joining=Vec::new();
    for k in 0..14{let i=w.spawn(1,30.,true,k).unwrap();let p=&mut w.people[i];p.home=home;p.has_car=false;w.put_inside(i,room,Act::Work,10000);w.go(i,home,Act::Home);leaving.push(i);}
    let first=w.indoor_journeys[&w.ph(leaving[0])].end;
    while w.tick+1<first {w.tick+=1;w.update_people();}
    let b=w.b(room).unwrap();let front=w.door_approach(b);let (nx,nz)=DIRS[b.side as usize];let (nx,nz)=(nx as f32,nz as f32);let(tx,tz)=(-nz,nx);let access=b.access;
    // A dense group has converged on the shared final porch leg.
    // Everyone fits without intersecting neighbours, but their directions conflict.
    for row in 0..3 {for col in -4..=4{
       let i=w.spawn(1,31.,true,(row*20+col+100)as u32).unwrap();let p=&mut w.people[i];p.job=room;p.home=home;p.has_car=false;p.goal=room;p.act=Act::Work;p.path=vec![access];p.leg=2;
       let (t,n)=(col as f32*0.53+if row%2==0{0.265}else{0.},row as f32*0.50-0.26);
       (p.x,p.z)=(front.0+tx*t+nx*n,front.1+tz*t+nz*n);joining.push(i);
    }}
    let mut closest = f32::INFINITY;
    let pop=w.population;let ids:Vec<_>=leaving.iter().chain(&joining).copied().collect();
    let mut entered=BTreeSet::new();let mut left=BTreeSet::new();
    for step in 0..350{
       let before:Vec<_>=ids.iter().map(|&i|{let p=&w.people[i];(p.state,p.x,p.z)}).collect();
       if step==45 {let s=w.save();w=World::load(&s).unwrap();assert_eq!(s,w.save());}
       w.tick+=1;w.update_people();
       for (n,&i) in ids.iter().enumerate(){let p=&w.people[i];let (s,x,z)=before[n];
           if s==State::Moving&&p.state==State::Moving{assert!((p.x-x).hypot(p.z-z)<=0.301,"no jumping {i}");}
       }
       for (j,&i) in ids.iter().enumerate() {
           let p=&w.people[i];if p.state!=State::Moving {continue;}
           for &k in &ids[j+1..] {let q=&w.people[k];if q.state==State::Moving{closest=closest.min((p.x-q.x).hypot(p.z-q.z));}}
       }
       for &i in &leaving {if w.people[i].place!=room{left.insert(i);}}
       for &i in &joining {if w.people[i].state==State::Inside&&w.people[i].place==room{entered.insert(i);}}
       if left.len()==leaving.len() && entered.len()==joining.len(){break;}
    }
    eprintln!("south {south} left {} of {} arrived {} of {}",left.len(),leaving.len(),entered.len(),joining.len());
    assert_eq!(left.len(),leaving.len(),"all queued departures must physically leave, even with arriving workers on the apron");
    assert!(closest>=0.49,"no clipping through the crowd: minimum {closest}");
    assert!(entered.len()>0);assert_eq!(w.population,pop);
  }
}
