//! Check the two original loaded ambulances, not later replacement trips.
use moderton_engine::{world::World,services::{Phase,Duty},types::{State,Act}};
use std::collections::BTreeSet;
type Pose=(f32,f32,f32);
fn lerp(a:Pose,b:Pose,f:f32)->Pose{let d=b.2-a.2;(a.0+(b.0-a.0)*f,a.1+(b.1-a.1)*f,a.2+f*d.sin().atan2(d.cos()))}
fn axes(a:Pose)->[(f32,f32);2]{let(s,c)=a.2.sin_cos();[(s,c),(c,-s)]}
fn body_gap(a:Pose,b:Pose)->f32{let aa=axes(a);let bb=axes(b);
 let dot=|(x,z):(f32,f32),(u,v):(f32,f32)|x*u+z*v;
 [aa[0],aa[1],bb[0],bb[1]].into_iter().map(|ax|dot((a.0-b.0,a.1-b.1),ax).abs()-2.73*(dot(aa[0],ax).abs()+dot(bb[0],ax).abs())-1.21*(dot(aa[1],ax).abs()+dot(bb[1],ax).abs())).fold(f32::NEG_INFINITY,f32::max)}

#[test] fn resume_simultaneous_return(){
    let file=std::env::var_os("MODERTON_JAM_FILE").unwrap();
    let mut w=World::load(&std::fs::read(file).unwrap()).unwrap();
    let ids:Vec<_>=w.services.fleet.iter().filter(|t|t.duty==Duty::Medic&&t.phase==Phase::Back&&t.load==1).map(|t|(t.id,t.base)).collect();
    assert_eq!(ids.len(),2);assert_eq!(ids[0].1,ids[1].1);
    let mut reached=BTreeSet::new();let mut distance=[0f32;2];
    let mut minimum=f32::INFINITY;let mut samples=0;let start=w.tick;
    for _ in 0..11500 {
        w.tick+=1;w.update_people();
        let before:Vec<_>=w.services.fleet.iter().filter(|t|t.duty==Duty::Medic)
            .map(|t|(t.id,t.phase,t.load,(t.x,t.z,t.yaw))).collect();
        w.update_services();let fleet=&w.services.fleet;
        for (k,&(id,_)) in ids.iter().enumerate(){
            let Some(&(_,Phase::Back,1,a))=before.iter().find(|q|q.0==id)else{continue};
            let Some(t)=fleet.iter().find(|t|t.id==id)else{continue};let b=(t.x,t.z,t.yaw);
            let step=(a.0-b.0).hypot(a.1-b.1);assert!(step<=1.701);distance[k]+=step;
            if k!=0{continue;}
            let Some(q)=fleet.iter().find(|q|q.id==ids[1].0)else{continue};
            let Some(&(_,_,_,a2))=before.iter().find(|p|p.0==q.id)else{continue};
            let b2=(q.x,q.z,q.yaw);if (b.0-b2.0).hypot(b.1-b2.1)>18.{continue;}
            for j in 0..=8{let f=j as f32/8.;minimum=minimum.min(body_gap(lerp(a,b,f),lerp(a2,b2,f)));samples+=1;}
        }
        for i in 132..=135{let p=&w.people[i];if p.state==State::Inside&&p.act==Act::Heal&&p.place==ids[0].1{reached.insert(i);}}
        if reached.len()==4{break;}
    }
    eprintln!("+{} ticks: clinic {reached:?}, originally loaded vans drove {distance:?}m, min gap {minimum:.5}m ({samples} samples)",w.tick-start);
    assert_eq!(reached.len(),4,"each original patient must actually reach the clinic");
    assert!(distance.iter().all(|n|*n>300.)&&samples>0&&minimum>=-0.0002);
}
