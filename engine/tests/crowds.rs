use moderton_engine::{world::World,types::{Act,State,Ride}};
use std::collections::BTreeMap;

#[test]
fn crowds_reserve_space_before_arrival_and_distribute_between_buildings(){
    let mut w=World::new(192,7);w.cfg.auto_war=false;w.populate(1,1,500);
    let b=w.buildings.iter().find(|b|b.alive&&b.floors>0&&b.w==1&&b.d==1).unwrap();
    let (x,z)=w.map.center(b.access as usize);
    let mut ids=vec![];
    for n in 0..150 {
        let i=w.spawn(1,25.,n%2==0,0).unwrap();
        let p=&mut w.people[i];p.x=x+(n%10) as f32*0.55;p.z=z+(n/10) as f32*0.55;
        w.take_cover(i,None);ids.push(i);
    }
    let mut groups=BTreeMap::new();
    for &i in &ids {let p=&w.people[i];if p.goal!=0{*groups.entry(p.goal).or_insert(0u32)+=1;}}
    assert!(groups.len()>=4,"a crowd must not use one entrance: {groups:?}");
    assert!(groups.values().sum::<u32>()>120);
    assert!(groups.values().copied().max().unwrap()<80,"one door has too many arrivals: {groups:?}");
    for (&h,&n) in &groups{let b=w.b(h).unwrap();assert!(n+b.occupants as u32<=16*b.w as u32*b.d as u32*b.floors as u32);}
}

#[test]
fn entry_spacing_preserves_people_and_starts_at_distinct_ticks(){
    let mut w=World::new(192,19);w.cfg.auto_war=false;w.populate(1,1,250);
    let k=w.buildings.iter().position(|b|b.alive&&b.floors>0&&b.w==1&&b.d==1&&b.progress>=1.).unwrap();
    let h=w.bh(k);let (x,z)=w.door_approach(w.b(h).unwrap());
    let mut ids=vec![];
    for n in 0..7 {
        let i=w.spawn(1,30.,n%2==0,0).unwrap();
        let p=&mut w.people[i];p.x=x;p.z=z;p.goal=h;p.act=Act::Home;p.state=State::Moving;p.ride=Ride::Foot;p.path.clear();p.leg=1;p.home=h;
        ids.push(w.ph(i));
    }
    let mut starts=BTreeMap::new();
    for _ in 0..100 {
        w.update_people();w.tick+=1;
        for id in &ids {if let Some(j)=w.indoor_journeys.get(id){if j.phase==1{starts.entry(*id).or_insert(j.start);}}}
    }
    assert_eq!(starts.len(),ids.len(),"every real resident entered");
    let mut times:Vec<_>=starts.values().copied().collect();times.sort_unstable();
    assert!(times.windows(2).all(|p|p[1]-p[0]>=5),"{times:?}");
    assert!(ids.iter().all(|&h|w.p(h).is_some_and(|p|p.state==State::Inside)));
}
