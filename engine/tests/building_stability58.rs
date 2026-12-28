//! Generic display-grid regression: hand-authored toy module layouts only.
//! No causes of damage or external event systems are exercised.
use moderton_engine::{catalog::kind::{PANEL_FIVE,POINT_TOWER},map::terrain,
    types::{Damage,Handle,slot},world::World};

fn fixture() -> (World,Handle,Vec<u8>,usize) {
    let mut w=World::new(128,58);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.0);
    w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
    let h=w.place(PANEL_FIVE,31,21,0,1.0).unwrap();
    let seed=(0..100).find(|&s|moderton_engine::rng::hash(s)%3!=0).unwrap();
    w.b_mut(h).unwrap().seed=seed;
    let g=w.b(h).unwrap().grid();
    assert_eq!((g.nx,g.nz,g.floors),(4,4,5));
    let layer=g.nx*g.nz;
    // Toy geometry: a fixed narrow lower strip and three decorative
    // shelves whose width was incorrectly increased by old display rules.
    let mut hp=vec![0;layer*g.floors];
    for y in 0..g.floors {for z in 0..g.nz {for x in 0..g.nx {
        let width=1+y.saturating_sub(1);
        if x<width {hp[g.index(x,y,z)]=255;}
    }}}
    let before=hp.clone();
    w.b_mut(h).unwrap().damage=Some(Box::new(Damage{whole:(hp.len() as u32)*255,glass:vec![0;hp.len()],hp,glaze:0}));
    (w,h,before,layer)
}

fn assert_display(w:&World,h:Handle,before:&[u8],layer:usize) {
    let b=w.b(h).expect("lower shape remains");let g=b.grid();
    let hp=&b.damage.as_ref().unwrap().hp;
    assert_eq!(&hp[..2*layer],&before[..2*layer]);
    let counts=(0..g.floors).map(|y|hp[y*layer..(y+1)*layer].iter().filter(|&&byte|byte!=0).count()).collect::<Vec<_>>();
    eprintln!("toy visual group per level: {counts:?}");
    assert_eq!(counts,vec![4,4,8,4,4]);
    for y in 2..g.floors {for z in 0..g.nz {for x in 0..g.nx {
        assert_eq!(hp[g.index(x,y,z)],if x==0 || y==2&&x==1 {255}else{0},"neighbor appearance may not stack at later levels");
    }}}
}

#[test]
fn nearby_visual_shelves_do_not_expand_across_successive_levels() {
    let (mut w,h,before,layer)=fixture();
    for _ in 0..32 {if !w.settle_structure(slot(h)){break;}}
    assert_display(&w,h,&before,layer);
    let hp=w.b(h).unwrap().damage.as_ref().unwrap().hp.clone();
    assert!(!w.settle_structure(slot(h)));
    let loaded=World::load(&w.save()).unwrap();
    assert_eq!(loaded.b(h).unwrap().damage.as_ref().unwrap().hp,hp);
    assert!(loaded.unstable.is_empty());
}

#[test]
fn old_settled_display_with_expanded_shelves_is_requeued_once() {
    let (w,h,before,layer)=fixture();
    assert!(w.unstable.is_empty());
    let save=w.save();
    if let Ok(path)=std::env::var("STRUCTURE58_FIXTURE") {
        std::fs::write(path,&save).unwrap();
        eprintln!("old five-floor fixture h={h} center={:?}",w.center_of(slot(h)));
    }
    let mut loaded=World::load(&save).unwrap();
    assert!(loaded.unstable.contains(&(slot(h) as u32)),"old settled visual layout should be reconsidered");
    // Empty event queues: execute only ordinary periodic geometry cleanup.
    for _ in 0..32 {loaded.tick+=3;loaded.update_destruction();if loaded.unstable.is_empty(){break;}}
    assert!(loaded.unstable.is_empty());
    assert_display(&loaded,h,&before,layer);
    let again=World::load(&loaded.save()).unwrap();
    assert!(again.unstable.is_empty());
    assert_display(&again,h,&before,layer);
}

#[test]
fn broad_upper_toy_group_stays_bounded_across_many_levels() {
    let mut w=World::new(128,58);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.0);
    w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
    let h=w.place(POINT_TOWER,31,21,0,1.0).unwrap();
    let g=w.b(h).unwrap().grid();
    assert_eq!((g.nx,g.nz,g.floors),(4,4,18));
    let layer=g.nx*g.nz;
    let mut hp=vec![255;layer*g.floors];
    // Neutral, manually authored visual model: normal lower base, a
    // narrower run of toy levels, then an all-present upper group.
    for y in 3..7 {for z in 0..g.nz {for x in 1..g.nx {hp[g.index(x,y,z)]=0;}}}
    let before=hp.clone();
    w.b_mut(h).unwrap().damage=Some(Box::new(Damage{whole:(hp.len()as u32)*255,glass:vec![0;hp.len()],hp,glaze:0}));
    if let Ok(path)=std::env::var("STRUCTURE58_TALL_FIXTURE") {
        w.unstable.insert(slot(h)as u32);
        std::fs::write(path,w.save()).unwrap();
        eprintln!("old tall display fixture h={h} centre={:?}",w.center_of(slot(h)));
    }
    for _ in 0..64 {if !w.settle_structure(slot(h)){break;}}
    let d=w.b(h).expect("ordinary lower visual group stays present").damage.as_ref().unwrap();
    assert_eq!(&d.hp[..7*layer],&before[..7*layer]);
    let counts=(7..g.floors).map(|y|d.hp[y*layer..(y+1)*layer].iter().filter(|&&byte|byte!=0).count()).collect::<Vec<_>>();
    eprintln!("many-level upper toy group: {counts:?}");
    let mut expected=vec![4;g.floors-7];expected[0]=8;
    assert_eq!(counts,expected);
    let hp=d.hp.clone();
    for _ in 0..8 {assert!(!w.settle_structure(slot(h)));}
    let loaded=World::load(&w.save()).unwrap();
    assert_eq!(loaded.b(h).unwrap().damage.as_ref().unwrap().hp,hp);
}
