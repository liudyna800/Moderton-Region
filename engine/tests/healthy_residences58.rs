//! Procedural room-grid QA only. All room data are hand-created from the
//! ordinary residential catalogue; no damage-production systems are used.
use moderton_engine::{catalog::{self,Role},destruction::shape,map::terrain,types::{Damage,slot},world::World};

fn packed_modules(w:&mut World,i:usize)->Vec<u8>{
    let g=w.buildings[i].grid();
    let total=g.nx*g.nz*g.floors;
    w.changed.clear();w.changed.insert(i as u32);
    let mut data=Vec::new();w.take_buildings(1,&mut data);
    assert_eq!(data[0],1);assert_eq!(data[1],i as u32);
    (0..total).map(|k|(data[18+k/4]>>(k%4*8))as u8).collect()
}

#[test]
fn all_residential_catalogue_shapes_stay_byte_identical_in_the_visual_grid(){
    let mut w=World::new(128,58);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.0);
    w.draw_road(5,20,120,20);w.roads.rebuild(&w.map);
    let kinds:Vec<_>=w.defs.iter().enumerate().filter(|(_,d)|d.role==Role::Home).map(|(i,_)|i as u8).collect();
    assert_eq!(kinds.len(),15);
    let mut cases=0usize;let mut modules=0usize;let mut notch=0usize;
    let mut handles=Vec::new();
    for (j,kind) in kinds.into_iter().enumerate(){
        let d=w.defs[kind as usize].clone();
        let h=w.place(kind,8+7*j as i32,21,0,1.0).unwrap();let i=slot(h);handles.push(h);
        // Cycle every procedural floor-count variant and seeded notch
        // pattern, at each of the four orientations accepted by the mesh.
        for seed in 0..256u32{
            let floors=if d.floors>1&&d.w==2&&!catalog::home_variant(&w.defs,kind){
                d.floors+(seed%(d.floors as u32/3+1))as u8
            }else{d.floors};
            for side in 0..4u8{
                let b=w.b_mut(h).unwrap();b.seed=seed;b.floors=floors;b.side=side;b.damage=None;
                let g=b.grid();let layer=g.nx*g.nz;let mut hp=vec![0u8;layer*g.floors];
                for y in 0..g.floors{for z in 0..g.nz{for x in 0..g.nx{
                    if shape(d.style,seed,g.nx,g.nz,g.floors,x,y,z){hp[g.index(x,y,z)]=255;}
                }}}
                for k in layer..hp.len(){assert!(hp[k]==0||hp[k-layer]>0,"healthy catalogue room plan changes unexpectedly by floor");}
                if hp.iter().any(|&v|v==0){notch+=1;}
                let expected:Vec<_>=hp.iter().map(|&v|u8::from(v!=0)).collect();
                assert_eq!(packed_modules(&mut w,i),expected,"healthy export");
                let whole=hp.iter().map(|&r|r as u32).sum();
                w.b_mut(h).unwrap().damage=Some(Box::new(Damage{whole,glass:vec![0;hp.len()],hp:hp.clone(),glaze:0}));
                assert!(!w.settle_structure(i),"untouched planned module grid changed, kind {kind} seed {seed} side {side}");
                assert_eq!(w.b(h).unwrap().damage.as_ref().unwrap().hp,hp);
                assert_eq!(packed_modules(&mut w,i),expected,"same actual healthy room presence after settling");
                assert!(w.b(h).unwrap().alive);
                cases+=1;modules+=expected.len();
            }
        }
    }
    assert_eq!(cases,15*256*4);assert!(notch>0);
    let loaded=World::load(&w.save()).unwrap();
    assert!(loaded.unstable.is_empty());
    for h in handles{
        let a=w.b(h).unwrap();let b=loaded.b(h).unwrap();
        assert_eq!(a.damage.as_ref().unwrap().hp,b.damage.as_ref().unwrap().hp);
        assert_eq!((a.kind,a.floors,a.side,a.seed),(b.kind,b.floors,b.side,b.seed));
    }
    eprintln!("{cases} healthy catalogue layouts / {modules} abstract tiles, including {notch} notched layouts");
}
