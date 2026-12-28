//! Ordinary environmental display props, staged directly as neutral scene
//! metadata. No motion or damage-generation function is used.
use moderton_engine::{
    catalog::kind::POINT_TOWER,
    export::{View, HEADER},
    map::terrain,
    types::{Debris, Damage},
    world::World,
};

fn prop(pos:[f32;3],rest:bool) -> Debris {
    Debris{
        pos,vel:[0.0;3],yaw:0.0,pitch:0.0,spin:[0.0;2],
        size:[0.5,0.3,0.5],style:0,until:10000,rest,shown:([0.0;3],0),
    }
}

#[test]
fn resting_prop_export_respects_declared_room_and_terrain_without_editing_saved_objects() {
    let mut w=World::new(128,59);
    w.map.kind.fill(terrain::GRASS);
    w.map.height.fill(4.0);
    w.draw_road(10,20,60,20);
    w.roads.rebuild(&w.map);
    let h=w.place(POINT_TOWER,31,21,0,1.0).unwrap();
    let b=w.b(h).unwrap();
    let g=b.grid();
    let y0=b.y;
    let n=g.nx*g.nz*g.floors;
    let mut hp=vec![255;n];
    hp[g.index(0,6,0)]=0;
    hp[g.index(0,7,0)]=0;
    w.b_mut(h).unwrap().damage=Some(Box::new(Damage{
        whole:n as u32*255,hp,glass:vec![0;n],glaze:0,
    }));
    let x=g.x0+g.sx*0.5;
    let z=g.z0+g.sz*0.5;
    let floor=[x,y0+9.2,z];
    let roof=[x,y0+g.floors as f32*3.0+0.2,z];
    let void=[x,y0+21.2,z];
    let ground=[20.0,4.2,20.0];
    let old_outdoor_prop=[40.0,20.0,40.0];
    let current_display_prop=[60.0,20.0,40.0];
    w.debris=vec![
        prop(floor,true),prop(void,true),prop(ground,true),
        prop(old_outdoor_prop,true),prop(current_display_prop,false),prop(roof,true),
    ];
    w=World::load(&w.save()).unwrap();
    let before=w.save();
    let v=View{x:0.0,z:0.0,dx:0.0,dz:0.0,near:0.0,far:0.0,follow:0,limit:0};
    let mut data=Vec::new();
    w.snapshot(&v,&mut data);
    assert_eq!(data[9],4,"only the two clearly detached resting props are not emitted");
    assert_eq!(&data[4..9],&[0;5]); // no ordinary actor records precede the fixture's props
    let after: Vec<_>=(0..data[9] as usize).map(|k| {
        let i=HEADER+k*12+3;
        [f32::from_bits(data[i]),f32::from_bits(data[i+1]),f32::from_bits(data[i+2])]
    }).collect();
    assert_eq!(after, vec![floor,ground,current_display_prop,roof]);
    // No scene records were silently removed or relocated in the save.
    assert_eq!(w.debris.len(),6);
    assert_eq!(before,w.save());
    w.snapshot(&v,&mut data);
    assert_eq!(data[9],4);
    // Rebuilding the missing local room metadata makes the previously
    // omitted ordinary prop coherent with the visible scene again. The
    // first restored record must interpolate from itself, not a stale frame.
    w.b_mut(h).unwrap().damage.as_mut().unwrap().hp[g.index(0,7,0)]=255;
    w.snapshot(&v,&mut data);
    assert_eq!(data[9],5);
    let restored=HEADER+12;
    assert_eq!(&data[restored..restored+3], &data[restored+3..restored+6]);
    assert_eq!(w.debris[1].pos,void);
}
