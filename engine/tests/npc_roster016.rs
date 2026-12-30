use moderton_engine::{catalog::kind,map::terrain,types::{Act,State,slot},world::World};
fn fixture()->(World,u32){
    let mut w=World::new(128,42);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    let c=w.add_country().unwrap();w.found_city(c,84,84,0).unwrap();
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    w.draw_road(18,20,65,20);w.roads.rebuild(&w.map);
    let b=w.place(kind::PANEL_FIVE,30,21,1,1.).unwrap();
    (w,b)
}
#[test]
fn duplicate_legacy_mover_slot_does_not_advance_twice(){
    let(mut w,b)=fixture();
    let i=w.spawn(1,30.,true,20000).unwrap();
    let id=w.ph(i);
    w.people[i].ride=moderton_engine::types::Ride::Foot;
    w.people[i].x=28.5*12.;w.people[i].z=20.5*12.+4.5;w.go(i,b,Act::Home);
    let saved=w.save();let mut a=World::load(&saved).unwrap();let mut d=World::load(&saved).unwrap();
    d.movers.extend([i as u32,i as u32,i as u32]);
    a.tick+=1;d.tick+=1;a.update_people();d.update_people();
    let x=a.p(id).unwrap();let y=d.p(id).unwrap();
    assert_eq!((x.x.to_bits(),x.z.to_bits(),x.state,x.leg),(y.x.to_bits(),y.z.to_bits(),y.state,y.leg));
    assert!(d.movers.iter().filter(|&&k|k==i as u32).count()<=1);
}
#[test]
fn disappearing_home_does_not_stack_residents_on_one_door(){
    let(mut w,b)=fixture();
    let mut residents=Vec::new();
    for k in 0..96 {
        let i=w.spawn(1,30.,true,20000+k).unwrap();
        w.people[i].home=b;w.people[i].health=1.;
        w.put_inside(i,b,Act::Home,18_000);residents.push(i);
    }
    assert_eq!(w.b(b).unwrap().occupants,96);
    w.remove_building(slot(b),false);
    for (n,&i) in residents.iter().enumerate() {
        let p=&w.people[i];
        assert!(p.alive&&p.state==State::Moving&&p.place==0);
        assert!(w.map.at(p.x,p.z).is_some());
        let c=w.map.at(p.x,p.z).unwrap();
        assert!(!w.map.is_water(c));
        for &j in residents.iter().take(n){
            let q=&w.people[j];
            assert!((p.x-q.x).hypot(p.z-q.z)>=0.71,"old stacking at door: {} and {}",i,j);
        }
    }
    assert!(w.b(b).is_none());
}

#[test]
fn ordinary_goal_less_worker_clears_the_real_portal() {
    let(mut w,b)=fixture();
    let i=w.spawn(1,30.,true,21000).unwrap();
    w.put_inside(i,b,Act::Work,18_000);
    let at=w.door_approach(w.b(b).unwrap());
    w.leave(i);
    let p=&mut w.people[i];
    p.state=State::Moving;p.act=Act::Work;p.goal=0;p.path.clear();
    p.x=at.0;p.z=at.1;p.home=0;p.job=0;
    w.movers.push(i as u32);
    let mut old=at;
    for _ in 0..60 {
        w.tick+=1;w.update_people();
        let p=&w.people[i];
        assert!((p.x-old.0).hypot(p.z-old.1)<=0.301);
        old=(p.x,p.z);
        if w.map.at(p.x,p.z).is_some_and(|k|w.map.building[k]==0) {
            assert!((p.x-at.0).hypot(p.z-at.1)>1.0);return;
        }
    }
    panic!("goal-less former occupant stays at the building portal");
}
