//! Source-agnostic fictional building state regressions: only abstract room
//! module data is set directly. No causes of damage are simulated.
use moderton_engine::{catalog::kind::{POINT_TOWER,COURTYARD_HOME}, map::terrain,
    destruction::shape, types::{Damage, Handle, slot}, world::World};

fn fixture(kind:u8) -> (World, Handle, Vec<u8>) {
    let mut w = World::new(128, 56);
    w.map.kind.fill(terrain::GRASS);
    w.map.height.fill(4.0);
    w.draw_road(10, 20, 60, 20);
    w.roads.rebuild(&w.map);
    let h = w.place(kind, 31, 21, 0, 1.0).unwrap();
    if kind == COURTYARD_HOME {
        // Choose a deterministic preexisting courtyard shape; no new geometry.
        let seed=(0..100).find(|&seed|moderton_engine::rng::hash(seed)%3==0).unwrap();
        w.b_mut(h).unwrap().seed=seed;
    }
    let b = w.b(h).unwrap();
    if kind==POINT_TOWER {assert_eq!(b.floors, 18);}
    let g = b.grid();
    let style = w.def(b).style;
    let mut intact = vec![0; g.nx * g.nz * g.floors];
    for y in 0..g.floors { for z in 0..g.nz { for x in 0..g.nx {
        if shape(style, b.seed, g.nx, g.nz, g.floors, x, y, z) {
            intact[g.index(x,y,z)] = 255;
        }
    }}}
    let whole = intact.iter().map(|&h|h as u32).sum();
    w.b_mut(h).unwrap().damage = Some(Box::new(Damage {
        whole, hp: intact.clone(), glass: vec![0;intact.len()], glaze: 0,
    }));
    (w, h, intact)
}

fn settle_roundtrip(w: &mut World, h: Handle) {
    for turn in 0..64 {
        let moving = w.settle_structure(slot(h));
        if turn == 0 { *w = World::load(&w.save()).expect("module state survives old save format"); }
        if !moving {return;}
    }
    panic!("generic module state failed to stabilize");
}

#[test]
fn a_local_missing_module_does_not_delete_healthy_storeys() {
    let (mut w,h,intact) = fixture(POINT_TOWER);
    let g=w.b(h).unwrap().grid();
    let changed=g.index(0,7,0);
    let d=w.b_mut(h).unwrap().damage.as_mut().unwrap();
    d.hp[changed]=0;
    d.glass[changed]=0;
    let expected=d.hp.clone();
    // Optional native old-save fixture for a browser test, without a damage event.
    if let Ok(path)=std::env::var("STRUCTURE56_FIXTURE"){
        w.unstable.insert(slot(h) as u32);
        std::fs::write(path,w.save()).unwrap();
        let b=w.b(h).unwrap();
        eprintln!("old save fixture h={h} centre={:?} door={:?} floors={}",w.center_of(slot(h)),b.door,b.floors);
    }
    settle_roundtrip(&mut w,h);
    let b=w.b(h).expect("the existing tower handle must remain valid");
    assert_eq!(b.floors,18);
    let actual=&b.damage.as_ref().unwrap().hp;
    let lost=intact.iter().zip(actual).filter(|(a,b)|**a>0&&**b==0).count();
    let altered=actual.iter().zip(&expected).filter(|(a,b)|a!=b).count();
    eprintln!("original modules {}, lost {}, additional changes {}",intact.len(),lost,altered);
    assert_eq!(actual,&expected,"a single local void must not alter otherwise intact floor modules");
    assert_eq!(lost,1);
    assert!(w.describe(2,h).contains("\"floors\":18"));
    let roundtrip=World::load(&w.save()).unwrap();
    assert_eq!(roundtrip.b(h).unwrap().damage.as_ref().unwrap().hp,*actual);
}

#[test]
fn damaged_windows_do_not_modify_a_towers_module_state() {
    let (mut w,h,intact)=fixture(POINT_TOWER);
    let g=w.b(h).unwrap().grid();
    let k=g.index(0,16,1);
    w.b_mut(h).unwrap().damage.as_mut().unwrap().glass[k]=0b10101010;
    settle_roundtrip(&mut w,h);
    let b=w.b(h).unwrap();
    let d=b.damage.as_ref().unwrap();
    assert_eq!(d.hp,intact);
    assert_eq!(d.glass[k],0b10101010);
    assert_eq!(b.integrity(),1.0);
}

#[test]
fn already_empty_building_state_still_clears_the_original_handle() {
    let (mut w,h,_)=fixture(POINT_TOWER);
    w.b_mut(h).unwrap().damage.as_mut().unwrap().hp.fill(0);
    settle_roundtrip(&mut w,h);
    assert!(w.b(h).is_none(),"a fully absent generic structure cannot remain as a phantom building");
}

#[test]
fn worn_room_state_is_not_a_request_to_delete_other_modules() {
    let (mut w,h,_)=fixture(POINT_TOWER);
    let g=w.b(h).unwrap().grid();
    let k=g.index(0,7,0);
    let d=w.b_mut(h).unwrap().damage.as_mut().unwrap();
    d.hp[k]=1;
    let expected=d.hp.clone();
    settle_roundtrip(&mut w,h);
    assert_eq!(w.b(h).unwrap().damage.as_ref().unwrap().hp, expected);
}

#[test]
fn designed_courtyard_void_stays_a_void() {
    let (mut w,h,intact)=fixture(COURTYARD_HOME);
    assert!(intact.contains(&0),"fixture has an intentional courtyard gap");
    let g=w.b(h).unwrap().grid();
    let k=g.index(0,1,0);
    assert_eq!(intact[k],255);
    let d=w.b_mut(h).unwrap().damage.as_mut().unwrap();d.hp[k]=0;
    let expected=d.hp.clone();
    settle_roundtrip(&mut w,h);
    assert_eq!(w.b(h).unwrap().damage.as_ref().unwrap().hp,expected);
}

#[test]
fn an_already_disconnected_upper_group_clears_without_changing_the_lower_group() {
    let (mut w,h,intact)=fixture(POINT_TOWER);
    let g=w.b(h).unwrap().grid();
    let layer=g.nx*g.nz;
    let d=w.b_mut(h).unwrap().damage.as_mut().unwrap();
    d.hp[8*layer..9*layer].fill(0);
    settle_roundtrip(&mut w,h);
    let actual=&w.b(h).expect("lower group stays present").damage.as_ref().unwrap().hp;
    assert_eq!(&actual[..8*layer],&intact[..8*layer]);
    assert!(actual[8*layer..].iter().all(|&v|v==0));
}
