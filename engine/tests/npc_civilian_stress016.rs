//! Independent deterministic movement-only regression fixtures. Only public
//! civilian methods and manually edited ordinary terrain/venue state are
//! exercised; real world tick generation and other simulation systems are off.
use moderton_engine::{
    catalog::kind, map::{terrain, DIRS}, types::{Act, Damage, Handle, Ride, State},
    world::World,
};
use std::collections::{BTreeSet, BTreeMap};
use std::time::Instant;

fn empty_town(seed: u32) -> World {
    let mut w=World::new(128,seed);
    w.map.kind.fill(terrain::GRASS);
    w.map.height.fill(4.0);
    w.cfg.auto_growth=false; w.cfg.auto_war=false;
    let country=w.add_country().unwrap();
    w.found_city(country,84,84,0).unwrap();
    w.tick=11*w.hour_ticks();
    w
}
fn step(w:&mut World){w.update_people();w.tick+=1;}
fn foot(w:&mut World,x:f32,z:f32,goal:Handle,act:Act,id:u32)->usize{
    let i=w.spawn(1,26.0,id%2==0,id+10_000).unwrap();
    let p=&mut w.people[i];p.x=x;p.z=z;p.seed=(id+1)*3+1;p.has_car=false;
    p.ride=Ride::Foot;p.job=goal;
    if act==Act::Home {p.home=goal;}
    w.go(i,goal,act);
    assert_eq!(w.people[i].goal,goal,"initial lawful civilian route rejected");
    i
}
fn snapshot_state(w:&World, ids:&[usize])->Vec<(State,f32,f32,Handle)>{
    ids.iter().map(|&i|{let p=&w.people[i];(p.state,p.x,p.z,p.goal)}).collect()
}
#[derive(Default)]
struct Motion { min_gap:f32,max_step:f32,moves:u64,backtracks:u64,stalls:Vec<u32>,worst_stalled:u32,peak_waited:u8 }
impl Motion {
    fn new(ids:&[usize])->Self { Self { min_gap:f32::INFINITY, stalls:vec![0;ids.len()], ..Self::default() } }
    fn sample(&mut self,w:&World,ids:&[usize],old:&[(State,f32,f32,Handle)], arrived:&BTreeSet<usize>, signs:Option<&BTreeMap<usize,f32>>) {
        for (n,&i) in ids.iter().enumerate(){
            let p=&w.people[i];
            assert!(p.alive && p.x.is_finite() && p.z.is_finite() && p.heading.is_finite(),"invalid population/position");
            if old[n].0==State::Moving&&p.state==State::Moving && !arrived.contains(&i){
                let step=(p.x-old[n].1).hypot(p.z-old[n].2);
                self.max_step=self.max_step.max(step);
                if step>0.01{self.moves+=1;self.stalls[n]=0;}else{self.stalls[n]+=1;}
                self.worst_stalled=self.worst_stalled.max(self.stalls[n]);
                if let Some(s)=signs.and_then(|s|s.get(&i)) {if (p.x-old[n].1)*s < -0.06 {self.backtracks+=1;}}
                self.peak_waited=self.peak_waited.max(p.waited);
            }
            if p.state!=State::Moving || p.ride!=Ride::Foot{continue;}
            for &j in &ids[n+1..]{
                let q=&w.people[j];
                if q.state==State::Moving&&q.ride==Ride::Foot{
                    self.min_gap=self.min_gap.min((p.x-q.x).hypot(p.z-q.z));
                }
            }
        }
    }
    fn log(&self,label:&str,completed:usize,total:usize,tick:u32,seconds:f64){
        eprintln!("NPC_QA {label} completed={completed}/{total} ticks={tick} min_gap_m={:.4} max_step_m={:.4} moves={} reverse_steps={} max_stall_ticks={} max_wait_flags={} wall_ms={:.1}",self.min_gap,self.max_step,self.moves,self.backtracks,self.worst_stalled,self.peak_waited,seconds*1000.);
    }
    fn verify_physics(&self){
        assert!(self.min_gap>=0.49,"overlapping exterior pedestrian centres: {:.4}",self.min_gap);
        assert!(self.max_step<=0.301,"exterior walking step exceeds 0.3m: {:.4}",self.max_step);
    }
}
fn restore(w:&mut World, ids:&[usize]){
    let before:Vec<_>=ids.iter().map(|&i|{
        let h=w.ph(i);let j=w.indoor_journeys.get(&h);
        (h,w.people[i].place,w.people[i].goal,w.people[i].state,
           w.people[i].x.to_bits(),w.people[i].z.to_bits(),
           j.map(|j|(j.phase,j.start,j.end,j.floor,j.from.to_bits())))
    }).collect();
    let s=w.save();let next=World::load(&s).unwrap();
    let canonical=next.save();
    if s!=canonical{
        let again=World::load(&canonical).unwrap().save();
        eprintln!("NPC_QA load_normalized_bytes initial={} canonical={} repeat_stable={}",s.len(),canonical.len(),canonical==again);
        assert!(canonical==again,"load should settle to a stable canonical save");
    }
    let after:Vec<_>=ids.iter().map(|&i|{
       let h=next.ph(i);let j=next.indoor_journeys.get(&h);
       (h,next.people[i].place,next.people[i].goal,next.people[i].state,
        next.people[i].x.to_bits(),next.people[i].z.to_bits(),
        j.map(|j|(j.phase,j.start,j.end,j.floor,j.from.to_bits())))
    }).collect();
    assert_eq!(before,after,"save restored actual pedestrian ids, path goals and queue times");
    *w=next;
}

#[test]
fn dense_opposing_sidewalk_flows_with_saved_midpoint(){
    // 48 citizens assigned actual office destinations on the same riverbank.
    // In front of the walking groups the paved strip is bounded by water.
    let mut w=empty_town(1043);w.draw_road(8,20,60,20);
    for x in 24..=36 {let k=w.map.idx(x,21).unwrap();w.map.kind[k]=terrain::SHALLOW;}
    let a=w.place(kind::OFFICE,14,21,1,1.).unwrap();
    let b=w.place(kind::OFFICE,45,21,1,1.).unwrap();
    w.roads.rebuild(&w.map);
    let (cx,cz)=w.map.center(w.map.idx(30,20).unwrap());
    let mut ids=vec![];let mut goals=BTreeMap::new();let mut signs=BTreeMap::new();
    for (m,d) in [1.0f32,-1.0].into_iter().enumerate(){
        for n in 0..24{
            let k=foot(&mut w,cx-d*(5.4+n as f32*0.67),cz+4.2,
                if d>0. {b}else{a},Act::Work,(m*24+n)as u32);
            goals.insert(k,if d>0. {b}else{a});signs.insert(k,d);ids.push(k);
        }
    }
    let total=w.population;let mut m=Motion::new(&ids);let mut arrived=BTreeSet::new();let mut passed=BTreeSet::new();
    let started=Instant::now();let origin=w.tick;let mut water=0;
    for t in 0..5000{
        let old=snapshot_state(&w,&ids);
        if t==180{restore(&mut w,&ids);}
        step(&mut w);m.sample(&w,&ids,&old,&arrived,Some(&signs));
        assert_eq!(w.population,total);
        for &i in &ids{
            let p=&w.people[i];
            if (p.x-cx)*signs[&i]>7.0 {passed.insert(i);}
            if p.state==State::Inside&&p.place==goals[&i]{arrived.insert(i);}
            if p.state==State::Moving&&w.map.at(p.x,p.z).is_some_and(|k|w.map.is_water(k)&&!w.map.road[k]){water+=1;}
        }
        if arrived.len()==ids.len(){break;}
    }
    m.log("opposing-riverwalk",arrived.len(),ids.len(),w.tick-origin,started.elapsed().as_secs_f64());
    eprintln!("NPC_QA opposing-riverwalk passed={} water={} world_population={}",passed.len(),water,total);
    m.verify_physics();assert_eq!(water,0);assert_eq!(passed.len(),ids.len(),"all opposing flows clear the restricted strip");
    assert_eq!(arrived.len(),ids.len(),"all ordinary commuters get to their assigned entrances");
}

#[test]
fn queued_multi_floor_exit_with_inbound_walkers_and_reload(){
    let mut w=empty_town(246);w.draw_road(8,20,60,20);w.roads.rebuild(&w.map);
    let tower=w.place(kind::POINT_TOWER,30,21,1,1.).unwrap();
    let office=w.place(kind::OFFICE,43,21,1,1.).unwrap();
    let p=w.b(tower).unwrap();let per=p.w as u16*p.d as u16;
    let door=w.door_approach(p);let (nx,nz)=DIRS[p.side as usize];let n=(nx as f32,nz as f32);
    let mut out=vec![];let mut inbound=vec![];
    // Real upper floors + ground floor departing together.
    for k in 0..40{
        let i=w.spawn(1,31.,k%2==0,k as u32+1).unwrap();let h=w.ph(i);
        w.people[i].home=tower;w.people[i].job=office;w.people[i].has_car=false;
        let floor=[0,2,7,12,17][k%5];
        w.flats.insert(h,(tower,floor*per+(k as u16)%per));
        w.put_inside(i,tower,Act::Home,80_000);
        w.go(i,office,Act::Work);
        out.push(i);
    }
    // Incoming residents start in an ordinary queue near the same porch, not
    // on top of each other. They are walking home against the departing stream.
    let ac=w.b(tower).unwrap().access as usize;
    let (cx,cz)=w.map.center(ac);
    let tangent=(-n.1,n.0);
    for k in 0..24{
        let col=k%8;let row=k/8;
        let i=foot(&mut w,
            cx+tangent.0*(col as f32-3.5)*0.6 - n.0*(1.3+row as f32*0.62),
            cz+tangent.1*(col as f32-3.5)*0.6 - n.1*(1.3+row as f32*0.62),tower,Act::Home,1000+k as u32);
        w.flats.insert(w.ph(i),(tower,((k%4)as u16)*per+(k as u16)%per));
        inbound.push(i);
    }
    w.b_mut(tower).unwrap().residents=(out.len()+inbound.len())as u16;
    let ids:Vec<_>=out.iter().chain(&inbound).copied().collect();
    assert_eq!(w.b(tower).unwrap().occupants,out.len() as u16);
    let mut ended=BTreeSet::new();let mut entered=BTreeSet::new();let mut completed=BTreeSet::new();
    let mut entrance_times=BTreeMap::new();let mut motion=Motion::new(&ids);
    let total=w.population;let start=w.tick;let wall=Instant::now();let mut occupancy_mismatches=0u32;let mut wrong_door=0;
    for t in 0..10000{
        if t==90 {restore(&mut w,&ids);}
        let old=snapshot_state(&w,&ids);step(&mut w);
        motion.sample(&w,&ids,&old,&completed,None);
        for &i in &out{
            let p=&w.people[i];
            if p.place!=tower&&ended.insert(i){
                let d=(p.x-door.0).hypot(p.z-door.1);
                if d>1.10||p.state!=State::Moving{wrong_door+=1;}
            }
            if p.state==State::Inside&&p.place==office{completed.insert(i);}
        }
        for &i in &inbound{
            let p=&w.people[i];
            if p.state==State::Inside&&p.place==tower&&entered.insert(i){
                entrance_times.insert(i,w.tick);
                completed.insert(i);
            }
        }
        let count=ids.iter().filter(|&&i|w.people[i].state==State::Inside&&w.people[i].place==tower).count();
        if count!=w.b(tower).unwrap().occupants as usize {occupancy_mismatches+=1;}
        assert_eq!(w.population,total);
        if ended.len()==out.len()&&entered.len()==inbound.len()&&completed.len()==ids.len(){break;}
    }
    let mut times:Vec<_>=entrance_times.values().copied().collect();times.sort_unstable();
    let spacing=times.windows(2).map(|x|x[1]-x[0]).min().unwrap_or(0);
    motion.log("shared-tower-door",completed.len(),ids.len(),w.tick-start,wall.elapsed().as_secs_f64());
    eprintln!("NPC_QA door left={}/{} entered={}/{} min_admit_tick_spacing={} wrong_door={} occupancy_mismatches={}",ended.len(),out.len(),entered.len(),inbound.len(),spacing,wrong_door,occupancy_mismatches);
    motion.verify_physics();
    assert_eq!(wrong_door,0);assert_eq!(occupancy_mismatches,0);
    assert_eq!(ended.len(),out.len());assert_eq!(entered.len(),inbound.len());assert_eq!(completed.len(),ids.len());
    assert!(spacing>0,"one physical doorway must not receive multiple bodies simultaneously");
}

#[test]
fn new_water_boundary_with_open_detour_while_civilians_are_walking(){
    let mut w=empty_town(911);
    w.draw_road(10,20,55,20);w.draw_road(33,20,33,17);w.draw_road(33,17,43,17);w.draw_road(43,17,43,20);
    w.roads.rebuild(&w.map);
    let office=w.place(kind::OFFICE,51,21,1,1.).unwrap();
    let (x,z)=w.map.center(w.map.idx(24,20).unwrap());
    let ids:Vec<_>=(0..12).map(|k|foot(&mut w,x-k as f32*0.66,z+4.3,office,Act::Work,k+200)).collect();
    let cell=w.map.idx(37,20).unwrap();
    // Let walkers begin their original valid itinerary, then interrupt it
    // while they are visibly walking toward the removed branch.
    for _ in 0..120 {step(&mut w);}
    assert!(ids.iter().all(|&i|w.people[i].state==State::Moving));
    assert!(ids.iter().any(|&i|w.people[i].path.windows(2).any(|pair|{
        let (a,b)=(w.map.xz(pair[0]as usize),w.map.xz(pair[1]as usize));
        // Road paths store only the turning points; a removed tile can lie
        // inside the old straight compressed edge, not in its endpoint list.
        a.1==20&&b.1==20&&a.0.min(b.0)<=37&&a.0.max(b.0)>=37
    })),"fixture must use original compressed branch");
    assert!(w.set_road(cell,false));w.map.kind[cell]=terrain::SHALLOW;
    assert!(w.roads.dirty);restore(&mut w,&ids);
    let mut arrived=BTreeSet::new();let mut motion=Motion::new(&ids);let mut water=0;
    let start=w.tick;let wall=Instant::now();let mut alternate=0;
    for _ in 0..8000{
        let old=snapshot_state(&w,&ids);step(&mut w);motion.sample(&w,&ids,&old,&arrived,None);
        for &i in &ids{
            let p=&w.people[i];
            if p.state==State::Inside&&p.place==office {arrived.insert(i);}
            if p.state==State::Moving&&w.map.at(p.x,p.z).is_some_and(|k|w.map.is_water(k)&&!w.map.road[k]){water+=1;}
            if p.state==State::Moving&&w.map.at(p.x,p.z).is_some_and(|k|w.map.xz(k).1<20){alternate+=1;}
        }
        if arrived.len()==ids.len(){break;}
    }
    motion.log("closed-branch-detour",arrived.len(),ids.len(),w.tick-start,wall.elapsed().as_secs_f64());
    eprintln!("NPC_QA terrain illegal_water_steps={water} alternative_north_samples={alternate}");
    motion.verify_physics();assert_eq!(water,0);
    assert_eq!(arrived.len(),ids.len(),"all legal civilian trips recover from route revision");
}

#[test]
fn closed_apartment_stairway_save_reload_and_egress_after_repair(){
    let mut w=empty_town(36);w.draw_road(8,20,60,20);w.roads.rebuild(&w.map);
    let home=w.place(kind::PANEL_FIVE,28,21,1,1.).unwrap();
    for x in [12,19,38,45,52]{w.place(kind::SHOP,x,21,1,1.).unwrap();}
    let b=w.b(home).unwrap();let per=b.w as u16*b.d as u16;let footprint=w.door_approach(b);
    let ids:Vec<_>=(0..40).map(|k|{
        let i=w.spawn(1,33.,k%2==0,k+100).unwrap();let h=w.ph(i);w.people[i].home=home;w.people[i].has_car=false;
        w.flats.insert(h,(home,(1+k as u16%4)*per+k as u16%per));w.put_inside(i,home,if k%2==0{Act::Read}else{Act::Sleep},20_000);i
    }).collect();
    w.b_mut(home).unwrap().residents=ids.len()as u16;
    let g=w.b(home).unwrap().grid();let layer=g.nx*g.nz;let count=layer*g.floors;
    // Public state fixtures only: one unsafe stair level and a manually
    // flagged incident, with no damage generation or cause modeled.
    let mut hp=vec![255;count];hp[..layer].fill(0);
    w.b_mut(home).unwrap().damage=Some(Box::new(Damage{whole:count as u32*255,hp,glass:vec![0;count],glaze:0}));
    w.b_mut(home).unwrap().fire=1.;
    let pop=w.population;
    for _ in 0..120 {step(&mut w);}
    assert_eq!(w.b(home).unwrap().occupants,ids.len() as u16);
    for &i in &ids {
        assert_eq!(w.people[i].state,State::Inside);assert_eq!(w.people[i].place,home);
        let j=w.indoor_journeys.get(&w.ph(i)).expect("safe pending stair request");
        assert_eq!(j.phase,3);assert_eq!(j.start,j.end);
    }
    restore(&mut w,&ids);
    w.b_mut(home).unwrap().damage=None;w.b_mut(home).unwrap().fire=0.;
    let start=w.tick;let wall=Instant::now();let mut out=BTreeSet::new();let mut motion=Motion::new(&ids);
    let mut bad_door=0;let nobody_arrived=BTreeSet::new();
    for t in 0..5000 {
        let old=snapshot_state(&w,&ids);
        if t==100{restore(&mut w,&ids);}
        step(&mut w);motion.sample(&w,&ids,&old,&nobody_arrived,None);
        for &i in &ids{
            let p=&w.people[i];
            if p.place!=home&&out.insert(i){
                if p.state!=State::Moving||(p.x-footprint.0).hypot(p.z-footprint.1)>1.1||w.tick<start+48{bad_door+=1;}
            }
        }
        assert_eq!(w.population,pop);
        assert_eq!(w.b(home).unwrap().occupants as usize+out.len(),ids.len(),"occupant count remains roster-backed");
        if out.len()==ids.len(){break;}
    }
    motion.log("blocked-then-safe-stairs",out.len(),ids.len(),w.tick-start,wall.elapsed().as_secs_f64());
    eprintln!("NPC_QA stair egress rescued={} bad_door={bad_door}",w.services.rescued);
    motion.verify_physics();assert_eq!(bad_door,0);assert_eq!(out.len(),ids.len());
    assert_eq!(w.services.rescued,ids.len()as u32);
}
