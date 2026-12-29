//! Actual initial grid streets, not the planner's proposed unbuilt cells.
use moderton_engine::{world::World,map::terrain};
use std::collections::BTreeSet;
#[derive(Default,Debug)]
struct Metrics { paved:usize, rings:usize, blocks:usize, ends:usize, bends:usize, tees:usize, crosses:usize, runs:BTreeSet<usize>, buildings:usize, people:usize }
fn inspect(w:&World,k:usize)->Metrics {
    let city=&w.cities[k];let id=(k+1) as u16;
    let mut m=Metrics::default();
    let cells:Vec<_>=(0..w.map.kind.len()).filter(|&i|w.map.city[i]==id&&w.map.road[i]).collect();
    let mut net=None;
    for i in cells {
        let mask=w.map.road_mask(i);
        m.paved+=1;
        match mask.count_ones(){1=>m.ends+=1,2 if mask!=5&&mask!=10=>m.bends+=1,3=>m.tees+=1,4=>m.crosses+=1,_=>{}}
        // Maximal continuous axis-aligned straight segments, split by crossings/turns.
        if mask!=5&&mask!=10 {
            for dir in 0..4 {
                if mask&(1<<dir)==0{continue;}
                let mut length=1;
                let mut cursor=i;
                while let Some(next)=w.map.step(cursor,dir) {
                    if !w.map.road[next] {break;}
                    let nm=w.map.road_mask(next);
                    if nm!=5&&nm!=10 {break;}
                    length+=1;cursor=next;
                }
                m.runs.insert(length);
            }
        }
    }
    for &(bx,bz) in &city.blocks {
        m.blocks+=1;
        let x=city.cx+bx as i32*8;let z=city.cz+bz as i32*8;
        let road=|x,z|w.map.idx(x,z).is_some_and(|i|w.map.road[i]);
        if (0..=8).all(|a|road(x+a,z)&&road(x+a,z+8)&&road(x,z+a)&&road(x+8,z+a)){m.rings+=1;}
    }
    for b in w.buildings.iter().filter(|b|b.alive&&b.city==id) {
        m.buildings+=1;
        let i=b.access as usize;
        assert!(w.map.road[i],"initial building has no access cell");
        assert_ne!(w.roads.net[i],0);
        assert_eq!(*net.get_or_insert(w.roads.net[i]),w.roads.net[i],"isolated building access");
    }
    m.people=w.people.iter().filter(|p|p.alive&&p.city==id).count();
    m
}
#[test]
fn actual_fresh_ordinary_city_road_shapes_are_varied() {
    let mut rings=0;let mut blocks=0;let mut ends=0;let mut runs=BTreeSet::new();
    for seed in [7,13,31,42,83,119] {
        let mut w=World::new(128,seed);
        w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
        assert_eq!(w.populate(1,1,900),1);
        let m=inspect(&w,0);
        eprintln!("seed {seed} {m:?}");
        assert!(m.people>=900);assert!(m.buildings>=30);
        rings+=m.rings;blocks+=m.blocks;ends+=m.ends;runs.extend(m.runs);
    }
    eprintln!("total rings {rings}/{blocks}; ends {ends}; distinct segment lengths {runs:?}");
    assert!(rings*2<blocks,"most city blocks must not be closed identical eight-by-eight rings");
    assert!(ends>=6,"real road branches should include dead ends");
    assert!(runs.len()>=4,"street lengths must vary");
}
#[test]
fn ready_made_populate_preserves_civilian_access_and_population() {
    for seed in [7,31,83] {
        let mut w=World::new(256,seed);
        let made=w.populate(2,3,900);
        assert_eq!(made,6);
        for k in 0..w.cities.len() {
            let m=inspect(&w,k);eprintln!("natural map {seed} city {k}: {m:?}");
            assert!(m.people>=900);
        }
        let saved=w.save();let mut loaded=World::load(&saved).unwrap();
        assert_eq!(loaded.save(),saved,"new map must save/reload without changing roads");
        let first=w.buildings.iter().find(|b|b.alive).unwrap().access as usize;
        for b in loaded.buildings.iter().filter(|b|b.alive).take(100) {
            assert!(loaded.roads.route(&loaded.map,first,b.access as usize).is_some());
        }
    }
}
