//! Two destinations on the same uninterrupted sidewalk need no street crossing.
use moderton_engine::{catalog::kind,map::{DIRS,terrain},types::{Act,State},world::World};

fn run(side:usize,opposite:bool,reload:bool,other_walker:bool){
    let mut w=World::new(128,47);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    let country=w.add_country().unwrap();w.found_city(country,88,88,0).unwrap();
    w.cfg.auto_growth=false;w.cfg.auto_war=false;w.tick=12*w.hour_ticks()+1;
    let (nx,nz)=DIRS[side];
    let (tx,tz)=(nz,-nx);
    let (cx,cz)=(36,36);
    w.draw_road(cx-15*tx,cz-15*tz,cx+15*tx,cz+15*tz);
    w.roads.rebuild(&w.map);
    let shop=&w.defs[kind::SHOP as usize];
    let (sx,sz)=(cx-if nx>0{shop.w as i32}else{nx}, cz-if nz>0{shop.d as i32}else{nz});
    let origin=w.place(kind::SHOP,sx,sz,1,1.).unwrap();
    let b=w.b(origin).unwrap();let (cx,cz)=w.map.xz(b.access as usize);
    let (ox,oz)=w.map.center(b.access as usize);
    let s=if opposite{-1}else{1};
    let house=w.place(kind::HOUSE,cx+3*tx-s*nx,cz+3*tz-s*nz,1,1.).unwrap();
    let i=w.spawn(1,33.,true,2).unwrap();
    w.people[i].seed=1;w.people[i].has_car=false;w.people[i].home=house;
    w.put_inside(i,origin,Act::Shop,12000);w.go(i,house,Act::Home);
    // A return trip in the opposite direction uses the same pavement. Do
    // not turn two needless crossings into a head-on lock or body overlap.
    let other=other_walker.then(||{
        let j=w.spawn(1,37.,true,17).unwrap();
        w.people[j].seed=56;w.people[j].has_car=false;w.people[j].home=house;
        w.put_inside(j,house,Act::Home,12000);w.go(j,origin,Act::Shop);j
    });
    let mut min_gap=f32::INFINITY;let mut other_arrived=false;
    let(mut road_ticks,mut arrived,mut moved,mut loaded)=(0,false,false,false);let mut previous:Option<(f32,f32)>=None;
    let mut length=0.;let mut minimum=f32::INFINITY;
    for _ in 0..1400{
        w.tick+=1;w.update_people();let p=&w.people[i];
        if let Some(j)=other{
            let q=&w.people[j];
            if q.state==State::Inside&&q.place==origin {other_arrived=true;}
            if q.state==State::Moving&&!other_arrived{
                assert!((ox-q.x)*nx as f32+(oz-q.z)*nz as f32>=3.6,"opposing visitor cut through traffic");
            }
            if p.state==State::Moving&&q.state==State::Moving {
                min_gap=min_gap.min((p.x-q.x).hypot(p.z-q.z));
            }
        }
        if p.state==State::Inside&&p.place==house {arrived=true;}
        if arrived&&(other.is_none()||other_arrived){break;}
        if p.state!=State::Moving{continue;}
        moved=true;
        let q=(p.x,p.z);
        if let Some((x,z))=previous {let step=(q.0-x).hypot(q.1-z);assert!(step<=0.3001);length+=step;}
        previous=Some(q);
        let frontage=(ox-q.0)*nx as f32+(oz-q.1)*nz as f32;
        minimum=minimum.min(frontage);
        if w.map.at(q.0,q.1).is_some_and(|cell|w.map.road[cell])&&frontage.abs()<3.6 {road_ticks+=1;}
        if reload&&!loaded&&length>12. {w=World::load(&w.save()).unwrap();assert_eq!((w.people[i].x,w.people[i].z),q);loaded=true;}
    }
    eprintln!("side={side} opposite={opposite} reload={reload} roadway={road_ticks} min frontage={minimum:.3} walk={length:.3} other={other_walker} gap={min_gap:.3}");
    assert!(arrived&&moved&&loaded==reload);
    if other_walker{assert!(other_arrived&&min_gap.is_finite()&&min_gap>=0.499);}
    if opposite{assert!(road_ticks>0,"a necessary crossing must remain possible");}
    else{assert!(minimum>=3.6,"walked across a street despite both doors opening on the same continuous pavement");assert_eq!(road_ticks,0);}
}
#[test] fn same_side_local_trips_remain_on_the_sidewalk(){for side in [0,1]{run(side,false,false,false);}}
#[test] fn opposite_headings_retain_a_continuous_same_side_route_on_reload(){for side in [2,3]{run(side,false,true,false);}}
#[test] fn a_home_on_the_opposite_side_is_still_reachable(){for side in [0,1,2,3]{run(side,true,true,false);}}

#[test] fn two_local_errands_share_a_frontage_without_crossing_or_clipping(){run(0,false,true,true);}
