//! A dealership must sell and advertise only usable stock, without charging
//! a resident for a car behind a closed driveway or a disconnected street.
use moderton_engine::{catalog::kind,map::terrain,traffic::{Owner,DEALER,PARKING},types::{slot,Act,State},world::World};

fn fixture()->(World,u32,usize,usize,usize,usize,usize,usize){
 let mut w=World::new(128,42);w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
 let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
 w.cfg.auto_growth=false;w.cfg.auto_war=false;
 w.draw_road(10,20,60,20);w.draw_road(26,10,26,20);w.roads.rebuild(&w.map);
 w.tick=9*w.hour_ticks();
 let dealer=w.place(DEALER,34,21,1,1.).unwrap();
 let home=w.place(kind::HOUSE,44,21,1,1.).unwrap();
 let main=w.place(PARKING,38,18,1,1.).unwrap();
 let overflow=w.place(PARKING,27,13,1,1.).unwrap();
 let first=w.spawn(1,30.,true,1).unwrap();let second=w.spawn(1,30.,false,2).unwrap();
 for i in [first,second] {
  w.people[i].home=home;w.people[i].has_car=false;w.people[i].money=800.;
  w.people[i].hunger=0.1;w.people[i].energy=0.9;w.put_inside(i,home,Act::Home,5000);
 }
 w.found_company(slot(dealer),w.ph(first));w.b_mut(dealer).unwrap().workers=1;w.b_mut(dealer).unwrap().powered=true;
 // First indexed stock is the overflow car, which must be skipped after a road edit.
 let blocked=w.add_vehicle(Owner::Business(dealer),overflow).unwrap();
 let accessible=w.add_vehicle(Owner::Business(dealer),main).unwrap();
 assert_eq!(w.parking_count(overflow),1);
 assert_eq!(w.parking_count(main),1);
 let branch_gate=w.b(overflow).unwrap().access as usize;
 let main_gate=w.b(main).unwrap().access as usize;
 assert_ne!(w.b(dealer).unwrap().access as usize,branch_gate);
 assert_ne!(w.b(dealer).unwrap().access as usize,main_gate);
 (w,dealer,first,second,blocked,accessible,branch_gate,main_gate)
}

fn do_purchase(w:&mut World,i:usize,dealer:u32)->f32 {
 assert!(w.visit_dealer(i),"a usable appointment must start its normal shopping trip");
 let mut walked=0.;let mut previous=(w.people[i].x,w.people[i].z);let mut previous_state=w.people[i].state;let mut arrived=false;
 for _ in 0..3500 {
  w.update_people();w.tick+=1;
  let p=&w.people[i];
  if p.state==State::Moving&&previous_state==State::Moving {
   let step=(p.x-previous.0).hypot(p.z-previous.1);
   // The indoor entrance uses a discrete door anchor, exterior paths walk normally.
   assert!(step<=0.3,"exterior walk teleported {step}m");walked+=step;
  }
  previous=(p.x,p.z);previous_state=p.state;
  if p.state==State::Inside&&p.place==dealer {arrived=true;}
  if p.has_car {assert!(arrived,"sale must follow a physical visit");break;}
 }
 assert!(w.people[i].has_car,"actual dealership sale failed");
 assert!(walked>20.,"resident must actually walk to the dealership, walked={walked}");
 walked
}

#[test]
fn closed_overflow_stock_is_not_advertised_or_sold_and_reopens_after_reload(){
 let(mut w,dealer,first,second,blocked,accessible,gate,_)=fixture();
 let blocked_at=(w.traffic.vehicles[blocked].x,w.traffic.vehicles[blocked].z);
 assert!(w.set_road(gate,false));let save=w.save();w=World::load(&save).unwrap();assert_eq!(w.save(),save);
 let total=w.total_money();w.vehicle_market(false);
 assert!(!w.visit_dealer(second),"trapped stock must not create a second appointment");
 let walked=do_purchase(&mut w,first,dealer);
 assert_eq!(w.traffic.vehicles[accessible].owner,Owner::Citizen(w.ph(first)),"sale must select usable stock");
 assert_eq!(w.traffic.vehicles[blocked].owner,Owner::Business(dealer));
 assert_eq!((w.traffic.vehicles[blocked].x,w.traffic.vehicles[blocked].z),blocked_at);
 assert!((total-w.total_money()).abs()<1e-6);assert_eq!(w.people[first].money,440.);
 assert!(w.set_road(gate,true));w.vehicle_market(false);
 let walked2=do_purchase(&mut w,second,dealer);
 assert_eq!(w.traffic.vehicles[blocked].owner,Owner::Citizen(w.ph(second)));
 assert!((total-w.total_money()).abs()<1e-6);assert_eq!(w.people[second].money,440.);
 eprintln!("Real shopping walks {walked:.2}m/{walked2:.2}m, no stock movement or funds loss");
}

#[test]
fn dirty_disconnection_prevents_retail_charge_but_reopening_restores_stock(){
 let (mut w,dealer,first,_,blocked,accessible,_,main_gate)=fixture();
 let connector=w.map.idx(26,19).unwrap();
 assert!(w.set_road(connector,false));assert!(w.set_road(main_gate,false));
 let total=w.total_money();let original=w.traffic.vehicles.iter().map(|c|(c.owner,c.x,c.z,c.bay)).collect::<Vec<_>>();
 w.vehicle_market(false);assert!(!w.visit_dealer(first),"there is no reachable retail stock");
 // A shopper already inside the dealership when the road edit happened must
 // not be charged either, even if their completed shopping activity calls the sale directly.
 w.put_inside(first,dealer,Act::Shop,100);
 w.buy_vehicle(first,dealer);
 assert!(!w.people[first].has_car);assert_eq!(w.people[first].money,800.);
 assert_eq!(w.traffic.vehicles.iter().map(|c|(c.owner,c.x,c.z,c.bay)).collect::<Vec<_>>(),original);
 assert_eq!(w.total_money(),total);
 assert!(w.set_road(connector,true));
 w.buy_vehicle(first,dealer);
 assert_eq!(w.traffic.vehicles[blocked].owner,Owner::Citizen(w.ph(first)));
 assert_eq!(w.traffic.vehicles[accessible].owner,Owner::Business(dealer));
 assert!((total-w.total_money()).abs()<1e-6);
}

#[test]
fn retail_sale_skips_first_stock_when_its_driveway_closes(){
 let(mut w,dealer,first,_,blocked,accessible,gate,_)=fixture();
 assert!(w.set_road(gate,false));
 w.put_inside(first,dealer,Act::Shop,100);
 let total=w.total_money();
 w.buy_vehicle(first,dealer);
 assert_eq!(w.traffic.vehicles[accessible].owner,Owner::Citizen(w.ph(first)),"buying an inaccessible first car strands the resident's purchase");
 assert_eq!(w.traffic.vehicles[blocked].owner,Owner::Business(dealer));
 assert!((total-w.total_money()).abs()<1e-6);
}

#[test]
fn already_issued_appointment_waits_for_road_reopening_and_survives_reload(){
 let(mut w,dealer,first,_,blocked,accessible,gate,main_gate)=fixture();
 w.vehicle_market(false); // both normally reachable; both customers booked
 assert!(w.set_road(gate,false));assert!(w.set_road(main_gate,false));
 let saved=w.save();w=World::load(&saved).unwrap();assert_eq!(saved,w.save());
 let total=w.total_money();
 for _ in 0..3{
  assert!(!w.visit_dealer(first),"existing appointment must wait while no car can be collected");
  assert_eq!(w.people[first].state,State::Inside);assert_eq!(w.people[first].money,800.);
 }
 assert!(w.set_road(gate,true));
 let walked=do_purchase(&mut w,first,dealer);
 assert_eq!(w.traffic.vehicles[blocked].owner,Owner::Citizen(w.ph(first)));
 assert_eq!(w.traffic.vehicles[accessible].owner,Owner::Business(dealer));
 assert!((total-w.total_money()).abs()<1e-6);
 eprintln!("Retained appointment walked {walked:.2}m after driveway reopened");
}

#[test]
fn normally_connected_retail_stock_preserves_first_car_order(){
 let (mut w,dealer,first,_,blocked,accessible,_,_)=fixture();
 w.put_inside(first,dealer,Act::Shop,100);
 let total=w.total_money();w.buy_vehicle(first,dealer);
 assert_eq!(w.traffic.vehicles[blocked].owner,Owner::Citizen(w.ph(first)));
 assert_eq!(w.traffic.vehicles[accessible].owner,Owner::Business(dealer));
 assert!((total-w.total_money()).abs()<1e-6);
}
