//! Generic game-grid component semantics. All condition states are staged
//! directly; these tests do not use any weapon or impact paths.
use moderton_engine::{catalog::kind::{COTTAGE,DUPLEX},map::terrain,types::{Damage,slot},world::World};

fn game_building(kind:u8)->(World,usize){
    let mut w=World::new(128,42);
    w.map.kind.fill(terrain::GRASS);
    w.map.height.fill(4.0);
    let c=w.add_country().unwrap();
    assert_eq!(w.found_city(c,84,84,0),Some(1));
    w.draw_road(10,20,60,20);
    w.roads.rebuild(&w.map);
    let i=slot(w.place(kind,31,21,1,1.0).unwrap());
    let g=w.buildings[i].grid();
    let n=g.nx*g.nz*g.floors;
    w.buildings[i].damage=Some(Box::new(Damage{whole:(n as u32)*255,hp:vec![255;n],glass:vec![0;n],glaze:0}));
    (w,i)
}

#[test]
fn ground_level_condition_is_not_disconnection(){
    let (mut w,i)=game_building(COTTAGE);
    let d=w.buildings[i].damage.as_mut().unwrap();
    d.hp[0]=1;
    d.glass[0]=3;
    d.hp[1]=0;
    let before=d.hp.clone();
    assert!(!w.settle_structure(i));
    let d=w.buildings[i].damage.as_ref().unwrap();
    assert_eq!(d.hp,before);
    assert_eq!(d.glass[0],3);
    assert!(w.buildings[i].alive);
}

#[test]
fn disconnected_diagonal_cannot_wrap_rows_and_remove_neighbor(){
    let (mut w,i)=game_building(DUPLEX);
    let g=w.buildings[i].grid();
    assert_eq!((g.nx,g.nz,g.floors),(2,2,2));
    let d=w.buildings[i].damage.as_mut().unwrap();
    d.hp=vec![0,17,0,0, 0,128,93,0];
    assert!(w.settle_structure(i));
    assert!(!w.settle_structure(i));
    let d=w.buildings[i].damage.as_ref().unwrap();
    assert_eq!(d.hp,vec![0,17,0,0, 0,128,0,0]);
    assert!(w.buildings[i].alive);
}

#[test]
fn malformed_module_array_is_not_mutated_during_visual_cleanup(){
    let (mut w,i)=game_building(DUPLEX);
    let d=w.buildings[i].damage.as_mut().unwrap();
    d.glass.pop();
    let before=d.hp.clone();
    let glass=d.glass.clone();
    assert!(!w.settle_structure(i));
    let d=w.buildings[i].damage.as_ref().unwrap();
    assert_eq!(d.hp,before);
    assert_eq!(d.glass,glass);
    assert!(w.buildings[i].alive);
}
