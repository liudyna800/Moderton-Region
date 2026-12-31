//! The bell is an absolute school-day time, not seven hours after each arrival.
//! Exercise a healthy school, its actual entrance and clock, without starting a global simulation.
use moderton_engine::{catalog::kind, map::terrain, rng::hash, types::{Act, State}, world::World};

fn room(day_ticks:u32)->(World,usize,u32,u32,u32) {
    let mut w=World::new(96,42);
    w.cfg.day_ticks=day_ticks;w.cfg.auto_growth=false;w.cfg.auto_war=false;
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    let c=w.add_country().unwrap();w.found_city(c,66,66,0).unwrap();
    w.draw_road(9,18,40,18);w.roads.rebuild(&w.map);
    let home=w.place(kind::HOUSE,20,19,1,1.).unwrap();
    let school=w.place(kind::SCHOOL,28,19,1,1.).unwrap();
    let i=w.spawn(1,12.,true,111).unwrap();
    // An early-starting pupil whose own dismissal is well after 14:00.
    let fraction=|seed,salt|(hash(seed^salt)>>8) as f32 / 16_777_216.;
    let seed=(1..10000).find(|&s|fraction(s,0xb437_1acf)<0.06 && fraction(s,0x1863_4ab1)>0.85).unwrap();
    let end=14.+fraction(seed,0x1863_4ab1)*0.8;
    let bell=(0..w.cfg.day_ticks).find(|&n|n as f32*24./w.cfg.day_ticks as f32>=end).unwrap();
    let p=&mut w.people[i];p.seed=seed;p.home=home;p.has_car=false;p.skill=1.;p.energy=1.;p.hunger=0.;p.day=0;
    w.b_mut(home).unwrap().residents+=1;
    (w,i,school,home,bell)
}

fn threshold(w:&mut World,i:usize,school:u32) {
    let b=w.b(school).unwrap();let access=b.access;let q=w.door_approach(b);
    let p=&mut w.people[i];p.x=q.0;p.z=q.1;p.since=w.tick;p.goal=school;p.act=Act::Study;p.path=vec![access];p.leg=2;
    w.update_people();
}

fn attend(day_ticks:u32,arrival:f32,reload:bool) {
    let (mut w,i,school,_,bell)=room(day_ticks);
    w.tick=(arrival * day_ticks as f32 /24.) as u32;
    threshold(&mut w,i,school);
    assert_eq!(w.people[i].place,school,"admitted through the real door");
    let climb=w.indoor_journeys[&w.ph(i)].end;
    assert!(climb>w.tick && climb<bell);
    let old_skill=w.people[i].skill;
    if reload{w=World::load(&w.save()).unwrap();}
    eprintln!("arrival {} climb {} ticks, study due {} vs personal bell {}",w.tick,climb-w.tick,w.people[i].wake,bell);
    assert_eq!(w.people[i].wake,bell,"arrival and walking up the stairs cannot change the pupil's bell");
    while w.tick<bell-1 {w.tick+=1;w.update_people();}
    assert_eq!(w.people[i].skill,old_skill);
    assert_eq!((w.people[i].act,w.people[i].place),(Act::Study,school));
    w.tick+=1;w.update_people();
    assert_eq!(w.people[i].skill,old_skill+0.002,"only a completed class is credited");
}
#[test] fn early_pupil_stays_until_their_bell_after_seven_hours(){attend(14400,7.1,false);}
#[test] fn classroom_entry_does_not_shift_dismissal_after_reload(){attend(14393,10.25,true);}
#[test] fn pupil_cannot_start_a_lesson_they_would_spend_entirely_on_the_stairs(){
    let (mut w,i,school,_,bell)=room(14400);w.tick=bell-2;
    let p=w.people[i].skill;threshold(&mut w,i,school);
    assert_eq!(w.people[i].state,State::Moving);
    assert_eq!(w.people[i].goal,0);
    assert_eq!(w.b(school).unwrap().occupants,0);
    assert_eq!(w.people[i].skill,p);
    let save=w.save();let w=World::load(&save).unwrap();assert_eq!(w.b(school).unwrap().occupants,0);
}

#[test]
fn restarting_the_same_class_inside_does_not_extend_it_to_pay_for_the_stairs() {
    let (mut w,i,school,_,bell)=room(14400);w.tick=10*w.hour_ticks();
    threshold(&mut w,i,school);
    let j=w.indoor_journeys[&w.ph(i)];
    w.tick+=3;w.go(i,school,Act::Study);
    assert_eq!(w.people[i].wake,bell);
    assert_eq!(w.indoor_journeys[&w.ph(i)].end,j.end);
    assert_eq!(w.b(school).unwrap().occupants,1);
}

#[test]
fn too_late_return_to_class_keeps_the_existing_descent() {
    let (mut w,i,school,home,bell)=room(14400);
    w.tick=bell-44;
    w.put_inside(i,school,Act::Study,44);w.go(i,home,Act::Home);
    // More than half the original descent passed; there are only 4 ticks
    // of class left. Going back up cannot produce a completed lesson.
    for _ in 0..40 {w.tick+=1;w.update_people();}
    let j=w.indoor_journeys[&w.ph(i)];assert_eq!(j.phase,2);
    let original=w.people[i].wake;
    w.go(i,school,Act::Study);
    assert_eq!(w.people[i].goal,home);
    assert_eq!(w.indoor_journeys[&w.ph(i)].phase,2);
    assert_eq!(w.people[i].wake,original);
}
