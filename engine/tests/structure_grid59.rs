//! Cosmetic display-grid regression using only manually authored toy shapes.
use moderton_engine::{catalog::kind::PANEL_FIVE,map::terrain,
    types::{Damage,Handle,slot},world::World};

fn fixture(zs:&[usize])->(World,Handle,Vec<u8>){
    let mut w=World::new(128,59);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.0);
    w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
    let h=w.place(PANEL_FIVE,31,21,0,1.0).unwrap();
    let g=w.b(h).unwrap().grid();
    assert_eq!((g.nx,g.nz,g.floors),(4,4,5));
    let mut hp=vec![0;g.nx*g.nz*g.floors];
    for y in 0..g.floors {for z in 0..g.nz {hp[g.index(0,y,z)]=255;}}
    for &z in zs {hp[g.index(1,g.floors-1,z)]=255;}
    let before=hp.clone();
    w.b_mut(h).unwrap().damage=Some(Box::new(Damage{whole:hp.len()as u32*255,glass:vec![0;hp.len()],hp,glaze:0}));
    (w,h,before)
}

#[test]
fn a_lone_decorative_box_in_a_broad_empty_region_is_not_displayed(){
    let(mut w,h,mut expected)=fixture(&[1]);
    let g=w.b(h).unwrap().grid();
    expected[g.index(1,g.floors-1,1)]=0;
    assert!(w.settle_structure(slot(h)));
    assert_eq!(w.b(h).unwrap().damage.as_ref().unwrap().hp,expected);
    assert!(!w.settle_structure(slot(h)));
}

#[test]
fn continuous_decorative_strip_remains_and_separate_box_is_not_drawn(){
    let(w,h,mut expected)=fixture(&[0,1,3]);
    let g=w.b(h).unwrap().grid();
    expected[g.index(1,g.floors-1,3)]=0;
    assert!(w.unstable.is_empty());
    let mut loaded=World::load(&w.save()).unwrap();
    assert!(loaded.unstable.contains(&(slot(h)as u32)),"old saved toy display should be reconsidered");
    for _ in 0..32 {loaded.tick+=3;loaded.update_destruction();if loaded.unstable.is_empty(){break;}}
    assert!(loaded.unstable.is_empty());
    assert_eq!(loaded.b(h).unwrap().damage.as_ref().unwrap().hp,expected);
    assert!(!loaded.settle_structure(slot(h)));
    let again=World::load(&loaded.save()).unwrap();
    assert!(again.unstable.is_empty());
    assert_eq!(again.b(h).unwrap().damage.as_ref().unwrap().hp,expected);
}
