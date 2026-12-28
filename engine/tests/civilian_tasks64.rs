//! Generic ordinary calendar, venue and room metadata regressions. No
//! event or damage-production system is needed.
use moderton_engine::{catalog::{kind,FOOD,GOODS},map::terrain,types::{slot,Act,Handle,State,Ride},world::World};

fn town()->World {
    let mut w=World::new(128,42);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    let country=w.add_country().unwrap();
    w.found_city(country,84,84,0).unwrap();
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    w.draw_road(10,20,90,20);w.roads.rebuild(&w.map);
    w.tick=12*w.hour_ticks()+1;
    w
}
fn scars(w:&mut World,h:Handle,v:u8){
    let b=w.b(h).unwrap();let n=b.w as usize*b.d as usize*4*b.floors as usize;
    w.scars.insert(slot(h) as u32,vec![v;n]);
}
#[test]
fn shop_and_cafe_charge_only_during_available_business_hours_and_preserve_saved_wallet(){
    let mut w=town();
    let shop=w.place(kind::SHOP,20,21,1,1.).unwrap();
    let cafe=w.place(kind::RESTAURANT,25,21,1,1.).unwrap();
    let i=w.spawn(1,30.,true,1).unwrap();
    w.people[i].money=300.;w.people[i].meals=0;w.people[i].hunger=1.;
    w.cities[0].stock[FOOD]=100.;w.cities[0].stock[GOODS]=50.;
    let check=|w:&World| (w.people[i].money,w.people[i].meals,w.people[i].hunger,w.cities[0].stock[FOOD],w.cities[0].stock[GOODS]);
    let before=check(&w);
    // A local unavailable room does not reduce the aggregate integrity.
    scars(&mut w,shop,2);scars(&mut w,cafe,2);
    w.buy(i,shop,FOOD,5.,1.25);w.buy(i,shop,GOODS,1.,1.25);w.buy(i,cafe,FOOD,1.,2.2);
    assert_eq!(check(&w),before);
    w.scars.remove(&(slot(shop) as u32));w.scars.remove(&(slot(cafe) as u32));
    w.tick=23*w.hour_ticks()+10;
    w=World::load(&w.save()).unwrap();
    assert!(!w.open_now(w.b(shop).unwrap())&&!w.open_now(w.b(cafe).unwrap()));
    w.buy(i,shop,FOOD,5.,1.25);w.buy(i,cafe,FOOD,1.,2.2);
    assert_eq!(check(&w),before);
    w.tick=12*w.hour_ticks();
    let total=w.total_money();
    w.buy(i,shop,FOOD,5.,1.25);w.buy(i,cafe,FOOD,1.,2.2);
    assert_eq!(w.people[i].meals,5);assert!(w.people[i].hunger<0.3);
    assert_eq!(w.cities[0].stock[FOOD],94.);
    assert!((w.total_money()-total).abs()<1e-7);
}
#[test]
fn a_newly_unavailable_private_room_does_not_complete_its_due_chore(){
    let mut w=town();
    let home=w.place(kind::HOUSE,20,21,1,1.).unwrap();
    let i=w.spawn(1,30.,false,2).unwrap();
    w.people[i].home=home;
    w.put_inside(i,home,Act::Wash,1);
    let h=w.ph(i);let before=w.routines[i];
    scars(&mut w,home,2);
    w=World::load(&w.save()).unwrap();
    w.tick+=1;
    assert_ne!(w.tick%30,0,"exercise task completion before next periodic closure scan");
    w.update_people();
    assert_eq!(w.ph(i),h);
    assert_eq!(w.routines[i].washed_at,before.washed_at);
    assert_eq!(w.people[i].state,State::Inside);
    assert_eq!(w.b(home).unwrap().occupants,1);
    assert_eq!(w.indoor_journeys[&h].phase,2);
    w.scars.remove(&(slot(home) as u32));
    // Once the room is available, the same ordinary chore can finish.
    w.put_inside(i,home,Act::Wash,1);w.tick+=1;w.update_people();
    assert!(w.routines[i].washed_at>before.washed_at);
    assert_eq!(w.ph(i),h);
}
#[test]
fn unavailable_park_cancels_stroll_without_credit_or_position_jump(){
    let mut w=town();
    let park=w.place(kind::PARK,30,21,1,1.).unwrap();
    let i=w.spawn(1,30.,true,3).unwrap();
    let at=w.center_of(slot(park));
    let before_done=w.routines[i].done;
    let p=&mut w.people[i];(p.x,p.z)=at;p.state=State::Moving;p.ride=Ride::Foot;
    p.act=Act::Walk;p.goal=park;p.place=park;p.wake=w.tick;p.joy=0.2;
    w.b_mut(park).unwrap().progress=0.4;
    w=World::load(&w.save()).unwrap();
    w.update_people();
    let p=&w.people[i];
    assert_eq!((p.goal,p.place,p.wake),(0,0,0));
    assert_eq!((p.x,p.z),at);
    assert_eq!(p.joy,0.2);
    assert_eq!(w.routines[i].done,before_done);
    w.go(i,park,Act::Walk);
    assert_eq!(w.people[i].goal,0,"new walks cannot enter an unavailable park");
    w.b_mut(park).unwrap().progress=1.;
    w.go(i,park,Act::Walk);
    assert_eq!(w.people[i].goal,park);
}

#[test]
fn ordinary_farm_and_factory_shifts_keep_stock_wallets_and_save_consistent_during_outage(){
    for kind in [kind::FARM,kind::FACTORY] {
        let mut w=town();
        let place=w.place(kind,30,21,1,1.).unwrap();
        let i=w.spawn(1,30.,true,4).unwrap();
        w.found_company(slot(place),w.ph(i));
        w.people[i].job=place;w.people[i].skill=1.;
        let def=w.def(w.b(place).unwrap()).clone();
        let output=def.output as usize;
        w.cities[0].market=100_000.;
        if def.input_rate>0. {w.cities[0].stock[def.input as usize]=1000.;}
        w.cities[0].stock[output]=0.;
        let raw=w.save();
        let mut outcomes=Vec::new();
        for powered in [true,false] {
            let mut q=World::load(&raw).unwrap();
            q.b_mut(place).unwrap().powered=powered;
            let total=q.total_money();
            q.pay_shift(i,place);
            let made=q.cities[0].stock[output];
            assert!(made>0.);
            assert!((q.total_money()-total).abs()<1e-6);
            let loaded=World::load(&q.save()).unwrap();
            assert_eq!(loaded.cities[0].stock[output],made);
            assert_eq!(loaded.people[i].money,q.people[i].money);
            outcomes.push(made);
        }
        let ratio=outcomes[1]/outcomes[0];
        let expected=if output==FOOD{0.7}else{0.35};
        assert!((ratio-expected).abs()<1e-4,"ordinary production scales by available power");
    }
}
