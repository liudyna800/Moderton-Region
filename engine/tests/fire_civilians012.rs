//! Ordinary, manually flagged building fires. Only civilian people processing
//! runs: no incident generation, damage simulation or destruction effects.
use moderton_engine::{catalog::kind,map::terrain,people::IndoorJourney,
    types::{Act,Damage,Handle,State,slot},world::World};

fn town()->(World,Handle,Handle){
    let mut w=World::new(128,42);w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    let c=w.add_country().unwrap();w.found_city(c,84,84,0).unwrap();
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    w.draw_road(10,20,65,20);w.roads.rebuild(&w.map);
    let home=w.place(kind::PANEL_FIVE,30,21,1,1.).unwrap();
    let shop=w.place(kind::SHOP,53,21,1,1.).unwrap();
    (w,home,shop)
}
fn resident(w:&mut World,home:Handle,act:Act,floor:u16)->usize{
    let i=w.spawn(1,28.,true,300+w.population).unwrap();let id=w.ph(i);
    w.people[i].has_car=false;w.people[i].home=home;
    let b=w.b_mut(home).unwrap();b.residents+=1;
    let flat=floor*(b.w*b.d)as u16;
    w.flats.insert(id,(home,flat));w.put_inside(i,home,act,18000);
    i
}
#[test]
fn active_apartment_fire_preempts_even_a_future_departure_and_keeps_real_occupants(){
    let (mut w,home,shop)=town();
    let ids=[resident(&mut w,home,Act::Read,3),resident(&mut w,home,Act::Sleep,2)];
    // A valid pending routine departure assigned a much later door slot.
    let k=ids[1];let h=w.ph(k);
    let start=w.tick+1800;let end=start+160;
    w.people[k].goal=shop;w.people[k].leg=Act::Shop as u16;
    w.indoor_journeys.insert(h,IndoorJourney{phase:2,start,end,from:1.,floor:2});w.schedule(k,end);
    let population=w.population;
    w.b_mut(home).unwrap().fire=12.;w=World::load(&w.save()).unwrap();
    let alarm=w.tick;let door=w.door_approach(w.b(home).unwrap());let mut left=vec![];
    let mut scheduled=None;
    for _ in 0..600 {
        w.tick+=1;w.update_people();
        if w.tick==alarm+30 {
            for &i in &ids {let j=w.indoor_journeys[&w.ph(i)];assert_eq!(j.phase,3,"fire should cancel ordinary routines and future shifts");assert!(j.end<start);}
            assert_eq!(w.b(home).unwrap().occupants,2);
            scheduled=Some(ids.map(|i|w.indoor_journeys[&w.ph(i)].end));
            w=World::load(&w.save()).unwrap();
        }
        if let Some(ends)=scheduled {
            for (n,&i) in ids.iter().enumerate(){
                let p=&w.people[i];
                if p.state==State::Inside&&p.place==home{
                    let j=w.indoor_journeys[&w.ph(i)];assert_eq!(j.phase,3);
                    if j.end>w.tick+12 {assert_eq!(j.end,ends[n],"repeated fire scan must not push free exit into future");}
                } else if !left.contains(&i){
                    assert!((p.x-door.0).hypot(p.z-door.1)<1.0);assert!(w.tick>=ends[n],"no upstairs teleport");
                    left.push(i);
                }
            }
            assert_eq!(w.b(home).unwrap().occupants as usize,ids.len()-left.len());
        }
        assert_eq!(w.population,population);
        if left.len()==ids.len(){break;}
    }
    assert_eq!(left.len(),2);assert_eq!(w.services.rescued,2);
}
#[test]
fn unavailable_exit_keeps_exact_floor_pending_and_releases_only_after_reopening(){
    let (mut w,home,_)=town();let i=resident(&mut w,home,Act::Repair,3);let id=w.ph(i);
    let g=w.b(home).unwrap().grid();let layer=g.nx*g.nz;let n=layer*g.floors;
    let mut hp=vec![255;n];hp[..layer].fill(0);
    w.b_mut(home).unwrap().damage=Some(Box::new(Damage{whole:n as u32*255,hp,glass:vec![0;n],glaze:0}));
    w.b_mut(home).unwrap().fire=1.;
    for _ in 0..140{w.tick+=1;w.update_people();}
    let j=w.indoor_journeys[&id];assert_eq!((j.phase,j.floor),(3,3));assert_eq!(j.start,j.end);
    assert_eq!(w.people[i].state,State::Inside);assert_eq!(w.b(home).unwrap().occupants,1);
    w.b_mut(home).unwrap().fire=0.;w.b_mut(home).unwrap().damage=None;let resume=w.tick;
    w=World::load(&w.save()).unwrap();
    for _ in 0..600 {w.tick+=1;w.update_people();if w.people[i].place!=home{break;}}
    assert!(w.tick>=resume+48);assert_eq!(w.b(home).unwrap().occupants,0);assert_eq!(w.services.rescued,1);
}
#[test]
fn evacuees_do_not_return_to_a_building_still_emptying_after_the_fire_is_out(){
    let (mut w,home,_)=town();let a=resident(&mut w,home,Act::Home,4);
    let b=resident(&mut w,home,Act::Eat,1);
    w.leave(b);let (x,z)=w.b(home).unwrap().door;w.people[b].x=x+8.;w.people[b].z=z;
    w.people[b].state=State::Moving;w.movers.push(b as u32);
    w.go(b,home,Act::Eat);assert_eq!(w.people[b].goal,home);
    assert_eq!(w.evacuate_building(slot(home)),1);
    assert_eq!(w.b(home).unwrap().fire,0.);
    let h=w.ph(a);let finish=w.indoor_journeys[&h].end;
    w=World::load(&w.save()).unwrap();
    for _ in 0..40 {w.tick+=1;w.update_people();if w.people[b].goal!=home {break;}}
    assert!(w.tick<finish);assert_ne!(w.people[b].goal,home,"returning shopper kept blocking active evacuation");
    w.go(b,home,Act::Eat);assert_ne!(w.people[b].goal,home);
    w.take_cover(b,None);assert_ne!(w.people[b].goal,home,"evacuating home is not a shelter");
    for _ in 0..600{w.tick+=1;w.update_people();if w.b(home).unwrap().occupants==0{break;}}
    assert_eq!(w.b(home).unwrap().occupants,0);
    w.go(b,home,Act::Home);assert_eq!(w.people[b].goal,home,"admission immediately reopens after last real exit");
}
#[test]
fn returning_resident_completes_crosswalk_before_leaving_the_firebound_route(){
    use moderton_engine::signals::{signal_phase,SIGNAL_CYCLE};
    for tee in [false,true]{
        let mut w=World::new(128,42);w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
        let c=w.add_country().unwrap();w.found_city(c,84,84,0).unwrap();w.cfg.auto_war=false;w.cfg.auto_growth=false;
        w.draw_road(10,20,60,20);w.draw_road(30,if tee{20}else{10},30,30);w.roads.rebuild(&w.map);
        let cell=w.map.idx(30,20).unwrap();let (cx,_)=w.map.center(cell);
        let from=w.place(kind::OFFICE,21,21,1,1.).unwrap();let home=w.place(kind::PANEL_FIVE,49,21,1,1.).unwrap();
        let i=resident(&mut w,home,Act::Eat,0);w.people[i].seed=1;
        w.put_inside(i,from,Act::Work,4000);w.go(i,home,Act::Eat);
        for _ in 0..1200{if w.people[i].state==State::Moving&&w.people[i].x>cx-10.{break;}w.update_people();w.tick+=1;}
        let (x,z)=w.map.xz(cell);let old=signal_phase(w.tick,x,z);
        w.tick+=(SIGNAL_CYCLE+210-old)%SIGNAL_CYCLE;
        for _ in 0..200{if w.people[i].x>cx-2.5{break;}w.update_people();w.tick+=1;}
        let mut prev=w.people[i].x;assert!((cx-2.5..cx+1.).contains(&prev));
        w.b_mut(home).unwrap().fire=20.;
        if tee{w=World::load(&w.save()).unwrap();}
        let mut cancelled=false;
        for _ in 0..160 {
            w.update_people();w.tick+=1;let p=&w.people[i];
            if p.goal!=home {assert!(prev>=cx+3.59,"cancelled inside active crossing at {}",prev-cx);cancelled=true;break;}
            assert!(p.x>=prev-0.001&&p.x-prev<=0.3);prev=p.x;
        }
        assert!(cancelled,"once beneath own feet is safe, do not continue to the burning apartment");
    }
}

#[test]
fn alarm_accounts_for_all_128_real_residents_without_instant_exits_or_new_people(){
    let (mut w,home,_)=town();let pop_before=w.population;
    // Several ordinary safe public destinations on both sides of the street.
    for x in [15,21,38,44,59] {w.place(kind::SHOP,x,21,1,1.).unwrap();}
    let ids:Vec<_>=(0..128).map(|k|resident(&mut w,home,if k%2==0{Act::Sleep}else{Act::Read},k%5)).collect();
    let population=w.population;assert_eq!(population,pop_before+128);
    let start=w.tick;let door=w.door_approach(w.b(home).unwrap());
    w.b_mut(home).unwrap().fire=2.;
    let mut left=std::collections::BTreeSet::new();
    for _ in 0..4500 {
        w.tick+=1;w.update_people();
        let mut inside=0;
        for &i in &ids {let p=&w.people[i];assert!(p.alive);assert_eq!(p.home,home);
            if p.state==State::Inside&&p.place==home {
                assert!(!left.contains(&i),"never return to the burning building");
                inside+=1;
            }else if left.insert(i){
                assert!((p.x-door.0).hypot(p.z-door.1)<1.,"actual doorway departure");
            }
        }
        assert_eq!(w.population,population);assert_eq!(inside+left.len(),128);
        assert_eq!(inside,w.b(home).unwrap().occupants as usize);
        if w.tick==start+30 {
            assert_eq!(inside,128);
            assert!(ids.iter().all(|&i|w.indoor_journeys[&w.ph(i)].phase==3));
            w=World::load(&w.save()).unwrap();
        }
        if left.len()==128{break;}
    }
    eprintln!("fire roster: {}/128 physical departures in {} ticks",left.len(),w.tick-start);
    assert_eq!(left.len(),128);assert_eq!(w.services.rescued,128);
}
