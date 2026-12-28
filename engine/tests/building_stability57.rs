//! Fictional modular-grid display QA. Fixtures are hand-set abstract room
//! data; no damage-production systems are involved.
use moderton_engine::{catalog::kind::{POINT_TOWER,BRICK_LOWRISE}, map::terrain,
    types::{Damage,Handle,slot}, world::World};

fn fixture() -> (World,Handle,Vec<u8>,usize) {
    let mut w=World::new(128,57);
    w.map.kind.fill(terrain::GRASS);
    w.map.height.fill(4.0);
    w.draw_road(10,20,60,20);
    w.roads.rebuild(&w.map);
    let h=w.place(POINT_TOWER,31,21,0,1.0).unwrap();
    let g=w.b(h).unwrap().grid();
    let layer=g.nx*g.nz;
    let mut hp=vec![0;layer*g.floors];
    // Hand-authored toy grid: a narrow repeated floor plan, with a broad
    // decorative cap. This is intentionally not a real building model.
    let y=g.floors-1;
    for floor in 0..y {for z in 0..g.nz {hp[g.index(0,floor,z)]=255;}}
    hp[y*layer..].fill(255);
    let expected=hp.clone();
    w.b_mut(h).unwrap().damage=Some(Box::new(Damage{whole:hp.len() as u32*255,glass:vec![0;hp.len()],hp,glaze:0}));
    (w,h,expected,layer)
}

fn settle(w:&mut World,h:Handle) {
    for turn in 0..32 {
        let moving=w.settle_structure(slot(h));
        if turn==0 {*w=World::load(&w.save()).unwrap();}
        if !moving {return;}
    }
    panic!("toy grid did not settle");
}

#[test]
fn broad_cap_does_not_float_indefinitely_and_nearby_tiles_remain() {
    let (mut w,h,before,layer)=fixture();
    let g=w.b(h).unwrap().grid();
    let y=g.floors-1;
    if let Ok(path)=std::env::var("STRUCTURE57_FIXTURE") {
        // Old 0.0.56 save is already considered settled, not queued.
        std::fs::write(path,w.save()).unwrap();
        eprintln!("generic old fixture h={h} center={:?} floors={}",w.center_of(slot(h)),g.floors);
    }
    settle(&mut w,h);
    let d=w.b(h).expect("existing lower shape remains").damage.as_ref().unwrap();
    assert_eq!(&d.hp[..y*layer],&before[..y*layer]);
    let kept=d.hp[y*layer..].iter().filter(|&&u|u!=0).count();
    eprintln!("cap retained {kept} of {layer}; unchanged lower modules {}",before[..y*layer].iter().filter(|&&u|u!=0).count());
    for z in 0..g.nz {for x in 0..g.nx {
        let expected=if x<=1 {255}else{0};
        assert_eq!(d.hp[g.index(x,y,z)],expected,"generic cap must not propagate via indirect same-floor tiles");
    }}
    let hp=d.hp.clone();
    assert!(!w.settle_structure(slot(h)),"settled cap must be idempotent");
    let loaded=World::load(&w.save()).unwrap();
    assert_eq!(loaded.b(h).unwrap().damage.as_ref().unwrap().hp,hp);
}

#[test]
fn short_old_saved_building_gets_requeued_and_settles_naturally() {
    let mut w=World::new(128,57);
    w.map.kind.fill(terrain::GRASS);
    w.map.height.fill(4.0);
    w.draw_road(10,20,60,20);
    w.roads.rebuild(&w.map);
    let h=w.place(BRICK_LOWRISE,31,21,0,1.0).unwrap();
    let seed=(0..100).find(|&seed| moderton_engine::rng::hash(seed)%3!=0).unwrap();
    w.b_mut(h).unwrap().seed=seed;
    let g=w.b(h).unwrap().grid();
    assert_eq!(g.floors,3);
    let layer=g.nx*g.nz;
    let mut hp=vec![255;layer*g.floors];
    // Generic short toy house: one narrow decorative level below a cap.
    hp[layer..2*layer].fill(0);
    for z in 0..g.nz {hp[g.index(0,1,z)]=255;}
    let expected=hp.clone();
    w.b_mut(h).unwrap().damage=Some(Box::new(Damage{whole:hp.len() as u32*255,glass:vec![0;hp.len()],hp,glaze:0}));
    assert!(w.unstable.is_empty());
    let save=w.save();
    if let Ok(path)=std::env::var("STRUCTURE57_SHORT_FIXTURE") {
        std::fs::write(path,&save).unwrap();
        eprintln!("short old fixture h={h} center={:?} floors={}",w.center_of(slot(h)),g.floors);
    }
    let mut loaded=World::load(&save).unwrap();
    assert!(loaded.unstable.contains(&(slot(h) as u32)),"old unqueued inconsistent display must be reconsidered after reload");
    // Run only the ordinary periodic geometry state update; no causes of
    // damage, people or fire are part of this fixture.
    for _ in 0..32 {loaded.tick+=3;loaded.update_destruction();if loaded.unstable.is_empty(){break;}}
    assert!(loaded.unstable.is_empty());
    let d=loaded.b(h).unwrap().damage.as_ref().unwrap();
    assert_eq!(&d.hp[..layer*2],&expected[..layer*2]);
    for z in 0..g.nz {for x in 0..g.nx {
        let expected=if x<=1 {255}else{0};
        assert_eq!(d.hp[g.index(x,2,z)],expected);
    }}
    let data=loaded.save();
    let again=World::load(&data).unwrap();
    assert!(again.unstable.is_empty(),"settled old save no longer requeues");
    assert_eq!(again.b(h).unwrap().damage.as_ref().unwrap().hp,d.hp);
}
