//! Civilian housing admission: physical capacity is not a vacancy during
//! a temporary closure. Existing households retain their dwelling.
use moderton_engine::{catalog::kind, map::terrain, types::{slot, Act, Handle, State}, world::World};

fn town()->(World,Handle,Handle) {
    let mut w=World::new(128,57);
    w.map.kind.fill(terrain::GRASS); w.map.height.fill(4.);
    let c=w.add_country().unwrap(); w.found_city(c,84,84,0).unwrap();
    w.draw_road(10,20,65,20);
    let h=w.place(kind::PANEL_FIVE,30,21,1,1.).unwrap();
    let alt=w.place(kind::HOUSE,48,21,1,1.).unwrap();
    (w,h,alt)
}

#[test]
fn family_first_and_stale_vacancies_do_not_admit_into_a_burning_home() {
    let (mut w,h,alt)=town();
    let m=w.spawn(1,32.,false,119).unwrap(); w.people[m].home=h;
    w.b_mut(h).unwrap().residents+=1;
    let child=w.spawn(1,13.,true,119).unwrap();w.people[child].mother=w.ph(m);
    w.refresh_stats();assert!(w.cities[0].stats.open_homes.contains(&h));
    w.cities[0].stats.open_homes=vec![h,h,alt]; // a formerly vacant home still in the cache
    w.b_mut(h).unwrap().fire=1.;
    w.find_home(child);
    assert_eq!(w.people[child].home,alt,"new household member must be offered an available alternative");
    assert_eq!(w.people[m].home,h,"do not confiscate the existing family's home");
    assert_eq!((w.b(h).unwrap().residents,w.b(alt).unwrap().residents),(1,1));
    w.refresh_stats();assert!(!w.cities[0].stats.open_homes.contains(&h));
    w.b_mut(h).unwrap().fire=0.;
    w.find_home(child);
    assert_eq!(w.people[child].home,h,"family-first preference returns once the house reopens");
    assert_eq!((w.b(h).unwrap().residents,w.b(alt).unwrap().residents),(2,0));
}

#[test]
fn loaded_evacuation_is_not_advertised_until_the_last_physical_exit() {
    let(mut w,h,_)=town();
    let tenant=w.spawn(1,31.,true,8).unwrap();
    w.people[tenant].has_car=false; w.people[tenant].home=h; w.b_mut(h).unwrap().residents+=1;
    w.put_inside(tenant,h,Act::Home,18000);
    assert_eq!(w.evacuate_building(slot(h)),1);
    let raw=w.save();w=World::load(&raw).unwrap();assert!(raw==w.save(),"unchanged paused save");
    let applicant=w.spawn(1,24.,false,7).unwrap();
    w.cities[0].stats.open_homes=vec![h];
    w.find_home(applicant);
    assert_eq!(w.people[applicant].home,0,"paused loaded evacuation must not accept a tenant");
    assert_eq!(w.people[tenant].state,State::Inside);
    assert_eq!((w.b(h).unwrap().occupants,w.b(h).unwrap().residents),(1,1));
    for _ in 0..1500 {
        w.tick+=1;w.update_people();
        if w.b(h).unwrap().occupants==0{break;}
        assert!(!w.has_room(h));
    }
    assert_eq!(w.b(h).unwrap().occupants,0);
    assert_eq!(w.people[tenant].home,h);
    w.find_home(applicant);
    assert_eq!(w.people[applicant].home,h);
    assert_eq!(w.b(h).unwrap().residents,2);
}
