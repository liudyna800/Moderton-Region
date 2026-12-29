//! A newly connected road must be available to a resident starting on
//! ordinary terrain, not only to a car already on a road.
use moderton_engine::{catalog::kind, map::terrain, types::{Act,State}, world::World};

fn pedestrian_uses_current_access(opening:bool,reload_dirty:bool,force_rebuild:bool) {
    let mut w=World::new(128,42);
    w.map.kind.fill(terrain::GRASS);
    w.map.height.fill(4.);
    w.cfg.auto_growth=false;
    w.cfg.auto_war=false;
    let country=w.add_country().unwrap();
    w.found_city(country,84,84,0).unwrap();
    // A small landing between two streets. The main route follows the
    // edge of an inlet, whose short local lawn search cannot traverse it.
    for z in 5..=30 { for x in 10..=60 {
        let k=w.map.idx(x,z).unwrap();
        w.map.kind[k]=terrain::SHALLOW;
    }}
    let start=w.map.idx(30,21).unwrap();
    w.map.kind[start]=terrain::GRASS;
    let home_cell=w.map.idx(30,9).unwrap();
    w.map.kind[home_cell]=terrain::GRASS;
    w.draw_road(30,20,55,20);
    if opening {
        w.draw_road(55,20,55,16);
        w.draw_road(55,14,55,10);
        w.draw_road(30,22,36,22);
    } else {
        w.draw_road(55,20,55,10);
        w.draw_road(30,22,55,22);
        w.draw_road(55,22,55,20);
    }
    w.draw_road(55,10,30,10);
    w.roads.rebuild(&w.map);
    let home=w.place(kind::HOUSE,30,9,1,1.).unwrap();
    let access=w.b(home).unwrap().access as usize;
    let north=w.map.idx(30,20).unwrap();
    let south=w.map.idx(30,22).unwrap();
    assert_eq!(w.roads.net[north]!=w.roads.net[access],opening);
    assert_eq!(w.roads.net[south]!=w.roads.net[access],opening);
    let i=w.spawn(1,25.,true,1).unwrap();
    let (cx,cz)=w.map.center(start);
    w.people[i].x=cx;w.people[i].z=cz+3.9;
    w.people[i].home=home;
    w.people[i].has_car=false;w.people[i].seed=1;
    let connector=if opening {w.map.idx(55,15).unwrap()} else {w.map.idx(37,22).unwrap()};
    assert!(w.set_road(connector,opening));
    assert!(w.roads.dirty);
    if reload_dirty {
        w=World::load(&w.save()).unwrap();
        assert!(w.roads.dirty,"a pending edit remains saved, not silently fixed before testing");
    }
    if force_rebuild {w.roads.rebuild(&w.map);}
    assert!(w.map.detour(start,access,1,2).is_none(),"local search cannot go around the inlet");
    w.go(i,home,Act::Home);
    eprintln!("goal {} expected {}, path {:?}",w.people[i].goal,home,w.people[i].path);
    assert_eq!(w.people[i].goal,home,"reachable home must not be cancelled");
    assert_eq!(w.people[i].path.first().copied(),Some(north as u32));
    assert_eq!(w.people[i].path.last().copied(),Some(access as u32));
    assert_eq!(w.roads.net[north],w.roads.net[access]);
    assert_ne!(w.roads.net[south],w.roads.net[access]);
    let mut prev=(w.people[i].x,w.people[i].z);
    for t in 0..5500{
        w.update_people();w.tick+=1;
        let p=&w.people[i];
        if p.state==State::Inside{
            assert_eq!(p.place,home);
            eprintln!("opening={opening}, reload={reload_dirty}, pre-rebuilt={force_rebuild}: arrived in {} ticks",t+1);
            return;
        }
        let step=(p.x-prev.0).hypot(p.z-prev.1);
        assert!(step<=0.3,"step must remain physically bounded ({step})");
        assert_eq!(p.goal,home,"home trip cancelled at tick {t}");
        prev=(p.x,p.z);
    }
    let p=&w.people[i];
    panic!("home trip stalled at {},{} leg {} wait {} path {:?}",p.x,p.z,p.leg,p.waited,p.path);
}

#[test]
fn pedestrian_uses_newly_connected_access_before_periodic_rebuild() {
    pedestrian_uses_current_access(true,false,false);
}

#[test]
fn pedestrian_avoids_newly_disconnected_access_in_saved_pending_edit() {
    pedestrian_uses_current_access(false,true,false);
}

#[test]
fn pedestrian_uses_current_access_on_already_rebuilt_graph() {
    pedestrian_uses_current_access(true,false,true);
    pedestrian_uses_current_access(false,false,true);
}
