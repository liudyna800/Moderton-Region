//! The five park themes have a non-walkable central island and a ring path.
//! An errand beginning on its far side must not cut through the fountain.
use moderton_engine::{catalog::kind,map::{CELL,terrain},types::{slot,Act,State,Ride},world::World};

#[derive(Copy,Clone,PartialEq,Eq)]
enum Scene { FarSide, Blocked, NearGate, RoundTrip }
use Scene::*;

fn distance_to_step(q:(f32,f32),start:(f32,f32),delta:(f32,f32))->f32{
    let len2=delta.0*delta.0+delta.1*delta.1;
    let t=(((q.0-start.0)*delta.0+(q.1-start.1)*delta.1)/len2.max(1e-12)).clamp(0.,1.);
    (start.0+t*delta.0-q.0).hypot(start.1+t*delta.1-q.1)
}

fn run(side:usize,reload:bool,scene:Scene){
    let mut w=World::new(128,42);
    w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    let country=w.add_country().unwrap();w.found_city(country,88,88,0).unwrap();
    w.cfg.auto_war=false;w.cfg.auto_growth=false;w.tick=w.hour_ticks()*(if scene==RoundTrip{9}else{12})+1;
    let (px,pz)=(38,38);
    let d=&w.defs[kind::PARK as usize];let (bw,bd)=(d.w as i32,d.d as i32);
    let (hx,hz)=match side{
        0=>{w.draw_road(18,pz-1,68,pz-1);(px+10,pz)},
        1=>{w.draw_road(px+bw,18,px+bw,68);(px+bw+1,pz+10)},
        2=>{w.draw_road(18,pz+bd,68,pz+bd);(px+10,pz+bd+1)},
        _=>{w.draw_road(px-1,18,px-1,68);(px,pz+10)}
    };
    w.roads.rebuild(&w.map);
    let park=w.place(kind::PARK,px,pz,1,1.).unwrap();
    let home=w.place(kind::HOUSE,hx,hz,1,1.).unwrap();
    let b=w.b(park).unwrap();assert_eq!(b.side as usize,side);
    let center=((b.x as f32+b.w as f32/2.)*CELL,(b.z as f32+b.d as f32/2.)*CELL);
    let door=b.door;
    let v=(door.0-center.0,door.1-center.1);let d=v.0.hypot(v.1);
    let mut start=if scene==NearGate {(door.0-2.*v.0/d-1.5*v.1/d,door.1-2.*v.1/d+1.5*v.0/d)}
        else {(center.0-5.*v.0/d,center.1-5.*v.1/d)};
    let i=w.spawn(1,28.,true,572).unwrap();let p=&mut w.people[i];
    (p.x,p.z)=start;p.state=State::Moving;p.ride=Ride::Foot;p.place=park;p.goal=park;
    p.act=Act::Walk;p.wake=w.tick+800;p.home=home;p.has_car=false;
    let mut standing=Vec::new();
    if scene==Blocked { for sign in [-1.,1.] {
        let j=w.spawn(1,39.,true,973).unwrap();
        let (x,z)=(-v.0/d,-v.1/d);
        let q=&mut w.people[j];q.state=State::Duty;q.ride=Ride::Foot;
        (q.x,q.z)=(center.0+5.*(0.8*x-0.6*sign*z),center.1+5.*(0.8*z+0.6*sign*x));
        standing.push((q.x,q.z));
    }}
    if scene==RoundTrip {
        w.put_inside(i,home,Act::Home,12000);w.go(i,park,Act::Walk);
        let mut reached_far_side=false;
        for _ in 0..4000 {
            w.update_people();w.tick+=1;let p=&w.people[i];
            if p.place==park&&p.goal==park {
                let a=(p.x-center.0,p.z-center.1);
                if (a.0*v.0+a.1*v.1)/d < -3.8 {
                    reached_far_side=true;start=(p.x,p.z);break;
                }
            }
        }
        assert!(reached_far_side,"the walk from home must reach the far side of the real park loop");
    }
    w.go(i,home,Act::Home);assert_eq!(w.people[i].goal,home);
    let mut prev=start;let mut radial=f32::MAX;let mut furthest_step=0f32;let mut reached=false;let mut gap=f32::INFINITY;let mut gate_distance=f32::MAX;let mut was_in_park=true;
    for tick in 0..3600 {
        if reload && tick==10 {let before=w.save();w=World::load(&before).unwrap();assert_eq!(w.save(),before);}
        w.update_people();w.tick+=1;let p=&w.people[i];
        let at=(p.x,p.z);let dl=(at.0-prev.0,at.1-prev.1);
        let inside=w.map.at(at.0,at.1).is_some_and(|k|w.map.building[k]==slot(park) as u32+1);
        if was_in_park&&!inside{gate_distance=(at.0-door.0).hypot(at.1-door.1);}was_in_park=inside;
        for &q in &standing {gap=gap.min(distance_to_step(q,prev,dl));}
        radial=radial.min(distance_to_step(center,prev,dl));
        furthest_step=furthest_step.max(dl.0.hypot(dl.1));prev=at;
        if p.place==home&&p.state==State::Inside { reached=true;break; }
    }
    eprintln!("side {side} reload {reload}: min island-centre distance {radial:.4}m, max step {furthest_step:.4}m, reached {reached}, gate error {gate_distance:.2}, gap {gap:.4}");
    if scene==NearGate {assert!(radial>d-2.0,"returned to the ring from the gate approach");}
    assert!(reached);assert!(furthest_step<0.301);assert!(gap>=0.499);assert!(radial>=3.20,"walked through the raised central island");assert!(gate_distance<1.0,"missed the paved approach");
}
#[test]fn ring_walker_leaves_without_crossing_the_park_fountain(){for s in [0,2]{run(s,false,FarSide);}}
#[test]fn east_and_west_gates_keep_the_park_loop_after_reload(){for s in [1,3]{run(s,true,FarSide);}}

#[test]fn park_departure_respects_stationary_walkers_and_reaches_the_actual_gate(){run(0,true,Blocked);}
#[test]fn a_walker_already_beside_the_gate_does_not_have_to_revisit_the_ring(){run(3,false,NearGate);}

#[test]fn visitor_walks_from_home_to_park_and_back_via_the_open_gate(){run(0,true,RoundTrip);}
