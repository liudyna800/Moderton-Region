use moderton_engine::{world::World,types::{slot,State,Act},services::{Duty,Phase,pose}};
use std::collections::BTreeSet;
type Pose=(f32,f32,f32);
fn lerp(a:Pose,b:Pose,f:f32)->Pose{let d=b.2-a.2;(a.0+(b.0-a.0)*f,a.1+(b.1-a.1)*f,a.2+f*d.sin().atan2(d.cos()))}
fn axes(a:Pose)->[(f32,f32);2]{let(s,c)=a.2.sin_cos();[(s,c),(c,-s)]}
fn body_gap(a:Pose,b:Pose)->f32{let aa=axes(a);let bb=axes(b);
 let dot=|(x,z):(f32,f32),(u,v):(f32,f32)|x*u+z*v;
 [aa[0],aa[1],bb[0],bb[1]].into_iter().map(|ax|dot((a.0-b.0,a.1-b.1),ax).abs()-2.73*(dot(aa[0],ax).abs()+dot(bb[0],ax).abs())-1.21*(dot(aa[1],ax).abs()+dot(bb[1],ax).abs())).fold(f32::NEG_INFINITY,f32::max)}
fn go(f:u8){
 let file=std::fs::read(std::path::PathBuf::from(std::env::var_os("MODERTON_VERTICAL").unwrap()).join(format!("v{f}.moderton"))).unwrap();let mut w=World::load(&file).unwrap();let st=w.tick;
 let clinic=w.services.fleet.iter().find(|t|slot(t.target)==132).unwrap().base;
 let mut seen=BTreeSet::from([135usize]); // #135 was already admitted before save
 assert_eq!(w.services.treated,1);let(mut samples,mut min_gap)=(0usize,f32::MAX);
 let(mut carry,mut dist,mut maxfoot,mut maxvan)=(0f32,0f32,0f32,0f32);
 for _ in 0..12000{w.tick+=1;w.update_people();let old=(w.people[132].x,w.people[132].z);
  let v=w.services.fleet.iter().find(|t|t.duty==Duty::Medic&&t.id==3).map(|t|(t.x,t.z,t.phase));
  let prev=w.services.fleet.iter().filter(|t|t.id==2||t.id==3).map(|t|(t.id,(t.x,t.z,t.yaw))).collect::<Vec<_>>();
  w.update_services();
  if let (Some(a), Some(b))=(w.services.fleet.iter().find(|t|t.id==2),w.services.fleet.iter().find(|t|t.id==3)) {
    if (a.x-b.x).hypot(a.z-b.z)<18. {
      if let(Some((_,ap)),Some((_,bp)))=(prev.iter().find(|p|p.0==2),prev.iter().find(|p|p.0==3)) {
        for n in 0..=8 {let f=n as f32/8.;min_gap=min_gap.min(body_gap(lerp(*ap,(a.x,a.z,a.yaw),f),lerp(*bp,(b.x,b.z,b.yaw),f)));samples+=1;}
      }
    }
  }
  if w.services.poses.get(&132).is_some_and(|p|p.0==pose::CARRIED){let step=(w.people[132].x-old.0).hypot(w.people[132].z-old.1);assert!(step<0.202);carry+=step;maxfoot=maxfoot.max(step);}
  if let Some((x,z,Phase::Out))=v {if let Some(t)=w.services.fleet.iter().find(|t|t.id==3){let d=(t.x-x).hypot(t.z-z);assert!(d<1.702);dist+=d;maxvan=maxvan.max(d);}}
  for i in 132..=135 {let p=&w.people[i];if p.place==clinic&&p.state==State::Inside&&p.act==Act::Heal{seen.insert(i);}}
  if seen.len()==4{break;}
 }
 eprintln!("old {f} +{} {seen:?} carried {carry} maxfoot {maxfoot} van {dist} maxvan {maxvan} swept {samples} gap {min_gap}",w.tick-st);
 assert_eq!(seen.len(),4,"original four patients must have received actual clinical care");assert_eq!(w.services.treated,4);assert!(carry>15.&&dist>20.&&samples>0&&min_gap>=-0.0003);
}
#[test]fn saved16(){go(16)}
#[test]fn saved18(){go(18)}
