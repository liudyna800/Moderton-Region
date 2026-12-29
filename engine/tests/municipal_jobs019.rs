//! Hiring for ordinary municipal infrastructure after the cached vacancies
//! have filled during an admission wave. No artificial road completion.
use moderton_engine::{catalog::kind, map::terrain, rng::Rng, services::Duty, types::{Act,Handle,State,slot}, world::World};

fn town(kind:u8)->(World, Handle, Handle, Vec<Handle>){
    let mut w=World::new(128,42);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    let c=w.add_country().unwrap();
    w.found_city(c,84,84,0).unwrap();
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    w.draw_road(8,20,60,20);w.roads.rebuild(&w.map);
    w.tick=9*w.hour_ticks();
    let home=w.place(kind::HOUSE,31,21,1,1.).unwrap();
    let base=w.place(kind,36,21,1,1.).unwrap();
    if !w.def(w.b(base).unwrap()).public { w.found_company(slot(base),0); }
    let mut jobs=vec![];
    for x in [10,14,18,22,26,45,49,53] {
        let h=w.place(kind::SHOP,x,21,1,1.).unwrap();
        w.found_company(slot(h),0);
        jobs.push(h);
        // Actual staffed vacancies have filled after the last city census.
        let max=w.def(w.b(h).unwrap()).jobs;
        for n in 0..max {
            let p=w.spawn(1,30.,true,u32::from(n)+100).unwrap();
            w.people[p].job=h;
            w.b_mut(h).unwrap().workers+=1;
            w.put_inside(p,h,Act::Work,10000);
        }
        assert_eq!(w.b(h).unwrap().workers,max);
    }
    jobs.push(base);
    w.cities[0].stats.open_jobs=jobs.clone();
    (w,home,base,jobs)
}

fn missed_sample(n:usize)->Rng {
    (0..100).find_map(|seed|{
        let r=Rng::new(seed);
        let mut probe=r.clone();
        (0..4).all(|_|probe.below(n)<n-1).then_some(r)
    }).expect("a normal four-draw cache miss")
}

fn hire(w:&mut World,home:Handle,base:Handle,jobs:&[Handle])->usize {
    let i=w.spawn(1,30.,true,11).unwrap();
    w.people[i].home=home;
    w.b_mut(home).unwrap().residents+=1;
    w.people[i].has_car=false;
    w.put_inside(i,home,Act::Home,10000);
    // Pick a deterministic random state in which all four initial samples
    // legitimately hit just-filled cached jobs, not the sole true vacancy.
    w.rng=missed_sample(jobs.len());
    w.find_job(i);
    assert_eq!(w.people[i].job,base,"ordinary municipal vacancy must not be ignored after sampling misses it");
    i
}

#[test]
fn real_builder_vacancy_is_filled_and_workers_walk_then_pave_ordinary_street(){
    let (mut w,home,base,jobs)=town(kind::BUILDERS);
    let first=hire(&mut w,home,base,&jobs);
    let second=hire(&mut w,home,base,&jobs);
    assert_eq!(w.b(base).unwrap().workers,2);
    let save=w.save();
    w=World::load(&save).unwrap();
    assert_eq!(w.save(),save);
    for i in [first,second]{w.go(i,base,Act::Work);}
    let mut arrived=false;
    let departure=w.tick;
    let mut walking=[false;2];
    for _ in 0..2200 {
        w.tick+=1;
        w.update_people();
        for (j,i) in [first,second].into_iter().enumerate(){walking[j]|=w.people[i].state==State::Moving;}
        if [first,second].iter().all(|&i|w.people[i].state==State::Inside&&w.people[i].place==base&&w.people[i].act==Act::Work)
            && [first,second].iter().all(|&i|!w.indoor_journeys.contains_key(&w.ph(i))) {
            arrived=true;break;
        }
    }
    assert!(arrived,"both employees must complete their ordinary indoor walk");
    assert_eq!(walking,[true,true]);
    eprintln!("two hired builders arrived on foot in {} ticks",w.tick-departure);
    let cell=w.map.idx(61,20).unwrap();
    w.map.city[cell]=1;
    assert!(w.queue_roadworks(1,vec![cell as u32]));
    assert!(!w.map.road[cell]);
    let mut worked=false;
    let mut crew_outside=false;
    let construction=w.tick;
    for _ in 0..5000 {
        w.tick+=1;
        if w.roads.dirty&&w.tick%10==0 {w.roads.rebuild(&w.map);}
        w.update_people();w.update_services();
        worked|=w.services.fleet.iter().any(|t| t.duty==Duty::RoadBuild&&t.base==base
            && [first,second].iter().all(|&i| t.crew.iter().any(|h|h.who==w.ph(i))));
        crew_outside|=[first,second].iter().all(|&i|w.people[i].state==State::Duty);
        if w.map.road[cell]{break;}
    }
    assert!(worked,"same two employees must staff a real road van");
    assert!(crew_outside,"both crew members worked outside the van");
    eprintln!("reserved street paved after {} ticks with the real new crew",w.tick-construction);
    assert!(w.map.road[cell],"ordinary service must complete the reserved paving");
}

#[test]
fn municipal_city_hall_and_ordinary_service_vacancies_survive_cache_misses(){
    for kind in [kind::CITY_HALL,kind::FIRE,kind::DUMP,kind::WAREHOUSE] {
        let (mut w,home,base,jobs)=town(kind);
        let i=hire(&mut w,home,base,&jobs);
        assert_eq!(w.b(base).unwrap().workers,1);
        let loaded=World::load(&w.save()).unwrap();
        assert_eq!(loaded.people[i].job,base);
        assert_eq!(loaded.b(base).unwrap().workers,1);
    }
}

#[test]
fn municipal_fallback_does_not_create_extra_jobs_or_hire_non_working_ages(){
    let (mut w,_,base,jobs)=town(kind::CITY_HALL);
    let capacity=w.def(w.b(base).unwrap()).jobs;
    for age in [10.,70.] {
        let i=w.spawn(1,age,true,3).unwrap();
        w.rng=missed_sample(jobs.len());
        w.find_job(i);
        assert_eq!(w.people[i].job,0);
    }
    for _ in 0..capacity{
        let i=w.spawn(1,30.,true,3).unwrap();
        w.rng=missed_sample(jobs.len());
        w.find_job(i);
        assert_eq!(w.people[i].job,base);
    }
    assert_eq!(w.b(base).unwrap().workers,capacity);
    let i=w.spawn(1,30.,true,3).unwrap();
    w.rng=missed_sample(jobs.len());w.find_job(i);
    assert_eq!(w.people[i].job,0);
    assert_eq!(w.b(base).unwrap().workers,capacity);
}

#[test]
fn hungry_resident_cooks_then_eats_before_extra_municipal_hiring_fallback(){
    let (mut w,home,base,jobs)=town(kind::CITY_HALL);
    let i=w.spawn(1,30.,true,11).unwrap();
    w.people[i].home=home;
    w.b_mut(home).unwrap().residents+=1;
    w.people[i].has_car=false;
    w.people[i].hunger=0.63;w.people[i].energy=0.9;w.people[i].meals=4;
    w.put_inside(i,home,Act::Home,1);
    let mut cooked=false;let mut ate=false;
    for _ in 0..800{
        // Constrain random draws only when the resident will make a normal
        // decision; evaluate the actual cooker/eater timings and diary.
        if w.people[i].wake<=w.tick+1 {w.rng=missed_sample(jobs.len());}
        w.tick+=1;w.update_people();
        let p=&w.people[i];
        if p.act==Act::Cook&&p.state==State::Inside {
            cooked=true;
            assert_eq!(p.job,0,"additional hiring cannot put a hungry cook on a shift");
            assert_eq!(p.meals,4);
        }
        if cooked&&p.act==Act::Eat&&p.state==State::Inside{ate=true;}
        if ate&&p.meals<4{break;}
    }
    assert!(cooked&&ate);
    assert!(w.people[i].meals<4&&w.people[i].hunger<=0.5);
    if w.people[i].job==0 {
        w.rng=missed_sample(jobs.len());
        w.find_job(i);
    }
    assert_eq!(w.people[i].job,base,"ordinary hiring now proceeds once the meal is complete");
}
