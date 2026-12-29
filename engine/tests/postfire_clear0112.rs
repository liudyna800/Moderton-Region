//! A cleared alarm still has an egress queue. Even a healthy last-shelter
//! seeker with no feasible destination must physically clear its landing.
use moderton_engine::{catalog::kind,map::terrain,types::{Act,State,slot},world::World};
use std::collections::BTreeSet;

#[test]
fn exhausted_shelter_capacity_does_not_pin_a_healthy_evacuee_to_the_launch(){
    let mut w=World::new(128,13);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(3.);
    let country=w.add_country().unwrap();w.found_city(country,88,88,0).unwrap();
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    // This seeded estate has only an ordinary street. Hospitals and medical
    // conditions must not be needed to demonstrate basic civilian outflow.
    let clinics:Vec<_>=w.buildings.iter().enumerate()
        .filter(|(_,b)|b.alive&&b.kind==kind::HOSPITAL).map(|(i,_)|i).collect();
    for i in clinics{w.remove_building(i,false);}
    w.draw_road(8,25,85,25);w.roads.rebuild(&w.map);
    w.tick=10*w.hour_ticks();
    let house=w.place(kind::PANEL_FIVE,40,26,1,1.).unwrap();
    for x in [10,17,26,54,61,67,80]{w.place(kind::SHOP,x,26,1,1.).unwrap();}
    let mut family=Vec::new();
    for k in 0..128 {
        let i=w.spawn(1,26.,true,1000+k).unwrap();
        w.people[i].home=house;w.people[i].has_car=false;
        let b=w.b_mut(house).unwrap();b.residents+=1;
        let flat=k as u16%5*(b.w*b.d)as u16;
        w.flats.insert(w.ph(i),(house,flat));w.put_inside(i,house,Act::Home,10000);
        family.push(i);
    }
    let door=w.door_approach(w.b(house).unwrap());let pop=w.population;
    assert_eq!(w.b(house).unwrap().fire,0.);
    assert_eq!(w.evacuate_building(slot(house)),128);
    w=World::load(&w.save()).unwrap();
    let begin=w.tick;
    let mut left=BTreeSet::new();
    for _ in 0..4200 {
        w.tick+=1;w.update_people();
        let previous=left.len();
        let evacuating=family.iter().any(|&i|w.indoor_journeys.get(&w.ph(i)).is_some_and(|j|j.phase==3));
        for &i in &family {
            let p=&w.people[i];
            if p.state==State::Inside&&p.place==house{
                assert!(!evacuating||!left.contains(&i),"returned while others still evacuating");
            }else if left.insert(i){
                assert!((p.x-door.0).hypot(p.z-door.1)<1.,"must visibly leave at the real door");
            }
        }
        assert!(left.len()-previous<=1,"no simultaneous release of the building population");
        assert_eq!(w.population,pop);
        if left.len()==family.len(){break;}
    }
    assert_eq!(left.len(),128,"a goal-less healthy person cannot permanently block the porch");
    eprintln!("Post-alarm unobstructed control: 128 unique bounded exits in {} ticks",w.tick-begin);
}
