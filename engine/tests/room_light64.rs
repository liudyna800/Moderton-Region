//! Ordinary interior activity light roster, camera-independent.
use moderton_engine::{catalog::kind::POINT_TOWER,export::{View,OCCUPANT_WORDS},map::terrain,people::IndoorJourney,types::{Act,Handle},world::World};
use std::collections::BTreeMap;
fn setup()->(World,Handle,[Handle;5]){
    let mut w=World::new(128,64);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    let c=w.add_country().unwrap();w.found_city(c,84,84,0).unwrap();
     w.draw_road(10,20,68,20);w.roads.rebuild(&w.map);
    let home=w.place(POINT_TOWER,31,21,1,1.).unwrap();
    w.b_mut(home).unwrap().powered=true;
    w.tick=100;
    let mut ids=[0;5];
    for k in 0..5{
        let n=w.spawn(1,30.,true,k as u32+5).unwrap();let id=w.ph(n);
        w.people[n].home=home;w.flats.insert(id,(home,40+k as u16));
        w.put_inside(n,home,if k==3{Act::Sleep}else{Act::Home},100_000);ids[k]=id;
    }
    for (k,(start,end)) in [(160,300),(120,120),(80,300),(160,300),(20,100)].into_iter().enumerate(){
        w.indoor_journeys.insert(ids[k],IndoorJourney{phase:2,start,end,from:1.,floor:10});
    }
    (w,home,ids)
}
fn lights(w:&mut World,home:Handle)->(BTreeMap<Handle,u32>,BTreeMap<Handle,(u32,u32,u32)>){
    let (x,z)=w.center_of(moderton_engine::types::slot(home));
    let mut out=Vec::new();
    w.snapshot(&View{x,z,dx:0.,dz:0.,near:50.,far:200.,follow:0,limit:20000},&mut out);
    let end=out.len()-out[26]as usize*OCCUPANT_WORDS;
    let start=end-out[29]as usize*3;
    let lit=out[start..end].chunks_exact(3).map(|p|(p[1],p[2]>>26)).collect();
    let roster=out[end..].chunks_exact(OCCUPANT_WORDS).map(|p|(p[0],(p[4],p[5],p[6]))).collect();
    (lit,roster)
}
#[test]
fn waiting_and_reserved_residents_do_not_illuminate_other_storeys(){
    let(mut w,home,ids)=setup();
    let (lit,roster)=lights(&mut w,home);
    assert_eq!(roster.len(),5);
    assert_eq!(lit[&ids[0]],0,"future crossing reservation is not walking");
    assert_eq!(lit[&ids[1]],0,"stationary waiting is not walking");
    assert_eq!(lit[&ids[2]],2,"active route lights circulation");
    assert!(!lit.contains_key(&ids[3]),"sleeping resident with a future journey does not light rooms");
    assert_eq!(lit[&ids[4]],0,"completed journey is no longer walking");
    assert_eq!(roster[&ids[0]],(2,160,300),"actor's actual schedule unchanged");
    let bytes=w.save();w=World::load(&bytes).unwrap();w.tick=161;w.b_mut(home).unwrap().powered=true;
    let (lit,_)=lights(&mut w,home);
    assert_eq!(lit[&ids[0]],2);assert_eq!(lit[&ids[3]],2);assert_eq!(lit[&ids[1]],0);
    w.b_mut(home).unwrap().powered=false;
    assert!(lights(&mut w,home).0.is_empty());
}
