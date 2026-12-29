//! Single-cell errands must not send residents from the sidewalk into the
//! middle of the same street only to walk back to the entrance.
use moderton_engine::{catalog::kind,map::{terrain,DIRS},types::{Act,State},world::World};

#[test]
fn resident_on_entrance_side_finishes_short_errand_without_entering_road(){
    for junction in [false,true] { for orientation in [0usize,1,2,3] {
        let mut w=World::new(128,42);
        w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.0);
        w.cfg.auto_growth=false;w.cfg.auto_war=false;
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        let (x,z)=if orientation%2==0 {(30,20)}else{(20,30)};
        let (nx,nz)=DIRS[orientation];
        let (tx,tz)=(-nz,nx);
        w.draw_road(x-18*tx,z-18*tz,x+18*tx,z+18*tz);
        // A T-junction with the third arm pointing away from the entrance.
        if junction {w.draw_road(x,z,x+8*nx,z+8*nz);}
        w.roads.rebuild(&w.map);
        // A one-cell house footprint means its only access is this street cell.
        let home=w.place(kind::HOUSE,x-nx,z-nz,1,1.).unwrap();
        let b=w.b(home).unwrap();assert_eq!(b.side as usize,orientation);
        let at=b.access as usize;assert_eq!(w.map.xz(at),(x,z));
        let (cx,cz)=w.map.center(at);
        let i=w.spawn(1,25.,true,0).unwrap();
        let p=&mut w.people[i];p.home=home;p.has_car=false;p.seed=8;
        p.x=cx-nx as f32*4.8+tx as f32*1.7;
        p.z=cz-nz as f32*4.8+tz as f32*1.7;
        let start=(p.x,p.z);
        w.go(i,home,Act::Home);
        assert_eq!(w.people[i].path,vec![at as u32]);
        if junction {
            // Restoring a saved one-cell route should also avoid the
            // bogus waypoint without altering the path's save layout.
            w=World::load(&w.save()).unwrap();
            assert_eq!(w.people[i].path,vec![at as u32]);
        }
        let mut min_side=6.;let mut walked=0.;let mut previous=start;
        for _ in 0..200 {
            w.update_people();w.tick+=1;
            let p=&w.people[i];
            if p.state==State::Inside {assert_eq!(p.place,home);break;}
            min_side=f32::min(min_side,-((p.x-cx)*nx as f32+(p.z-cz)*nz as f32));
            let step=(p.x-previous.0).hypot(p.z-previous.1);
            assert!(step<=0.3,"movement must remain physically bounded");
            walked+=step;previous=(p.x,p.z);
        }
        eprintln!("junction {junction} orientation {orientation}: min side {min_side:.3} walked {walked:.3} state {:?}",w.people[i].state);
        assert!(min_side>=3.6,"same-side pedestrian entered traffic lane for an unnecessary detour");
        assert!(w.people[i].state==State::Inside,"resident must finish the local errand");
        assert!(walked<7.0,"local pedestrian should not go on a long zigzag");
    }}
}
