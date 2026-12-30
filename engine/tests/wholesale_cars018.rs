//! A physical wholesale delivery is not a gift: routes are assigned only
//! for affordable stock, and title changes hands only against full payment.
use moderton_engine::{world::World, catalog::kind, map::terrain, traffic::{FACTORY,DEALER,PARKING,Owner}, types::{Act,State,slot}};

const COST:f64=198.0;
struct Shop {w:World, factory:u32,dealer:u32,buyer:usize,seller:usize,staff:[usize;2],stock:[usize;2]}
fn shop()->Shop {
 let mut w=World::new(128,42);w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
 let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();w.cfg.auto_growth=false;w.cfg.auto_war=false;
 w.draw_road(10,20,64,20);w.roads.rebuild(&w.map);w.tick=9*w.hour_ticks();
 let factory=w.place(FACTORY,23,21,1,1.).unwrap();let dealer=w.place(DEALER,44,21,1,1.).unwrap();
 let home=w.place(kind::HOUSE,14,21,1,1.).unwrap();let start=w.place(PARKING,21,18,1,1.).unwrap();
 w.place(PARKING,44,18,1,1.).unwrap();
 let a=w.spawn(1,29.,true,70).unwrap();let b=w.spawn(1,30.,true,71).unwrap();
 w.found_company(slot(factory),w.ph(a));w.found_company(slot(dealer),w.ph(b));
 for h in [factory,dealer]{let p=w.b_mut(h).unwrap();p.powered=true;p.workers=2;}
 for i in [a,b]{w.people[i].home=home;w.people[i].job=factory;w.people[i].has_car=false;w.put_inside(i,factory,Act::Work,10000);}
 let buyer=w.b(dealer).unwrap().company as usize-1;let seller=w.b(factory).unwrap().company as usize-1;
 assert_ne!(buyer,seller);
 let stock=[w.add_vehicle(Owner::Business(factory),start).unwrap(),w.add_vehicle(Owner::Business(factory),start).unwrap()];
 Shop{w,factory,dealer,buyer,seller,staff:[a,b],stock}
}
fn reload(w:&mut World){let raw=w.save();*w=World::load(&raw).unwrap();assert_eq!(raw,w.save());}
fn trips(s:&Shop)->Vec<usize>{s.stock.iter().copied().filter(|&id|s.w.traffic.vehicles[id].trip.is_some()).collect()}
/// Drive the actual occupied vehicle, preserving its registration across a mid-road reload.
fn deliver(s:&mut Shop,id:usize)->f32{
 let mut distance=0.;let mut saved=false;
 for _ in 0..3300 {let old=(s.w.traffic.vehicles[id].x,s.w.traffic.vehicles[id].z);
  s.w.update_people();s.w.tick+=1;let car=&s.w.traffic.vehicles[id];
  let step=(car.x-old.0).hypot(car.z-old.1);assert!(step<=1.351);distance+=step;
  if !saved && distance>50.{reload(&mut s.w);saved=true;}
  if s.w.traffic.vehicles[id].trip.is_none(){assert!(saved && distance>200.);assert!(s.w.traffic.vehicles[id].bay.is_some());return distance;}
 }
 panic!("registered car did not finish delivery");
}
#[test]
fn an_empty_or_one_cent_short_till_never_books_a_factory_car(){
 let mut s=shop();let lots:Vec<_>=s.w.buildings.iter().enumerate().filter(|(_,b)|b.alive && s.w.def(b).style==PARKING).map(|(i,_)|s.w.bh(i)).collect();
 let counts=|w:&World|lots.iter().map(|&h|w.parking_count(h)).collect::<Vec<_>>();let original=counts(&s.w);
 for cash in [0.,COST-0.01]{
  s.w.companies[s.buyer].cash=cash;reload(&mut s.w);
  let total=s.w.total_money();s.w.vehicle_market(false);
  assert!(trips(&s).is_empty(),"unaffordable stock dispatched at cash {cash}");
  assert_eq!(counts(&s.w),original);
  assert!(s.staff.iter().all(|&i|s.w.people[i].state==State::Inside && s.w.people[i].place==s.factory));
  assert_eq!(s.w.total_money(),total);
 }
}
#[test]
fn one_funded_car_cannot_be_promised_twice_including_after_reload(){
 let mut s=shop();s.w.companies[s.buyer].cash=COST;let orig=s.w.companies[s.seller].cash;let total=s.w.total_money();
 s.w.vehicle_market(false);assert_eq!(trips(&s).len(),1);let id=trips(&s)[0];
 assert_eq!(s.w.companies[s.buyer].cash,COST,"no payment until physical arrival");
 reload(&mut s.w);s.w.vehicle_market(false);assert_eq!(trips(&s),vec![id]);
 let meters=deliver(&mut s,id);
 assert_eq!(s.w.traffic.vehicles[id].owner,Owner::Business(s.dealer));
 assert_eq!(s.w.companies[s.buyer].cash,0.);assert_eq!(s.w.companies[s.seller].cash,orig+COST);
 assert!((s.w.total_money()-total).abs()<1e-6);assert_eq!(s.w.traffic.rules.towed,0);
 s.w.vehicle_market(false);assert!(trips(&s).is_empty());eprintln!("paid once after driving {meters:.2}m");
}
#[test]
fn an_expense_while_the_car_is_in_transit_cannot_force_an_underpaid_sale(){
 let mut s=shop();s.w.companies[s.buyer].cash=3.*COST;
 s.w.put_inside(s.staff[0],s.w.people[s.staff[0]].home,Act::Home,10000);
 s.w.vehicle_market(false);let ids=trips(&s);assert_eq!(ids.len(),1);let id=ids[0];let orig=s.w.companies[s.seller].cash;
 // An unrelated operating expense after dispatch leaves the till short.
 s.w.companies[s.buyer].cash=COST-0.01;let total=s.w.total_money();
 let meters=deliver(&mut s,id);assert_eq!(s.w.traffic.vehicles[id].owner,Owner::Business(s.factory),"no free or discounted transfer");
 assert_eq!(s.w.companies[s.buyer].cash,COST-0.01);assert_eq!(s.w.companies[s.seller].cash,orig);
 assert_eq!(s.w.traffic.vehicles.len(),2);assert!((s.w.total_money()-total).abs()<1e-6);
 assert_eq!(s.w.traffic.rules.towed,0);eprintln!("underfunded delivery parked after {meters:.2}m; seller retains title");
 // When the till is funded again the parked stock can be handed over in
 // place. A real employee still has to walk to this exact vehicle.
 let parked=(s.w.traffic.vehicles[id].x,s.w.traffic.vehicles[id].z);
 let worker=s.staff[0];s.w.put_inside(worker,s.factory,Act::Work,10000);
 s.w.companies[s.buyer].cash=COST;reload(&mut s.w);s.w.vehicle_market(false);
 assert_eq!(trips(&s),vec![id],"waited stock is eligible without any empty receiving bay");
 let mut walked=0.;let mut last=None;let mut saved=false;
 for _ in 0..4400{let p=&s.w.people[worker];let old=(p.x,p.z,p.state);
  s.w.tick+=1;s.w.update_people();
  let c=&s.w.traffic.vehicles[id];assert_eq!((c.x,c.z),parked,"stock must never jump or drive out and back");
  let p=&s.w.people[worker];
  if let Some((x,z))=last {let dx:f32=p.x-x;let step=dx.hypot(p.z-z);assert!(step<=0.281);walked+=step;}
  last=if p.state==State::Moving {Some((p.x,p.z))}else{None};
  if walked>50.&&!saved{reload(&mut s.w);saved=true;}
  if s.w.traffic.vehicles[id].owner==Owner::Business(s.dealer){assert!((old.0-parked.0).hypot(old.1-parked.1)<4.);break;}
 }
 assert!(saved&&walked>200.);assert_eq!(s.w.traffic.vehicles[id].owner,Owner::Business(s.dealer));
 assert_eq!(s.w.companies[s.buyer].cash,0.);assert_eq!(s.w.companies[s.seller].cash,orig+COST);
 eprintln!("returned worker walked {walked:.2}m to finish sale without moving the parked stock");
}
#[test]
fn internal_stock_transfers_do_not_require_a_purchase_budget(){
 let mut s=shop();
 s.w.companies[s.buyer].buildings.retain(|&h|h!=s.dealer);
 let internal=s.w.b(s.factory).unwrap().company;
 s.w.b_mut(s.dealer).unwrap().company=internal;s.w.companies[s.seller].buildings.push(s.dealer);
 s.w.companies[s.seller].cash=0.;
 s.w.put_inside(s.staff[0],s.w.people[s.staff[0]].home,Act::Home,10000);
 s.w.vehicle_market(false);let ids=trips(&s);assert_eq!(ids.len(),1);
 let movement=deliver(&mut s,ids[0]);assert!(movement>200.);
 assert_eq!(s.w.traffic.vehicles[ids[0]].owner,Owner::Business(s.dealer));
 assert_eq!(s.w.companies[s.seller].cash,0.);assert_eq!(s.w.companies[s.seller].income,0.);
}
#[test]
fn two_showrooms_sharing_a_company_cannot_overbook_its_single_unit_budget(){
 let mut s=shop();let other=s.w.place(DEALER,55,21,1,1.).unwrap();
 s.w.place(PARKING,55,18,1,1.).unwrap();
 let firm=s.w.b(s.dealer).unwrap().company;let b=s.w.b_mut(other).unwrap();b.company=firm;b.workers=1;b.powered=true;
 s.w.companies[s.buyer].buildings.push(other);s.w.companies[s.buyer].cash=COST;
 s.w.vehicle_market(false);let first=trips(&s);assert_eq!(first.len(),1);let id=first[0];let first_shop=s.w.traffic.vehicles[id].trip.as_ref().unwrap().goal;
 let second_shop=if first_shop==s.dealer{other}else{s.dealer};
 s.w.b_mut(first_shop).unwrap().powered=false;reload(&mut s.w);
 s.w.vehicle_market(false);assert_eq!(trips(&s),vec![id],"even when the supplier's next customer is the other branch, the same till is already committed");
 let driver=slot(s.w.traffic.vehicles[id].trip.as_ref().unwrap().driver);
 assert!(s.w.cancel_drive(driver),"abort during pickup must release without moving the car");
 assert!(trips(&s).is_empty());assert_eq!(s.w.companies[s.buyer].cash,COST);
 s.w.vehicle_market(false);let next=trips(&s);assert_eq!(next.len(),1);
 assert_eq!(s.w.traffic.vehicles[next[0]].trip.as_ref().unwrap().goal,second_shop,
     "a released booking must not reserve cash forever");
}
