//! Urgent everyday needs must not reverse a walker in active traffic.
use moderton_engine::{catalog::kind,map::terrain,signals::{signal_phase,SIGNAL_CYCLE},types::{Act,State,Ride},world::World};


fn urgent_on_crossing(hungry:bool){
    for corner in [false,true]{
        let mut w=World::new(128,42);
        w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.cfg.auto_growth=false;w.cfg.auto_war=false;w.frontier=false;
        w.draw_road(10,20,60,20);w.draw_road(30,if corner{20}else{10},30,30);w.roads.rebuild(&w.map);
        let cell=w.map.idx(30,20).unwrap();let (cx,cz)=w.map.center(cell);
        let home=w.place(kind::HOUSE,21,21,1,1.).unwrap();
        let dest=w.place(kind::PARK,55,21,1,1.).unwrap();
        let i=w.spawn(1,25.,true,1).unwrap();
        w.people[i].has_car=false;w.people[i].seed=1;w.people[i].home=home;
        w.put_inside(i,home,Act::Home,5000);
        w.go(i,dest,Act::Walk);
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
        assert!(w.people[i].ride==Ride::Foot&&w.people[i].goal==dest);
        assert!((cx-2.5..cx+1.0).contains(&w.people[i].x),"walker must be within the stripe");
        assert!((w.people[i].z-cz-4.8).abs()<0.5,"walker z={:.3} x={:.3}",w.people[i].z-cz,w.people[i].x-cx);
        // The ordinary periodic needs check is due while still on the zebra.
        w.tick+=(600-(w.tick+i as u32)%600)%600;
        w.people[i].since=w.tick;
        w.people[i].meals=4;
        w.people[i].money=0.;
        w.people[i].hunger=if hungry{1.9}else{0.1};
        w.people[i].energy=if hungry{0.8}else{0.05};
        if corner {w=World::load(&w.save()).unwrap();}
        let start=w.people[i].x;let mut prev=start;
        let mut cleared=false;
        for _ in 0..240{
            w.update_people();w.tick+=1;
            let p=&w.people[i];
            assert_eq!(p.goal,dest,"urgent resident abandoned zebra at {:.3}m from center",prev-cx);
            assert!(p.x>=prev-0.001,"urgent needs changed walking direction inside zebra");
            assert!(p.x-prev<=0.3,"movement must remain physically bounded");
            prev=p.x;
            if p.x>=cx+3.7{cleared=true;break;}
        }
        assert!(cleared,"walker must actually exit onto pavement despite urgent everyday needs");
        // Advance ordinary simulation time, not a teleported endpoint. The
        // same original errand stays active until the next safe needs scan.
        let due=w.tick+(600-(w.tick+i as u32)%600)%600;
        while w.tick<due{
            let from=(w.people[i].x,w.people[i].z);
            w.update_people();w.tick+=1;
            let p=&w.people[i];
            assert_eq!(p.goal,dest);
            assert!((p.x-from.0).hypot(p.z-from.1)<=0.3);
        }
        w.update_people();w.tick+=1;
        assert_eq!(w.people[i].goal,home,"ordinary needs still must be handled on next safe scan");
        assert_eq!(w.people[i].act,if hungry{Act::Eat}else{Act::Sleep});
        eprintln!("T={corner} hungry={hungry}: cleared from {:.3} to {:.3} m before choosing home",start-cx,prev-cx);
    }
}

#[test]
fn hunger_check_does_not_reverse_a_walker_in_the_zebra(){urgent_on_crossing(true);}
#[test]
fn exhaustion_check_does_not_reverse_a_walker_in_the_zebra(){urgent_on_crossing(false);}
