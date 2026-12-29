//! Synthetic old saves, NOT user saves. Seed 13, 128 evacuees, 46 ordinary
//! arrivals, four manually placed hurt residents, two crews, straight road.
//! Generated on 0.1.13 by the medical_carry013 scenario with panel12 or
//! complex16 housing. Frozen with a patient already aboard and an old U-turn
//! blocked by the other ambulance. Original SHA256:
//! panel12: 081e149efae567dbca24873bf8a160bbb3b6574a34170685e2a292eb06719b88
//! complex16: e94e18f11e4bf04074b28d6709c083949c311cdbd981f4d627cec22bd8c8fade
use moderton_engine::{world::World,types::{slot,State,Act},services::{Duty,Phase,pose}};
type Pose=(f32,f32,f32);
fn lerp(a:Pose,b:Pose,f:f32)->Pose{let d=b.2-a.2;(a.0+(b.0-a.0)*f,a.1+(b.1-a.1)*f,a.2+f*d.sin().atan2(d.cos()))}
fn axes(a:Pose)->[(f32,f32);2]{let(s,c)=a.2.sin_cos();[(s,c),(c,-s)]}
fn body_gap(a:Pose,b:Pose)->f32{let aa=axes(a);let bb=axes(b);
 let dot=|(x,z):(f32,f32),(u,v):(f32,f32)|x*u+z*v;
 [aa[0],aa[1],bb[0],bb[1]].into_iter().map(|ax|dot((a.0-b.0,a.1-b.1),ax).abs()-2.73*(dot(aa[0],ax).abs()+dot(bb[0],ax).abs())-1.21*(dot(aa[1],ax).abs()+dot(bb[1],ax).abs())).fold(f32::NEG_INFINITY,f32::max)}
fn recover(kind:u8){
 let path=std::path::PathBuf::from(std::env::var_os("MODERTON_TEST_WORLDS").unwrap()).join(format!("stuck-{kind}.moderton"));
 let mut w=World::load(&std::fs::read(path).unwrap()).unwrap();
 let trip=w.services.fleet.iter().find(|t|t.duty==Duty::Medic&&t.load==1&&t.phase==Phase::Back&&slot(t.target)==133).unwrap();
 let trip_id=trip.id;let clinic=trip.base;let patient=slot(trip.target);
 assert_eq!(w.people[patient].state,State::Transit);let from=w.tick;let mut reached=Vec::new();let mut fourth_boarded=false;
 let(mut min_body,mut swept,mut max_step,mut driven,mut carry,mut min_foot,mut moved)=(f32::INFINITY,0usize,0.0f32,0.0f32,0.0f32,f32::INFINITY,0.0f32);
 for _ in 0..11000{
  w.tick+=1;w.update_people();
  let before:Vec<_>=w.services.fleet.iter().filter(|t|t.duty==Duty::Medic).map(|t|(t.id,t.phase,t.load,(t.x,t.z,t.yaw))).collect();
  let target134=w.ph(134);
  let carriers=w.services.fleet.iter().find(|t| t.duty==Duty::Medic&&t.phase==Phase::Work&&t.target==target134&&t.crew.len()==2).map(|t|(t.id,[134,slot(t.crew[0].who),slot(t.crew[1].who)].map(|i|(i,w.people[i].x,w.people[i].z))));
  w.update_services();
  for t in w.services.fleet.iter().filter(|t|t.duty==Duty::Medic){
   if let Some(&(_,Phase::Back,1,a))=before.iter().find(|q|q.0==t.id){
    let b=(t.x,t.z,t.yaw);let step=(b.0-a.0).hypot(b.1-a.1);
    assert!(step<=1.701,"real physical maximum ambulance drive step");max_step=max_step.max(step);
    if t.id==trip_id{driven+=step;}
    if (b.0-512.).abs()>48. || (b.1-306.).abs()>10.{continue;}
    for other in w.services.fleet.iter().filter(|q|q.id!=t.id&&q.duty==Duty::Medic){
     if let Some(&(_,_,_,a2))=before.iter().find(|q|q.0==other.id){
      let b2=(other.x,other.z,other.yaw);if (b.0-b2.0).hypot(b.1-b2.1)>18.{continue;}for k in 0..=8{
       let f=k as f32/8.;let gap=body_gap(lerp(a,b,f),lerp(a2,b2,f));min_body=min_body.min(gap);swept+=1;
      }
     }
    }
   }
  }
  if let Some((id,c))=carriers{if let Some(t)=w.services.fleet.iter().find(|t|t.id==id&&t.target==target134){
   if t.load>0{
    let(sin,cos)=t.yaw.sin_cos();let rear=(t.x-sin*(World::half(Duty::Medic)+1.25),t.z-cos*(World::half(Duty::Medic)+1.25));
    assert!((c[0].1-rear.0).hypot(c[0].2-rear.1)<=1.12+0.201,"patient can board only at the physical rear");
    fourth_boarded=true;
   }else
   if w.services.poses.get(&134).is_some_and(|p|p.0==pose::CARRIED){
    for (i,x,z) in c{let p=&w.people[i];let dx=p.x-x;let dz=p.z-z;let step=dx.hypot(dz);assert!(step<=0.2011,"carried patient and both bearers must walk continuously");if i==134{moved+=step;}carry=carry.max(step);
     let(s,co)=t.yaw.sin_cos();for f in [0.,0.25,0.5,0.75,1.]{let ox=x+dx*f-t.x;let oz=z+dz*f-t.z;let clearance=((ox*co-oz*s).abs()-1.55).max((ox*s+oz*co).abs()-3.02);min_foot=min_foot.min(clearance);}
    }
   }
  }}
  for i in 132..=135{let p=&w.people[i];if p.state==State::Inside&&p.act==Act::Heal&&p.place==clinic&&!reached.contains(&i){reached.push(i);}}
  if w.services.treated==4{break;}
 }
 eprintln!("saved {kind} +{}, patients {reached:?}, swept {swept}, min vehicle gap {min_body:.5}, max vehicle step {max_step:.4}, loaded van physically drove {driven:.3}m; patient 134 carried {moved:.3}m max step {carry:.5} min chassis clearance {min_foot:.5}",w.tick-from);
 assert_eq!(w.services.treated,4,"all four patients must receive care after old mid-turn reload");assert!(reached.contains(&patient)&&reached.len()==4&&fourth_boarded);assert!(swept>0 && min_body>=-0.001);assert!(driven>300.);assert!(moved>5.&&min_foot>=-0.001);
}
#[test]fn panel_12_checked(){recover(36)}#[test]fn complex_16_checked(){recover(39)}
