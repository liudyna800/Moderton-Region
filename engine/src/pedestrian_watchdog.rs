//! A movement watchdog, independent of the steering attempt counter. A foot
//! carrying out an errand must leave its progress checkpoint, not merely sway
//! or repeatedly produce a new path. All recovery is decided by the simulation.
use crate::{map::DIRS, types::{Act, Ride, State}, world::World};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

type Point = (f32, f32);
#[inline] fn gap(a:Point,b:Point)->f32 {(a.0-b.0).hypot(a.1-b.1)}

#[derive(Clone, Copy, Default, Debug, PartialEq, Serialize, Deserialize)]
struct Track {
    gen:u16, active:bool, paused:bool,
    seen:u32, sample:u32, checkpoint:Point, previous:Option<Point>, anchor:u64, distance:f32,
    stalled:u32, local_at:u32, route_at:u32, burst_until:u32,
    escape_origin:Point, escape_stage:u8, cooldown:u32,
    recoveries:u32,
}
#[inline] fn stage(n:u32)->u8 {match n {0..=29=>0,30..=69=>1,70..=139=>2,140..=299=>3,_=>4}}
impl Track {
    fn identity(&mut self,gen:u16) {
        if self.gen!=gen { *self=Self{gen,..Default::default()}; }
    }
    fn deactivate(&mut self){
        self.active=false;self.paused=false;self.stalled=0;self.burst_until=0;
    }
    fn observe(&mut self,tick:u32,gen:u16,pos:Point,anchor:u64,target:Point,wait:bool) {
        self.identity(gen);
        let d=gap(pos,target);
        if !self.active || tick.saturating_sub(self.seen)>1 {
            self.active=true;self.stalled=0;self.burst_until=0;
            self.seen=tick;self.sample=tick;self.checkpoint=pos;self.previous=None;self.anchor=anchor;
            self.distance=d;self.paused=wait;return;
        }
        let delta=tick.saturating_sub(self.sample);
        self.seen=tick;self.sample=tick;
        let was_paused=std::mem::replace(&mut self.paused,wait);
        if wait || was_paused {return;}
        let net=gap(self.checkpoint,pos);
        // A single net 30 cm gain toward the same footprint, or a real 80 cm
        // move into the next leg. Replan churn cannot fake either condition.
        // Returning through the same short corridor is not advancement, even
        // when the bad route alternates anchors and the sway spans > 1 metre.
        // A real U-turn is accepted as soon as it leaves the old corridor.
        let backing=self.previous.is_some_and(|a|{
            let (vx,vz)=(a.0-self.checkpoint.0,a.1-self.checkpoint.1);
            let (x,z)=(pos.0-self.checkpoint.0,pos.1-self.checkpoint.1);
            let n=vx*vx+vz*vz;
            if n<0.0001 || x*vx+z*vz<=0. {return false;}
            let f=((x*vx+z*vz)/n).min(1.);
            (x-f*vx).hypot(z-f*vz)<0.45
        });
        if !backing && ((self.anchor==anchor && net>=0.27 && self.distance-d>=0.30)
            || (self.anchor!=anchor && net>=0.80)) {
            self.previous=Some(self.checkpoint);self.checkpoint=pos;self.anchor=anchor;self.distance=d;
            self.stalled=0;return;
        }
        if self.anchor!=anchor {self.anchor=anchor;self.distance=d;}
        self.stalled=self.stalled.saturating_add(delta);
    }
}

/// Only residents using an actual geometric detour allocate waypoints. A
/// normal commuter does not carry a fixed waypoint buffer in memory or save.
#[derive(Clone, Serialize, Deserialize)]
struct LocalPlan {gen:u16, goal:u32, until:u32, start:Point, next:u8, points:Vec<Point>}
const MAX_LOCAL_POINTS:usize=12;
const PLAN_TICKS:u32=96;
#[derive(Default)]
pub(crate) struct PedestrianWatchdog {
    tracks:Vec<Track>,
    plans:BTreeMap<u32,LocalPlan>,
    local_steps:u32, route_changes:u32,
}
#[derive(Serialize,Deserialize)]
pub(crate) struct WatchSave { local_steps:u32, route_changes:u32, records:Vec<(u32,Track)>, plans:Vec<(u32,LocalPlan)> }

impl World {
    fn watch_track_mut(&mut self,i:usize)->&mut Track {
        let a=&mut self.pedestrian_watchdog.tracks;
        if a.len()<=i {a.resize(i+1,Default::default());}
        let t=&mut a[i];t.identity(self.people[i].gen);t
    }

    // Derive a canonical movement target without steering around other
    // people. A temporarily repelled steering target would reward oscillation.
    fn watch_anchor(&self,i:usize,road:bool)->Option<(u64,Point)> {
        let p=&self.people[i];let pos=(p.x,p.z);let leg=p.leg as usize;
        let key=|way:u32| ((p.goal as u64)<<32)|way as u64;
        if p.goal!=0 && p.goal==p.place && !road {return None;} // intentional park stroll
        if p.goal!=0 {
            if let Some(&cell)=p.path.get(leg) {
                if self.adjacent_walk_nodes_valid(i,leg) {return Some((key(cell),self.footstep(i,leg)));}
            }
            if let Some(b)=self.b(p.goal) {
                return Some(if leg==p.path.len(){(key(u32::MAX),b.door)}
                    else{(key(u32::MAX-1),self.door_approach(b))});
            }
        }
        if road {
            let cell=self.map.at(pos.0,pos.1)?;
            let (cx,cz)=self.map.center(cell);
            let off=(pos.0-cx,pos.1-cz);
            // Fixed paved corner, including exits just across a cell seam.
            let corner=(cx+if off.0<0. {-5.05}else{5.05},cz+if off.1<0. {-5.05}else{5.05});
            return Some((key(cell as u32),corner));
        }
        if p.goal==0 {
            let index=self.map.at(pos.0,pos.1).and_then(|k|self.map.building[k].checked_sub(1))?;
            let b=self.buildings.get(index as usize).filter(|b|b.alive&&b.floors>0&&b.side<4)?;
            let at=self.door_approach(b);let (dx,dz)=DIRS[b.side as usize];let n=(dx as f32,dz as f32);
            let v=(pos.0-at.0,pos.1-at.1);let depth=v.0*n.0+v.1*n.1;
            if (-0.45..3.8).contains(&depth) && (-v.0*n.1+v.1*n.0).abs()<4.0 {
                return Some((key(index), (at.0+3.9*n.0,at.1+3.9*n.1)));
            }
        }
        None
    }

    fn current_local_plan(&self,i:usize)->Option<&LocalPlan>{
        let resident=self.people.get(i)?;
        let track=self.pedestrian_watchdog.tracks.get(i)?;
        let p=self.pedestrian_watchdog.plans.get(&(i as u32))?;
        (self.watch_current(i,track)&&p.gen==resident.gen&&p.goal==resident.goal
            &&self.tick<p.until&&(p.next as usize)<p.points.len()).then_some(p)
    }
    pub(crate) fn watchdog_local_target(&self,i:usize)->Option<Point> {
        let p=self.current_local_plan(i)?;p.points.get(p.next as usize).copied()
    }
    pub(crate) fn watchdog_set_local_plan(&mut self,i:usize,points:&[Point]) {
        let Some(p)=self.people.get(i) else{return;};
        let start=(p.x,p.z);
        if points.is_empty()||points.len()>MAX_LOCAL_POINTS||points.iter().any(|&q|
            !q.0.is_finite()||!q.1.is_finite()||gap(start,q)>16.0) {
            self.pedestrian_watchdog.plans.remove(&(i as u32));return;
        }
        let plan=LocalPlan{gen:p.gen,goal:p.goal,until:self.tick.saturating_add(PLAN_TICKS),start,
            next:0,points:points.to_vec()};
        self.pedestrian_watchdog.plans.insert(i as u32,plan);
    }
    pub(crate) fn watchdog_next_local(&mut self,i:usize){
        if let Some(p)=self.pedestrian_watchdog.plans.get_mut(&(i as u32)){
            p.next=p.next.saturating_add(1);
            if p.next as usize>=p.points.len(){self.pedestrian_watchdog.plans.remove(&(i as u32));}
        }
    }
    /// Stable centre of the local escape search. Once a body finds an opening,
    /// keep it while following the arc around the obstructing group instead
    /// of immediately sending the resident back into the same opening.
    pub(crate) fn watchdog_checkpoint(&self,i:usize)->Option<Point> {
        let p=self.people.get(i)?;let t=self.pedestrian_watchdog.tracks.get(i)?;
        if !t.active||p.gen!=t.gen{return None;}
        Some(if self.tick<t.burst_until {t.escape_origin}else{t.checkpoint})
    }

    /// True only when ordinary movement must not run again in this tick.
    pub(crate) fn watchdog_foot(&mut self,i:usize)->bool {
        let p=&self.people[i];let tick=self.tick;let gen=p.gen;
        if self.pedestrian_watchdog.plans.contains_key(&(i as u32)) && self.current_local_plan(i).is_none() {
            self.pedestrian_watchdog.plans.remove(&(i as u32));
        }
        if !p.alive||p.state!=State::Moving||p.ride!=Ride::Foot||self.boarding_vehicle(self.ph(i)) {
            self.pedestrian_watchdog.plans.remove(&(i as u32));
            if let Some(t)=self.pedestrian_watchdog.tracks.get_mut(i) {t.deactivate();}return false;
        }
        let pos=(p.x,p.z);let seed=p.seed;let cooldown=self.pedestrian_watchdog.tracks.get(i)
            .filter(|t|t.gen==gen).map_or(0,|t|t.cooldown);
        // A released private errand should not be recreated in the very next
        // tick, but must never prevent the body clearing a roadway or doorway.
        if cooldown>tick && p.goal==0 && p.act!=Act::Shelter && !self.pedestrian_roadway(pos)
            && self.watch_anchor(i,false).is_none() {
            self.pedestrian_watchdog.plans.remove(&(i as u32));
            let t=self.watch_track_mut(i);t.deactivate();t.seen=tick;return true;
        }
        // Expensive geometry/phase tests only once per second for healthy
        // residents, staggered over ten buckets. In recovery, sample every tick.
        if tick.wrapping_add(i as u32)%10!=0 {
            if let Some(t)=self.pedestrian_watchdog.tracks.get_mut(i)
                .filter(|t|t.gen==gen&&t.active&&tick.saturating_sub(t.seen)<=1&&t.stalled<30&&tick>=t.burst_until) {
                t.seen=tick;return false;
            }
        }
        let road=self.pedestrian_roadway(pos);
        let Some((key,q))=self.watch_anchor(i,road) else {
            self.pedestrian_watchdog.plans.remove(&(i as u32));
            if let Some(t)=self.pedestrian_watchdog.tracks.get_mut(i){t.deactivate();}return false;
        };
        let pause=if road {false} else {
            let talking=self.talks.get(&self.ph(i)).is_some_and(|&(_,_,until)|until>tick)
                && self.pedestrian_chat_safe(pos);
            let len=gap(q,pos);
            let advance=if len>0.0001 { (self.foot_recovery_pace(i)/len).min(1.) } else {0.};
            let desired=(pos.0+(q.0-pos.0)*advance,pos.1+(q.1-pos.1)*advance);
            talking||!self.pedestrian_signal_open(pos,desired)
        };
        let t=self.watch_track_mut(i);t.observe(tick,gen,pos,key,q,pause);
        if pause {t.burst_until=0;return false;}
        let burst=tick<t.burst_until;
        let s=stage(t.stalled).max(if burst{t.escape_stage}else{0});
        if s==0 {return false;}
        let route_due=!burst && s>=2 && tick>=t.route_at;
        let local_due=burst || tick>=t.local_at;
        if route_due {
            t.route_at=tick.saturating_add(33+(seed%17));
            if self.watchdog_replan(i,s) {
                self.pedestrian_watchdog.plans.remove(&(i as u32));
                self.pedestrian_watchdog.route_changes=self.pedestrian_watchdog.route_changes.saturating_add(1);
                let released=self.people[i].goal==0&&self.people[i].act!=Act::Shelter;
                let t=self.watch_track_mut(i);t.recoveries=t.recoveries.saturating_add(1);
                if released {t.cooldown=tick.saturating_add(60+seed%60);t.deactivate();}
                return true;
            }
        }
        if local_due {
            self.watch_track_mut(i).local_at=tick.saturating_add(4+seed%3);
            if self.recover_stalled_foot(i,s) {
                // Count accepted physical steps, never route/attempt noise.
                if gap(pos,(self.people[i].x,self.people[i].z))>0.0001 {
                    self.pedestrian_watchdog.local_steps=self.pedestrian_watchdog.local_steps.saturating_add(1);
                    let t=self.watch_track_mut(i);t.recoveries=t.recoveries.saturating_add(1);
                    if s>=2&&!burst {
                        t.escape_origin=t.checkpoint;t.escape_stage=s;
                        t.burst_until=tick.saturating_add(36);
                    }
                }
                return true;
            }
            // Direct routing is clear again, or the physical solver could not
            // safely find the next step. Never freeze a resident in an attempt.
            if burst {
                self.watch_track_mut(i).burst_until=0;
                self.pedestrian_watchdog.plans.remove(&(i as u32));
            }
        }
        false
    }

    pub(crate) fn watchdog_portal_step(&mut self,i:usize) {
        self.pedestrian_watchdog.plans.remove(&(i as u32));
        self.pedestrian_watchdog.local_steps=self.pedestrian_watchdog.local_steps.saturating_add(1);
        let tick=self.tick;let t=self.watch_track_mut(i);
        t.recoveries=t.recoveries.saturating_add(1);t.seen=tick;
    }

    fn watch_current(&self,i:usize,t:&Track)->bool {
        self.people.get(i).is_some_and(|p|p.gen==t.gen&&p.alive&&p.state==State::Moving&&p.ride==Ride::Foot)
            && t.active && self.tick.saturating_sub(t.seen)<=1
    }
    /// Stalled simulation ticks, current escalation stage, successful physical
    /// steps or material route changes over the lifetime of this resident.
    pub fn watchdog_view(&self,i:usize)->(u32,u8,u32) {
        let Some(p)=self.people.get(i).filter(|p|p.alive) else{return (0,0,0)};
        let Some(t)=self.pedestrian_watchdog.tracks.get(i).filter(|t|t.gen==p.gen) else{return (0,0,0)};
        let n=if self.watch_current(i,t)&&!t.paused {t.stalled}else{0}; (n,stage(n),t.recoveries)
    }
    /// Currently tracked, currently stalled at least five active seconds,
    /// lifetime successful safe local steps, lifetime material replans/releases.
    pub fn watchdog_totals(&self)->(u32,u32,u32,u32) {
        let w=&self.pedestrian_watchdog;let (mut tracked,mut stalled)=(0,0);
        for (i,t) in w.tracks.iter().enumerate() {
            if self.watch_current(i,t) {tracked+=1;if !t.paused&&t.stalled>=50 {stalled+=1;}}
        }
        (tracked,stalled,w.local_steps,w.route_changes)
    }
    pub(crate) fn watchdog_save(&self)->Option<WatchSave> {
        let w=&self.pedestrian_watchdog;
        let records=w.tracks.iter().copied().enumerate().filter(|(i,t)|
            self.people.get(*i).is_some_and(|p|p.alive&&p.gen==t.gen) &&
            (self.watch_current(*i,t)||t.recoveries!=0||t.cooldown>self.tick))
            .map(|(i,t)|(i as u32,t)).collect::<Vec<_>>();
        if records.is_empty()&&w.local_steps==0&&w.route_changes==0{return None;}
        let plans=w.plans.iter().filter(|(&i,_)|self.current_local_plan(i as usize).is_some())
            .map(|(&i,p)|(i,p.clone())).collect();
        Some(WatchSave{local_steps:w.local_steps,route_changes:w.route_changes,records,plans})
    }
    pub(crate) fn watchdog_load(&mut self,data:&[u8])->Result<(),&'static str> {
        let (saved,rest):(WatchSave,&[u8])=postcard::take_from_bytes(data).map_err(|_|"damaged watchdog")?;
        if !rest.is_empty()||saved.records.len()>self.people.len()||saved.plans.len()>saved.records.len(){return Err("invalid watchdog records");}
        let mut last=None;
        for (slot,t) in saved.records {
            if last.is_some_and(|v|v>=slot)||!self.people.get(slot as usize).is_some_and(|p|p.alive&&p.gen==t.gen)
                ||!t.distance.is_finite()||t.distance<0.0||!t.checkpoint.0.is_finite()||!t.checkpoint.1.is_finite()
                ||t.previous.is_some_and(|p|!p.0.is_finite()||!p.1.is_finite())
                ||t.sample>t.seen||t.seen>self.tick||t.stalled>self.tick
                ||t.cooldown>self.tick.saturating_add(120)||t.route_at>self.tick.saturating_add(50)
                ||!t.escape_origin.0.is_finite()||!t.escape_origin.1.is_finite()||t.escape_stage>4
                ||t.local_at>self.tick.saturating_add(6)||t.burst_until>self.tick.saturating_add(36) {return Err("invalid watchdog checkpoint");}
            *self.watch_track_mut(slot as usize)=t;last=Some(slot);
        }
        last=None;
        for (slot,p) in saved.plans {
            let i=slot as usize;
            let Some(t)=self.pedestrian_watchdog.tracks.get(i)else{return Err("missing local path owner")};
            if last.is_some_and(|v|v>=slot)||!self.watch_current(i,t)||self.people[i].gen!=p.gen
                ||self.people[i].goal!=p.goal||self.tick>=p.until||p.until>self.tick.saturating_add(PLAN_TICKS)
                ||p.points.is_empty()||p.points.len()>MAX_LOCAL_POINTS||p.next as usize>=p.points.len()
                ||!p.start.0.is_finite()||!p.start.1.is_finite()||p.points.iter().any(|&q|
                    !q.0.is_finite()||!q.1.is_finite()||gap(p.start,q)>16.) {return Err("invalid local path");}
            self.pedestrian_watchdog.plans.insert(slot,p);last=Some(slot);
        }
        self.pedestrian_watchdog.local_steps=saved.local_steps;
        self.pedestrian_watchdog.route_changes=saved.route_changes;Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{catalog::kind, map::terrain};

    #[test]
    fn stationary_replans_and_real_oscillation_cannot_forge_forward_progress() {
        let mut t=Track::default();
        for tick in 0..=305 {
            let p=(if tick%2==0{10.11}else{9.89},5.);
            // Steering's old waited field may reset every other tick: the
            // independent tracker never reads it or the previous heading.
            let (a,q)=if tick%4<2{(1,(20.,5.))}else{(2,(22.,6.))};
            t.observe(tick,7,p,a,q,false);
            if tick==30 {assert_eq!(stage(t.stalled),1);}
            if tick==70 {assert_eq!(stage(t.stalled),2);}
            if tick==140 {assert_eq!(stage(t.stalled),3);}
        }
        assert_eq!((t.stalled,stage(t.stalled)),(305,4));
        // A changed destination, without movement, does not clear 30 seconds.
        t.observe(306,7,(10.11,5.),8,(25.,5.),false);
        assert!(t.stalled>=305);
        t.observe(307,7,(11.11,5.),8,(25.,5.),false);
        assert_eq!(t.stalled,0);
        // Slot reuse must not charge the next resident for anyone else's wait.
        t.recoveries=42;t.observe(308,8,(11.11,5.),8,(25.,5.),false);
        assert_eq!((t.stalled,t.recoveries),(0,0));
    }

    #[test]
    fn metre_wide_reversals_with_alternating_route_anchors_trigger_watchdog() {
        let mut t=Track::default();
        for tick in 0..=240 {
            let j=tick%20;let x=if j<=10{j}else{20-j} as f32*0.15;
            let (key,dst)=if j<10{(1,(6.,0.))}else{(2,(-4.,0.))};
            t.observe(tick,1,(x,0.),key,dst,false);
        }
        assert!(t.stalled>140,"wide oscillation falsely counted as progress: {:?}",t);
    }

    #[test]
    fn slow_direct_progress_and_intentional_waits_do_not_escalate() {
        let mut t=Track::default();
        for tick in 0..=350 {
            let x=(tick as f32)*0.025;
            t.observe(tick,1,(x,0.),1,(40.,0.),false);
            assert_eq!(stage(t.stalled),0,"tick {tick}");
        }
        let old=t.stalled;
        for tick in 351..=605 { t.observe(tick,1,(8.75,0.),1,(40.,0.),true); }
        assert_eq!(t.stalled,old);
        t.observe(606,1,(8.75,0.),1,(40.,0.),false);assert_eq!(t.stalled,old);
    }

    fn town()->World {
        let mut w=World::new(128,42);
        w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
        w.cfg.auto_war=false;w.cfg.auto_growth=false;
        let c=w.add_country().unwrap();w.found_city(c,84,84,0).unwrap();
        w
    }
    #[test]
    fn real_red_signal_wait_is_paused_but_person_in_lane_is_not() {
        let mut w=town();
        w.draw_road(20,16,20,24);w.draw_road(16,20,24,20);w.roads.rebuild(&w.map);
        let i=w.spawn(1,28.,true,808).unwrap();
        let k=w.map.idx(20,20).unwrap();let (cx,_)=w.map.center(k);
        let path=[w.map.idx(19,20).unwrap(),k,w.map.idx(21,20).unwrap()].map(|k|k as u32);
        {let p=&mut w.people[i];p.ride=Ride::Foot;p.state=State::Moving;p.path=path.to_vec();
         p.leg=1;p.place=0;p.goal=9999;p.waited=255;}
        let target=w.footstep(i,1);let pace=w.foot_recovery_pace(i);
        let (from,to)=(0..160).find_map(|j|{
            let from=(cx-5.7+j as f32*0.025,target.1);
            let to=(from.0+pace,from.1);
            (!w.pedestrian_roadway(from)&&w.pedestrian_roadway(to)).then_some((from,to))
        }).expect("actual curb entry");
        while !w.pedestrian_signal_open(from,to) {w.tick+=1;}
        while w.pedestrian_signal_open(from,to) {w.tick+=1;}
        (w.people[i].x,w.people[i].z)=from;let start=w.tick;
        while !w.pedestrian_signal_open(from,to) && w.tick<start+150 {
            assert!(!w.watchdog_foot(i));assert_eq!(w.watchdog_view(i).0,0);
            assert_eq!(w.people[i].waited,255);w.tick+=1;
        }
        assert!(w.tick-start>30);
        assert_eq!(w.watchdog_totals().2,0);
        (w.people[i].x,w.people[i].z)=to;
        let end=w.tick+28;
        while w.tick<end { w.watchdog_foot(i);w.tick+=1; }
        assert!(w.watchdog_view(i).0>=10,"stationary in roadway, not a curb wait");
    }

    #[test]
    fn active_checkpoint_roundtrips_and_next_escalation_is_identical() {
        for frontier in [false,true] {
            let mut w=town();
            w.frontier=frontier;w.draw_road(18,20,65,20);w.roads.rebuild(&w.map);
            let h=w.place(kind::PANEL_FIVE,30,21,1,1.).unwrap();
            let i=w.spawn(1,30.,true,778).unwrap();
            {let p=&mut w.people[i];p.x=28.5*12.;p.z=20.5*12.+4.5;p.ride=Ride::Foot;p.home=h;p.has_car=false;}
            w.go(i,h,Act::Home);
            assert_eq!(w.save()[4],if frontier{0x1c}else{0x1b});
            let g=w.people[i].gen;let p=(w.people[i].x,w.people[i].z);
            let (a,q)=w.watch_anchor(i,false).unwrap();
            for _ in 0..73 {
                let tick=w.tick;w.watch_track_mut(i).observe(tick,g,p,a,q,false);w.tick+=1;
            }
            w.watchdog_portal_step(i);
            w.watchdog_set_local_plan(i,&[(p.0+0.3,p.1),(p.0+0.6,p.1+0.3),(p.0+0.9,p.1)]);
            w.watchdog_next_local(i);
            let before=w.watchdog_view(i);assert_eq!(before,(72,2,1));
            let bytes=w.save();assert_eq!(bytes[4],if frontier{0x20}else{0x1f});
            let mut restored=World::load(&bytes).unwrap();
            assert_eq!(restored.watchdog_view(i),before);
            assert_eq!(restored.watchdog_local_target(i),Some((p.0+0.6,p.1+0.3)));
            assert_eq!(restored.watchdog_totals(),w.watchdog_totals());
            assert_eq!(restored.save(),bytes);
            let mut trailing=bytes.clone();trailing.push(0);assert!(World::load(&trailing).is_err());
            assert!(World::load(&bytes[..bytes.len()-1]).is_err());
            for _ in 0..24 {
                let tick=w.tick;
                for copy in [&mut w,&mut restored] {
                    let a=copy.watchdog_foot(i);assert!(copy.people[i].x.is_finite());
                    if !a { /* identical external obstruction for this fixture */ }
                    copy.tick=tick+1;
                }
                assert_eq!(restored.watchdog_view(i),w.watchdog_view(i));
                assert_eq!(restored.watchdog_totals(),w.watchdog_totals());
                assert_eq!(restored.people[i].x.to_bits(),w.people[i].x.to_bits());
                assert_eq!(restored.people[i].z.to_bits(),w.people[i].z.to_bits());
                assert_eq!(restored.people[i].path,w.people[i].path);
            }
        }
    }

    #[test]
    fn roadworks_and_watchdog_have_independent_roundtrip_tails() {
        for frontier in [false,true] {
            let mut w=World::new(64,7);
            w.map.kind.fill(terrain::GRASS);w.map.height.fill(2.);
            let country=w.add_country().unwrap();w.frontier=true;
            assert_eq!(w.found_city(country,20,20,24),Some(1));
            w.frontier=frontier;
            let cells=[(29,28),(30,28),(31,28)].map(|(x,z)|w.map.idx(x,z).unwrap() as u32);
            for &k in &cells {w.map.city[k as usize]=1;}
            assert!(w.queue_roadworks(1,cells.to_vec()));
            assert_eq!(w.save()[4],if frontier{0x1e}else{0x1d});
            // The construction queue does not encode movement state.
            w.tick+=1;let i=w.spawn(1,31.,true,889).unwrap();let g=w.people[i].gen;
            let pos=(w.people[i].x,w.people[i].z);let target=(pos.0+5.,pos.1);
            for _ in 0..55 {
                let now=w.tick;w.watch_track_mut(i).observe(now,g,pos,23,target,false);w.tick+=1;
            }
            let bytes=w.save();assert_eq!(bytes[4],if frontier{0x22}else{0x21});
            let restored=World::load(&bytes).unwrap();
            assert_eq!(restored.roadwork_report(0),w.roadwork_report(0));
            assert_eq!(restored.watchdog_view(i),(54,1,0));
            assert_eq!(restored.save(),bytes);
        }
    }
}
