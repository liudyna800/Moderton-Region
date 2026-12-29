//! A reachable parking space is only useful if the driver can finish on foot.
use moderton_engine::{catalog::kind,map::terrain,traffic::{Owner,PARKING,FACTORY,DEALER},types::{slot,Act,State},world::World};

fn river()->World{
    let mut w=World::new(128,42);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
    w.cfg.auto_growth=false;w.cfg.auto_war=false;w.tick=9*w.hour_ticks();
    for x in 0..=69{let k=w.map.idx(x,23).unwrap();w.map.kind[k]=terrain::SHALLOW;}
    w.draw_road(8,20,78,20);w.draw_road(40,25,78,25);w.roads.rebuild(&w.map);w
}

#[test]
fn commuter_books_a_lot_with_a_walk_to_work_on_the_other_bank() {
    let mut w=river();
    let home=w.place(kind::HOUSE,13,21,1,1.).unwrap();
    let office=w.place(kind::OFFICE,55,26,1,1.).unwrap();
    let depart=w.place(PARKING,13,18,1,1.).unwrap();
    let stranded=w.place(PARKING,55,18,1,1.).unwrap();
    let usable=w.place(PARKING,65,18,1,1.).unwrap();
    let gate=|h|w.b(h).unwrap().access as usize;
    assert!(w.map.detour(gate(stranded),gate(office),1,2).is_none());
    assert!(w.map.detour(gate(usable),gate(office),1,2).is_some());
    let i=w.spawn(1,30.,true,1).unwrap();let h=w.ph(i);
    w.people[i].home=home;w.people[i].job=office;w.people[i].has_car=false;
    w.b_mut(office).unwrap().workers+=1;
    w.put_inside(i,home,Act::Home,5000);
    let id=w.add_vehicle(Owner::Citizen(h),depart).unwrap();
    w.go(i,office,Act::Work);
    let mut prev=(w.traffic.vehicles[id].x,w.traffic.vehicles[id].z);
    let mut driven=0.;let mut walk=0.;let mut last:Option<(f32,f32)>=None;let mut reloaded=false;
    for tick in 1..=5000{
        w.update_people();w.tick+=1;
        let car=&w.traffic.vehicles[id];let p=&w.people[i];
        let d=(car.x-prev.0).hypot(car.z-prev.1);assert!(d<=1.351);
        prev=(car.x,car.z);driven+=d;
        if car.trip.is_some(){
            assert_eq!(w.parking_count(stranded),0,"wrong-bank bay cannot finish this commute");
            assert_eq!(w.parking_count(usable),1);
        }
        if driven>80.&&!reloaded{let saved=w.save();w=World::load(&saved).unwrap();assert!(saved==w.save());reloaded=true;continue;}
        if driven>100.&&car.trip.is_none()&&p.state==State::Moving{
            if let Some((x,z))=last{let step=(p.x-x).hypot(p.z-z);assert!(step<=0.51);walk+=step;}
            assert!(!w.map.is_water(w.map.at(p.x,p.z).unwrap()),"last leg must go around the inlet");
            last=Some((p.x,p.z));
        }
        if p.state==State::Inside&&p.place==office{
            assert!(reloaded&&driven>400.&&walk>140.);assert_eq!(w.parking_count(usable),1);
            assert_eq!(w.traffic.rules.towed,0);eprintln!("arrived tick {tick}, drove {driven:.1}, walked {walk:.1}");return;
        }
    }
    panic!("did not reach workplace: driven {driven} walked {walk} {:?}",w.people[i].state);
}

#[test]
fn factory_waits_for_a_road_to_its_dealer_instead_of_stranding_stock(){
    let mut w=river();
    let factory=w.place(FACTORY,22,21,1,1.).unwrap();
    let dealer=w.place(DEALER,55,26,1,1.).unwrap();
    let origin=w.place(PARKING,22,18,1,1.).unwrap();
    let wrong=w.place(PARKING,55,18,1,1.).unwrap();
    let right=w.place(PARKING,57,26,1,1.).unwrap();
    let i=w.spawn(1,30.,true,1).unwrap();
    w.people[i].job=factory;w.people[i].has_car=false;
    w.found_company(slot(factory),w.ph(i));w.found_company(slot(dealer),w.ph(i));
    for h in [factory,dealer]{let b=w.b_mut(h).unwrap();b.workers=1;b.powered=true;}
    w.put_inside(i,factory,Act::Work,5000);
    let id=w.add_vehicle(Owner::Business(factory),origin).unwrap();
    let cash=w.total_money();
    let bytes=w.save();w=World::load(&bytes).unwrap();assert!(w.save()==bytes);
    w.vehicle_market(false);
    assert!(w.traffic.vehicles[id].trip.is_none(),"the only reachable bay is isolated from the dealership");
    assert_eq!(w.people[i].state,State::Inside);assert_eq!(w.parking_count(wrong),0);
    assert_eq!(w.traffic.vehicles[id].owner,Owner::Business(factory));assert_eq!(w.total_money(),cash);
    w.draw_road(72,20,72,25);w.roads.rebuild(&w.map);
    w.vehicle_market(false);assert!(w.traffic.vehicles[id].trip.is_some());
    let mut prev=(w.traffic.vehicles[id].x,w.traffic.vehicles[id].z);
    let mut driven=0.;
    for tick in 1..=3000{
        w.update_people();w.tick+=1;let car=&w.traffic.vehicles[id];
        let d=(car.x-prev.0).hypot(car.z-prev.1);assert!(d<=1.351);driven+=d;prev=(car.x,car.z);
        if car.owner==Owner::Business(dealer){assert!(driven>300.);assert_eq!(w.traffic.rules.towed,0);assert_eq!(w.parking_count(wrong)+w.parking_count(right),1);eprintln!("delivered {driven:.1}m after road link, tick {tick}");return;}
    }
    panic!("factory did not deliver after reconnection");
}
