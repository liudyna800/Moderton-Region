//! A crowded public entrance must not hide open venues across the edge of
//! the initial neighbourhood. Reuse the same physical routes and capacity.
use moderton_engine::{catalog::kind,map::terrain,types::{Act,State},world::World};
use std::collections::BTreeMap;
#[test]
fn overflow_across_search_boundary_is_reserved_after_reload_too() {
    let mut w=World::new(128,36);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    w.cfg.auto_war=false;w.cfg.auto_growth=false;
    let country=w.add_country().unwrap();w.found_city(country,88,88,0).unwrap();
    w.draw_road(12,25,71,25);w.roads.rebuild(&w.map);
    let hall=w.place(kind::CITY_HALL,30,26,1,1.).unwrap();
    let houses=[w.place(kind::HOUSE,32,26,1,1.).unwrap(),w.place(kind::HOUSE,45,26,1,1.).unwrap()];
    let mut shops=Vec::new();for x in [44,47,49,51,53,55]{shops.push(w.place(kind::SHOP,x,26,1,1.).unwrap());}
    w.tick=11*w.hour_ticks();
    let (x,z)=w.map.center(w.map.idx(30,25).unwrap());
    let mut groups=BTreeMap::new();
    for n in 0..150 {
        if n==80 {w=World::load(&w.save()).unwrap();}
        let i=w.spawn(1,25.,n%2==0,900+n).unwrap();
        let p=&mut w.people[i];p.x=x+(n%5) as f32*0.59;p.z=z+4.0;
        w.take_cover(i,None);
        let p=&w.people[i];assert_eq!(p.state,State::Moving);assert_eq!(p.act,Act::Shelter);
        assert!(!p.path.is_empty() && !houses.contains(&p.goal));
        assert!(p.goal==hall||shops.contains(&p.goal));
        if n<16 {assert_eq!(p.goal,hall,"local, available venue still preferred");}
        *groups.entry(p.goal).or_insert(0u32)+=1;
    }
    assert!(groups.len()>=4,"only one venue for crowds: {groups:?}");
    for (h,n) in groups{let b=w.b(h).unwrap();assert!(n+b.occupants as u32<=16*b.w as u32*b.d as u32*b.floors as u32);}
}
