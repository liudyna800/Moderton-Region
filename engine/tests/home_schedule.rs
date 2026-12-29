use moderton_engine::{world::World,types::{Act,State}};
#[test]
fn daily_home_occupancy_and_departures() {
    let mut w=World::new(192,7);w.cfg.auto_war=false;w.cfg.auto_growth=false;w.populate(1,1,900);
    let n=w.people.len();
    let mut previous=vec![true;n];let mut exits=0;let mut lowest=n;let mut longest=0;
    let mut worked=false;let mut studied=false;let mut walked=false;
    for t in 0..w.cfg.day_ticks*2 {
        if t==w.cfg.day_ticks { let save=w.save();w=World::load(&save).unwrap();assert_eq!(save,w.save()); }
        w.step();
        let mut at_home=0;let mut leaving=0;
        for (i,p) in w.people.iter().take(n).enumerate() {
            worked|=p.alive&&p.act==Act::Work&&p.state==State::Inside;
            studied|=p.alive&&p.act==Act::Study&&p.state==State::Inside;
            walked|=p.alive&&p.act==Act::Walk&&p.state==State::Moving;
            let now=p.alive&&p.state==State::Inside&&p.place==p.home&&p.home!=0;
            if previous[i]&&!now {exits+=1;}
            previous[i]=now;
            if now {at_home+=1;}
            if now&&w.indoor_journeys.get(&w.ph(i)).is_some_and(|j|j.phase==2) {leaving+=1;}
        }
        lowest=lowest.min(at_home);
        if w.tick%300==0{
            eprintln!("day {} {:04.1} home {}/{} exits/30m {} leaving {}",w.day(),w.hour(),at_home,n,exits,leaving);
            longest=longest.max(exits);exits=0;
        }
    }
    eprintln!("minimum home={lowest}/{n}; maximum departures in 30m={longest}");
    assert!(lowest>=n/5,"homes nearly emptied: {lowest}/{n}");
    assert!(longest<n/6,"too many simultaneous departures: {longest}/{n}");
    assert!(worked&&studied&&walked,"residents must still attend work, school and leisure");
}

#[test]
fn a_late_pupil_does_not_keep_queuing_after_dismissal() {
    use moderton_engine::catalog::kind::SCHOOL;
    let mut w = World::new(192, 7);
    w.populate(1, 1, 900);
    let school = w.buildings.iter().position(|b| b.alive && b.kind == SCHOOL).unwrap();
    let goal = w.bh(school);
    let (x, z) = w.door_approach(&w.buildings[school]);
    let i = w.spawn(1, 12., true, 123).unwrap();
    w.tick = w.hour_ticks() * 15;
    let p = &mut w.people[i];
    p.x = x;
    p.z = z;
    p.goal = goal;
    p.act = Act::Study;
    p.leg = 1;
    w.update_people();
    assert_ne!(w.people[i].place, goal);
    assert_ne!(w.people[i].goal, goal);
}
