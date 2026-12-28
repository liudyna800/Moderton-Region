use moderton_engine::{types::{Ride,State},world::World};
use std::collections::{BTreeSet,HashMap};
#[test]
fn city_walking_progress() {
    let mut w=World::new(384,7);
    w.cfg.auto_war=false;w.cfg.auto_growth=false;
    assert_eq!(w.populate(1,6,900),6);
    assert_eq!(w.population,5400);
    let n=w.people.len();
    let mut prior=vec![(0.0f32,0.0f32,0u32,0u32);n];
    let mut near_blocked=0usize;
    let mut total_overlap=0usize;
    let mut stationary=0usize;
    let mut stationary_ids=BTreeSet::new();
    let mut blocked_pair_ids=BTreeSet::new();
    let mut foot_samples=0usize;
    let mut longest=0u32;
    for t in 0..5400 {
        w.step();
        if t%20!=0 {continue;}
        let mut grid=HashMap::<(i32,i32),Vec<(usize,f32,f32,u32)>>::new();
        for (i,p) in w.people.iter().take(n).enumerate() {
            if !p.alive||p.state!=State::Moving||p.ride!=Ride::Foot||p.goal==0||p.place==p.goal||w.talks.contains_key(&w.ph(i)) {
                prior[i].3=0;prior[i].2=0;continue;
            }
            let (x,z)=(p.x,p.z);
            let (px,pz,goal,d)=prior[i];
            let d=if p.goal==goal&&(x-px).hypot(z-pz)<0.10 {d+20}else{0};
            prior[i]=(x,z,p.goal,d);
            let bucket=(x.floor() as i32,z.floor() as i32);
            if t>900 {
                foot_samples+=1;longest=longest.max(d);
                if d>=600 {stationary+=1;stationary_ids.insert(i);}
                for a in -1..=1 {for b in -1..=1 {
                    if let Some(items)=grid.get(&(bucket.0+a,bucket.1+b)) {
                        for &(j,qx,qz,other_d) in items {
                            let gap=(qx-x).hypot(qz-z);
                            if gap<0.36 {total_overlap+=1;}
                            if gap<1.0&&d>=600&&other_d>=600 {
                                blocked_pair_ids.insert((j,i));near_blocked+=1;
                            }
                        }
                    }
                }}
            }
            grid.entry(bucket).or_default().push((i,x,z,d));
        }
    }
    eprintln!("city=5400 foot samples={foot_samples} overlaps={total_overlap} stationary samples={stationary} stationary ids={} stationary close pair samples={near_blocked} unique pairs={} longest stationary={longest}",stationary_ids.len(),blocked_pair_ids.len());
    eprintln!("stationary acts: {:?}",stationary_ids.iter().map(|&i| (i,w.people[i].act,w.people[i].waited,w.people[i].goal,w.people[i].state)).take(20).collect::<Vec<_>>());
    // Baseline 0.0.45: 44,324 severe overlaps and 488 samples of
    // two people stationary together for at least 600 ticks. Preserve the
    // improvement in a complete populated city, not just an artificial pair.
    assert!(total_overlap<=10,"severe overlaps {total_overlap}");
    assert!(near_blocked<245,"prolonged mutual blockage {near_blocked}");
    assert!(w.people.iter().all(|p| !p.alive || p.x.is_finite()&&p.z.is_finite()));
}
