use moderton_engine::{world::World, types::{State,Ride}};
use std::time::Instant;
#[derive(Clone, Copy, Default)]
struct Sample { goal: u32,x:f32,z:f32,dx:f32,dz:f32, moving:bool, stationary:u32 }
fn main(){
    let mut w=World::new(384,7);w.cfg.auto_war=false;w.cfg.auto_growth=false;
    assert_eq!(w.populate(1,6,900),6);assert_eq!(w.population,5400);
    let mut previous=vec![Sample::default();w.people.len()];
    let mut steps=0u64;let mut reversals=0u64;let mut sharp=0u64;let mut still=0u64;let mut long=0u64;let mut longest=0u32;let mut travel=0f64;
    let time=Instant::now();
    for _ in 0..5400{
      w.step();
      for (i,p) in w.people.iter().take(previous.len()).enumerate(){
        let old=previous[i];
        let moving=p.alive&&p.state==State::Moving&&p.ride==Ride::Foot&&p.goal!=0&&p.goal!=p.place&&!w.talks.contains_key(&w.ph(i));
        if moving&&old.moving&&old.goal==p.goal{
          let dx=p.x-old.x;let dz=p.z-old.z;let d=dx.hypot(dz);
          let mut next=Sample{goal:p.goal,x:p.x,z:p.z,dx,dz,moving,stationary:0};
          if d<0.025 {still+=1;next.stationary=old.stationary+1;if next.stationary>=600 {long+=1;}longest=longest.max(next.stationary);next.dx=old.dx;next.dz=old.dz;}
          else {
            steps+=1;travel+=d as f64;let prev=old.dx.hypot(old.dz);
            if prev>=0.025 {let cos=(dx*old.dx+dz*old.dz)/(d*prev);if cos < -0.5{reversals+=1;}if cos < 0.0 {sharp+=1;}}
          }
          previous[i]=next;
        } else {previous[i]=Sample{goal:p.goal,x:p.x,z:p.z,moving,..Sample::default()};}
      }
    }
    println!("population={} steps={} still={} long_still={} longest={} sharp={} reversals={} metres={:.1} sharp_per_1000={:.3} reversals_per_1000={:.3} elapsed={:.2}s",w.population,steps,still,long,longest,sharp,reversals,travel,sharp as f64*1000./steps as f64,reversals as f64*1000./steps as f64,time.elapsed().as_secs_f64());
}
