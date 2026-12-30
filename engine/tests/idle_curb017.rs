//! A resident without a destination may drift along a pavement, but that
//! isn't a trip across the road. Already committed walkers still clear it.
use moderton_engine::{map::terrain,types::{Ride,State},world::World};
fn test_idle(vertical:bool, stranded:bool, crowd:bool) {
    let mut w=World::new(128,8764);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(3.);
    let nation=w.add_country().unwrap();w.found_city(nation,85,85,0).unwrap();
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    // No open destinations, like an unbuilt expansion. This explicitly
    // exercises ordinary fallback wandering, not a trip with a road goal.
    for i in 0..w.buildings.len(){if w.buildings[i].alive{w.remove_building(i,false);}}
    if vertical{w.draw_road(20,8,20,62);}else{w.draw_road(8,20,62,20);}
    w.roads.rebuild(&w.map);
    let c=20.5*12.;let mut ids=Vec::new();let mut standing=Vec::new();
    for k in 0..32 {
        let i=w.spawn(1,30.,k%2==0,k+1).unwrap();let p=&mut w.people[i];
        let side=if k%2==0{1.}else{-1.};
        let along=12.*(15.+k as f32*0.7);
        let across=c+side*if stranded{1.8}else{3.605};
        (p.x,p.z)=if vertical{(across,along)}else{(along,across)};
        p.ride=Ride::Foot;p.has_car=false;ids.push(i);
        if crowd {
            let o=w.spawn(1,35.,true,k+70).unwrap();let block=&mut w.people[o];
            block.state=State::Duty;block.ride=Ride::Foot;
            (block.x,block.z)=if vertical{(across,along+0.64)}else{(along+0.64,across)};
            standing.push(o);
        }
    }
    w.tick=10*w.hour_ticks();let mut cleared=vec![!stranded;ids.len()];
    let mut steps=0;let mut reentries=0;let mut max=0.0_f32;let mut min=f32::INFINITY;
    for tick in 0..400 {
        if tick==4 || tick==196{let save=w.save();w=World::load(&save).unwrap();}
        let old:Vec<_>=ids.iter().map(|&i|(w.people[i].x,w.people[i].z)).collect();
        w.tick+=1;w.update_people();
        for (j,&i) in ids.iter().enumerate(){
            let p=&w.people[i];assert!(p.state==State::Moving&&p.goal==0);
            for &o in &standing{let b=&w.people[o];min=min.min((p.x-b.x).hypot(p.z-b.z));}
            let step=(p.x-old[j].0).hypot(p.z-old[j].1);max=max.max(step);
            let across=if vertical{p.x}else{p.z};let on_lane=(across-c).abs()<3.6;
            if on_lane&&cleared[j]{reentries+=1;}
            if !on_lane{if cleared[j]&&step>0.01{steps+=1;}cleared[j]=true;}
        }
    }
    eprintln!("vertical={vertical} initially stranded={stranded}: {reentries} lane ticks after clearing, {steps} pavement steps, max {max:.4}; bystander gap {min:.4}");
    assert!(cleared.into_iter().all(|b|b),"physically reach pavement");
    assert!(steps>100&&max<=0.301,"don't freeze or snap to pavement");
    assert!(min>=0.49,"wait or walk around an occupied pavement, not through a person");
    assert_eq!(reentries,0,"idle motion entered an active traffic lane");
}
#[test]fn ordinary_idle_walkers_do_not_enter_traffic(){test_idle(false,false,false);test_idle(true,false,false);}
#[test]fn goal_less_walkers_clear_traffic_and_stay_on_pavement_after_reload(){test_idle(true,true,false);test_idle(false,true,false);}
#[test]fn bystanders_at_the_curb_do_not_push_idle_walkers_into_the_lane(){test_idle(true,false,true);test_idle(false,false,true);}
