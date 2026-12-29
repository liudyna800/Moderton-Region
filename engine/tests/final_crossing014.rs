//! Demolishing a civilian destination while a walker is crossing from the
//! final road node to its lot must not send them back into traffic.
use moderton_engine::{catalog::kind,map::{terrain,CELL},signals::{signal_phase,SIGNAL_CYCLE},types::{slot,Act,State,Ride},world::World};

fn run(vertical:bool,flip:bool,reuse_slot:bool,remove_road:bool,blocker:bool,junction:u8) {
    let mut w=World::new(128,42);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
    let coord=|along,cross|if vertical{(cross,along)}else{(along,cross)};
    let (x,z)=coord(10,20);let (x1,z1)=coord(60,20);w.draw_road(x,z,x1,z1);
    let (start,end)=if flip{(48,30)}else{(20,38)};
    let side=if flip^vertical{21}else{19};
    if junction!=0 {
        let (x,z)=coord(end,20);let (x1,z1)=coord(end,if side==19{32}else{8});
        w.draw_road(x,z,x1,z1);
    }
    w.roads.rebuild(&w.map);
    let (x,z)=coord(start,side);let home=w.place(kind::HOUSE,x,z,1,1.).unwrap();
    let (x,z)=coord(end,side);let shop=w.place(kind::SHOP,x,z,1,1.).unwrap();
    let b=w.b(shop).unwrap();let access=b.access as usize;let (cx,cz)=w.map.center(access);
    let dir=((b.door.0-cx)/(CELL*0.5),(b.door.1-cz)/(CELL*0.5));
    let dist=|(x,z):(f32,f32)|(x-cx)*dir.0+(z-cz)*dir.1;
    let i=w.spawn(1,25.,true,1).unwrap();
    w.people[i].has_car=false;w.people[i].seed=1;w.people[i].home=home;
    w.put_inside(i,home,Act::Home,5000);w.go(i,shop,Act::Shop);
    let mut found=false;
    for _ in 0..4800 {
        w.update_people();w.tick+=1;
        let p=&w.people[i];
        if p.state==State::Moving && p.ride==Ride::Foot && p.goal==shop && !p.path.is_empty()
            && p.leg as usize==p.path.len() && w.map.at(p.x,p.z)==Some(access)
            && dist((p.x,p.z)).abs()<0.25 {found=true;break;}
    }
    assert!(found,"walker never reached final street-to-gate crossing");
    let mut prev=(w.people[i].x,w.people[i].z);
    w.remove_building(slot(shop),false);
    if reuse_slot {
        // An unrelated building faces the opposite side of a different
        // road cell. The walker must not adopt its entrance or identity.
        let (x,z)=coord(52,40-side);let other=w.place(kind::HOUSE,x,z,1,1.).unwrap();
        assert_eq!(slot(other),slot(shop));assert_ne!(other,shop);
    }
    if junction==2 {
        // The new road now occupies the former lot. There is no surviving
        // pavement at the middle of any edge: the resident needs a corner.
        let (x,z)=coord(end,20);let (x1,z1)=coord(end,if side==19{8}else{32});
        w.draw_road(x,z,x1,z1);assert_eq!(w.map.road_mask(access).count_ones(),4);
    }
    if remove_road {assert!(w.set_road(access,false));}
    let obstruction=if blocker {
        let j=w.spawn(1,30.,true,500).unwrap();
        let point=(prev.0+1.35*dir.0,prev.1+1.35*dir.1);
        let p=&mut w.people[j];p.state=State::Duty;p.ride=Ride::Foot;(p.x,p.z)=point;
        Some(point)
    }else{None};
    if junction!=0 {
        let (x,z)=w.map.xz(access);
        // The phase changes after the walker already entered the roadway.
        w.tick+=(SIGNAL_CYCLE-signal_phase(w.tick,x,z))%SIGNAL_CYCLE;
    }
    if flip||reuse_slot||junction!=0 {w=World::load(&w.save()).unwrap();}
    let(mut step,mut gap)=(0.0f32,f32::INFINITY);
    for t in 0..180 {
        w.update_people();w.tick+=1;
        let p=&w.people[i];
        if p.goal!=shop {
            if remove_road {assert_eq!(t,0,"removed roadway is not a usable crossing");}
            else {assert!(dist(prev)>=3.59,"cancelled in traffic at {:.3}m on tick {t}",dist(prev));}
            if junction==2 {assert!((prev.0-cx).abs()>=3.59&&(prev.1-cz).abs()>=3.59,"walker must reach a corner pavement");}
            eprintln!("vertical={vertical} flip={flip} reused={reuse_slot} blocked={blocker} junction={junction} road_removed={remove_road}: after {t} ticks, signed curb distance {:.3}m, max step {step:.3}m",dist(prev));
            if blocker{eprintln!("Minimum pedestrian spacing: {gap:.3}m");}
            return;
        }
        assert_eq!(p.state,State::Moving);
        let now=(p.x,p.z);step=step.max((now.0-prev.0).hypot(now.1-prev.1));
        assert!(step<=0.301,"teleport: {step}");
        if let Some(q)=obstruction {
            gap=gap.min((now.0-q.0).hypot(now.1-q.1));assert!(gap>=0.499,"entered pedestrian body");
        }else{assert!(dist(now)>=dist(prev)-0.001,"walker turned back across the road");}
        prev=now;
    }
    panic!("obsolete destination still held");
}

#[test]fn final_shop_crossing_continues_after_deletion_in_both_directions(){
    for flip in [false,true]{run(false,flip,false,false,false,0);}
}
#[test]fn perpendicular_crossings_survive_reused_slot_and_reload(){
    for flip in [false,true]{run(true,flip,true,false,false,0);}
}
#[test]fn occupied_path_steers_around_real_person_before_cancelling(){
    run(false,true,true,false,true,0);
}
#[test]fn erased_final_access_is_not_a_road_crossing(){
    run(false,false,false,true,false,0);
}
#[test]fn changing_to_red_after_venue_removal_does_not_stop_a_committed_crossing(){
    run(false,false,true,false,false,1);
}
#[test]fn road_through_former_lot_leaves_a_real_corner_pavement(){
    run(false,false,true,false,false,2);
}
