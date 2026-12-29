//! Civilians finishing an ordinary crossing when a venue has been removed by the player.
use moderton_engine::{catalog::kind,map::terrain,signals::{signal_phase,SIGNAL_CYCLE},types::{slot,Act,State,Ride},world::World};

fn venue_removal(park:bool, remove_road:bool){
    for corner in [false,true] {
        let mut w=World::new(128,42);
        w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.cfg.auto_growth=false;w.cfg.auto_war=false;
        w.draw_road(10,20,60,20);w.draw_road(30,if corner{20}else{10},30,30);w.roads.rebuild(&w.map);
        let cell=w.map.idx(30,20).unwrap();let (cx,cz)=w.map.center(cell);
        let home=w.place(kind::HOUSE,21,21,1,1.).unwrap();
        let goal=w.place(if park{kind::PARK}else{kind::SHOP},if park{55}else{39},21,1,1.).unwrap();
        let i=w.spawn(1,25.,true,1).unwrap();
        w.people[i].has_car=false;w.people[i].seed=1;w.people[i].home=home;
        w.put_inside(i,home,Act::Home,5000);
        w.go(i,goal,if park{Act::Walk}else{Act::Shop});
        for _ in 0..1200{
            if w.people[i].state==State::Moving&&w.people[i].x>cx-10. {break;}
            w.update_people();w.tick+=1;
        }
        let (x,z)=w.map.xz(cell);
        let old=signal_phase(w.tick,x,z);w.tick+=(SIGNAL_CYCLE+210-old)%SIGNAL_CYCLE;
        for _ in 0..200{
            if w.people[i].x>cx-2.5 {break;}
            w.update_people();w.tick+=1;
        }
        assert!(w.people[i].ride==Ride::Foot&&w.people[i].goal==goal);
        assert!((cx-2.5..cx+1.0).contains(&w.people[i].x),"walker must be within the stripe");
        assert!((w.people[i].z-cz-4.8).abs()<0.5,"walker z={:.3} x={:.3} path {:?} leg {}",w.people[i].z-cz,w.people[i].x-cx,w.people[i].path,w.people[i].leg);
        let start=w.people[i].x;
        w.remove_building(slot(goal),false);
        assert!(w.b(goal).is_none());
        if remove_road {
            // An erased route anchor is no longer a valid exit from the
            // crossing. Do not blindly follow it after the road edit.
            let anchor=w.people[i].path[w.people[i].leg as usize] as usize;
            assert!(w.map.road[anchor]);
            assert!(w.set_road(anchor,false));
            if corner {w=World::load(&w.save()).unwrap();}
            w.update_people();w.tick+=1;
            assert_ne!(w.people[i].goal,goal,"missing road anchor must not preserve the missing destination");
            continue;
        }
        if corner {
            // Reuse the deleted venue's slot to check that old trips cannot
            // accidentally adopt the new building's handle.
            let replacement=w.place(kind::HOUSE,if park{55}else{39},21,1,1.).unwrap();
            assert_eq!(slot(replacement),slot(goal));
            assert_ne!(replacement,goal);
            // The in-progress route remains valid across a normal save
            // and a green-to-red transition while already in the road.
            w=World::load(&w.save()).unwrap();
            let old=signal_phase(w.tick,x,z);
            w.tick+=(SIGNAL_CYCLE-old)%SIGNAL_CYCLE;
        }
        let mut prev=start;
        let mut cancelled=false;
        for _ in 0..120{
            w.update_people();w.tick+=1;
            let p=&w.people[i];
            if p.goal!=goal{
                assert!(prev>=cx+3.59,"removed {} abandoned route before reaching pavement at {:.3}m from the junction center",if park{"park"}else{"shop"},prev-cx);
                cancelled=true;break;
            }
            assert!(p.x>=prev-0.001,"crossing must not reverse");
            assert!(p.x-prev<=0.3,"no teleport");
            prev=p.x;
        }
        assert!(cancelled,"ordinary removal must promptly cancel the trip once clear of the road");
        eprintln!("T={corner} park={park}: crossing cleared before cancellation at {:.3}m",prev-cx);
    }
}

#[test]
fn ordinary_shop_removal_waits_until_crossing_clears(){venue_removal(false,false);}
#[test]
fn ordinary_park_removal_waits_until_crossing_clears(){venue_removal(true,false);}

#[test]
fn missing_road_anchor_does_not_keep_an_obsolete_destination(){venue_removal(false,true);}
