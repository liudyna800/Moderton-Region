//! A neutral manually authored module display for browser mesh QA. No
//! damage-production routines or external events are part of this scene.
use moderton_engine::{catalog::kind::PANEL_NINE,map::terrain,types::{Damage,slot},world::World};
#[test]
fn exposed_room_scene_can_roundtrip_for_browser_qa(){
    let mut w=World::new(128,59);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.0);
    w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
    let h=w.place(PANEL_NINE,31,21,0,1.0).unwrap();
    let seed=(0..100).find(|&s|moderton_engine::rng::hash(s)%3!=0).unwrap();
    w.b_mut(h).unwrap().seed=seed;
    let g=w.b(h).unwrap().grid();
    assert_eq!((g.nx,g.nz,g.floors),(4,4,9));
    let n=g.nx*g.nz*g.floors;
    let mut hp=vec![255;n];let mut scars=vec![0;n];let mut glass=vec![0;n];
    // Generic display made directly in game-module bytes: adjacent
    // open shelves and one decorative singleton in a broad empty area.
    for y in 2..g.floors {for z in 0..g.nz {for x in 0..2 {hp[g.index(x,y,z)]=0;}}}
    let single=g.index(1,6,1);hp[single]=255;
    for y in [3,4,5,6] {let k=g.index(2,y,1);hp[k]=100;scars[k]=3|32|64;glass[k]=0b10000000;}
    w.b_mut(h).unwrap().damage=Some(Box::new(Damage{whole:n as u32*255,hp:hp.clone(),glass,glaze:0}));
    w.scars.insert(slot(h)as u32,scars);
    let save=w.save();
    let loaded=World::load(&save).unwrap();
    assert_eq!(loaded.b(h).unwrap().damage.as_ref().unwrap().hp,hp);
    if let Ok(path)=std::env::var("EXPOSED59_FIXTURE") {
        std::fs::write(path,&save).unwrap();
        eprintln!("generic 9-storey scene h={h} center={:?} door={:?}",w.center_of(slot(h)),w.b(h).unwrap().door);
    }
}
