use moderton_engine::{world::World,types::{Act,State,Ride}};
use std::collections::BTreeSet;

#[test]
fn a_city_has_real_home_routines_and_foot_walks_and_keeps_them_in_saves(){
 let mut w=World::new(192,7);w.cfg.auto_war=false;w.populate(1,1,550);
 let mut seen=BTreeSet::new();
 for t in 0..w.cfg.day_ticks*3{
  w.step();
  if t%60!=0{continue;}
  for p in w.people.iter().filter(|p|p.alive){
   seen.insert(p.act as u8);
   if p.act==Act::Walk && p.state==State::Moving{assert_eq!(p.ride,Ride::Foot);}
  }
 }
 for act in [Act::Cook,Act::Wash,Act::Bathe,Act::Clean,Act::Dishes,Act::Read,Act::Relax,Act::Laundry,Act::Plants,Act::Walk,Act::Phone]{
  assert!(seen.contains(&(act as u8)),"missing {:?}",act);
 }
 assert!(w.routines.iter().any(|r|r.washed_at>0&&r.bathed_at>0));
 assert!(w.routines.iter().any(|r|r.done&512!=0),"actual phone sessions complete and update the diary");
 let loaded=World::load(&w.save()).unwrap();
 assert_eq!(w.routines,loaded.routines);
 assert_eq!(w.population,loaded.population);
}
#[test]
fn cooking_precedes_eating_and_does_not_create_food_or_change_occupancy(){
 let mut w=World::new(192,11);w.cfg.auto_war=false;w.populate(1,1,300);
 let i=w.people.iter().position(|c|c.alive&&c.home!=0&&w.age(c)>18.&&c.meals>=2).unwrap();
 let h=w.people[i].home;
 w.quit_job(i);w.people[i].hunger=0.63;w.people[i].energy=0.9;w.people[i].meals=4;w.people[i].money=0.;
 w.put_inside(i,h,Act::Home,1);
 let (x,z)=(w.people[i].x,w.people[i].z);
 let mut cooked=false;let mut ate=false;
 for _ in 0..800{
  w.step();let p=&w.people[i];
  if p.act==Act::Cook&&p.state==State::Inside{cooked=true;assert_eq!(p.meals,4);assert_eq!(p.place,h);assert_eq!((p.x,p.z),(x,z));}
  if cooked&&p.act==Act::Eat{ate=true;}
  if ate&&p.meals<4{break;}
 }
 assert!(cooked&&ate);assert!(w.people[i].meals<4);assert!(w.people[i].hunger<0.63);
}
