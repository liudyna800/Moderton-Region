use crate::catalog::*;
use crate::map::{CELL, DIRS};
use crate::rng::hash;
use crate::types::*;
use crate::world::{World, START_TICK, WHEEL};
use std::collections::{BTreeMap,BTreeSet};

pub(crate) const WALK: f32 = 0.2;
pub const WAGE: f64 = 60.0;


/// Door-to-room progress is simulated on the same clock as the citizen, including away from the camera.
#[derive(Clone, Copy, Debug, serde::Serialize, serde::Deserialize)]
pub struct IndoorJourney {
    pub phase: u8, // 1 entering, 2 leaving, 3 evacuating
    pub start: u32,
    pub end: u32,
    pub from: f32, // fraction of the door-to-room route at the start
    pub floor: u8,
}
impl IndoorJourney {
    pub fn progress(&self, tick: u32) -> f32 {
        // A zero-duration exit is a suspended passage, not an instant
        // crossing. In older saves it may be past due before re-scheduling.
        if matches!(self.phase,2|3) && self.start==self.end {return self.from.clamp(0.0,1.0);}
        let t = (tick.saturating_sub(self.start) as f32 / self.end.saturating_sub(self.start).max(1) as f32).clamp(0.0,1.0);
        self.from + (if self.phase == 1 { 1.0 } else { 0.0 } - self.from) * t
    }
}

/// Small per-resident diary; updated only on decisions/completion, not every tick.
#[derive(Clone, Copy, Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
pub struct Routine {
    pub day: i32,
    pub done: u16,
    pub prepared: bool,
    pub dishes: bool,
    pub washed_at: u32,
    pub bathed_at: u32,
}
impl Default for Routine {
    fn default()->Self {Self{day:-1,done:0,prepared:false,dishes:false,washed_at:0,bathed_at:0}}
}
const AM_WASH:u16=1; const PM_WASH:u16=2; const BATH:u16=4; const CLEAN:u16=8;
const READ:u16=16; const RELAX:u16=32; const LAUNDRY:u16=64; const PLANTS:u16=128; const WALKED:u16=256; const PHONE:u16=512; const OUTING:u16=1024;

/// Transient admission index. Reconstructed from the real residents and their
/// journeys after loading, so no new save fields or hidden populations exist.
#[derive(Default)]
pub(crate) struct Admissions {
    tick: Option<u32>,
    incoming_tick: Option<u32>,
    evacuation_tick: Option<u32>,
    evacuating: BTreeMap<Handle,u32>,
    incoming: BTreeMap<Handle,u32>,
    preparing: BTreeMap<Handle,u32>, // residents with a usable, scheduled descent from a different building
    door_next: BTreeMap<Handle,u32>,
    exit_slots: BTreeMap<Handle,BTreeSet<(u32,Handle)>>,
    nearby: BTreeMap<(usize,i32),Vec<usize>>,
    entry_turns: BTreeMap<Handle,Option<usize>>,
    // Scratch only: these residents already took one safe porch foot step this tick.
    nudged_at: Option<u32>,
    nudged: BTreeSet<Handle>,
}
const ENTRY_GAP:u32=5;
const EXIT_GAP:u32=9;
// An incoming walker needs time to step aside before the outgoing body
// reaches the single shared launch point outside the front door.
const EXIT_APPROACH_GUARD:u32=16;
const DOOR_BODY_GAP:f32=0.53;
const PORTAL_STALL_TICKS:u32=30;
const PORTAL_RECOVERY_STEPS:usize=3;
fn crowd_capacity(b:&Building)->u32 {
    // Conservative usable floor area, not the number of furniture anchors.
    (b.w as u32*b.d as u32*b.floors as u32*16).max(1)
}
struct Look {
    offset: f32,
    speed: f32,
}

fn sign_dir(a: (i32, i32), b: (i32, i32)) -> (f32, f32) {
    ((b.0 - a.0).signum() as f32, (b.1 - a.1).signum() as f32)
}

impl World {
    // ---- lifecycle -----------------------------------------------------------------------

    pub fn spawn(&mut self, city: u16, age: f32, male: bool, family: u32) -> Option<usize> {
        if self.population >= self.cfg.max_people {
            return None;
        }
        let day = self.day();
        let center = self.cities.get(city.checked_sub(1)? as usize).map(|c| (c.cx, c.cz))?;
        let r = &mut self.rng;
        let mut c = Citizen {
            alive: true,
            gen: 1,
            male,
            born: day - (age * self.cfg.year_days as f32) as i32,
            seed: r.next(),
            family,
            x: (center.0 as f32 + 0.5) * CELL,
            z: (center.1 as f32 + 0.5) * CELL,
            heading: 0.0,
            state: State::Moving,
            act: Act::Home,
            place: 0,
            goal: 0,
            wake: 0,
            since: self.tick,
            day,
            home: 0,
            job: 0,
            shift: 8,
            city,
            money: 0.0,
            meals: 4 + r.below(8) as u8,
            hunger: r.range(0.0, 0.4),
            energy: r.range(0.6, 1.0),
            joy: r.range(0.5, 0.9),
            health: 1.0,
            skill: r.range(0.7, 1.3),
            charisma: r.f(),
            spouse: 0,
            mother: 0,
            father: 0,
            children: 0,
            path: vec![],
            leg: 0,
            ride: Ride::Foot,
            has_car: age >= 18.0 && r.chance(0.35) && !self.frontier && self.tick == START_TICK,
            lane: 0,
            waited: 0,
            cooldown: 0,
            front: 0,
            firing: false,
            rank: Rank::None,
            shown: (0.0, 0.0, 0),
        };
        self.population += 1;
        let i = match self.free_people.pop() {
            Some(i) => {
                let i = i as usize;
                c.gen = self.people[i].gen % 4000 + 1;
                self.people[i] = c;
                i
            }
            None => {
                self.people.push(c);
                self.people.len() - 1
            }
        };
        self.routines.resize(self.people.len(),Routine::default());
        self.routines[i]=Routine::default();
        self.movers.push(i as u32);
        Some(i)
    }

    /// Settles somebody straight into a building (used when a city is founded and for newborns).
    pub fn put_inside(&mut self, i: usize, b: Handle, act: Act, ticks: u32) {
        let Some(door) = self.b(b).map(|b| b.door) else { return };
        if !self.cancel_drive(i) { return; }
        self.leave(i);
        self.movers.retain(|&m| m != i as u32);
        self.enter(i, b, door, act, ticks);
    }

    fn forget_journey(&mut self,i:usize){
        let old=self.indoor_journeys.remove(&self.ph(i));
        if old.is_some_and(|j|j.phase==2&&j.start!=j.end){self.change_preparation(self.people[i].goal,0);}
        if old.is_some_and(|j|j.phase==3){
            let place=self.people[i].place;
            if let Some(n)=self.admissions.evacuating.get_mut(&place){
                *n=n.saturating_sub(1);
                if *n==0{self.admissions.evacuating.remove(&place);}
            }
        }
    }
    fn enter(&mut self, i: usize, b: Handle, door: (f32, f32), act: Act, ticks: u32) {
        self.forget_journey(i);
        self.part(i);
        if !self.cancel_drive(i) { return; }
        self.release_lane(i);
        if let Some(b) = self.b_mut(b) {
            b.occupants += 1;
            if act == Act::Work {
                b.on_duty += 1;
            }
        }
        let wake = self.tick + ticks.max(1);
        let step = self.b(b).map_or(door, |b| self.door_approach(b));
        let c = &mut self.people[i];
        (c.x, c.z) = step;
        c.goal = 0;
        c.leg = 0;
        c.state = State::Inside;
        c.place = b;
        c.act = act;
        c.ride = Ride::Foot;
        c.path = vec![];
        c.since = self.tick;
        self.schedule(i, wake);
    }

    pub fn schedule(&mut self, i: usize, wake: u32) {
        self.people[i].wake = wake;
        self.wheel[wake as usize % WHEEL].push(i as u32);
    }

    /// Takes a person out of the building they are in; does nothing outdoors.
    pub fn leave(&mut self, i: usize) {
        self.release_exit_slot(i);
        self.forget_journey(i);
        let (place, act, inside) = {
            let c = &self.people[i];
            (c.place, c.act, c.state == State::Inside)
        };
        if !inside {
            return;
        }
        if let Some(b) = self.b_mut(place) {
            b.occupants = b.occupants.saturating_sub(1);
            if act == Act::Work {
                b.on_duty = b.on_duty.saturating_sub(1);
            }
        }
        self.people[i].place = 0;
        self.people[i].wake = 0;
    }

    pub fn quit_job(&mut self, i: usize) {
        let job = std::mem::take(&mut self.people[i].job);
        if let Some(b) = self.b_mut(job) {
            b.workers = b.workers.saturating_sub(1);
        }
    }
    pub fn leave_home(&mut self, i: usize) {
        let home = std::mem::take(&mut self.people[i].home);
        if let Some(b) = self.b_mut(home) {
            b.residents = b.residents.saturating_sub(1);
        }
    }

    pub fn kill(&mut self, i: usize) {
        if !self.people[i].alive || self.people[i].state == State::Corpse {
            return;
        }
        self.part(i);
        let (x, z, me) = (self.people[i].x, self.people[i].z, self.ph(i));
        let outdoors = self.people[i].state != State::Inside;
        self.inherit_car(i);
        self.report_death(i);
        self.hosts.remove(&me);
        self.hosts.retain(|_, host| *host != me);
        if let Some(flat) = self.flats.remove(&me) {
            // The family stays where it lives.
            let c = &self.people[i];
            if self.p(c.spouse).is_some_and(|p| p.home == c.home) {
                let heir = self.people[i].spouse;
                self.flats.insert(heir, flat);
            }
        }
        self.leave(i);
        self.quit_job(i);
        self.leave_home(i);
        self.release_lane(i);
        self.deaths += 1;
        self.population -= 1;
        let (spouse, city, money) = {
            let c = &mut self.people[i];
            (c.spouse, c.city, std::mem::take(&mut c.money))
        };
        // Inheritance: spouse, otherwise the city.
        if let Some(s) = self.p_mut(spouse).filter(|s| s.state != State::Corpse) {
            s.money += money;
            s.spouse = 0;
            s.joy = (s.joy - 0.4).max(0.0);
        } else if let Some(c) = self.cities.get_mut(city.wrapping_sub(1) as usize) {
            c.cash += money;
        } else {
            self.minted -= money;
        }
        let rank = self.people[i].rank;
        self.emit(Event::Death, x, self.map.ground(x, z), z, me as f32, rank as u8 as f32, 0.0);
        self.on_leader_lost(me, rank);
        let c = &mut self.people[i];
        c.health = 0.0; c.goal = 0; c.path.clear(); c.leg = 0; c.place = 0;
        if outdoors {
            c.state = State::Corpse;
            c.ride = Ride::Foot;
            c.wake = self.tick + 6000;
            self.settle_prone_person(i);
        } else {
            self.bury(i);
        }
    }

    fn bury(&mut self, i: usize) {
        self.people[i].alive = false;
        self.people[i].path = vec![];
        self.free_people.push(i as u32);
    }

    /// The real body disappears only when that exact handle is collected.
    /// The dispatch record remains until the transport reaches its destination.
    pub(crate) fn collected_body(&mut self,h:Handle) {
        if self.p(h).is_some_and(|c|c.state==State::Corpse) {
            self.bury(slot(h));
            // Collection runs after the mover update; remove the old slot
            // before another resident can reuse it.
            self.movers.retain(|&i|i as usize!=slot(h));
        }
    }

    /// The flat index and building size determine a stable destination floor; the web plan resolves the exact room.
    pub(crate) fn indoor_floor(&mut self, i: usize, h: Handle) -> u8 {
        let Some(b)=self.b(h) else {return 0};
        let (floors,per)=(b.floors.max(1), b.w as u16*b.d as u16);
        let c=&self.people[i];
        let own=if c.home==h {Some(i)} else {self.hosts.get(&self.ph(i)).filter(|_|c.act==Act::Visit).map(|&h|slot(h))};
        let seed=c.seed;
        let flat=own.map(|owner|self.flat(owner));
        Self::floor_from_room(floors,per,flat,seed,h)
    }
    /// Full flat index, not the packed 12-bit display token.
    pub(crate) fn floor_from_room(floors:u8,per:u16,flat:Option<u16>,seed:u32,h:Handle)->u8 {
        flat.map_or_else(||(hash(seed ^ h) % floors.max(1) as u32) as u8,
            |k|(k/per.max(1)).min(floors.max(1) as u16-1) as u8)
    }
    /// Read the saved room assignment without allocating new households in
    /// a route or service query. Entry/exit journeys already carry the floor.
    pub(crate) fn assigned_indoor_floor(&self,i:usize,h:Handle)->u8 {
        let Some(b)=self.b(h)else{return 0;};
        let p=&self.people[i];let floors=b.floors.max(1);let per=(b.w as u16*b.d as u16).max(1);
        if p.state==State::Inside&&p.place==h {
            if let Some(j)=self.indoor_journeys.get(&self.ph(i)){return j.floor.min(floors-1);}
        }
        let owner=if p.home==h {Some(i)} else {self.hosts.get(&self.ph(i)).filter(|&&host|self.p(host).is_some_and(|q|q.home==h)).map(|&host|slot(host))};
        if let Some(owner)=owner {
            let head=self.head(owner);let c=&self.people[owner];
            let saved=[head,self.ph(owner),c.spouse,c.mother,c.father].into_iter().find_map(|key|self.flats.get(&key).filter(|f|f.0==h).map(|f|f.1));
            if let Some(flat)=saved{return (flat/per).min(floors as u16-1)as u8;}
            // Single-house layouts always use their sole flat.
            if self.def(b).style==0{return 0;}
            let n=floors as u16*per;
            let first=(hash(head)%n.max(1)as u32)as u16;
            let taken:BTreeSet<_>=self.flats.iter().filter_map(|(&who,&(place,flat))|
                (place==h&&self.p(who).is_some_and(|p|p.home==h)).then_some(flat)).collect();
            let flat=(0..n).map(|k|(first+k)%n).find(|k|!taken.contains(k)).unwrap_or(first);
            return (flat/per).min(floors as u16-1)as u8;
        }
        (hash(p.seed^h)%floors as u32)as u8
    }
    /// Source-independent room metadata is enough to reject a missing
    /// doorway or staircase bay. Do not invent a shortcut through an
    /// absent module; the client supplies detailed local paths.
    pub(crate) fn indoor_exit_open(&self,b:&Building,floor:u8)->bool {
        if b.damage.is_none(){return true;}
        let Some(d)=b.damage.as_ref()else{return true;};
        let g=b.grid();let layer=g.nx*g.nz;
        if layer==0||d.hp.len()!=layer*g.floors{return false;}
        let Some((entry,line,along,from,to))=self.planned_entry_layout(b)else{return false;};
        let present=|cell:usize,y:usize|d.hp.get(y*layer+cell).is_some_and(|&hp|hp>0);
        if !present(entry,0){return false;}
        if floor as usize>=g.floors{return false;}
        let style=self.def(b).style;
        let planned=|c:usize,y:usize|y<g.floors&&crate::destruction::shape(style,b.seed,g.nx,g.nz,g.floors,c%g.nx,y,c/g.nx);
        let next=|c:usize,s:usize|{let (dx,dz)=DIRS[s];let x=c as i32%g.nx as i32+dx;let z=c as i32/g.nx as i32+dz;
            (x>=0&&z>=0&&x<g.nx as i32&&z<g.nz as i32).then(||z as usize*g.nx+x as usize)};
        let corridor=|c:usize|line.is_some_and(|l|if along {c/g.nx==l&&(from..=to).contains(&(c%g.nx))}else{c%g.nx==l&&(from..=to).contains(&(c/g.nx))});
        let mut lobby=BTreeSet::new();
        if line.is_some(){let mut c=Some(entry);while let Some(k)=c {if corridor(k)||!planned(k,0){break;}lobby.insert(k);c=next(k,(b.side as usize+2)%4);}}
        // Use the original public hall/lobby rather than a shortest path
        // through the neighbours' closed rooms. Lost corridor bays are not
        // automatically unlocked walls. Small plans have the entrance itself
        // as their ground landing.
        let hall=|c:usize|c==entry||corridor(c)||lobby.contains(&c);
        let mut reached=vec![false;layer];let mut queue=vec![entry];reached[entry]=true;
        while let Some(c)=queue.pop() {for side in 0..4 {if let Some(n)=next(c,side) {
            if !reached[n]&&hall(n)&&planned(n,0)&&present(n,0){reached[n]=true;queue.push(n);}
        }}}
        // The backend saves a resident's floor but not their current room
        // coordinates (the client resolves them). Treat an isolated part of
        // that floor's declared public hallway conservatively; it is not
        // proof of a usable exit just because one end of the hall is intact.
        // Missing original hallway cells next to surviving rooms are also
        // relevant: an isolated doorway cannot be replaced by an arbitrary
        // walk through private partitions.
        let public_reachable=|seen:&[bool],y:usize| (0..layer).all(|c| {
            if !corridor(c)||!planned(c,y)||seen[c]{return true;}
            !present(c,y) && !(0..4).filter_map(|side|next(c,side)).any(|n|!corridor(n)&&planned(n,y)&&present(n,y))
        });
        if floor==0 {return line.is_none() || (0..layer).any(|c|corridor(c)&&reached[c]) && public_reachable(&reached,0);}
        // Same original planned-layout choice as Interior.placeStairs in
        // the browser; current unavailable modules cannot move the stair.
        let mut best:Option<(f64,usize,usize,usize)>=None;
        for c in 0..layer {
            if c==entry||corridor(c)||lobby.contains(&c){continue;}
            for side in 0..4 {
                let Some(n)=next(c,side)else{continue;};
                if if line.is_some(){!corridor(n)}else{n!=entry}{continue;}
                let top=(0..g.floors).take_while(|&y|planned(c,y)&&planned(n,y)).count();
                if top<=1{continue;}
                let dx=((c%g.nx)as f64-(entry%g.nx)as f64)*g.sx as f64;
                let dz=((c/g.nx)as f64-(entry/g.nx)as f64)*g.sz as f64;
                let score=(top-1)as f64*1000.0+dx.hypot(dz);
                if best.is_none_or(|b|score>b.0){best=Some((score,c,n,top-1));}
            }
        }
        let Some((_,stairs,landing,top))=best else{return false;};
        if floor as usize>top||(0..=floor as usize).any(|y|!present(stairs,y)||!present(landing,y)){return false;}
        // No imaginary route through private partitions below the landing.
        if !reached[landing]{return false;}
        if line.is_none(){return true;}
        // The target floor, not every intervening hallway, must be reachable
        // from the fixed original stair landing. A closed corridor upstairs
        // must suspend the actual resident instead of completing a descent
        // through a missing bay. Adjacent non-public rooms are not corridors.
        let y=floor as usize;
        let mut upper=vec![false;layer];let mut queue=vec![landing];upper[landing]=true;
        while let Some(c)=queue.pop(){for side in 0..4{if let Some(n)=next(c,side){
            if !upper[n]&&corridor(n)&&planned(n,y)&&present(n,y){upper[n]=true;queue.push(n);}
        }}}
        public_reachable(&upper,y)
    }
    /// A healthy resident may need assistance just as much as a sick one
    /// when the declared ordinary indoor route is no longer available.
    pub(crate) fn indoor_rescue_candidate(&self,i:usize,p:&Citizen)->bool {
        p.alive&&p.state==State::Inside&&p.health>0.0&&(!matches!(p.act,Act::Repair|Act::Build)
            || self.indoor_journeys.get(&self.ph(i)).is_some_and(|j|j.phase==3))
    }
    pub(crate) fn needs_indoor_rescue(&self,i:usize)->bool {
        let Some(p)=self.people.get(i).filter(|p|self.indoor_rescue_candidate(i,p))else{return false;};
        self.b(p.place).is_some_and(|b|b.damage.is_some()&&!self.indoor_exit_open(b,self.assigned_indoor_floor(i,p.place)))
    }
    /// A home floor with no usable declared module cannot support ordinary
    /// domestic activity. A local defect does not close every other floor.
    fn home_floor_available(&self,i:usize,h:Handle)->bool {
        let Some(b)=self.b(h)else{return false;};
        if b.fire>0.0{return false;}
        if b.damage.is_none()&&!self.scars.contains_key(&(slot(h)as u32)){return true;}
        let floor=self.assigned_indoor_floor(i,h);
        if !self.indoor_exit_open(b,floor){return false;}
        let g=b.grid();let layer=g.nx*g.nz;let start=floor as usize*layer;
        let style=self.def(b).style;let scars=self.scars.get(&(slot(h)as u32));
        (0..layer).any(|c| {
            let k=start+c;
            if !crate::destruction::shape(style,b.seed,g.nx,g.nz,g.floors,c%g.nx,floor as usize,c/g.nx){return false;}
            let hp=b.damage.as_ref().map_or(255,|d|d.hp.get(k).copied().unwrap_or(0));
            let glass=b.damage.as_ref().and_then(|d|d.glass.get(k)).copied().unwrap_or(0);
            let scar=scars.and_then(|s|s.get(k)).copied().unwrap_or(0);
            hp>=128&&scar&3<2&&scar&252==0&&!(0..4).any(|s|glass>>(s*2)&3==2)
        })
    }
    fn indoor_time(&self, h: Handle, floor: u8) -> u32 {
        self.b(h).map_or(30, |b| 22 + (b.w as u32+b.d as u32)*8 + floor as u32*48)
    }
    /// A building with real ordered evacuees is not a destination, even if
    /// the flames are already out. Rebuild on load, then only while there
    /// are active evacuations. No full-population scan per route/footstep.
    pub(crate) fn refresh_evacuation_index(&mut self) {
        if self.admissions.evacuation_tick==Some(self.tick){return;}
        if self.admissions.evacuation_tick.is_none() || !self.admissions.evacuating.is_empty() {
            let mut counts=BTreeMap::new();
            for (&id,j) in &self.indoor_journeys {
                if j.phase!=3{continue;}
                if let Some(p)=self.p(id).filter(|p|p.alive&&p.state==State::Inside&&p.place!=0){
                    *counts.entry(p.place).or_default()+=1;
                }
            }
            self.admissions.evacuating=counts;
        }
        self.admissions.evacuation_tick=Some(self.tick);
    }
    fn unsafe_destination(&self,h:Handle,b:&Building,act:Act)->bool{
        b.fire>0.0 || (!matches!(act,Act::Build|Act::Repair) && self.admissions.evacuating.contains_key(&h))
    }
    fn prepare_admissions(&mut self) {
        if self.admissions.tick==Some(self.tick) {return;}
        self.admissions.tick=Some(self.tick);
        // This cache is reconstructed every tick. Exit reservations and real
        // bodies are authoritative; a stale, unsaved cooldown cannot change
        // the result after loading a game between two crossings.
        self.admissions.door_next.clear();
        self.admissions.exit_slots.clear();
        self.admissions.entry_turns.clear();
        // Door scheduling is derived from the saved journeys and recent
        // crossings. Reversing a journey upstairs is not a new entrance.
        for (&id,j) in &self.indoor_journeys {
            if let Some(p)=self.p(id) {
                let place=p.place;
                if j.phase==1 && j.from==0.0 && j.start<=self.tick && j.start.saturating_add(ENTRY_GAP)>self.tick {
                    let door=self.admissions.door_next.entry(place).or_default();
                    *door=(*door).max(j.start.saturating_add(ENTRY_GAP));
                } else if matches!(j.phase,2|3) && j.start!=j.end {
                    self.admissions.exit_slots.entry(place).or_default().insert((j.end,id));
                }
            }
        }
    }
    fn release_exit_slot(&mut self,i:usize){
        if self.admissions.tick!=Some(self.tick){return;}
        let id=self.ph(i);
        let h=self.people[i].place;
        if let Some(j)=self.indoor_journeys.get(&id).filter(|j|matches!(j.phase,2|3)){
            if let Some(slots)=self.admissions.exit_slots.get_mut(&h){slots.remove(&(j.end,id));}
        }
    }
    /// Reserve the first available door crossing at or after arrival at
    /// the ground floor. Fill gaps rather than putting everyone behind a
    /// distant upper-floor resident; simultaneous decisions are stable in ID order.
    fn reserve_exit(&mut self,i:usize,earliest:u32)->u32 {
        self.prepare_admissions();
        self.release_exit_slot(i);
        let h=self.people[i].place;
        let me=self.ph(i);
        let mut end=earliest.max(self.admissions.door_next.get(&h).copied().unwrap_or(0));
        let slots=self.admissions.exit_slots.entry(h).or_default();
        for &(other,_) in slots.range((end.saturating_sub(EXIT_GAP-1),0)..){
            if other>=end.saturating_add(EXIT_GAP){break;}
            end=end.max(other.saturating_add(EXIT_GAP));
        }
        slots.insert((end,me));
        end
    }
    /// Freeze a route exactly at the last reachable position. The saved
    /// zero-length journey retains both the occupant and pending destination,
    /// but is a recheck timer, NOT a reserved exterior doorway crossing.
    fn suspend_exit_route(&mut self,i:usize,mut j:IndoorJourney,from:f32,earliest:u32) {
        self.release_exit_slot(i);
        if self.indoor_journeys.get(&self.ph(i)).is_some_and(|old|old.phase==2&&old.start!=old.end) {
            self.change_preparation(self.people[i].goal,0);
        }
        let end=earliest.max(self.tick.saturating_add(1));
        j.from=from.clamp(0.0,1.0);j.start=end;j.end=end;
        self.indoor_journeys.insert(self.ph(i),j);
        self.schedule(i,end);
    }
    fn resume_exit_route(&mut self,i:usize,mut j:IndoorJourney) {
        let h=self.people[i].place;
        if j.phase==2&&j.start==j.end{self.change_preparation(0,self.people[i].goal);}
        let duration=((self.indoor_time(h,j.floor)as f32*j.from/if j.phase==3{1.5}else{1.0}).ceil()as u32).max(4);
        let end=self.reserve_exit(i,self.tick.saturating_add(duration));
        j.start=self.tick.max(end.saturating_sub(duration));j.end=end;
        self.indoor_journeys.insert(self.ph(i),j);
        self.schedule(i,end);
    }
    /// Observe changes while an actual resident is already travelling, not
    /// only when the final timer fires. Group the expensive layout check per
    /// damaged building/floor and skip intact buildings altogether.
    pub(crate) fn refresh_indoor_routes(&mut self) {
        let mut known=BTreeMap::<(Handle,u8),bool>::new();
        let mut changes=Vec::new();
        for (&id,&j) in &self.indoor_journeys {
            let Some(p)=self.p(id).filter(|p|p.alive&&p.state==State::Inside&&p.place!=0)else{continue;};
            let Some(b)=self.b(p.place)else{continue;};
            let suspended=matches!(j.phase,2|3)&&j.start==j.end;
            let urgent=b.fire>0.0&&j.phase!=3;
            if b.damage.is_none()&&!suspended&&!urgent{continue;}
            // Suspended requests are retried on their own saved clocks, not
            // continuously per frame in an unavailable tower. A restored
            // intact building can resume immediately.
            if suspended&&b.damage.is_some()&&j.end>self.tick&&!urgent{continue;}
            let blocked=*known.entry((p.place,j.floor)).or_insert_with(||!self.indoor_exit_open(b,j.floor));
            if urgent || blocked&&!suspended || !blocked&&suspended {
                changes.push((id,j,blocked,b.fire>0.0));
            }
        }
        for (id,j,blocked,burning) in changes {
            let i=slot(id);
            if !blocked {
                if burning&&j.phase!=3{self.start_exit(i,0,Act::Shelter,true,0);}
                else{self.resume_exit_route(i,j);}
                continue;
            }
            // Structure availability was observed on this tick; do not
            // advance even one more step through its newly unavailable bay.
            let from=j.progress(self.tick.saturating_sub(1));
            if j.phase==1||burning&&j.phase==2 {
                self.start_exit(i,0,if burning{Act::Shelter}else{Act::Home},burning,0);
                if let Some(now)=self.indoor_journeys.get(&id).copied() {
                    self.suspend_exit_route(i,now,from,self.tick.saturating_add(30));
                }
            } else {
                self.suspend_exit_route(i,j,from,self.tick.saturating_add(30));
            }
        }
    }
    /// Older saves may contain two exit journeys ending at the same tick.
    /// Finish the first crossing and requeue the rest without altering roster.
    fn finish_exit_slot(&mut self,i:usize)->bool {
        self.prepare_admissions();
        let h=self.people[i].place;
        let id=self.ph(i);
        if let Some(j)=self.indoor_journeys.get(&id).copied() {
            if self.needs_indoor_rescue(i) {
                // Keep the ordinary journey pending at its original route
                // fraction. A missing declared passage cannot be replaced
                // by a timer-based crossing at the front door.
                let from=j.progress(self.tick.saturating_sub(1));
                self.suspend_exit_route(i,j,from,self.tick.saturating_add(30));
                return false;
            }
            if j.start==j.end {
                // The declared passage is available again: give the actual
                // remaining route its usual duration before door admission.
                self.resume_exit_route(i,j);
                return false;
            }
        }
        let until=self.admissions.door_next.get(&h).copied().unwrap_or(0);
        if until>self.tick{
            let id=self.ph(i);
            let Some(mut j)=self.indoor_journeys.get(&id).copied()else{return true;};
            let from=j.progress(self.tick);
            let end=self.reserve_exit(i,until);
            if j.from!=0.0||j.start==j.end {j.start=self.tick;}
            j.end=end;j.from=from;
            self.indoor_journeys.insert(id,j);
            self.schedule(i,end);
            return false;
        }
        // Time reservations alone are insufficient: a pedestrian stopped
        // right outside the door must never be replaced by the departing
        // resident. A parked/servicing vehicle can obstruct it as well.
        if let Some(b)=self.b(h) {
            let point=self.door_approach(b);
            let blocked=self.door_body_blocked(i,point,false)||!self.pedestrian_clear(point,point);
            if blocked{
                let id=self.ph(i);
                let Some(mut j)=self.indoor_journeys.get(&id).copied()else{return true;};
                // Keep this resident at the head of the queue, rather than
                // pushing them to the end of a long list on every conflict.
                // Later due exits are still checked against the same door.
                self.release_exit_slot(i);
                let end=self.tick.saturating_add(3);
                self.admissions.exit_slots.entry(h).or_default().insert((end,id));
                // A retry at the actual threshold stays at progress zero.
                // Preserve the first moment it was blocked, instead of
                // restarting its stall clock each time the door retries.
                // No schema change: zero-duration journeys are still the
                // distinct marker for a physically unavailable floor.
                if j.from!=0.0||j.start==j.end {j.start=self.tick;}
                j.from=0.0;j.end=end;
                self.indoor_journeys.insert(id,j);
                self.schedule(i,end);
                return false;
            }
        }
        self.admissions.door_next.insert(h,self.tick.saturating_add(EXIT_GAP));
        true
    }
    /// A persistently blocked ground-floor portal may be waiting on a
    /// through walker that ordinary goal-specific avoidance overlooks.
    /// Recover only when a real exit has reached the threshold, and only
    /// move actual mobile bodies with the shared swept porch foot step.
    pub(crate) fn watchdog_portals(&mut self) {
        if self.admissions.nudged_at==Some(self.tick){return;}
        self.admissions.nudged_at=Some(self.tick);
        self.admissions.nudged.clear();
        let mut gates=BTreeMap::new();
        for (&id,j) in &self.indoor_journeys {
            if !matches!(j.phase,2|3)||j.from!=0.0||j.start>=j.end
                ||self.tick.saturating_sub(j.start)<PORTAL_STALL_TICKS
                ||j.end>self.tick.saturating_add(3){continue;}
            let Some(p)=self.p(id).filter(|p|p.state==State::Inside&&p.place!=0)else{continue;};
            // Spread simultaneous recoveries across cities; nearby doorway
            // traffic shares the exact same admission and collision grid.
            if (self.tick.wrapping_add(p.place))%3!=0{continue;}
            gates.entry(p.place).or_insert(slot(id));
        }
        for (h,inside) in gates {
            let Some(b)=self.b(h).filter(|b|b.floors>0)else{continue;};
            let point=self.door_approach(b);
            let (nx,nz)=DIRS[b.side as usize];
            let n=(nx as f32,nz as f32);
            if !self.door_body_blocked(inside,point,false)||self.door_body_blocked(inside,point,true)
                ||!self.pedestrian_clear(point,point){continue;}
            let Some(cell)=self.map.at(point.0,point.1)else{continue;};
            let (cx,cz)=self.map.xz(cell);
            let mut line=Vec::new();
            for dz in -1..=1{for dx in -1..=1{
                let Some(k)=self.map.idx(cx+dx,cz+dz)else{continue;};
                for &j in self.pedestrian_cells.get(&k).into_iter().flatten() {
                    let i=j as usize;let p=&self.people[i];
                    if !p.alive||p.state!=State::Moving||p.ride!=Ride::Foot{continue;}
                    let off=(p.x-point.0,p.z-point.1);
                    let depth=off.0*n.0+off.1*n.1;
                    let lateral=off.0*n.1-off.1*n.0;
                    if !(-0.40..=2.6).contains(&depth)||lateral.abs()>0.95{continue;}
                    let who=self.ph(i);
                    if self.admissions.nudged.contains(&who)||self.boarding_vehicle(who)
                        ||self.talks.contains_key(&who)||self.pedestrian_roadway((p.x,p.z)){continue;}
                    line.push((depth,i));
                }
            }}
            // Try the actual blocking body first. Only if packed tightly
            // behind a second walker do we open room farther out in line.
            line.sort_unstable_by(|&(da,a),&(db,b)|da.total_cmp(&db).then(a.cmp(&b)));
            line.dedup_by_key(|p|p.1);
            if !line.iter().any(|&(_,i)|{
                let p=&self.people[i];(p.x-point.0).hypot(p.z-point.1)<DOOR_BODY_GAP
            }){continue;}
            let mut steps=0;
            for (_,i) in line {
                if !self.door_body_blocked(inside,point,false){break;}
                let who=self.ph(i);
                let p=&self.people[i];let from=(p.x,p.z);
                let speed=self.look(i).speed;
                let Some(q)=self.porch_clearance_step(i,point,n,speed,true)else{continue;};
                if [0.25,0.5,0.75].into_iter().any(|f|{
                    let at=(from.0+(q.0-from.0)*f,from.1+(q.1-from.1)*f);
                    self.pedestrian_roadway(at)||!self.pedestrian_surface(i,at,false)
                }){continue;}
                let p=&mut self.people[i];p.x=q.0;p.z=q.1;p.heading=(q.0-from.0).atan2(q.1-from.1);
                if let Some(old)=self.map.at(from.0,from.1).filter(|&old|self.map.at(q.0,q.1)!=Some(old)){
                    self.pedestrian_cells.cell_mut(old).retain(|&id|id!=i as u32);
                }
                self.register_foot_exit(i);
                self.admissions.nudged.insert(who);
                steps+=1;
                if steps>=PORTAL_RECOVERY_STEPS{break;}
            }
        }
    }
    pub(crate) fn watchdog_portal_moved(&self,i:usize)->bool {
        self.admissions.nudged_at==Some(self.tick)&&self.admissions.nudged.contains(&self.ph(i))
    }
    fn door_body_blocked(&self,i:usize,point:(f32,f32),stationary_only:bool)->bool {
        let Some(cell)=self.map.at(point.0,point.1)else{return true;};
        let (cx,cz)=self.map.xz(cell);
        // The pedestrian spatial index is prepared before due departures
        // and receives each newly departed walker immediately.
        for dz in -1..=1 { for dx in -1..=1 {
            let Some(k)=self.map.idx(cx+dx,cz+dz)else{continue;};
            if self.pedestrian_cells.get(&k).is_some_and(|people|people.iter().any(|&j|{
                let p=&self.people[j as usize];
                j as usize!=i && p.alive && p.ride==Ride::Foot
                    && (!stationary_only || p.state!=State::Moving)
                    && matches!(p.state,State::Moving|State::Possessed|State::Duty|State::Hurt|State::Corpse)
                    && (p.x-point.0).hypot(p.z-point.1)<DOOR_BODY_GAP
            })){return true;}
        }}
        false
    }
    fn index_departure(&mut self,i:usize){
        let c=&self.people[i];
        if c.alive&&c.ride==Ride::Foot&&matches!(c.state,State::Moving|State::Possessed|State::Duty|State::Hurt|State::Corpse){
            // A resident can become unable to walk as they leave. Their
            // position is still occupied, including for later same-tick exits.
            self.register_foot_exit(i);
        }
    }
    fn prepare_crowd(&mut self) {
        if self.admissions.incoming_tick==Some(self.tick) {return;}
        self.admissions.incoming_tick=Some(self.tick);
        self.admissions.incoming.clear();self.admissions.nearby.clear();
        self.admissions.preparing.clear();
        for (&h,j) in &self.indoor_journeys {
            if j.phase==2&&j.start!=j.end {
                if let Some(p)=self.p(h).filter(|p|p.state==State::Inside && p.goal!=0 && p.goal!=p.place){
                    let to=p.goal;
                    *self.admissions.preparing.entry(to).or_default()+=1;
                }
            }
        }
        for &id in &self.movers {
            let p=&self.people[id as usize];
            if p.alive&&matches!(p.state,State::Moving|State::Transit)&&p.goal!=0&&p.goal!=p.place{
                *self.admissions.incoming.entry(p.goal).or_default()+=1;
            }
        }
    }
    /// Maintain the cached inbound count when a route is accepted, canceled or
    /// reaches a door. The index is rebuilt from actual people on each new tick.
    fn change_admission(&mut self,old:Handle,new:Handle){
        if old==new||self.admissions.incoming_tick!=Some(self.tick){return;}
        if old!=0 {if let Some(n)=self.admissions.incoming.get_mut(&old){*n=n.saturating_sub(1);}}
        if new!=0 {*self.admissions.incoming.entry(new).or_default()+=1;}
    }
    /// Keep outstanding usable trips in the count even before their actual
    /// door crossing. A suspended route reserves no capacity. The cache is
    /// derived from the same journeys after a reload.
    fn change_preparation(&mut self,old:Handle,new:Handle){
        if old==new||self.admissions.incoming_tick!=Some(self.tick){return;}
        if old!=0 {if let Some(n)=self.admissions.preparing.get_mut(&old){*n=n.saturating_sub(1);}}
        if new!=0 {*self.admissions.preparing.entry(new).or_default()+=1;}
    }
    fn inbound_goal(&self,i:usize)->Handle{
        let p=&self.people[i];
        if p.alive&&matches!(p.state,State::Moving|State::Transit)&&p.goal!=p.place{p.goal}else{0}
    }
    fn clear_destination(&mut self,i:usize){
        let old=self.inbound_goal(i);
        if self.people[i].state==State::Inside&&self.indoor_journeys.get(&self.ph(i)).is_some_and(|j|j.phase==2&&j.start!=j.end){
            self.change_preparation(self.people[i].goal,0);
        }
        let p=&mut self.people[i];p.goal=0;p.path.clear();p.leg=0;
        self.change_admission(old,0);
    }
    /// A visit is an invitation from a real resident who is still inside.
    fn resident_invitation(&self,i:usize,to:Handle)->bool{
        self.hosts.get(&self.ph(i)).and_then(|&h|self.p(h)).is_some_and(|p|
            p.state==State::Inside&&p.place==to&&p.home==to)
    }
    fn valid_visit(&self,i:usize,to:Handle)->bool{
        self.resident_invitation(i,to)&&self.hosts.get(&self.ph(i)).and_then(|&h|self.p(h)).is_some_and(|p|p.act!=Act::Sleep)
    }
    fn private_residence(&self,b:&Building)->bool{
        let d=self.def(b);d.housing>0||d.role==Role::Home
    }
    /// Community destinations are the few venues which normally admit the
    /// public. Public ownership alone does not make a restricted workplace
    /// available to visitors, and a closed business stays closed.
    fn community_access(&self,b:&Building)->bool{
        !self.private_residence(b)&&b.floors>0&&
            matches!(self.def(b).role,Role::CityHall|Role::School|Role::Shop|Role::Meal)&&
            self.def(b).style!=crate::traffic::DEALER&&self.open_now(b)
    }
    /// Civilian venues temporarily suspend ordinary activities when a room is
    /// structurally unsafe or unfurnished. The simulation stores bays rather
    /// than the web's detailed room plan, so closure is conservative: a badly
    /// damaged bay closes an ordinary workplace until repairs are complete.
    /// A lost window is not the same as a cracked pane. Planned voids, minor
    /// scuffs and ordinary dirt do not close the venue.
    pub(crate) fn civilian_venue_closed(&self,h:Handle, b:&Building)->bool {
        let def=self.def(b);
        if !matches!(def.role,Role::Shop|Role::Meal|Role::School|Role::CityHall|Role::Government|Role::Producer)
            || b.kind==kind::ARMS_FACTORY || b.kind==kind::BUILDERS {return false;}
        if b.progress<1.0 || b.fire>0.0 {return true;}
        if self.scars.get(&(slot(h) as u32)).is_some_and(|s|s.iter().any(|&v| v&3>=2 || v&252!=0)) {return true;}
        let Some(d)=&b.damage else{return false;};
        if d.glass.iter().any(|&v|(0..4).any(|side|v>>(side*2)&3==2)){return true;}
        let g=b.grid();
        d.hp.iter().enumerate().any(|(k,&hp)|hp<128&&crate::destruction::shape(
            def.style,b.seed,g.nx,g.nz,g.floors,k%g.nx,k/(g.nx*g.nz),k/g.nx%g.nz))
    }
    fn ordinary_activity(act:Act)->bool {
        matches!(act,Act::Work|Act::Study|Act::Shop|Act::Eat|Act::Leisure)
    }
    fn activity_closed(&self,h:Handle,act:Act)->bool {
        Self::ordinary_activity(act)&&self.b(h).is_some_and(|b| self.civilian_venue_closed(h,b))
    }
    /// Do not wait until the end of a multi-hour shift to leave a damaged
    /// workplace. Reuse the normal physical exit, preserving occupants until
    /// they cross the door and retaining jobs for when the venue reopens.
    fn leave_closed_venues(&mut self) {
        let mut burning=BTreeSet::new();
        let mut homes=BTreeSet::new();
        let mut closed=BTreeSet::new();
        let mut damaged=BTreeSet::new();
        for(i,b)in self.buildings.iter().enumerate(){
            if !b.alive||b.occupants==0||b.damage.is_none()&&b.fire<=0.0&&!self.scars.contains_key(&(i as u32)){continue;}
            let h=self.bh(i);
            if b.floors>0&&b.damage.is_some(){damaged.insert(h);}
            if b.fire>0.0&&b.floors>0{burning.insert(h);}
            else if self.private_residence(b){homes.insert(h);}
            else if self.civilian_venue_closed(h,b){closed.insert(h);}
        }
        if homes.is_empty()&&closed.is_empty()&&burning.is_empty()&&damaged.is_empty(){return;}
        let mut inaccessible=BTreeMap::<(Handle,u8),bool>::new();
        for i in 0..self.people.len() {
            let p=&self.people[i];
            if !p.alive||p.state!=State::Inside{continue;}
            if burning.contains(&p.place) {
                if !self.indoor_journeys.get(&self.ph(i)).is_some_and(|j|j.phase==3) {
                    self.start_exit(i,0,Act::Shelter,true,0);
                }
                continue;
            }
            if matches!(p.act,Act::Repair|Act::Build){continue;}
            let broken=if damaged.contains(&p.place) {
                let floor=self.assigned_indoor_floor(i,p.place);
                *inaccessible.entry((p.place,floor)).or_insert_with(||self.b(p.place).is_some_and(|b|!self.indoor_exit_open(b,floor)))
            }else{false};
            let unavailable=homes.contains(&p.place)&&!self.home_floor_available(i,p.place);
            if !broken&&!unavailable&&!(Self::ordinary_activity(p.act)&&closed.contains(&p.place)){continue;}
            if self.indoor_journeys.get(&self.ph(i)).is_some_and(|j|matches!(j.phase,2|3)){continue;}
            self.start_exit(i,0,Act::Home,false,0);
        }
    }
    fn park_available(&self,b:&Building)->bool {
        self.def(b).role==Role::Park && b.progress>=1.0
            && b.fire<=0.0 && b.integrity()>=0.55
    }
    fn allowed_destination(&self,i:usize,to:Handle,act:Act)->bool{
        let Some(b)=self.b(to)else{return false;};
        if self.unsafe_destination(to,b,act)||self.activity_closed(to,act){return false;}
        if b.floors>0&&b.progress>=1.0&&b.damage.is_some()&&!matches!(act,Act::Build|Act::Repair)
            && !self.indoor_exit_open(b,self.assigned_indoor_floor(i,to)){return false;}
        if self.def(b).role==Role::Park && !self.park_available(b){return false;}
        let p=&self.people[i];
        let invited_guest_inside=p.state==State::Inside&&p.place==to&&self.resident_invitation(i,to);
        if act==Act::Visit&&!self.valid_visit(i,to)&&!invited_guest_inside{return false;}
        if self.private_residence(b){
            if !matches!(act,Act::Build|Act::Repair)&&!self.home_floor_available(i,to){return false;}
            // An assigned resident, invited guest, construction worker on an
            // unfinished site, or assigned worker in mixed-use property.
            return p.home==to||(act==Act::Visit&&self.valid_visit(i,to))||
                invited_guest_inside||
                (act==Act::Build&&b.progress<1.0)||
                (matches!(act,Act::Work|Act::Repair)&&p.job==to);
        }
        if act==Act::Shelter{
            return (p.state==State::Inside&&p.place==to)||self.community_access(b);
        }
        true
    }
    fn shelter_available(&self,i:usize,to:Handle)->bool{
        self.b(to).is_some_and(|b|b.progress>=1.0&&b.floors>0&&b.fire<=0.0&&b.integrity()>=0.6&&
            self.allowed_destination(i,to,Act::Shelter)&&
            (self.people[i].home==to||(b.occupants as u32)<crowd_capacity(b)))
    }
    fn exit_approaching(&mut self,h:Handle)->bool {
        self.prepare_admissions();
        self.admissions.exit_slots.get(&h).is_some_and(|slots|
            slots.range((self.tick,0)..).next().is_some_and(|&(end,_)|end<=self.tick.saturating_add(EXIT_APPROACH_GUARD)))
    }
    fn door_clear(&mut self,h:Handle)->bool {
        self.prepare_admissions();
        self.admissions.door_next.get(&h).copied().unwrap_or(0)<=self.tick && !self.exit_approaching(h)
    }

    /// An inbound pedestrian who would otherwise stop on the doorstep
    /// yields to departing occupants. They walk sideways onto the porch
    /// instead of being moved to an artificial queue or pushed through a
    /// wall. Do not repeatedly approach the central doorway on red.
    fn yield_door(&mut self,i:usize,h:Handle,point:(f32,f32),speed:f32) {
        let Some(b)=self.b(h)else{return;};
        let (dx,dz)=DIRS[b.side as usize];
        let n=(dx as f32,dz as f32);
        let p=&self.people[i];let from=(p.x,p.z);
        if let Some(next)=self.porch_clearance_step(i,point,n,speed,false){
            let p=&mut self.people[i];p.x=next.0;p.z=next.1;p.heading=(next.0-from.0).atan2(next.1-from.1);
        }
    }
    // The portal admits one body at a time. In a pressing crowd several
    // arrivals can surround its waypoint without any one of them having
    // space to finish their last step. Give that step to the closest
    // actual applicant; the others use normal collision-safe porch space.
    fn front_applicant(&mut self,goal:Handle,point:(f32,f32))->Option<usize>{
        self.prepare_admissions();
        if let Some(turn)=self.admissions.entry_turns.get(&goal){return *turn;}
        let k=self.map.at(point.0,point.1)?;
        let (cx,cz)=self.map.xz(k);let mut best=None::<(f32,usize)>;let mut n=0;
        for z in cz-1..=cz+1{for x in cx-1..=cx+1{
            let Some(cell)=self.map.idx(x,z)else{continue};
            for &idx in self.pedestrian_cells.get(&cell).into_iter().flatten(){
                let i=idx as usize;let p=&self.people[i];
                if !p.alive || p.ride!=Ride::Foot || p.state!=State::Moving || p.goal!=goal
                    || (p.leg as usize)<=p.path.len(){continue;}
                let d=(p.x-point.0).powi(2)+(p.z-point.1).powi(2);
                if d>=1.15*1.15{continue;}
                n+=1;if best.is_none_or(|v|d<v.0 || d==v.0&&i<v.1){best=Some((d,i));}
            }
        }}
        let turn=(n>=2).then(||best.unwrap().1);
        self.admissions.entry_turns.insert(goal,turn);
        turn
    }
    fn start_entry(&mut self,i:usize,h:Handle) {
        self.prepare_admissions();
        self.admissions.door_next.insert(h,self.tick.saturating_add(ENTRY_GAP));
        self.change_admission(h,0);
        let floor=self.indoor_floor(i,h);
        let duration=self.indoor_time(h,floor);
        let end=self.tick.saturating_add(duration);
        let wake=self.people[i].wake.saturating_add(duration);
        self.indoor_journeys.insert(self.ph(i),IndoorJourney{phase:1,start:self.tick,end,from:0.0,floor});
        self.schedule(i,wake);
    }
    pub(crate) fn start_exit(&mut self,i:usize,to:Handle,act:Act,evac:bool,after:u32)->u32 {
        let h=self.people[i].place; let me=self.ph(i);
        let old=self.indoor_journeys.get(&me).copied();
        if let Some(mut j)=old.filter(|j|j.phase==3) {
            if j.end<=self.tick {let end=self.tick.saturating_add(1); if j.start==j.end{j.start=end;}j.end=end;self.indoor_journeys.insert(me,j);}
            if self.people[i].wake!=j.end||j.end==self.tick.saturating_add(1){self.schedule(i,j.end);}
            return j.end;
        }
        let floor=old.map_or_else(||self.indoor_floor(i,h),|j|j.floor);
        let blocked=self.b(h).is_some_and(|b|!self.indoor_exit_open(b,floor));
        let from=old.map_or(1.0,|j|j.progress(self.tick));
        let duration=((self.indoor_time(h,floor) as f32 * from / if evac {1.5} else {1.0}).ceil() as u32).max(4);
        let end=if blocked {
            self.release_exit_slot(i);
            self.tick.saturating_add(30)
        } else {self.reserve_exit(i,self.tick.saturating_add(duration).max(after))};
        // A later reservation should delay starting the descent, not
        // stretch its nominal travel time. This preserves the original
        // position/fraction until the slot without crowding the stairway.
        let start=if blocked{end}else{self.tick.max(end.saturating_sub(duration))};
        self.change_preparation(if old.is_some_and(|j|j.phase==2&&j.start!=j.end){self.people[i].goal}else{0},if evac||blocked{0}else{to});
        self.indoor_journeys.insert(me,IndoorJourney{phase:if evac {3}else{2},start,end,from,floor});
        if evac {*self.admissions.evacuating.entry(h).or_default()+=1;}
        self.people[i].goal=to; self.people[i].leg=act as u16;
        self.schedule(i,end); end
    }
    /// Evacuate real residents, not a generated crowd. Everyone remains counted inside until they reach the door.
    pub fn evacuate_building(&mut self,i:usize) -> usize {
        if !self.buildings.get(i).is_some_and(|b|b.alive && b.floors>0 && b.occupants>0) {return 0;}
        let h=self.bh(i);
        let mut people:Vec<_>=self.people.iter().enumerate().filter(|(_,p)|p.alive && p.state==State::Inside && p.place==h).map(|(i,_)|i).collect();
        // People closer to the ground get priority. The entrance is a queue, not a teleport point.
        people.sort_by_key(|&k|{let floor=self.assigned_indoor_floor(k,h);(floor,k)});
        let mut next=self.tick; let mut count=0;
        for k in people {
            if self.indoor_journeys.get(&self.ph(k)).is_some_and(|j|j.phase==3) {continue;}
            let end=self.start_exit(k,0,Act::Shelter,true,next.saturating_add(EXIT_GAP));
            if self.indoor_journeys.get(&self.ph(k)).is_some_and(|j|j.start!=j.end) {next=end;}
            count+=1;
        }
        count
    }
    fn exit_to_street(&mut self,i:usize,evac:bool) {
        let place=self.people[i].place;
        let point=self.b(place).map(|b|self.door_approach(b));
        self.leave(i);
        let c=&mut self.people[i];
        if let Some((x,z))=point {(c.x,c.z)=(x,z);}
        c.state=State::Moving; c.ride=Ride::Foot; c.goal=0; c.path.clear(); c.leg=0; c.wake=0;
        if evac {c.act=Act::Shelter;}
        if !self.movers.contains(&(i as u32)) {self.movers.push(i as u32);}
        if evac {
            self.services.rescued+=1;
            self.collapse_person(i);
            if self.people[i].state==State::Moving {self.take_cover(i,None);}
        }
    }

    // ---- update --------------------------------------------------------------------------

    pub fn update_people(&mut self) {
        self.refresh_evacuation_index();
        self.refresh_indoor_routes();
        self.indoor_journeys.retain(|_,j|j.phase!=1 || j.end>self.tick);
        self.civilian_tick.prune(&mut self.movers, &self.people);
        self.prune_talks();
        self.meet();
        // Before the first scheduled exit: test the actual exterior occupancy,
        // and register each new body so adjacent buildings cannot overlap it.
        self.index_pedestrians();
        self.watchdog_portals();
        if self.tick%30==0 {
            self.settle_legacy_prone_people();
            self.leave_closed_venues();
        }
        if self.tick%30==0 {
            // Reconstruct missing/past-due exit scheduling in old saved
            // journeys without changing resident identity or route phase.
            let pending:Vec<_>=self.indoor_journeys.iter().filter_map(|(&id,&j)|{
                let p=self.p(id)?;
                (p.state==State::Inside&&matches!(j.phase,2|3)&&(p.wake!=j.end||j.end<self.tick)).then_some((id,j,p.wake))
            }).collect();
            for(id,mut j,_)in pending {
                let end=j.end.max(self.tick.saturating_add(1));
                if j.start==j.end{j.start=end;}j.end=end;
                self.indoor_journeys.insert(id,j);self.schedule(slot(id),end);
            }
        }
        let mut due = std::mem::take(&mut self.wheel[self.tick as usize % WHEEL]);
        due.sort_unstable();
        due.dedup();
        for i in due.drain(..) {
            let Some(c) = self.people.get(i as usize) else { continue };
            if !c.alive || c.state != State::Inside {
                continue;
            }
            // A long meal/sleep or an old delayed departure can become
            // due between periodic venue scans. Do not credit that task
            // or send the person on their old shift from a burning room.
            if c.wake!=0&&c.wake<=self.tick && self.b(c.place).is_some_and(|b|b.fire>0.0&&b.floors>0)
                && !self.indoor_journeys.get(&self.ph(i as usize)).is_some_and(|j|j.phase==3) {
                self.start_exit(i as usize,0,Act::Shelter,true,0);continue;
            }
            let exiting=c.wake!=0&&c.wake<=self.tick&&self.indoor_journeys.get(&self.ph(i as usize)).is_some_and(|j|matches!(j.phase,2|3));
            if exiting&&!self.finish_exit_slot(i as usize){continue;}
            let c=&self.people[i as usize];
            if c.wake != 0 && c.wake <= self.tick && self.indoor_journeys.get(&self.ph(i as usize)).is_some_and(|j|j.phase==3) {
                self.exit_to_street(i as usize,true);
            } else if c.wake!=0&&c.wake<=self.tick&&c.goal==0&&self.indoor_journeys.get(&self.ph(i as usize)).is_some_and(|j|j.phase==2) {
                self.exit_to_street(i as usize,false);
            } else if c.wake != 0 && c.wake <= self.tick && c.goal != 0 {
                self.depart(i as usize);
            } else if c.wake != 0 && c.wake <= self.tick {
                // A room condition may change between the periodic closure
                // scan and this exact task completion. Do not credit an
                // unavailable private-room chore, just like closed work.
                let unavailable_home=self.b(c.place).is_some_and(|b|
                    self.private_residence(b)&&!matches!(c.act,Act::Build|Act::Repair)
                    &&!self.home_floor_available(i as usize,c.place));
                if self.activity_closed(c.place,c.act)||unavailable_home {
                    self.start_exit(i as usize,0,Act::Home,false,0);
                    continue;
                }
                self.finish_activity(i as usize);
                if self.people[i as usize].alive && self.people[i as usize].state != State::Corpse {
                    self.decide(i as usize);
                }
            } else if c.wake > self.tick {
                let slot = self.tick as usize % WHEEL;
                if c.wake as usize % WHEEL == slot {
                    self.wheel[slot].push(i);
                }
            }
            if exiting{self.index_departure(i as usize);}
        }
        // Freeze the authoritative roster: an indoor transition can append or
        // remove a mover during a tick. A snapshot plus generation guards
        // prevents skipped and duplicated steps, including slot reuse.
        let mut roster = std::mem::take(&mut self.civilian_tick);
        roster.prune(&mut self.movers, &self.people);
        roster.snapshot(&self.movers, &self.people, self.tick);
        for (id,i) in roster.visits() {
            if self.p(id).is_none() { continue; }
            let _ = match (self.people[i].alive, self.people[i].state) {
                (true, State::Moving) => {
                    if !self.frontier && (self.tick + i as u32) % 600 == 0 {
                        self.update_needs(i);
                        if self.people[i].health <= 0.0 { self.kill(i); }
                        else if self.people[i].act != Act::Shelter && self.active_car(self.ph(i)).is_none()
                            && (self.people[i].hunger > 1.8 || self.people[i].energy < 0.08) {
                            let c=&self.people[i];
                            // Urgent needs still accumulate normally, but a new
                            // destination can reverse the route in traffic.
                            // Keep an active foot journey until the walker is
                            // safely off the carriageway. The next ordinary
                            // needs scan can reconsider it from the pavement.
                            if c.ride!=Ride::Foot || c.goal==0 || !self.pedestrian_roadway((c.x,c.z)) {
                                self.part(i); self.decide(i);
                            }
                        }
                    }
                    if self.people[i].alive && self.people[i].state == State::Moving {
                        if self.watchdog_portal_moved(i) {
                            self.watchdog_portal_step(i);
                        } else if !self.watchdog_foot(i) {
                            self.advance(i);
                        }
                    }
                    matches!(self.people[i].state, State::Moving) || self.people[i].alive && self.people[i].state != State::Inside
                }
                (true, State::Corpse) if self.people[i].wake <= self.tick && !self.has_pending_body(i) => {
                    self.bury(i);
                    false
                }
                (true, State::Hurt) if self.people[i].wake <= self.tick && self.people[i].health >= 0.55 => {
                    self.people[i].state = State::Moving;
                    true
                }
                (true, State::Hurt) if (self.tick + i as u32) % 100 == 0 => {
                    self.people[i].health -= 0.008;
                    if self.people[i].health <= 0.0 {
                        self.kill(i);
                    }
                    true
                }
                (true, State::Inside) | (false, _) => false,
                (true, State::Possessed) if (self.tick + i as u32) % 600 == 0 => {
                    self.update_needs(i);
                    if self.people[i].health <= 0.0 {
                        self.kill(i);
                    }
                    true
                }
                _ => true,
            };
        }
        roster.prune(&mut self.movers, &self.people);
        self.civilian_tick = roster;
    }

    pub(crate) fn foot_recovery_pace(&self, i: usize) -> f32 { self.look(i).speed }

    fn look(&self, i: usize) -> Look {
        let c = &self.people[i];
        match c.ride {
            Ride::Tank => Look { offset: 1.8, speed: 0.8 },
            Ride::Foot | Ride::Car => {
                let (days, year) = (self.day() - c.born, self.cfg.year_days as i32);
                let pace = if days < 7 * year { 0.72 } else if days > 65 * year { 0.68 } else { 0.85 + (c.seed >> 4 & 7) as f32 * 0.045 };
                let run = if c.act == Act::Shelter { 1.65+(c.seed>>10&15) as f32*0.045 } else { 1.0 };
                Look { offset: 4.3 + (c.seed % 8) as f32 * 0.14, speed: if c.ride==Ride::Foot {(WALK*pace*run).min(0.298)} else {WALK*pace*run} }
            }
        }
    }

    /// Point of the lane or pavement for a leg of the route.
    pub(crate) fn waypoint(&self, i: usize, leg: usize, offset: f32) -> (f32, f32) {
        self.corner(&self.people[i].path, leg, offset)
    }
    pub(crate) fn corner(&self, path: &[u32], leg: usize, offset: f32) -> (f32, f32) {
        let here = self.map.xz(path[leg] as usize);
        let before = (leg > 0).then(|| sign_dir(self.map.xz(path[leg - 1] as usize), here));
        let after = path.get(leg + 1).map(|&n| sign_dir(here, self.map.xz(n as usize)));
        let (x, z) = self.map.center(path[leg] as usize);
        let right = |d: (f32, f32)| (-d.1 * offset, d.0 * offset);
        let (ox, oz) = match (before, after) {
            (Some(a), Some(b)) if a != b => {
                let (p, q) = (right(a), right(b));
                (p.0 + q.0, p.1 + q.1)
            }
            (Some(a), _) | (None, Some(a)) => right(a),
            _ => (offset, 0.0),
        };
        (x + ox, z + oz)
    }

    pub(crate) fn release_lane(&mut self, i: usize) {
        let lane = std::mem::take(&mut self.people[i].lane);
        if lane != 0 && self.lanes[lane as usize - 1] == i as u32 + 1 {
            self.lanes[lane as usize - 1] = 0;
        }
    }

    pub(crate) fn lane_open(&self, i: usize, cell: usize, direction: usize) -> bool {
        let key = (cell * 4 + direction) as u32 + 1;
        let owner = self.lanes[key as usize - 1];
        owner == 0 || owner == i as u32 + 1 || !self.people[owner as usize - 1].alive
            || self.people[owner as usize - 1].lane != key
    }

    /// One car per lane cell; returns false when the way ahead is occupied.
    pub(crate) fn claim_lane(&mut self, i: usize, x: f32, z: f32, dx: f32, dz: f32) -> bool {
        let Some(cell) = self.map.at(x, z) else { return true };
        let dir = if dx.abs() > dz.abs() { if dx > 0.0 { 1 } else { 3 } } else if dz > 0.0 { 2 } else { 0 };
        let key = (cell * 4 + dir) as u32 + 1;
        if self.people[i].lane == key {
            return true;
        }
        if !self.lane_open(i, cell, dir) {
            return false;
        }
        self.release_lane(i);
        self.people[i].waited = 0;
        self.people[i].lane = key;
        self.lanes[key as usize - 1] = i as u32 + 1;
        true
    }

    /// Legacy malformed routes and edits may leave a foot traveller on a
    /// carriageway without a trustworthy next leg. The only legal recovery
    /// is a bounded walk to an accessible nearby curb; never reset position
    /// or choose a fresh errand in a traffic lane.
    fn clear_invalid_walk_crossing(&mut self,i:usize,speed:f32) {
        let p=&self.people[i];
        let from=(p.x,p.z);
        let Some(cell)=self.map.at(from.0,from.1)else{return;};
        let (cx,cz)=self.map.center(cell);
        let (hs,hc)=p.heading.sin_cos();
        let mut choices=[
            (cx-4.8,from.1),(cx+4.8,from.1),(from.0,cz-4.8),(from.0,cz+4.8),
            (cx-5.55,cz-5.55),(cx-5.55,cz+5.55),(cx+5.55,cz-5.55),(cx+5.55,cz+5.55)];
        let score=|q:(f32,f32)|{
            let (x,z)=(q.0-from.0,q.1-from.1);
            x.hypot(z)-0.15*(x*hs+z*hc)
        };
        choices.sort_by(|&a,&b|score(a).total_cmp(&score(b)));
        for target in choices {
            if self.pedestrian_roadway(target)||!self.pedestrian_surface(i,target,false){continue;}
            let (x,z)=(target.0-from.0,target.1-from.1);
            let d=x.hypot(z);
            if d<=0.001{continue;}
            let f=speed.min(d)/d;
            let Some(next)=self.pedestrian_step(i,(from.0+x*f,from.1+z*f),false)else{continue;};
            if (next.0-target.0).hypot(next.1-target.1)>=d-0.0005{continue;}
            let p=&mut self.people[i];
            (p.x,p.z)=next;p.heading=(next.0-from.0).atan2(next.1-from.1);
            return;
        }
    }

    /// Even a restored short route can contain the correct local crossing
    /// followed by an obsolete/absent destination tail. Do not discard
    /// either incoming or outgoing anchor while on that *valid* local
    /// crossing corridor. Replan from the next ordinary pavement afterwards.
    /// Broken road edges are never protected.
    fn preserve_crossing_corridor(&self,i:usize)->bool {
        let p=&self.people[i];
        let leg=p.leg as usize;
        if leg>=p.path.len()||!self.adjacent_walk_nodes_valid(i,leg){return false;}
        let Some(at)=self.map.at(p.x,p.z)else{return false;};
        let start=leg.saturating_sub(1);
        let end=(leg+2).min(p.path.len());
        let local=&p.path[start..end];
        if local.len()<2||!local.iter().all(|&k|self.map.road[k as usize]&&self.walk_cell_open(k as usize))
            ||!local.windows(2).all(|w|self.walk_segment_open(w[0] as usize,w[1] as usize)){return false;}
        let (ax,az)=self.map.xz(at);
        local.iter().any(|&k|{
            if !crate::signals::signalized(&self.map,k as usize){return false;}
            let (x,z)=self.map.xz(k as usize);
            (x-ax).abs()+(z-az).abs()<=1
        })
    }

    pub(crate) fn adjacent_walk_nodes_valid(&self,i:usize,leg:usize)->bool {
        let route=&self.people[i].path;
        [leg.checked_sub(1),Some(leg),leg.checked_add(1)].into_iter().flatten()
            .all(|k|route.get(k).is_none_or(|&cell|(cell as usize)<self.map.road.len()))
    }

    fn advance(&mut self, i: usize) {
        if self.advance_vehicle(i) { return; }
        if !self.people[i].alive || self.people[i].state != State::Moving { return; }
        // Don't keep more residents heading into an evacuation, including
        // an old saved route to eat/shelter at their own apartment. Keep
        // the current zebra route until the person reaches the pavement.
        let p=&self.people[i];
        if p.ride==Ride::Foot&&p.goal!=0&&self.b(p.goal).is_some_and(|b|self.unsafe_destination(p.goal,b,p.act))
            && !self.pedestrian_roadway((p.x,p.z)) {
            self.part(i);self.clear_destination(i);self.take_cover(i,None);return;
        }
        if self.talking(i) { return; }
        let look = self.look(i);
        let goal = self.people[i].goal;
        if goal==0&&self.people[i].ride==Ride::Foot
            && self.pedestrian_roadway((self.people[i].x,self.people[i].z)) {
            self.clear_invalid_walk_crossing(i,look.speed);
            return;
        }
        let last_check=(self.people[i].leg as usize).min(self.people[i].path.len().saturating_sub(1));
        if self.people[i].ride==Ride::Foot&&!self.adjacent_walk_nodes_valid(i,last_check) {
            let p=&self.people[i];
            if self.pedestrian_roadway((p.x,p.z)){self.clear_invalid_walk_crossing(i,look.speed);}
            else {self.repath(i);}
            return;
        }
        // A former occupant can end an ordinary shift or an evacuation
        // without a reachable next errand. Clear the actual exterior apron
        // first; idle wandering cannot start inside an occupied lot cell.
        // This also frees the portal for the remaining outgoing queue.
        if goal==0 && self.people[i].ride==Ride::Foot {
            let pos=(self.people[i].x,self.people[i].z);
            if let Some(k)=self.map.at(pos.0,pos.1).and_then(|c|self.map.building[c].checked_sub(1)) {
                let h=self.bh(k as usize);
                if let Some(b)=self.b(h).filter(|b|b.floors>0) {
                    let point=self.door_approach(b);
                    let (dx,dz)=DIRS[b.side as usize];
                    let normal=(dx as f32,dz as f32);
                    let (x,z)=(pos.0-point.0,pos.1-point.1);
                    let outward=x*normal.0+z*normal.1;
                    let lateral=-x*normal.1+z*normal.0;
                    if outward>=-0.4 && outward<3.8 && lateral.abs()<4.0
                        && !self.pedestrian_roadway(pos) {
                        if let Some(next)=self.porch_clearance_step(i,point,normal,look.speed,true) {
                            let p=&mut self.people[i];(p.x,p.z)=next;
                            p.heading=(next.0-pos.0).atan2(next.1-pos.1);return;
                        }
                        // A real obstacle can temporarily block this route;
                        // do not move into it or reserve an imaginary exit.
                        if self.exit_approaching(h) {return;}
                    }
                }
            }
        }
        let door = self.b(goal).map(|b| b.door);
        // Removing a civilian destination does not remove the street.
        // A walker already crossing it still has a usable route anchor.
        // Follow only those existing road legs until reaching pavement;
        // never invent a new doorway for the removed destination.
        let p=&self.people[i];
        let missing_in_road=door.is_none()&&goal!=0&&p.ride==Ride::Foot&&p.place!=goal
            && self.pedestrian_roadway((p.x,p.z));
        // The final street-to-gate crossing has already consumed its last
        // path node. Its remaining destination is pavement, not a doorway.
        let final_curb=if missing_in_road && p.leg as usize==p.path.len() {
            self.missing_destination_curb(i)
        }else{None};
        let finish_crossing=missing_in_road && (final_curb.is_some() ||
            p.path.get(p.leg as usize).is_some_and(|&cell|self.map.road.get(cell as usize)==Some(&true)));
        if missing_in_road&&!finish_crossing {
            self.clear_invalid_walk_crossing(i,look.speed);
            return;
        }
        let door=if let Some(door)=door.or(final_curb) {door}
        else if finish_crossing {self.footstep(i,p.leg as usize)}
        else {
            // Destination is gone (or was never chosen): think again right on the street.
            if goal != 0 || self.tick % 10 == i as u32 % 10 {
                // Moving park visitors keep their visit place until the
                // stroll ends. If that lot disappeared, drop only the
                // obsolete visit bookkeeping, not the citizen's position.
                if goal!=0 && self.people[i].place==goal {
                    self.people[i].place=0;
                    self.people[i].wake=0;
                }
                if goal!=0 {
                    self.clear_destination(i);
                } else {
                    self.people[i].path.clear();
                }
                self.decide(i);
                if self.people[i].alive && self.people[i].state == State::Moving && self.people[i].goal == 0 {
                    self.wander(i);
                }
            }
            return;
        };
        // Stagger checks for genuinely delayed shoppers. Preserve their
        // place at the actual threshold, and never turn anyone round in
        // traffic. A changed choice uses the normal physical route.
        let p=&self.people[i];
        if p.act==Act::Shop && p.ride==Ride::Foot && p.waited>=30 && (self.tick+i as u32)%120==0
            && !self.pedestrian_roadway((p.x,p.z))
            && self.b(goal).is_some_and(|b|self.def(b).role==Role::Shop && self.def(b).style!=crate::traffic::DEALER
                && {let a=self.door_approach(b); (p.x-a.0).hypot(p.z-a.1)>1.15}) {
            let alt=self.choose_grocer(i,goal,true);
            if alt!=goal {self.go(i,alt,Act::Shop);return;}
        }
        // A host can go to sleep or leave after an invitation was accepted.
        // Cancel the now pointless visit before the guest walks across town,
        // but let a guest already crossing a road reach the pavement first.
        let p=&self.people[i];
        if p.act==Act::Visit && !self.valid_visit(i,goal) && !self.pedestrian_roadway((p.x,p.z)) {
            self.hosts.remove(&self.ph(i));
            self.clear_destination(i);
            return;
        }
        // Park walks use an outdoor path instead of indoor arrive(), so
        // revalidate their destination here before starting or finishing
        // the stroll. A cancelled walk does not grant recreation credit.
        // A pedestrian already in the carriageway keeps the current
        // route just until reaching pavement, rather than stopping or
        // reversing in the traffic lane when the venue closes.
        if self.b(goal).is_some_and(|b|self.def(b).role==Role::Park&&!self.park_available(b))
            && !self.pedestrian_roadway((p.x,p.z)) {
            if self.people[i].place==goal {
                self.people[i].place=0;
                self.people[i].wake=0;
            }
            self.clear_destination(i);
            return;
        }
        // A late pupil can be waiting outside for the entire dismissal
        // queue. Reuse the individual end of class, but always finish a
        // crossing before changing destination.
        let p = &self.people[i];
        let class_over = p.act == Act::Study && self.school_ticks_left(i) == 0
            && !self.pedestrian_roadway((p.x, p.z));
        if class_over || self.tick%30==i as u32%30 && self.activity_closed(goal,p.act)
            && !self.pedestrian_roadway((p.x,p.z)) {
            self.clear_destination(i);
            self.decide(i);
            return;
        }
        if self.people[i].place == goal {
            return self.stroll(i, goal);
        }
        // Road edits invalidate the next ordinary step. A started zebra
        // crossing must finish its existing leg before replanning.
        let p=&self.people[i];
        if p.ride==Ride::Foot && !self.pedestrian_roadway((p.x,p.z))
            && self.pedestrian_route_stale(i) && !self.preserve_crossing_corridor(i) {
            self.repath(i);
            // Rebuilding a valid route does not consume walking time. On
            // the very first tick after a conversation ends or a road edit,
            // continue from the same real position if the errand survived.
            let c=&self.people[i];
            if c.state!=State::Moving||c.ride!=Ride::Foot||c.goal!=goal||c.path.is_empty(){return;}
        }

        // Through pedestrians may have a different destination but still
        // occupy this lot's actual exit. Clear it with a swept foot step;
        // a controlled, incapacitated or stationary body is never moved.
        let p=&self.people[i];
        if p.ride==Ride::Foot && !self.pedestrian_roadway((p.x,p.z)){
            let pos=(p.x,p.z);
            if let Some(j)=self.map.at(pos.0,pos.1).and_then(|c|self.map.building[c].checked_sub(1)){
                let h=self.bh(j as usize);
                if h!=goal && self.b(h).is_some_and(|b|b.floors>0 && (pos.0-b.door.0).hypot(pos.1-b.door.1)<5.0) {
                    let point=self.door_approach(self.b(h).unwrap());
                    if (pos.0-point.0).hypot(pos.1-point.1)<0.75
                        && (self.exit_approaching(h)||self.front_applicant(h,point).is_some()){
                        self.yield_door(i,h,point,look.speed);return;
                    }
                }
            }
        }
        let mut left = look.speed;
        for _ in 0..5 {
            let leg = self.people[i].leg as usize;
            let p=&self.people[i];
            if p.ride==Ride::Foot&&leg>=p.path.len()&&self.b(goal).is_some_and(|b|p.path.last().is_some_and(|&end|end!=b.access)) {
                if self.pedestrian_roadway((p.x,p.z)){self.clear_invalid_walk_crossing(i,left);}
                else {self.repath(i);}
                return;
            }
            if finish_crossing {
                let p=&self.people[i];
                if !self.pedestrian_roadway((p.x,p.z))
                    || !(final_curb.is_some() && leg==p.path.len()
                        || p.path.get(leg).is_some_and(|&cell|self.map.road.get(cell as usize)==Some(&true))) {
                    // Replan on the next tick, without consuming leftover
                    // movement or advancing toward a nonexistent entrance.
                    return;
                }
            }
            // A malformed/deleted saved path node must not index terrain
            // or a route corner out of bounds. Reconsider on the pavement;
            // a walker already crossing keeps their physical position.
            if self.people[i].ride==Ride::Foot&&!self.adjacent_walk_nodes_valid(i,leg) {
                let p=&self.people[i];
                if self.pedestrian_roadway((p.x,p.z)){self.clear_invalid_walk_crossing(i,left);}
                else {self.repath(i);}
                return;
            }
            // A one-cell route has no incoming or outgoing direction. Its
            // generic waypoint is on the east side even for a north-facing
            // entrance. If already on the entrance-side sidewalk, take the
            // actual gate next rather than cross traffic and turn around.
            // Keep the ordinary waypoint for people approaching from other
            // cells or the opposite side; their crossing still needs steering.
            let p=&self.people[i];
            if leg==0&&p.ride==Ride::Foot&&p.path.len()==1 {
                let cell=p.path[0] as usize;
                if self.map.road[cell]&&self.map.at(p.x,p.z)==Some(cell)
                    &&self.b(goal).is_some_and(|b|b.access as usize==cell&&{
                        let (cx,cz)=self.map.center(cell);
                        let (dx,dz)=DIRS[b.side as usize];
                        (cx-p.x)*dx as f32+(cz-p.z)*dz as f32>=3.6
                            &&!self.pedestrian_roadway((p.x,p.z))
                    }){
                    self.people[i].leg=1;
                    continue;
                }
            }
            // A local retry can start with just the destination's access
            // cell even though the walker is already on its exterior apron.
            // Do not route them back through the incoming crowd to the street
            // and the lot gate, then back to this same front porch.
            let p=&self.people[i];
            if leg<=p.path.len() && p.ride==Ride::Foot && p.path.len()==1
                && self.map.at(p.x,p.z).is_some_and(|cell|self.map.building[cell] as usize==slot(goal)+1)
                && self.b(goal).is_some_and(|b|b.floors>0&&b.access==p.path[0]&&{
                    let target=self.door_approach(b);
                    let (nx,nz)=DIRS[b.side as usize];
                    let dx=p.x-target.0;let dz=p.z-target.1;
                    let depth=dx*nx as f32+dz*nz as f32;
                    depth>=-0.38 && dx.hypot(dz)<2.5 && !self.pedestrian_roadway((p.x,p.z))
                }) {
                self.people[i].leg=2;
                continue;
            }
            let on_road = leg < self.people[i].path.len();
            let last = leg > self.people[i].path.len();
            let (mut tx, mut tz) = if on_road {
                if self.people[i].ride == Ride::Foot { self.footstep(i, leg) } else { self.waypoint(i, leg, look.offset) }
            } else if last {
                self.b(goal).map_or(door, |b| self.door_approach(b))
            } else {
                door
            };
            let (x, z) = (self.people[i].x, self.people[i].z);
            // Keep the original passage anchor separate from the temporary
            // vehicle/crowd detour. A displaced steering target must not
            // redefine where a numbered route leg ends.
            let canonical=(tx,tz);
            let park_exit=if leg==0 && on_road && self.people[i].ride==Ride::Foot {
                self.park_exit_guide(i)
            }else{None};
            if park_exit.is_none() && self.people[i].ride==Ride::Foot&&on_road
                && self.ordinary_anchor_passed(i,leg,canonical) {
                self.people[i].leg+=1;
                self.people[i].waited=0;
                continue;
            }
            if self.people[i].ride==Ride::Foot && !last && (tx-x).hypot(tz-z)<8.0 && (!self.traffic.vehicles.is_empty()||!self.service_cells.is_empty()) { (tx,tz)=self.clear_walk_target(i,(tx,tz),!on_road); }
            if let Some(guide)=park_exit{(tx,tz)=guide;}
            let detour=if self.people[i].ride==Ride::Foot {self.service_walk_detour(i,(tx,tz),!on_road).or(park_exit)}else{None};
            let route_target=(tx,tz);
            if let Some(p)=detour{(tx,tz)=p;}
            let (dx, dz) = (tx - x, tz - z);
            let dist = (dx * dx + dz * dz).sqrt();
            // Intermediate sidewalk nodes are points of passage, not a
            // millimetre-wide appointment spot. Allow the shoulders of two
            // walkers to clear a node from parallel lanes instead of forcing
            // them to occupy the exact same point. A zebra must still be
            // cleared onto the pavement before changing legs.
            if detour.is_none()&&self.people[i].ride==Ride::Foot&&on_road&&leg+1<self.people[i].path.len()&&(dist<0.7||self.crossing_anchor_passed(i,leg,canonical))
                && (!self.pedestrian_roadway((x,z))||self.pedestrian_roadway((tx,tz))) {
                self.people[i].leg+=1;self.people[i].waited=0;continue;
            }
            // The street-side gate and the actual leaf are different anchors.
            // An arrival still walking to the gate can already stand on the
            // outgoing launch point: it must yield there too, not just after
            // its route changes to the last porch leg.
            if !last && self.people[i].ride==Ride::Foot && (door.0-x).hypot(door.1-z)<6.0
                && !self.pedestrian_roadway((x,z)) && self.exit_approaching(goal) {
                if let Some(b)=self.b(goal).filter(|b| b.floors>0){
                    let point=self.door_approach(b);
                    if (point.0-x).hypot(point.1-z)<3.0 {
                        self.yield_door(i,goal,point,left);
                        return;
                    }
                }
            }
            if last && self.b(goal).is_some_and(|b|b.floors>0) && (route_target.0-x).hypot(route_target.1-z)<3.0 {
                if self.exit_approaching(goal){
                    self.yield_door(i,goal,route_target,left);
                    return;
                }
                if self.front_applicant(goal,route_target).is_some_and(|front|front!=i)
                    && !self.pedestrian_roadway((x,z)) {
                    self.yield_door(i,goal,route_target,left);
                    return;
                }
                if (route_target.0-x).hypot(route_target.1-z)<1.15 {
                    // The final threshold is a single body-sized point.
                    // Wait on its porch rather than orbiting a stationary
                    // occupant until a crowd retry sends us back to the road.
                    // Ordinary moving arrivals still steer and admit normally:
                    // two of them must not wait on each other indefinitely.
                    if !self.door_clear(goal)
                        || (!self.pedestrian_roadway((x,z)) && self.door_body_blocked(i,route_target,true)) {return;}
                    // The authored handoff is a standing position, not a
                    // sub-centimetre single-file waypoint. Once the feet
                    // already occupy it, steering around nearby shoulders
                    // to chase the last centimetres can circle forever.
                    if detour.is_none() && dist<=0.04 && self.pedestrian_clear((x,z),route_target) {
                        return self.arrive(i,goal,door);
                    }
                }
            }
            if dist > 1e-3 {
                let take = left.min(dist);
                // Nobody walks along a ruler: the line sways gently and settles at every corner.
                let sway = if on_road && dist > 3.0 && self.people[i].ride == Ride::Foot && self.map.at(x,z).is_some_and(|cell|!self.map.road[cell]) {
                    let c = &self.people[i];
                    {
                        // A parabola close enough to a sine, for thousands of walkers.
                        let t = ((self.tick.wrapping_mul(6) + (c.seed & 1023)) & 1023) as f32 / 512.0 - 1.0;
                        t * (1.0 - t.abs()) * 0.44 * (dist / 12.0).min(1.0)
                    }
                } else {
                    0.0
                };
                let (dx, dz) = (dx - dz * sway, dx * sway + dz);
                let intended=if self.people[i].ride==Ride::Foot {dx.hypot(dz)}else{dist};
                let (mut nx, mut nz) = (x + dx / intended.max(1e-6) * take, z + dz / intended.max(1e-6) * take);
                // House walls stay an arm's length away.
                if on_road && self.people[i].ride!=Ride::Foot && !self.pedestrian_surface(i,(nx,nz),false) {
                    if let Some(cell) = self.map.at(x, z).filter(|&k| self.map.building[k] == 0) {
                        let (cx, cz) = self.map.center(cell);
                        let r = CELL * 0.5 - 0.05;
                        (nx, nz) = (nx.clamp(cx - r, cx + r), nz.clamp(cz - r, cz + r));
                        // A house has been put up across the way since it was chosen.
                        if (nx - x).hypot(nz - z) < take * 0.3 {
                            self.repath(i);
                            return;
                        }
                    }
                }
                if self.people[i].ride == Ride::Foot {
                    let desired = (nx, nz);
                    let Some(next) = self.pedestrian_step(i,desired,!on_road) else {
                        let c = &mut self.people[i]; c.waited = c.waited.saturating_add(1);
                        if c.waited >= 180 && !self.pedestrian_roadway((x,z)) { self.people[i].waited = 0; self.repath(i); }
                        return;
                    };
                    // Normal signal waits must not age a walker or cancel
                    // their route. Prolonged *crowd* waits away from traffic
                    // can reconsider the path without changing position or
                    // orientation; never restart the route in a crossing.
                    if next==(x,z){
                        if self.pedestrian_signal_open((x,z),desired){
                            let waited=self.people[i].waited.saturating_add(1);
                            self.people[i].waited=waited;
                            if waited>=220&&!self.pedestrian_roadway((x,z)){
                                self.people[i].waited=120;
                                self.repath(i);
                            }
                        }
                        return;
                    }
                    (nx,nz) = next;
                    let moved = (nx-x).hypot(nz-z);
                    let (hs,hc)=self.people[i].heading.sin_cos();
                    // A single sidestep can legitimately be lateral or
                    // backward. But alternating 180-degree hops inside an
                    // occupied landing are not cumulative progress, even
                    // when every other endpoint is nearer the waypoint.
                    let reversing=moved>0.025&&((nx-x)*hs+(nz-z)*hc)< -0.35*moved;
                    let forward=self.straight_walk_axis(i,leg)
                        .map_or(0.0,|(u,v)|(nx-x)*u+(nz-z)*v);
                    let canonical_progress=(canonical.0-x).hypot(canonical.1-z)
                        -(canonical.0-nx).hypot(canonical.1-nz);
                    let detour_progress=dist-(tx-nx).hypot(tz-nz);
                    // Count a real fraction of the walking budget along the
                    // persistent anchor, not the instantaneous aim toward a
                    // detour. Deliberate vehicle detours can temporarily
                    // increase that distance, but must have stable directed
                    // progress of their own. A reverse immediately after a
                    // sidestep cannot cancel the previous stalled tick.
                    let meaningful=!reversing&&(canonical_progress>(take*0.28).max(0.016)
                        ||forward>take*0.46&&canonical_progress> -0.004
                        ||detour.is_some()&&detour_progress>(take*0.43).max(0.022));
                    if (nx-desired.0).hypot(nz-desired.1) > 0.001 {
                        let c = &mut self.people[i]; (c.x,c.z) = (nx,nz); c.heading = (nx-x).atan2(nz-z);
                        c.waited=if meaningful {c.waited.saturating_sub(1)}else{c.waited.saturating_add(1)};
                        let retry=c.waited>=180;
                        if retry&&!self.pedestrian_roadway((nx,nz)){self.people[i].waited=120;self.repath(i);}
                        return;
                    }
                    let c=&mut self.people[i];
                    c.waited=if meaningful{c.waited.saturating_sub(1)}
                        else if take>0.04||reversing{c.waited.saturating_add(1)}else{c.waited};
                    if !meaningful&&c.waited>=180&&!self.pedestrian_roadway((nx,nz)){
                        let c=&mut self.people[i];(c.x,c.z)=(nx,nz);c.heading=(nx-x).atan2(nz-z);c.waited=120;
                        self.repath(i);return;
                    }
                    if moved < take * 0.3 { return; }
                }
                let c = &mut self.people[i];
                (c.x, c.z) = (nx, nz);
                c.heading = (nx-x).atan2(nz-z);
                left -= take;
            }
            if left <= 1e-4 || detour.is_some() {
                return;
            }
            if !last {
                self.people[i].leg += 1; self.people[i].waited=0;
            } else if self.b(goal).is_some_and(|b| b.floors == 0 && self.def(b).role == Role::Park) {
                return self.stroll(i, goal);
            } else {
                return self.arrive(i, goal, door);
            }
        }
    }

    /// Cell-level civilian connectivity, independent of stale compressed road
    /// graph nodes. The outer lot apron is handled by the actual door/exit
    /// waypoints; ordinary walking routes never enter occupied building cells.
    fn walk_cell_open(&self, cell:usize)->bool {
        cell<self.map.road.len() && self.map.building[cell]==0
            && (!self.map.is_water(cell)||self.map.road[cell])
    }

    /// Long legs are legal only on a continuous cardinal road edge; a single
    /// deleted road, new lot, or missing bridge invalidates that edge.
    fn walk_segment_open(&self,a:usize,b:usize)->bool {
        if !self.walk_cell_open(a)||!self.walk_cell_open(b){return false;}
        let ((ax,az),(bx,bz))=(self.map.xz(a),self.map.xz(b));
        let len=(ax-bx).abs()+(az-bz).abs();
        if len==1{return true;}
        if len==0 || (ax!=bx&&az!=bz) || !self.map.road[a] || !self.map.road[b]{return false;}
        let (dx,dz)=((bx-ax).signum(),(bz-az).signum());
        (1..len).all(|k|self.map.idx(ax+dx*k,az+dz*k).is_some_and(|c|self.map.road[c]&&self.walk_cell_open(c)))
    }

    /// A route can outlive a road edit or a newly placed house. Validate
    /// the active edge immediately and the rest of its corridor on a stable,
    /// staggered schedule. This works even after save/load, without transient
    /// epoch stamps that would change a loaded resident's decisions.
    pub(crate) fn pedestrian_route_stale(&self,i:usize)->bool {
        let p=&self.people[i];
        if !p.alive||p.state!=State::Moving||p.ride!=Ride::Foot||p.goal==0||p.place==p.goal{return false;}
        let Some(goal)=self.b(p.goal)else{return false;}; // crossing/deleted-goal handler owns this
        let Some(&end)=p.path.last()else{return true;};
        if !self.walk_cell_open(end as usize)||p.path.len()>u16::MAX as usize-2{return true;}
        let len=p.path.len();
        let leg=p.leg as usize;
        // Legacy saves can hold a valid physical prefix that stops at the
        // next curb rather than the new destination access. Follow it while
        // its edges remain valid, but repair the tail before attempting the
        // building gate; do not throw away a valid active crossing.
        if leg>len+1||leg>=len&&end!=goal.access{return true;}
        let start=leg.saturating_sub(1).min(len-1);
        let stop=if self.tick%31==(i as u32)%31 {len}else{(leg+2).min(len)};
        let remaining=&p.path[start..stop.max(start+1)];
        if !remaining.iter().all(|&c|self.walk_cell_open(c as usize))
            || !remaining.windows(2).all(|w|self.walk_segment_open(w[0] as usize,w[1] as usize)){return true;}
        // A restored or rerouted pedestrian may be completely outside the
        // active corridor. Small shoulder avoidance is fine; don't send a
        // far-away body directly toward a stale anchor through a block.
        if leg<len {
            let Some(at)=self.map.at(p.x,p.z)else{return true;};
            if self.map.building[at]==0 {
                let ((ax,az),(bx,bz))=(self.map.xz(p.path[start] as usize),self.map.xz(p.path[leg] as usize));
                let (x,z)=self.map.xz(at);
                if x<ax.min(bx)-1||x>ax.max(bx)+1||z<az.min(bz)-1||z>az.max(bz)+1{return true;}
            }
        }
        false
    }

    /// Bounded weighted cardinal A*. The old general detour may allocate the
    /// full world and repeatedly explore an isolated coast. Ordinary foot
    /// decisions use this capped search only when a road route isn't suitable.
    /// Avoiding one busy anchor on a prolonged retry can reveal a real
    /// alternative, never a diagonal shortcut or a passage through a wall.
    fn bounded_walk_detour(&self,from:usize,to:usize,street:u32,lawn:u32,
        room:i32,limit:usize,avoid:Option<usize>)->Option<Vec<u32>> {
        if !self.walk_cell_open(from)||!self.walk_cell_open(to){return None;}
        if from==to{return Some(vec![from as u32]);}
        let ((fx,fz),(tx,tz))=(self.map.xz(from),self.map.xz(to));
        let guess=|i:usize|{let(x,z)=self.map.xz(i);((x-tx).abs()+(z-tz).abs()) as u32*street.min(lawn)};
        let (x0,z0,x1,z1)=(fx.min(tx)-room,fz.min(tz)-room,fx.max(tx)+room,fz.max(tz)+room);
        let mut best=BTreeMap::from([(from,(0u32,from))]);
        let mut heap=std::collections::BinaryHeap::from([std::cmp::Reverse((guess(from),0u32,from))]);
        let mut expanded=0;
        while let Some(std::cmp::Reverse((_,cost,cell)))=heap.pop() {
            if best.get(&cell).is_none_or(|&(g,_)|g!=cost){continue;}
            if cell==to {
                let mut path=vec![to as u32];
                let mut at=to;
                while at!=from {at=best.get(&at)?.1;path.push(at as u32);}
                path.reverse();return Some(path);
            }
            if expanded>=limit {return None;}
            expanded+=1;
            for next in (0..4).filter_map(|d|self.map.step(cell,d)) {
                if !self.walk_cell_open(next)||avoid==Some(next)&&next!=to{continue;}
                let (x,z)=self.map.xz(next);
                if x<x0||x>x1||z<z0||z>z1{continue;}
                let g=cost+if self.map.road[next]{street}else if self.map.kind[next]==crate::map::terrain::RUBBLE{6*lawn}else{lawn};
                if best.get(&next).is_none_or(|&(old,_)|g<old){
                    best.insert(next,(g,cell));
                    heap.push(std::cmp::Reverse((g+guess(next),g,next)));
                }
            }
        }
        None
    }

    /// Find the nearest physically reachable entrance into each nearby road
    /// component. This explores only a small local neighbourhood, including
    /// a short walk beside a severed street or deleted destination access.
    /// Per-component candidates avoid choosing the nearest disconnected road.
    fn nearby_road_paths(&self,start:usize)->Vec<(u16,Vec<u32>)> {
        const R:i32=12;
        const WIDTH:usize=(R*2+1) as usize;
        if !self.walk_cell_open(start){return vec![];}
        let(sx,sz)=self.map.xz(start);
        let slot=|i:usize|{
            let(x,z)=self.map.xz(i);
            let (dx,dz)=(x-sx+R,z-sz+R);
            (dx>=0&&dz>=0&&dx<WIDTH as i32&&dz<WIDTH as i32)
                .then(||dz as usize*WIDTH+dx as usize)
        };
        let mut parent=[usize::MAX;WIDTH*WIDTH];
        let mut queue=std::collections::VecDeque::from([start]);
        parent[slot(start).unwrap()]=start;
        let mut found=Vec::<(u16,Vec<u32>)>::new();
        while let Some(cell)=queue.pop_front(){
            let net=self.roads.net.get(cell).copied().unwrap_or(0);
            if self.map.road[cell]&&net!=0&&!found.iter().any(|(n,_)|*n==net){
                let mut at=cell;let mut path=vec![at as u32];
                while at!=start {at=parent[slot(at).unwrap()];path.push(at as u32);}
                path.reverse();
                found.push((net,path));
                if found.len()==8{break;}
            }
            for next in (0..4).filter_map(|d|self.map.step(cell,d)){
                let Some(s)=slot(next)else{continue;};
                if parent[s]==usize::MAX&&self.walk_cell_open(next){
                    parent[s]=cell;queue.push_back(next);
                }
            }
        }
        found
    }

    /// Prefer the road network for long errands, but retain both endpoints'
    /// walking connectors. If an access road was removed, another connected
    /// street on either side is usable. All fallbacks have finite work bounds.
    fn plan_walk(&mut self,from:usize,to:usize,pos:(f32,f32),lawns:bool,avoid:Option<usize>)->Option<Vec<u32>>{
        if !self.walk_cell_open(from)||!self.walk_cell_open(to){return None;}
        if from==to{return Some(vec![from as u32]);}
        self.roads.ensure_current(&self.map);
        if let Some(blocked)=avoid.filter(|&k|k<self.map.road.len()&&k!=from&&k!=to&&!crate::signals::signalized(&self.map,k)){
            if let Some(path)=self.bounded_walk_detour(from,to,1,2,12,4096,Some(blocked)){
                return Some(path);
            }
        }
        if lawns {
            if let Some(path)=self.bounded_walk_detour(from,to,3,2,10,4096,None){return Some(path);}
        }
        if let Some(path)=self.roads.route(&self.map,from,to){return Some(path);}
        // A single adjacent access is already a physical leg from the
        // citizen's actual position to the road waypoint. Don't send them
        // backwards to the centre of their own lawn first. Longer off-road
        // connectors below retain every traversed terrain cell.
        if !self.map.road[from] && self.map.road[to] {
            if let Some(access)=self.adjacent_route_access(from,pos,to){
                if let Some(path)=self.roads.route(&self.map,access,to){return Some(path);}
            }
        }
        let left=self.nearby_road_paths(from);
        let right=self.nearby_road_paths(to);
        let mut candidates=vec![];
        for (i,(net,a)) in left.iter().enumerate() {
            for (j,(other,b)) in right.iter().enumerate(){
                if net!=other {continue;}
                let((ax,az),(bx,bz))=(self.map.xz(*a.last()? as usize),self.map.xz(*b.last()? as usize));
                candidates.push((a.len()+b.len()+((ax-bx).abs()+(az-bz).abs()) as usize,i,j));
            }
        }
        candidates.sort_unstable();
        for (_,i,j) in candidates {
            let a=&left[i].1;let b=&right[j].1;
            if let Some(road)=self.roads.route(&self.map,*a.last()? as usize,*b.last()? as usize){
                let mut path=a.clone();path.extend(road.into_iter().skip(1));path.extend(b.iter().rev().skip(1).copied());
                return Some(path);
            }
        }
        // A local open-space detour (including a one-cell severed road)
        // remains possible even when the two road networks are disconnected.
        self.bounded_walk_detour(from,to,1,2,18,8192,None)
    }

    /// Real position determines the route's starting cell. Only an existing
    /// lot's authored access can be used as its entrance/exit.
    fn walk_origin(&self,i:usize)->Option<usize>{
        let p=&self.people[i];
        let at=self.map.at(p.x,p.z)?;
        if self.map.building[at]==0{return self.walk_cell_open(at).then_some(at);}
        let lot=self.buildings.get(self.map.building[at] as usize-1)?;
        (lot.alive&&self.walk_cell_open(lot.access as usize)).then_some(lot.access as usize)
    }

    /// Replan from the actual position, keeping valid forward anchors and
    /// avoiding abandoned admission reservations. Non-foot behavior is
    /// untouched; all changes here concern ordinary civilian foot travel.
    pub(crate) fn repath(&mut self, i: usize) {
        let c=&self.people[i];
        if c.ride!=Ride::Foot {
            let Some(to)=self.b(c.goal).map(|b|b.access as usize)else{return;};
            let Some(at)=self.map.at(c.x,c.z)else{return;};
            let lot=self.map.building[at].checked_sub(1).and_then(|b|self.buildings.get(b as usize));
            let from=lot.map_or(at,|b|b.access as usize);
            let path=self.roads.route(&self.map,from,to).or_else(||self.map.detour(from,to,1,2));
            if let Some(path)=path{let c=&mut self.people[i];(c.path,c.leg)=(path,0);}else{self.clear_destination(i);}
            return;
        }
        let pos=(c.x,c.z);
        // Never reverse an existing valid crossing just because a crowd
        // timeout fired. A person released from car boarding can have an empty
        // route, however; they still need a new physical route from their feet.
        if self.pedestrian_roadway(pos)&&!c.path.is_empty()
            && (self.b(c.goal).is_none()||!self.pedestrian_route_stale(i)){return;}
        let Some(to)=self.b(c.goal).map(|b|b.access as usize)else{self.clear_destination(i);return;};
        let Some(from)=self.walk_origin(i)else{self.clear_destination(i);return;};
        let leg=c.leg as usize;
        let avoid=(c.waited>=120).then(||c.path.get(leg).copied()).flatten().map(|k|k as usize);
        let path=self.plan_walk(from,to,pos,false,avoid).map(|p|self.walking_path(p));
        let c=&self.people[i];
        if let Some(path)=path.filter(|p|!p.is_empty()) {
            // Preserve the incoming direction at a valid turning waypoint,
            // including a resident whose feet occupy the target cell already.
            if leg>0 && leg<c.path.len() && path.len()>1
                && (path==c.path[leg..] || path[1..]==c.path[leg..]&&path[0]==c.path[leg-1])
                && c.path[leg-1..].windows(2).all(|w|self.walk_segment_open(w[0] as usize,w[1] as usize)){
                return;
            }
            let c=&mut self.people[i];(c.path,c.leg)=(path,0);
        }else{self.clear_destination(i);}
    }

    /// Live, bounded occupancy penalty for a route tile. The pedestrian
    /// index can retain a body that just left this tile in the same tick,
    /// so use its current physical position before charging congestion.
    fn watchdog_walk_cost(&self,i:usize,cell:usize)->u32 {
        let density=self.pedestrian_cells.get(&cell).into_iter().flatten().take(32)
            .filter(|&&id|{
                let j=id as usize;
                j!=i&&self.people.get(j).is_some_and(|p|p.alive&&p.ride==Ride::Foot
                    &&matches!(p.state,State::Moving|State::Possessed|State::Duty|State::Hurt|State::Corpse)
                    &&self.map.at(p.x,p.z)==Some(cell))
            }).take(10).count() as u32;
        let base=if self.map.road[cell]{5}else if self.map.kind[cell]==crate::map::terrain::RUBBLE{18}else{8};
        base+density*4
    }

    /// Only reroute part of an ordinary past-the-kerb journey. Never
    /// reinterpret the active crossing, a waiting line at a doorway, a
    /// passenger transfer, or someone else's controlled body.
    pub(crate) fn watchdog_replan(&mut self,i:usize,stage:u8)->bool {
        let Some(p)=self.people.get(i)else{return false;};
        if stage<2||!p.alive||p.state!=State::Moving||p.ride!=Ride::Foot||p.goal==0||p.place==p.goal{return false;}
        let pos=(p.x,p.z);
        let me=self.ph(i);
        if self.pedestrian_roadway(pos)||!self.pedestrian_chat_safe(pos)
            ||self.preserve_crossing_corridor(i)||self.boarding_vehicle(me)||self.talks.contains_key(&me){return false;}
        let goal=p.goal;let act=p.act;
        let Some(here)=self.map.at(pos.0,pos.1)else{return false;};
        // Lot aprons are guided by the existing building/portal transfers.
        // A replacement cannot simply start through the lot's rear wall.
        if !self.walk_cell_open(here){return false;}
        let target=self.b(goal).map(|b|b.access as usize);
        let allowed=self.allowed_destination(i,goal,act)
            && self.b(goal).is_some_and(|b|!matches!(act,Act::Shop|Act::Eat|Act::Study)
                ||p.home==goal||self.open_now(b));
        if allowed&&self.b(goal).is_some_and(|b|b.floors>0&&{
            let q=self.door_approach(b);(pos.0-q.0).hypot(pos.1-q.1)<3.6
        }) {return false;}
        let usable_access=target.filter(|&k|self.walk_cell_open(k));

        if allowed {
            if let Some(to)=usable_access {
                if let Some(path)=self.watchdog_quieter_prefix(i,here,to) {
                    return self.watchdog_assign_route(i,goal,path);
                }
                if self.pedestrian_route_stale(i) {
                    // The old route is invalid; use the ordinary geometrical
                    // connector, but don't discard goals just because this
                    // bounded search could not find a replacement yet.
                    if let Some(path)=self.plan_walk(here,to,pos,false,None).map(|p|self.walking_path(p))
                        .filter(|p|!p.is_empty()) {return self.watchdog_assign_route(i,goal,path);}
                }
            }
        }
        if stage<3{return false;}
        // A capped search returning None is not proof of disconnection.
        // Only release an erased, closed or topologically unreachable target.
        let impossible=!allowed||usable_access.is_none()
            ||self.pedestrian_route_stale(i)&&usable_access.is_some_and(|to|self.watchdog_closed_component(here,to));
        if let Some((replacement,path))=self.watchdog_public_alternative(i,here,goal,act,impossible) {
            return self.watchdog_assign_route(i,replacement,path);
        }
        if !impossible{return false;}
        self.hosts.remove(&me);
        self.release_lane(i);
        self.clear_destination(i);
        self.people[i].waited=0;
        true
    }

    fn watchdog_assign_route(&mut self,i:usize,to:Handle,path:Vec<u32>)->bool {
        let p=&self.people[i];
        if path.is_empty()||p.goal==to&&(p.path==path||p.path.get(p.leg as usize..)==Some(path.as_slice())){return false;}
        // Start a same-side lawn connector from the actual curb. The
        // generic first road anchor points at the lane when the next edge is
        // perpendicular to that street, so touching it would send the
        // walker needlessly back into traffic. Every sample of this shortcut
        // is exterior and off-carriageway; live body/vehicle sweeps still
        // happen in ordinary advance().
        let from=(p.x,p.z);
        let leg=if let [a,b,..]=path.as_slice() {
            let(a,b)=(*a as usize,*b as usize);
            if self.map.at(from.0,from.1)==Some(a)&&self.map.road[a]&&!self.map.road[b] {
                let to=self.map.center(b);
                let n=((to.0-from.0).hypot(to.1-from.1)/0.25).ceil().max(1.) as u32;
                u16::from((1..=n).all(|k|{
                    let u=k as f32/n as f32;
                    let q=(from.0+(to.0-from.0)*u,from.1+(to.1-from.1)*u);
                    !self.pedestrian_roadway(q)&&self.pedestrian_surface(i,q,false)
                }))
            }else{0}
        }else{0};
        let old=self.inbound_goal(i);
        self.release_lane(i);
        let p=&mut self.people[i];
        p.goal=to;p.path=path;p.leg=leg;p.waited=0;
        self.change_admission(old,to);
        true
    }

    /// Replace only an upcoming ordinary segment with a materially cheaper
    /// physical corridor, then append the exact old untraversed tail. A
    /// junction in that prefix must still be cleared with its original plan.
    fn watchdog_quieter_prefix(&self,i:usize,from:usize,to:usize)->Option<Vec<u32>> {
        let p=&self.people[i];
        let leg=p.leg as usize;
        if p.path.last().copied()!=Some(to as u32)||leg>=p.path.len(){return None;}
        let mut anchor=from;
        let mut old_cost=0u32;
        let mut old_density=false;
        let mut expanded=0;
        let mut best=None::<(u32,usize,Vec<u32>)>;
        for j in leg..(leg+4).min(p.path.len()) {
            let next=p.path[j] as usize;
            if anchor==next{continue;}
            if !self.walk_segment_open(anchor,next){break;}
            let ((ax,az),(bx,bz))=(self.map.xz(anchor),self.map.xz(next));
            let (dx,dz)=((bx-ax).signum(),(bz-az).signum());
            let mut crossing=false;
            for d in 1..=(bx-ax).abs()+(bz-az).abs() {
                let k=self.map.idx(ax+dx*d,az+dz*d)?;
                if crate::signals::signalized(&self.map,k){crossing=true;break;}
                let cost=self.watchdog_walk_cost(i,k);
                old_cost+=cost;
                old_density|=cost>=if self.map.road[k]{13}else if self.map.kind[k]==crate::map::terrain::RUBBLE{26}else{16};
                expanded+=1;
            }
            if crossing||expanded>13{break;}
            anchor=next;
            if expanded<2||!old_density{continue;}
            if let Some((cost,path))=self.watchdog_local_corridor(i,from,next,expanded+5,old_cost) {
                let gain=old_cost.saturating_sub(cost);
                if gain>=10&&best.as_ref().is_none_or(|r|gain>r.0){best=Some((gain,j,path));}
            }
        }
        let (_,j,mut path)=best?;
        path.extend_from_slice(&p.path[j+1..]);
        let path=self.walking_path(path);
        (!path.is_empty()).then_some(path)
    }

    /// Search a small local rectangle. Excluding signalized cells here
    /// prevents a jam retry from inventing a new route through an intersection;
    /// longer ordinary replans still use the game's full signal-aware routing.
    fn watchdog_local_corridor(&self,i:usize,from:usize,to:usize,length_cap:u32,old_cost:u32)->Option<(u32,Vec<u32>)> {
        use std::cmp::Reverse;
        use std::collections::BinaryHeap;
        let ((ax,az),(bx,bz))=(self.map.xz(from),self.map.xz(to));
        let bounds=(ax.min(bx)-3,ax.max(bx)+3,az.min(bz)-3,az.max(bz)+3);
        let guess=|k:usize|{let (x,z)=self.map.xz(k);((x-bx).abs()+(z-bz).abs()) as u32*5};
        let mut queue=BinaryHeap::from([Reverse((guess(from),0u32,0u32,from))]);
        let mut previous=BTreeMap::from([(from,(0u32,0u32,from))]);
        for _ in 0..384 {
            let Reverse((estimate,cost,len,k))=queue.pop()?;
            if estimate.saturating_add(10)>old_cost {return None;}
            if previous.get(&k).is_none_or(|&(g,n,_)|g!=cost||n!=len){continue;}
            if k==to{
                let mut path=vec![to as u32];
                let mut at=to;
                while at!=from {at=previous.get(&at)?.2;path.push(at as u32);}
                path.reverse();return Some((cost,path));
            }
            if len>=length_cap{continue;}
            for n in (0..4).filter_map(|d|self.map.step(k,d)) {
                if !self.walk_cell_open(n)||crate::signals::signalized(&self.map,n){continue;}
                let (x,z)=self.map.xz(n);
                if x<bounds.0||x>bounds.1||z<bounds.2||z>bounds.3{continue;}
                let g=cost+self.watchdog_walk_cost(i,n);
                let estimate=g+guess(n);
                if estimate.saturating_add(10)>old_cost{continue;}
                if previous.get(&n).is_none_or(|&(old,steps,_)|(g,len+1)<(old,steps)){
                    previous.insert(n,(g,len+1,k));
                    queue.push(Reverse((estimate,g,len+1,n)));
                }
            }
        }
        None
    }

    /// Positive evidence only: if the small connected component is exhausted
    /// without reaching the destination, its route really is disconnected.
    fn watchdog_closed_component(&self,from:usize,to:usize)->bool {
        let mut seen=BTreeSet::from([from]);
        let mut todo=std::collections::VecDeque::from([from]);
        while let Some(k)=todo.pop_front() {
            if k==to||seen.len()>384{return false;}
            for n in (0..4).filter_map(|d|self.map.step(k,d)) {
                if self.walk_cell_open(n)&&seen.insert(n){todo.push_back(n);}
            }
        }
        true
    }

    fn watchdog_public_alternative(&mut self,i:usize,from:usize,old:Handle,act:Act,impossible:bool)->Option<(Handle,Vec<u32>)> {
        let want=match act {
            Act::Shop if self.b(old).is_none_or(|b|self.def(b).style!=crate::traffic::DEALER)=>Some(Role::Shop),
            Act::Eat=>Some(Role::Meal),
            Act::Leisure|Act::Walk=>Some(Role::Park),
            Act::Shelter if impossible=>None,
            _=>return None,
        };
        self.prepare_crowd();
        let p=&self.people[i];
        let city=p.city;
        if matches!(act,Act::Shop|Act::Eat) {
            let market=self.cities.get(city.wrapping_sub(1) as usize)?;
            let price=market.price[FOOD];
            let mark_up=if act==Act::Shop{1.25}else{2.2};
            if market.stock[FOOD]<1.0||!price.is_finite()||price<=0.0||p.money<=(price*mark_up) as f64
                ||act==Act::Shop&&p.meals>=self.grocery_target(i){return None;}
        }
        let pos=(p.x,p.z);
        let center=self.map.xz(from);
        let load=|w:&World,h:Handle,b:&Building|b.occupants as u32
            +w.admissions.incoming.get(&h).copied().unwrap_or(0)
            +w.admissions.preparing.get(&h).copied().unwrap_or(0);
        // Avoid changing a reachable public goal merely because a line
        // appears: the alternate must have real spare capacity and a much
        // better usable door, or the original must really be inaccessible.
        let original=self.b(old);
        if !impossible&&original.is_none_or(|b|load(self,old,b)<crowd_capacity(b)){return None;}
        let score=|h:Handle,b:&Building|{
            let q=self.door_approach(b);
            (pos.0-q.0).hypot(pos.1-q.1)+load(self,h,b) as f32*22.0/crowd_capacity(b) as f32
        };
        let old_score=original.map_or(f32::INFINITY,|b|score(old,b));
        let mut lots=BTreeSet::new();
        for dz in -8..=8{for dx in -8..=8{
            let Some(k)=self.map.idx(center.0+dx,center.1+dz)else{continue;};
            if let Some(lot)=self.map.building[k].checked_sub(1){lots.insert(lot as usize);}
        }}
        let mut candidates=Vec::new();
        for j in lots {
            let Some(b)=self.buildings.get(j).filter(|b|b.alive&&b.city==city&&b.progress>=1.0&&b.integrity()>=0.55)else{continue;};
            let h=self.bh(j);
            if h==old||self.def(b).style==crate::traffic::DEALER||want.is_some_and(|role|self.def(b).role!=role)
                ||!self.open_now(b)||!self.allowed_destination(i,h,act)
                ||act==Act::Shelter&&!self.shelter_available(i,h)
                ||load(self,h,b)>=crowd_capacity(b)||!self.walk_cell_open(b.access as usize){continue;}
            let s=score(h,b);
            if impossible||s+12.0<old_score {candidates.push((s,h,b.access as usize));}
        }
        candidates.sort_unstable_by(|a,b|a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        for (_,goal,to) in candidates.into_iter().take(3){
            if let Some(path)=self.plan_walk(from,to,pos,false,None).map(|p|self.walking_path(p)).filter(|p|!p.is_empty()) {
                return Some((goal,path));
            }
        }
        None
    }

    /// Pick a pavement on the same access road, never a point inside the
    /// deleted lot. The retired handle can preserve its original frontage.
    /// If its slot has since been reused, use only the street geometry and
    /// the last known sidewalk, not the new occupant of the slot.
    fn missing_destination_curb(&self,i:usize)->Option<(f32,f32)> {
        let p=&self.people[i];
        let cell=*p.path.last()? as usize;
        if self.map.at(p.x,p.z)!=Some(cell)||!self.map.road.get(cell).copied().unwrap_or(false){return None;}
        let (cx,cz)=self.map.center(cell);
        let curb=|d:usize| {
            let (dx,dz)=DIRS[d];
            let inset=CELL*0.5-0.5;
            let q=(cx+dx as f32*inset,cz+dz as f32*inset);
            (!self.pedestrian_roadway(q)&&self.pedestrian_surface(i,q,false)).then_some(q)
        };
        if let Some(b)=self.buildings.get(slot(p.goal)).filter(|b| !b.alive
            && b.gen as u32==p.goal>>SLOT_BITS && b.access as usize==cell) {
            if let Some(q)=curb((b.side as usize+2)%4){return Some(q);}
        }
        let a=if p.path.iter().all(|&k|(k as usize)<self.map.road.len()){self.footstep(i,p.path.len()-1)}else{(p.x,p.z)};
        // Choose a surviving curb across from the starting sidewalk,
        // breaking ties in fixed order even if crowd avoidance turns us.
        let score=|v:(f32,f32)|(cx-a.0)*(v.0-cx)+(cz-a.1)*(v.1-cz);
        let best=|q:&(f32,f32),r:&(f32,f32)|score(*q).total_cmp(&score(*r));
        (0..4).filter_map(curb).max_by(best).or_else(|| {
            // If roadworks filled the former lot with a fourth road arm,
            // only the four corner pavements remain.
            let s=CELL*0.5-0.5;
            [(cx-s,cz-s),(cx+s,cz-s),(cx-s,cz+s),(cx+s,cz+s)]
                .into_iter().filter(|&q|!self.pedestrian_roadway(q)&&self.pedestrian_surface(i,q,false)).max_by(best)
        })
    }

    /// Roads compress long straight segments for cars. A pedestrian has
    /// intermediate sidewalk anchors, particularly before and after every
    /// zebra: this permits broad, varied lanes on an ordinary pavement but
    /// aligns the last few metres of a crossing with its safe stripe.
    fn walking_path(&self,path:Vec<u32>)->Vec<u32>{
        if path.is_empty()||path.len()>u16::MAX as usize-2
            ||!path.iter().all(|&k|self.walk_cell_open(k as usize))
            ||!path.windows(2).all(|w|self.walk_segment_open(w[0] as usize,w[1] as usize)){return vec![];}
        if path.len()<2{return path;}
        let mut out=Vec::with_capacity(path.len()+8);out.push(path[0]);
        for pair in path.windows(2){
            let (a,b)=(pair[0] as usize,pair[1] as usize);
            let ((ax,az),(bx,bz))=(self.map.xz(a),self.map.xz(b));
            let len=(ax-bx).abs()+(az-bz).abs();
            if len>1&&(ax==bx||az==bz)&&self.map.road[a]&&self.map.road[b]{
                let (dx,dz)=((bx-ax).signum(),(bz-az).signum());
                for k in 1..len{
                    let Some(cell)=self.map.idx(ax+dx*k,az+dz*k)else{break};
                    if !self.map.road[cell]{break;}
                    let crossing=(-1..=1).any(|d|self.map.idx(ax+dx*(k+d),az+dz*(k+d)).is_some_and(|j|crate::signals::signalized(&self.map,j)));
                    if crossing||k%4==0 {out.push(cell as u32);}
                }
            }
            out.push(pair[1]);
        }
        if out.len()>u16::MAX as usize-2 {vec![]}else{out}
    }
    /// The route intent is the *corridor* rather than the direction from a
    /// displaced body back to its numbered waypoint. A sidestep must not
    /// reverse lane preference or change a turn into a shortcut.
    pub(crate) fn straight_walk_axis(&self,i:usize,leg:usize)->Option<(f32,f32)> {
        let p=self.people.get(i)?;
        if p.ride!=Ride::Foot {return None;}
        let cell=*p.path.get(leg)? as usize;
        let next=*p.path.get(leg+1)? as usize;
        if cell>=self.map.road.len()||next>=self.map.road.len()||self.map.road[cell]!=self.map.road[next]{return None;}
        let here=self.map.xz(cell);
        let outgoing=sign_dir(here,self.map.xz(next));
        if outgoing.0.abs()+outgoing.1.abs()!=1.0{return None;}
        if leg>0 {
            let prev=p.path[leg-1] as usize;
            if prev>=self.map.road.len()||sign_dir(self.map.xz(prev),here)!=outgoing||self.map.road[prev]!=self.map.road[cell]{return None;}
        }
        if self.map.road[cell]&&crate::signals::signalized(&self.map,cell){return None;}
        Some(outgoing)
    }

    /// A straight route leg represents a passage plane within its connected
    /// corridor, including its forward part in the next ordinary cells.
    /// A walker avoiding a crowd must not be sent backwards to a consumed
    /// waypoint simply for being 1 cm across its cell border. Require every
    /// intervening tile to remain traversable and of the same surface type;
    /// no signal, route corner, wrong sidewalk or blocked terrain is skipped.
    fn ordinary_anchor_passed(&self,i:usize,leg:usize,target:(f32,f32))->bool {
        let Some(outgoing)=self.straight_walk_axis(i,leg)else{return false;};
        let p=&self.people[i];
        let cell=p.path[leg] as usize;
        let next=p.path[leg+1] as usize;
        let road=self.map.road[cell];
        let (dx,dz)=(p.x-target.0,p.z-target.1);
        let forward=dx*outgoing.0+dz*outgoing.1;
        let shoulder=dx*outgoing.1-dz*outgoing.0;
        // Nearly every moving person remains before the next plane.
        // Avoid terrain/cell-walk checks for that ordinary hot case.
        if forward< -0.035||shoulder.abs()>if road{1.75}else{2.9}{return false;}
        if self.map.at(target.0,target.1)!=Some(cell){return false;}
        let Some(at)=self.map.at(p.x,p.z)else{return false;};
        if self.map.road[at]!=road||!self.pedestrian_surface(i,(p.x,p.z),false){return false;}
        let here=self.map.xz(cell);
        let end=self.map.xz(next);
        let now=self.map.xz(at);
        let u=(outgoing.0 as i32,outgoing.1 as i32);
        let delta=(now.0-here.0,now.1-here.1);
        let tiles=delta.0*u.0+delta.1*u.1;
        let limit=((end.0-here.0)*u.0+(end.1-here.1)*u.1).max(0);
        // An arbitrary lawn/apron adjacent to a road is not the same lane.
        // Wait until the person has genuinely rejoined the ordinary corridor.
        if tiles<0||tiles>limit||delta.0*u.1-delta.1*u.0!=0{return false;}
        for j in 0..=tiles {
            let Some(k)=self.map.idx(here.0+u.0*j,here.1+u.1*j)else{return false;};
            if self.map.road[k]!=road||!road&&self.map.is_water(k)
                ||road&&crate::signals::signalized(&self.map,k)&&!(j==tiles&&k==next){return false;}
            if !road&&self.map.building[k]!=0{return false;}
        }
        // Stay on the same genuine sidewalk. The building-side lane may be
        // wider than a hash-selected lane, but never cross the roadway.
        if road {
            if self.pedestrian_roadway((p.x,p.z))||self.pedestrian_roadway(target){return false;}
            let (cx,cz)=self.map.center(at);
            let (tx,tz)=self.map.center(cell);
            let a=(p.x-cx)*outgoing.1-(p.z-cz)*outgoing.0;
            let b=(target.0-tx)*outgoing.1-(target.1-tz)*outgoing.0;
            if a*b<=0.0||a.abs()<3.6{return false;}
        }
        forward<=limit as f32*CELL+CELL*0.5
    }

    /// For a short errand along one uninterrupted frontage, do not cross
    /// twice just to use the default direction-relative pavement. Do not
    /// reinterpret a route through a junction, over grass, or round a turn.
    fn frontage_walk_anchor(&self,i:usize,cell:usize,lane:f32)->Option<(f32,f32)>{
        let p=&self.people[i];
        if !(2..=5).contains(&p.path.len()) || p.act==Act::Shelter{return None;}
        let b=self.b(p.goal)?;
        if b.floors==0 || p.path.last()!=Some(&b.access){return None;}
        let (nx,nz)=DIRS[b.side as usize];
        let (tx,tz)=(nz,-nx); // the sense whose default right side is opposite the door
        let (x,z)=self.map.center(cell);
        if (x-p.x)*nx as f32+(z-p.z)*(nz as f32)<3.6{return None;}
        let (ax,az)=self.map.xz(p.path[0] as usize);
        let (ex,ez)=self.map.xz(b.access as usize);
        let span=(ex-ax)*tx+(ez-az)*tz;
        if !(1..=4).contains(&span) || (ax+span*tx,az+span*tz)!=(ex,ez){return None;}
        let mut prev=-1;
        for &k in &p.path {
            if k as usize>=self.map.road.len(){return None;}
            let (px,pz)=self.map.xz(k as usize);let d=(px-ax)*tx+(pz-az)*tz;
            if d<=prev || d>span || (px,pz)!=(ax+d*tx,az+d*tz){return None;}
            prev=d;
        }
        let mask=if tx!=0{0b1010}else{0b0101};
        for n in 0..=span {
            let k=self.map.idx(ax+tx*n,az+tz*n)?;
            if !self.map.road[k] || self.map.road_mask(k)!=mask{return None;}
        }
        Some((x-nx as f32*lane,z-nz as f32*lane))
    }
    /// Point of the pavement or lawn this person aims for; everybody keeps a line of their own.
    pub(crate) fn footstep(&self, i: usize, leg: usize) -> (f32, f32) {
        let c = &self.people[i];
        let cell = c.path[leg] as usize;
        if self.map.road[cell] {
            // Spread residents across the full walkable width of a zebra.
            // The previous stripe was 0.32 m wide, smaller than two personal
            // body radii. Everybody converged on the same centre point
            // despite having two physically usable shoulder-to-shoulder lanes.
            let here=self.map.xz(cell);
            let adjacent=|k:usize|{
                let there=self.map.xz(k);
                let gap=(here.0-there.0).abs()+(here.1-there.1).abs();
                gap>4||(gap==1&&crate::signals::signalized(&self.map,k))
            };
            let narrow=crate::signals::signalized(&self.map,cell)||leg.checked_sub(1).is_some_and(|j|adjacent(c.path[j] as usize))||c.path.get(leg+1).is_some_and(|&j|adjacent(j as usize));
            // Distribute each resident over the entire useful stripe and
            // keep the same shoulder preference across consecutive anchors.
            // Ordinary pavement permits extra spread; nobody is forced
            // into an identical quantized file of walking positions.
            let fraction=(hash(c.seed)&255) as f32/255.0;
            let lane=if narrow{4.11+fraction*1.44}else{4.03+fraction*1.64};
            if leg>0&&leg+1<c.path.len(){
                let here=self.map.xz(cell);
                let incoming=sign_dir(self.map.xz(c.path[leg-1] as usize),here);
                let outgoing=sign_dir(here,self.map.xz(c.path[leg+1] as usize));
                if incoming==(-outgoing.0,-outgoing.1){
                    let (x,z)=self.map.center(cell);
                    return (x-incoming.1*lane,z+incoming.0*lane);
                }
            }
            if !narrow {if let Some(q)=self.frontage_walk_anchor(i,cell,lane){return q;}}
            let target=self.corner(&c.path,leg,lane);
            // Preserve the authored zebra stripe and existing private lane
            // exactly. Only tighten a genuine paved turning corner whose
            // innermost legacy lane lies on the rounded carriageway.
            if leg>0&&leg+1<c.path.len() {
                let incoming=sign_dir(self.map.xz(c.path[leg-1] as usize),here);
                let outgoing=sign_dir(here,self.map.xz(c.path[leg+1] as usize));
                if incoming.0*outgoing.0+incoming.1*outgoing.1==0.0
                    &&self.pedestrian_roadway(target) {
                    return self.corner(&c.path,leg,lane.max(4.20));
                }
            }
            return target;
        }
        // Per-person *route-relative* offset, not a new random X/Z for
        // every cell. Consecutive lawn waypoints now form a natural line
        // and corners use the same continuous lane. Keep paths dispersed
        // so walkers do not all converge on the centre of a cell.
        let lane=0.55+(hash(c.seed^0x8772_100d)&255) as f32/255.0*1.75;
        self.corner(&c.path,leg,lane)
    }

    fn can_talk(&self, h: Handle) -> bool {
        self.p(h).is_some_and(|p| matches!(p.state, State::Moving | State::Possessed)
            && p.ride == Ride::Foot && p.act != Act::Shelter && p.health > 0.0
            && !self.boarding_vehicle(h)
            && (p.state==State::Possessed || (self.pedestrian_chat_safe((p.x,p.z))
                && !(p.goal!=0&&p.leg as usize>=p.path.len()&&self.b(p.goal).is_some_and(|b|b.floors>0))
                && !self.map.at(p.x,p.z).is_some_and(|cell|self.map.building[cell].checked_sub(1).is_some_and(|slot|self.buildings.get(slot as usize).is_some_and(|b|b.floors>0))))))
    }

    pub(crate) fn valid_talk(&self, a: Handle, b: Handle, until: u32) -> bool {
        if a == b || until <= self.tick || !self.can_talk(a) || !self.can_talk(b) { return false; }
        let (p,q) = (self.p(a).unwrap(),self.p(b).unwrap());
        (0.55..=7.0).contains(&(p.x-q.x).hypot(p.z-q.z)) && self.talks.get(&b).is_some_and(|v| v.0 == a && v.2 == until)
    }

    /// Remove dead, injured, separated, expired or asymmetric conversations, also after loading an old save.
    pub(crate) fn prune_talks(&mut self) {
        let invalid: Vec<_> = self.talks.iter().filter(|(&a,&(b,_,until))| !self.valid_talk(a,b,until)).map(|(&a,_)|a).collect();
        for a in invalid { self.talks.remove(&a); }
    }

    /// Ends the conversation of this person, for both sides.
    pub fn part(&mut self, i: usize) {
        let me = self.ph(i);
        if let Some((other, ..)) = self.talks.remove(&me) {
            if self.talks.get(&other).is_some_and(|v|v.0 == me) { self.talks.remove(&other); }
        }
    }
    /// Stands face to face until the talk is over.
    fn talking(&mut self, i: usize) -> bool {
        let me = self.ph(i);
        let Some(&(other, _, until)) = self.talks.get(&me) else { return false };
        if !self.valid_talk(me,other,until) { self.part(i); return false; }
        let p = self.p(other).unwrap(); let at = (p.x,p.z);
        let c = &mut self.people[i];
        c.heading = (at.0 - c.x).atan2(at.1 - c.z);
        true
    }
    /// Start a nearby conversation, or explicitly end one when b=0 (closing the dialog).
    pub fn greet(&mut self, a: Handle, b: Handle, ticks: u32) -> bool {
        if b == 0 { if self.p(a).is_some() { self.part(slot(a)); return true; } return false; }
        if a == b || ticks == 0 || !self.can_talk(a) || !self.can_talk(b) { return false; }
        let (p,q) = (self.p(a).unwrap(),self.p(b).unwrap());
        if !(0.58..=7.0).contains(&(p.x-q.x).hypot(p.z-q.z)){return false;}
        self.part(slot(a)); self.part(slot(b));
        let until = self.tick.saturating_add(ticks.min(2000));
        self.talks.insert(a, (b, self.tick, until)); self.talks.insert(b, (a, self.tick, until));
        true
    }
    /// Those who come across each other on foot sometimes stop, friends and people in parks more often.
    fn meet(&mut self) {
        if self.tick % 20 != 0 {
            return;
        }
        let mut seen: std::collections::BTreeMap<usize, usize> = Default::default();
        for m in 0..self.movers.len() {
            let i = self.movers[m] as usize;
            let c = &self.people[i];
            if !c.alive || c.state != State::Moving || c.ride != Ride::Foot || c.act == Act::Shelter || c.goal == 0 || c.health < 0.4 || c.hunger > 1.2 || c.energy < 0.2 || self.boarding_vehicle(self.ph(i)) || self.talks.contains_key(&self.ph(i)) {
                continue;
            }
            let Some(cell) = self.map.at(c.x, c.z) else { continue };
            // The old centre-only check missed the arms and corners of
            // signalized crossings. Pairs repeatedly chatted by the kerb
            // during every green phase and could remain there all day.
            if !self.pedestrian_chat_safe((c.x,c.z)){continue;}
            let Some(j) = seen.insert(cell, i) else { continue };
            let p = &self.people[j];
            let gap = (p.x - c.x).hypot(p.z - c.z);
            if !(0.7..3.2).contains(&gap) || self.age(c) < 4.0 || self.age(p) < 4.0 || self.talks.contains_key(&self.ph(j)) {
                continue;
            }
            let heading=(p.x-c.x).atan2(p.z-c.z);
            // A just-ended dialogue leaves the pair precisely facing each
            // other. Give them a chance to walk before they can talk again.
            if (heading-c.heading).cos()>0.9995&&(heading+std::f32::consts::PI-p.heading).cos()>0.9995{continue;}
            let close = c.family != 0 && c.family == p.family || c.home != 0 && c.home == p.home || c.job != 0 && c.job == p.job;
            let commuting=c.goal!=c.place && p.goal!=p.place;
            // An automatic encounter during an errand gets one deterministic
            // opportunity per pair and two simulated hours. Without this,
            // two parallel walkers could restart a chat repeatedly for an
            // entire trip. Park visitors keep their ordinary social routine;
            // manual conversations are not throttled.
            if commuting {
                let (a,b)=(self.ph(i).min(self.ph(j)),self.ph(i).max(self.ph(j)));
                let beat=hash(a^b.rotate_left(13))%60;
                if (self.tick/20)%60!=beat {continue;}
            }
            let odds=if !commuting && c.place==c.goal {0.35}
                else if close {if commuting{0.65}else{0.2}}
                else if commuting {0.35}else{0.05};
            if self.rng.chance(odds) {
                let ticks=if commuting {30+self.rng.below(50) as u32}
                    else {100+self.rng.below(if close{180}else{90}) as u32};
                self.greet(self.ph(i), self.ph(j), ticks);
            }
        }
    }

    /// The first street anchor is outside the park. From the far side
    /// of its paved loop a direct chord to that anchor crosses the raised
    /// island. Follow short chords on the loop, then the authored gate path.
    /// This guide is not a new route node and survives a mid-walk reload.
    fn park_exit_guide(&self,i:usize)->Option<(f32,f32)> {
        let p=&self.people[i];
        let cell=self.map.at(p.x,p.z)?;
        let slot=self.map.building[cell].checked_sub(1)? as usize;
        let b=self.buildings.get(slot)?;
        if !b.alive || self.def(b).style!=crate::catalog::kind::PARK || b.floors!=0
            || p.goal==self.bh(slot) || p.path.first()!=Some(&b.access) {return None;}
        let center=((b.x as f32+0.5*b.w as f32)*CELL,(b.z as f32+0.5*b.d as f32)*CELL);
        let (x,z)=(p.x-center.0,p.z-center.1);
        let (gx,gz)=(b.door.0-center.0,b.door.1-center.1);
        let g=gx.hypot(gz); if g<0.001{return None;}
        let along=(x*gx+z*gz)/g;let side=(x*gz-z*gx)/g;
        if along>=g-0.35 && side.abs()<1.0{return None;}
        let r=x.hypot(z);
        if r<0.01 || (along>0. && side.abs()<0.55) || (along>=6.25 && side.abs()<2.) {return Some(b.door);}
        let (ux,uz)=(x/r,z/r);
        let sign=if side.abs()<0.001 && along<0. {
            if p.seed&1==0{1.}else{-1.}
        }else{side.signum()};
        // Shorten the final chord to the radial gate line; do not switch
        // sides on successive ticks as it approaches the gate.
        let radius=4.8+(p.seed%7) as f32*0.08;
        if along>0. && side.abs()<0.32*r {
            return Some((center.0+radius*gx/g,center.1+radius*gz/g));
        }
        Some((center.0+radius*(0.96*ux-sign*0.28*uz),center.1+radius*(0.96*uz+sign*0.28*ux)))
    }

    /// Time spent in a park or square: from spot to spot, with stops, until it is time to go on.
    fn stroll(&mut self, i: usize, park: Handle) {
        if self.people[i].place != park {
            let act = self.people[i].act;
            let ticks = self.duration(i, act);
            let c = &mut self.people[i];
            (c.place, c.wake) = (park, self.tick + ticks.max(1));
            c.path.clear();
        }
        if self.tick >= self.people[i].wake {
            if self.people[i].act==Act::Walk {self.diary(i).done|=WALKED;}
            else if self.people[i].act==Act::Leisure {self.diary(i).done|=OUTING;}
            let c = &mut self.people[i];
            c.joy = (c.joy + 0.25).min(1.0);
            (c.place, c.goal, c.wake, c.leg) = (0, 0, 0, 0);
            return;
        }
        let Some((x0, z0, w, d)) = self.b(park).map(|b| (b.x as f32 * CELL, b.z as f32 * CELL, b.w as f32 * CELL, b.d as f32 * CELL)) else { return };
        let speed = self.look(i).speed * 0.7;
        let c = &mut self.people[i];
        // Follow the park's ring walk, with slow stops rather than picking random
        // points through benches, playground equipment and the central pond.
        let (mx,mz)=(x0+w*0.5,z0+d*0.5);
        let phase=(self.tick.wrapping_add(c.seed%160))/160;
        let a=((phase as f32*0.65)+(c.seed%628) as f32*0.01).rem_euclid(std::f32::consts::TAU);
        let radius=4.8+(c.seed%7) as f32*0.08;
        let to=(mx+a.cos()*radius,mz+a.sin()*radius);
        let (dx, dz) = (to.0 - c.x, to.1 - c.z);
        let far = dx.hypot(dz);
        if far > 0.3 {
            let (mut nx, mut nz) = (c.x + dx / far * speed.min(far), c.z + dz / far * speed.min(far));
            let (ox, oz) = (nx - mx, nz - mz);
            let r = ox.hypot(oz);
            if r < 3.2 {
                let side = if ox * dz - oz * dx > 0.0 { 1.0 } else { -1.0 };
                (nx, nz) = (c.x - oz / r.max(0.1) * speed * side, c.z + ox / r.max(0.1) * speed * side);
                let (ox, oz) = (nx - mx, nz - mz);
                let k = 3.2 / ox.hypot(oz).max(0.1);
                if k > 1.0 {
                    let (tx, tz) = (mx + ox * k - c.x, mz + oz * k - c.z);
                    let l = tx.hypot(tz).max(0.01);
                    (nx, nz) = (c.x + tx / l * speed.min(l), c.z + tz / l * speed.min(l));
                }
            }
            let from=(c.x,c.z);
            if let Some(next)=self.pedestrian_step(i,(nx,nz),true).filter(|&p|p!=from) {
                let c=&mut self.people[i]; c.heading=(next.0-from.0).atan2(next.1-from.1); (c.x,c.z)=next;
            }
        }
    }

    fn nearby_venues(&mut self,cx:i32,cz:i32,radius:i32)->Vec<usize> {
        let cell=self.map.idx(cx,cz);
        if let Some(list)=cell.and_then(|k|self.admissions.nearby.get(&(k,radius))){return list.clone();}
        let mut unique=BTreeSet::new();
        for dz in -radius..=radius{for dx in -radius..=radius{
            if let Some(k)=self.map.idx(cx+dx,cz+dz).and_then(|k|self.map.building[k].checked_sub(1)){unique.insert(k as usize);}
        }}
        let list:Vec<_>=unique.into_iter().collect();
        if let Some(k)=cell{self.admissions.nearby.insert((k,radius),list.clone());}
        list
    }

    /// Select an available destination using normal civilian access rights.
    pub fn take_cover(&mut self, i: usize, threat: Option<(f32, f32)>) {
        self.refresh_evacuation_index();
        let c=&self.people[i];
        let (me,home,old_goal,seed,was_shelter)=((c.x,c.z),c.home,c.goal,c.seed,c.act==Act::Shelter);
        // Keep an accepted ordinary destination rather than reassigning the
        // same queue every update. Revalidate whenever a new destination is needed.
        if threat.is_none()&&was_shelter&&old_goal!=0&&self.shelter_available(i,old_goal){return;}
        let (cx,cz)=((me.0/CELL) as i32,(me.1/CELL) as i32);
        let far=|a:(f32,f32),b:(f32,f32)|(a.0-b.0).hypot(a.1-b.1);
        self.prepare_crowd();
        let old_inbound=self.inbound_goal(i);
        let mut candidates=self.nearby_venues(cx,cz,13);
        // If all the available public entrances in this neighbourhood are
        // already busy, compare the next blocks before sending still more
        // people to a single door. A private home never becomes public.
        let queued=|h|self.admissions.incoming.get(&h).copied().unwrap_or(0).saturating_sub(u32::from(old_inbound==h));
        if !self.shelter_available(i,home)
            && candidates.iter().any(|&k|{let h=self.bh(k);queued(h)>=32 && self.shelter_available(i,h)})
            && !candidates.iter().any(|&k|{
                let h=self.bh(k);let b=&self.buildings[k];let n=queued(h);
                n<16 && n+(b.occupants as u32)<crowd_capacity(b) && self.shelter_available(i,h)
            }) {
            candidates=self.nearby_venues(cx,cz,26);
        }
        if self.b(home).is_some()&&!candidates.contains(&slot(home)){candidates.push(slot(home));}
        let mut ranked=Vec::new();
        for k in candidates{
            let h=self.bh(k);
            if !self.shelter_available(i,h){continue;}
            let b=&self.buildings[k];
            let incoming=self.admissions.incoming.get(&h).copied().unwrap_or(0).saturating_sub(u32::from(old_inbound==h));
            let load=b.occupants as u32+incoming;
            let cap=crowd_capacity(b);
            if h!=home&&load>=cap{continue;}
            let fill=load as f32/cap as f32;
            let mut cost=far(me,b.door)-if h==home{14.0}else{0.0};
            cost+=65.0*fill*fill+incoming as f32*2.2+(hash(seed^h)%29) as f32*0.3;
            if let Some(at)=threat{
                let gap=far(at,b.door);
                if gap<30.0{continue;}
                cost+=(far(at,me)-gap).max(0.0)*3.0;
            }
            ranked.push((cost,h));
        }
        ranked.sort_unstable_by(|a,b|a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        // If a road/footpath to one candidate no longer exists, try another
        // available venue instead of routing repeatedly into that same door.
        for (_,to) in ranked.into_iter().take(8){
            if was_shelter&&old_goal==to&&self.people[i].goal==to{return;}
            self.go(i,to,Act::Shelter);
            let p=&self.people[i];
            if p.goal==to||p.state==State::Inside&&p.place==to{return;}
        }
        let p=&self.people[i];
        if p.state==State::Moving&&p.ride==Ride::Foot {
            self.clear_destination(i);
            self.people[i].act=Act::Shelter;
        }
    }

    /// The front door in the wall of a house, the same one the rooms are planned around.
    fn planned_entry_layout(&self,b:&Building)->Option<(usize,Option<usize>,bool,usize,usize)> {
        if b.floors == 0 {
            return None;
        }
        let g = b.grid();
        let style = self.def(b).style;
        let solid = |x: usize, z: usize| crate::destruction::shape(style, b.seed, g.nx, g.nz, g.floors, x, 0, z);
        let (mut ax, mut az, mut bx, mut bz) = (g.nx, g.nz, 0, 0);
        for z in 0..g.nz {
            for x in (0..g.nx).filter(|&x| solid(x, z)) {
                (ax, bx, az, bz) = (ax.min(x), bx.max(x), az.min(z), bz.max(z));
            }
        }
        if ax > bx {
            return None;
        }
        let along = bx - ax >= bz - az;
        let (lo, hi, from, to) = if along { (az, bz, ax, bx) } else { (ax, bx, az, bz) };
        let mut line = None;
        if hi - lo >= 2 {
            let mut best = -1.0;
            for l in lo..=hi {
                let mut score = -(l as f32 - (lo + hi + 1) as f32 / 2.0).abs() * 0.1 - if l == lo || l == hi { 0.5 } else { 0.0 };
                score += (from..=to).filter(|&k| if along { solid(k, l) } else { solid(l, k) }).count() as f32;
                if score > best {
                    (best, line) = (score, Some(l));
                }
            }
        }
        let across = b.side % 2 == 0;
        let (n, depth) = if across { (g.nx, g.nz) } else { (g.nz, g.nx) };
        let middle = line.filter(|_| across != along).map_or((if across { ax + bx + 1 } else { az + bz + 1 }) as f32 / 2.0, |l| l as f32);
        let mut best: Option<(f32, usize, usize)> = None;
        for j in 0..n {
            let front = (0..depth).map(|k| if matches!(b.side, 0 | 3) { k } else { depth - 1 - k }).find(|&d| if across { solid(j, d) } else { solid(d, j) });
            let gap = (j as f32 - middle).abs();
            if let Some(d) = front.filter(|_| best.is_none_or(|b| gap < b.0)) {
                best = Some((gap, if across { j } else { d }, if across { d } else { j }));
            }
        }
        let (_,x,z)=best?;
        Some((z*g.nx+x,line,along,from,to))
    }

    pub fn doorstep(&self,b:&Building)->(f32,f32) {
        let Some((entry,_,_,_,_))=self.planned_entry_layout(b)else{return b.door;};
        let g=b.grid();
        let at=g.center(entry%g.nx,0,entry/g.nx,0.0);
        let (dx, dz) = DIRS[b.side as usize];
        (at[0] + dx as f32 * g.sx * 0.5, at[2] + dz as f32 * g.sz * 0.5)
    }

    /// Approach point outside the leaf's plane, shared with the renderer.
    pub fn door_approach(&self,b:&Building)->(f32,f32){
        let (x,z)=self.doorstep(b);
        if b.floors==0{return (x,z);}
        let (dx,dz)=DIRS[b.side as usize];(x+dx as f32*0.7,z+dz as f32*0.7)
    }

    fn wander(&mut self, i: usize) {
        let budget=self.look(i).speed.min(0.234);
        let r = &mut self.rng;
        let (dx, dz) = (r.range(-1.0, 1.0), r.range(-1.0, 1.0));
        let len=dx.hypot(dz);
        if len<=0.0001 {return;}
        let scale=(budget/len).min(1.0);
        let c = &self.people[i];
        let from=(c.x,c.z);
        let (nx, nz)=(c.x+dx*scale,c.z+dz*scale);
        // An idle turn isn't a route across traffic. Keep the tangential
        // component of a step into the kerb where possible; the normal
        // steering solver still has to clear people and cars. Committed
        // crossings, including a stranded walker's exit, use advance().
        let mut desired=(nx,nz);
        if self.pedestrian_roadway(desired) {
            let a=(nx,from.1);let b=(from.0,nz);
            desired=if !self.pedestrian_roadway(a){a}
                else if !self.pedestrian_roadway(b){b}else{return;};
        }
        if self.map.at(desired.0,desired.1).is_some_and(|k|!self.map.is_water(k)&&self.map.building[k]==0) {
            if let Some(next)=self.pedestrian_step(i,desired,false).filter(|&p|p!=from
                && (p.0-from.0).hypot(p.1-from.1)<=budget+0.0002 && !self.pedestrian_roadway(p)) {
                let c=&mut self.people[i];c.heading=(next.0-from.0).atan2(next.1-from.1);
                (c.x,c.z)=next;
            }
        }
    }

    /// Choose a useful neighbouring street from the actual pedestrian
    /// position on ordinary terrain. The graph can be dirty after road edits.
    fn adjacent_route_access(&mut self,k:usize,at:(f32,f32),access:usize)->Option<usize>{
        self.roads.ensure_current(&self.map);
        let goal_net=self.roads.net.get(access).copied().unwrap_or(0);
        let (gx,gz)=self.map.center(access);
        if goal_net==0||!self.walk_cell_open(k)||!self.walk_cell_open(access){return None;}
        (0..4).filter_map(|d|self.map.step(k,d)).filter(|&j|self.map.road[j]&&self.walk_cell_open(j)&&self.roads.net.get(j)==Some(&goal_net))
            .min_by(|&a,&b|{
                let score=|j:usize|{
                    let (x,z)=self.map.center(j);
                    (at.0-x).hypot(at.1-z)+0.2*(x-gx).hypot(z-gz)
                };
                score(a).total_cmp(&score(b)).then(a.cmp(&b))
            })
    }

    /// Sends a person to a building along the streets.
    pub fn go(&mut self, i: usize, to: Handle, act: Act) {
        self.refresh_evacuation_index();
        if self.indoor_journeys.get(&self.ph(i)).is_some_and(|j|j.phase==3) {return;}
        if !self.allowed_destination(i,to,act) { return; }
        let Some(access) = self.b(to).map(|b| b.access as usize) else { return };
        if self.people[i].ride==Ride::Car && !self.cancel_drive(i) { return; }
        self.part(i);
        let old_inbound=self.inbound_goal(i);
        let (inside, place) = (self.people[i].state == State::Inside, self.people[i].place);
        if inside && place == to {
            // If an errand is cancelled mid-descent, reverse the same route,
            // preserving the citizen's fractional position rather than jumping.
            let me=self.ph(i);
            let journey=self.indoor_journeys.get(&me).copied();
            let bell=(act==Act::Study).then(||self.tick.saturating_add(self.school_ticks_left(i)));
            if bell.is_some_and(|b| b<=journey.filter(|j|j.phase==1).map_or(self.tick,|j|j.end.max(self.tick))) { return; }
            if let Some(j)=journey.filter(|j|j.phase==2){
                let from=j.progress(self.tick);let end=self.tick+((self.indoor_time(place,j.floor) as f32*(1.0-from)).ceil() as u32).max(4);
                if bell.is_some_and(|b|b<=end) {return;}
                self.release_exit_slot(i);
                if j.start!=j.end{self.change_preparation(self.people[i].goal,0);}
                self.indoor_journeys.insert(me,IndoorJourney{phase:1,start:self.tick,end,from,floor:j.floor});
            }
            // Changing a task at home must not remove/reinsert the resident at the entrance.
            let old=self.people[i].act;
            if old != act {
                if let Some(b)=self.b_mut(place) {
                    if old==Act::Work {b.on_duty=b.on_duty.saturating_sub(1);}
                    if act==Act::Work {b.on_duty+=1;}
                }
            }
            let mut ticks=self.duration(i,act);
            if matches!(act,Act::Cook|Act::Wash|Act::Bathe|Act::Clean|Act::Dishes|Act::Read|Act::Relax|Act::Laundry|Act::Plants|Act::Phone) {
                ticks+=self.b(place).map_or(25,|b|24+(b.w as u32+b.d as u32)*8);
            }
            let end=self.indoor_journeys.get(&self.ph(i)).filter(|j|j.phase==1).map_or(self.tick,|j|j.end.max(self.tick));
            let c=&mut self.people[i]; c.act=act;c.goal=0;c.leg=0;c.since=self.tick;
            self.schedule(i,bell.unwrap_or_else(||end.saturating_add(ticks.max(1))));
            return;
        }
        // Repeated decisions cannot bypass an in-progress exit.
        if inside && self.people[i].goal==to && self.indoor_journeys.get(&self.ph(i)).is_some_and(|j|j.phase==2&&j.end>self.tick){return;}
        // The citizen is still in the building during the descent; only the door crossing changes occupancy.
        if inside && self.b(place).is_some_and(|b|b.floors>0) && self.people[i].goal != to {
            self.start_exit(i,to,act,false,0);
            return;
        }
        let from=if inside{self.b(place).map(|b|b.access as usize)}else{self.walk_origin(i)};
        let here=self.map.at(self.people[i].x,self.people[i].z).filter(|&k|self.walk_cell_open(k));
        let start=here.or(from).filter(|&k|self.walk_cell_open(k));
        // Across nearby terrain for leisure, along the connected street
        // network for long commutes. Every connector starts in the real cell.
        let near=start.is_some_and(|a|{
            let(a,b)=(self.map.xz(a),self.map.xz(access));
            (a.0-b.0).abs()+(a.1-b.1).abs()<26
        });
        let lawns=near&&(matches!(act,Act::Leisure|Act::Walk|Act::Shelter)||self.people[i].seed%3==0);
        let pos=(self.people[i].x,self.people[i].z);
        let path=start.and_then(|a|self.plan_walk(a,access,pos,lawns,None))
            .map(|p|self.walking_path(p)).unwrap_or_default();
        if path.is_empty() {
            self.clear_destination(i);
            if inside {
                if self.indoor_journeys.get(&self.ph(i)).is_some_and(|j|j.phase==2 && j.end<=self.tick) {self.exit_to_street(i,false);}
                else {self.schedule(i,self.tick+120+(self.people[i].seed%90));}
            }
            return;
        }
        if !self.cancel_drive(i) { return; }
        self.leave(i);
        let cells: i32 = path
            .windows(2)
            .map(|w| {
                let (a, b) = (self.map.xz(w[0] as usize), self.map.xz(w[1] as usize));
                (a.0 - b.0).abs() + (a.1 - b.1).abs()
            })
            .sum();
        let was_moving = !inside;
        self.release_lane(i);
        let c = &mut self.people[i];
        c.state = State::Moving;
        c.place = 0;
        c.goal = to;
        c.act = act;
        c.path = path;
        c.leg = 0;
        c.waited = 0;
        c.ride = Ride::Foot;
        self.change_admission(old_inbound,to);
        if !matches!(act,Act::Shelter|Act::Walk) {
            self.start_drive(i, place, to, cells);
        }
        if !was_moving {
            self.movers.push(i as u32);
        }
    }

    /// Steps out of the front door on the errand chosen upstairs.
    fn depart(&mut self, i: usize) {
        const ACTS: [Act; 23] = [Act::Home, Act::Sleep, Act::Work, Act::Eat, Act::Shop, Act::Leisure, Act::Study, Act::Heal, Act::Shelter, Act::Repair, Act::Build, Act::Visit,Act::Cook,Act::Wash,Act::Bathe,Act::Clean,Act::Dishes,Act::Read,Act::Relax,Act::Laundry,Act::Plants,Act::Walk,Act::Phone];
        let (to, act) = (self.people[i].goal, ACTS[self.people[i].leg as usize % ACTS.len()]);
        if self.b(to).is_some()&&self.allowed_destination(i,to,act) {
            self.go(i, to, act);
        } else {
            self.exit_to_street(i,false);
            self.decide(i);
        }
    }

    fn arrive(&mut self, i: usize, to: Handle, door: (f32, f32)) {
        let act = self.people[i].act;
        let available = self.b(to).is_some_and(|b| b.progress >= 1.0 && b.fire <= 0.0 && b.integrity() >= 0.55 && (!matches!(act, Act::Shop|Act::Eat|Act::Study) || to == self.people[i].home || self.open_now(b)));
        if !(available||act==Act::Build)||!self.allowed_destination(i,to,act){
            self.hosts.remove(&self.ph(i));self.clear_destination(i);return;
        }
        if self.b(to).is_some_and(|b|b.floors>0){
            let counted_visitor=matches!(act,Act::Shelter|Act::Visit)&&self.people[i].home!=to;
            if counted_visitor&&self.b(to).is_some_and(|b|b.occupants as u32>=crowd_capacity(b)){
                self.hosts.remove(&self.ph(i));self.clear_destination(i);return;
            }
            if !self.door_clear(to){return;}
        }
        let mut ticks = self.duration(i, act);
        if act==Act::Study {
            // Stairs consume class time, not extra time after dismissal.
            // Do not admit a pupil who would miss the entire lesson.
            let walk=if self.b(to).is_some_and(|b|b.floors>0) {
                let floor=self.indoor_floor(i,to); self.indoor_time(to,floor)
            }else{0};
            if ticks<=walk {self.clear_destination(i);return;}
            ticks-=walk;
        }
        self.enter(i, to, door, act, ticks);
        if self.b(to).is_some_and(|b|b.floors>0 && b.progress>=1.0) {self.start_entry(i,to);}
        else{self.change_admission(to,0);}
    }

    fn duration(&mut self, i: usize, act: Act) -> u32 {
        let h = self.hour_ticks() as f32;
        let hour = self.hour();
        let c = &self.people[i];
        let hours = match act {
            Act::Work => {
                let into = (hour - self.work_start(i)).rem_euclid(24.0);
                if into < 8.0 { 8.0 - into } else { 1.0 }
            }
            Act::Study => return self.school_ticks_left(i),
            Act::Sleep => ((1.0 - c.energy) / 0.125).clamp(1.0, 10.0),
            Act::Home => self.rng.range(0.5, 1.5),
            Act::Eat => 0.6,
            Act::Shop => 0.4,
            Act::Leisure | Act::Visit => self.rng.range(1.0, 2.5),
            Act::Heal => 4.0,
            Act::Shelter => 0.35 + self.schedule_fraction(i, 0x7dea_3141, true) * 0.8,
            Act::Build => 2.0,
            Act::Repair => 1.0,
            Act::Cook => 0.28,
            Act::Wash => 0.12,
            Act::Bathe => 0.35,
            Act::Clean => 0.45,
            Act::Dishes => 0.16,
            Act::Read => 0.55,
            Act::Relax => 0.75,
            Act::Laundry => 0.3,
            Act::Plants => 0.15,
            Act::Walk => 1.2 + (c.seed % 9) as f32 * 0.09,
            Act::Phone => 0.28+(c.seed%5) as f32*0.045,
        };
        (hours * h) as u32
    }

    fn update_needs(&mut self, i: usize) {
        let hour = self.hour_ticks() as f32;
        let rad = {
            let c = &self.people[i];
            self.map.at(c.x, c.z).map_or(0, |k| self.map.radiation[k]) as f32 / 255.0
        };
        let c = &mut self.people[i];
        let dt = (self.tick.saturating_sub(c.since)) as f32 / hour;
        c.since = self.tick;
        let asleep = c.act == Act::Sleep && c.state == State::Inside;
        c.energy = (c.energy + dt * if asleep { 0.125 } else { -0.045 }).clamp(0.0, 1.0);
        c.hunger += dt * if asleep { 0.03 } else { 0.05 };
        c.joy = (c.joy - dt * 0.008).clamp(0.0, 1.0);
        c.health -= rad * dt * 0.05 + (c.hunger - 2.0).max(0.0) * dt * 0.01;
        if c.hunger < 1.0 {
            c.health = (c.health + dt * 0.002).min(1.0);
        }
    }

    /// Hygiene is restored by actual completed washing, then decays with time.
    pub fn hygiene(&self,i:usize)->f32 {
        let r=self.routines.get(i).copied().unwrap_or_default();
        let hours=self.tick.saturating_sub(r.washed_at.max(r.bathed_at).max(START_TICK)) as f32/self.hour_ticks() as f32;
        (1.0-hours/24.0).clamp(0.0,1.0)
    }
    fn diary(&mut self,i:usize)->&mut Routine {
        let day=self.day();
        if self.routines.len()<self.people.len(){self.routines.resize(self.people.len(),Routine::default());}
        let r=&mut self.routines[i];
        if r.day!=day {r.day=day;r.done=0;r.prepared=false;}
        r
    }
    fn finish_activity(&mut self, i: usize) {
        self.update_needs(i);
        let (act, place, me_city) = (self.people[i].act, self.people[i].place, self.people[i].city);
        match act {
            Act::Work => self.pay_shift(i, place),
            Act::Build => {
                let wage = self.city_pays(me_city, WAGE * 0.25);
                self.people[i].money += wage;
            }
            Act::Repair => self.mend_glass(place),
            Act::Eat => {
                let role = self.b(place).map(|b| self.def(b).role);
                if role == Some(Role::Meal) {
                    self.buy(i, place, FOOD, 1.0, 2.2);
                } else {
                    self.share_meals(i);
                    let c = &mut self.people[i];
                    let n = (c.hunger / 0.5).ceil().min(c.meals as f32);
                    c.meals -= n as u8;
                    c.hunger = (c.hunger - n * 0.5).max(0.0);
                    if n>0.0 && place==c.home { let r=self.diary(i);r.prepared=false;r.dishes=true; }
                }
            }
            Act::Cook => {self.diary(i).prepared=true;}
            Act::Wash => {let flag=if self.hour()<14.0 {AM_WASH}else{PM_WASH};let now=self.tick;let r=self.diary(i);r.done|=flag;r.washed_at=now;}
            Act::Bathe => {let now=self.tick;let r=self.diary(i);r.done|=BATH;r.bathed_at=now;self.people[i].joy=(self.people[i].joy+0.05).min(1.0);}
            Act::Clean => {self.diary(i).done|=CLEAN;self.people[i].joy=(self.people[i].joy+0.035).min(1.0);}
            Act::Dishes => {self.diary(i).dishes=false;}
            Act::Read => {self.diary(i).done|=READ;let c=&mut self.people[i];c.skill=(c.skill+0.001).min(2.0);c.joy=(c.joy+0.045).min(1.0);}
            Act::Relax => {self.diary(i).done|=RELAX;self.people[i].joy=(self.people[i].joy+0.1).min(1.0);}
            Act::Laundry => {self.diary(i).done|=LAUNDRY;}
            Act::Plants => {self.diary(i).done|=PLANTS;}
            Act::Walk => {self.diary(i).done|=WALKED;}
            Act::Phone => {self.diary(i).done|=PHONE;self.people[i].joy=(self.people[i].joy+0.055).min(1.0);}

            Act::Shop if self.b(place).is_some_and(|b| self.def(b).style == crate::traffic::DEALER) => self.buy_vehicle(i, place),
            Act::Shop => {
                let c = &self.people[i];
                let want = self.grocery_target(i) as f32 - c.meals as f32;
                self.buy(i, place, FOOD, want.max(0.0), 1.25);
                if self.people[i].money > 200.0 {
                    self.buy(i, place, GOODS, 1.0, 1.25);
                }
            }
            Act::Leisure => {
                self.diary(i).done|=OUTING;
                self.people[i].joy = (self.people[i].joy + 0.25).min(1.0);
                self.buy(i, place, SERVICE, 1.0, 1.0);
            }
            Act::Visit => {
                self.diary(i).done|=OUTING;
                self.people[i].joy = (self.people[i].joy + 0.3).min(1.0);
                let me = self.ph(i);
                if let Some(h) = self.hosts.remove(&me).and_then(|h| self.p_mut(h)) {
                    h.joy = (h.joy + 0.1).min(1.0);
                }
            }
            Act::Study => self.people[i].skill = (self.people[i].skill + 0.002).min(2.0),
            Act::Heal => {
                let lit = self.b(place).is_some_and(|b| b.powered);
                // The meal is provided at the actual hospital, not drawn
                // from the visitor's registered home-city warehouse.
                let meal_city = self.b(place).map(|b| b.city)
                    .filter(|&city| city != 0 && self.cities.get(city as usize-1).is_some_and(|c|c.alive))
                    .unwrap_or(me_city);
                let c = &mut self.people[i];
                c.health = (c.health + if lit { 0.35 } else { 0.12 }).min(1.0);
                let want = (c.hunger / 0.5).floor().min(4.0);
                let fed = self.food_aid(meal_city, want) as f32;
                self.people[i].hunger = (self.people[i].hunger - fed * 0.5).max(0.0);
            }
            _ => {}
        }
        if self.people[i].health <= 0.0 {
            return self.kill(i);
        }
        let day = self.day();
        if self.people[i].day != day {
            self.people[i].day = day;
            self.daily(i, me_city);
        }
    }

    // ---- choosing what to do --------------------------------------------------------------

    fn stay(&mut self, i: usize, act: Act) {
        let place = self.people[i].place;
        if self.people[i].state == State::Inside && self.b(place).is_some() {
            self.go(i, place, act);
        }
    }

    fn pick(&mut self, i: usize, role: Role) -> Handle {
        let preferred=self.pick_preferred(i,role);
        if role!=Role::Shop||preferred==0{return preferred;}
        self.choose_grocer(i,preferred, false)
    }

    /// Keep a shopper's usual choice while the venue has room. Once
    /// committed visitors occupy a full service batch, compare walking
    /// distance plus estimated waiting time across usable grocers.
    fn choose_grocer(&mut self,i:usize,preferred:Handle,walking:bool)->Handle{
        self.prepare_crowd();
        let load=|w:&World,h:Handle,b:&Building|{
            let incoming=w.admissions.incoming.get(&h).copied().unwrap_or(0);
            let preparing=w.admissions.preparing.get(&h).copied().unwrap_or(0);
            (b.occupants as u32+incoming+preparing)
                .saturating_sub(u32::from(w.people[i].goal==h && w.people[i].place!=h))
        };
        let Some(old)=self.b(preferred)else{return preferred;};
        if self.def(old).style==crate::traffic::DEALER || self.def(old).role!=Role::Shop
            || load(self,preferred,old)<crowd_capacity(old){return preferred;}
        let access=old.access as usize;
        self.roads.ensure_current(&self.map);
        let net=self.roads.net.get(access).copied().unwrap_or(0);
        // Switching to an alternate is optional; never trade a valid
        // committed route for an unverified crossing of a river or island.
        if net==0{return preferred;}
        let p=&self.people[i];
        let Some(city)=self.cities.get(p.city.wrapping_sub(1) as usize)else{return preferred;};
        let price=city.price[FOOD];
        if city.stock[FOOD]<1. || !price.is_finite() || price<=0.
            || p.money<(price*1.25)as f64*1.05 || p.meals>=self.grocery_target(i) {return preferred;}
        let origin=if p.state==State::Inside {self.b(p.place).map(|b|b.access as usize)}
            else {self.map.at(p.x,p.z)};
        let Some(origin)=origin else{return preferred;};
        let on_net=|k:usize|self.map.road[k] && self.roads.net.get(k)==Some(&net);
        let connected=if let Some(lot)=self.map.building[origin].checked_sub(1) {
            self.buildings.get(lot as usize).is_some_and(|b|b.alive&&on_net(b.access as usize))
        } else {on_net(origin) || !self.map.road[origin] && !self.map.is_water(origin)
            && (0..4).any(|d|self.map.step(origin,d).is_some_and(on_net))};
        let walk_rate=WALK;
        let service_ticks=self.hour_ticks() as f32*0.4;
        let cost=|h:Handle,b:&Building|{
            let cap=crowd_capacity(b);
            let n=load(self,h,b);
            let distance=(p.x-b.door.0).hypot(p.z-b.door.1);
            let wait=n as f32 * (service_ticks/cap as f32).max((ENTRY_GAP+EXIT_GAP) as f32);
            distance+wait*walk_rate
        };
        let preferred_cost=cost(preferred,&self.buildings[slot(preferred)]);
        let mut best=preferred;let mut best_cost=preferred_cost;
        for &id in &city.buildings{
            let b=&self.buildings[id as usize];let h=self.bh(id as usize);
            if h==preferred||!b.alive||b.progress<1.||self.def(b).role!=Role::Shop
                ||self.def(b).style==crate::traffic::DEALER||b.integrity()<0.55||!self.open_now(b)
                ||self.unsafe_destination(h,b,Act::Shop)||self.civilian_venue_closed(h,b)
                ||self.roads.net.get(b.access as usize)!=Some(&net){continue;}
            let score=cost(h,b);
            if score<best_cost && (connected||self.map.detour(origin,b.access as usize,1,2).is_some()){
                best=h;best_cost=score;
            }
        }
        // A shopper already waiting only leaves for a materially shorter
        // outing, not for minor differences that swap every simulation tick.
        if walking && preferred_cost-best_cost<service_ticks*walk_rate{return preferred;}
        best
    }

    fn pick_preferred(&mut self, i: usize, role: Role) -> Handle {
        let p = &self.people[i];
        let Some(c) = self.cities.get(p.city.wrapping_sub(1) as usize) else { return 0 };
        // Small settlements distribute errands across their few businesses instead of
        // everyone converging on the same nearest building and starving the others of trade.
        if self.frontier && c.stats.people < 3000 {
            let n = c.buildings.len(); if n == 0 { return 0; }
            let start = self.rng.below(n);
            for k in 0..n {
                let j = c.buildings[(start+k)%n] as usize;
                let b = &self.buildings[j];
                if b.alive && self.def(b).role == role && self.def(b).style != crate::traffic::DEALER && b.progress >= 1.0 && b.fire <= 0.0 && self.open_now(b) && !self.civilian_venue_closed(self.bh(j),b) {return self.bh(j);}
            }
            return 0;
        }
        c.buildings.iter().filter_map(|&j| {
            let b = self.buildings.get(j as usize)?;
            let d = self.def(b);
            if !b.alive || d.role != role || d.style == crate::traffic::DEALER || b.progress < 1.0 || b.fire > 0.0 || b.integrity() < 0.55 || !self.open_now(b) || self.civilian_venue_closed(self.bh(j as usize),b) { return None; }
            let distance = (p.x-b.door.0).hypot(p.z-b.door.1);
            let crowd = b.occupants.saturating_sub(b.on_duty) as f32 / (b.w as f32 * b.d as f32 * b.floors.max(1) as f32).max(1.0);
            let score = distance + crowd * 8.0 + (hash(p.seed ^ j) % 31) as f32 * 0.5;
            Some((score, self.bh(j as usize)))
        }).min_by(|a,b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1))).map_or(0, |v|v.1)
    }

    /// Works that never stop: stations and services, and every third big plant.
    pub fn runs_nights(&self, b: &Building) -> bool {
        let d = self.def(b);
        d.round_the_clock || matches!(d.style, 6 | 8 | 20) && b.seed % 3 == 0
    }
    pub fn open_now(&self, b: &Building) -> bool {
        let hour = self.hour();
        self.runs_nights(b)
            || match self.def(b).role {
                Role::Shop => (7.0..22.0).contains(&hour),
                Role::Meal => (7.0..23.0).contains(&hour),
                Role::School => (7.0..17.0).contains(&hour),
                Role::Producer | Role::Government => (6.5..19.0).contains(&hour),
                _ => true,
            }
    }
    /// The last one to leave turns the key.
    pub fn locked(&self, b: &Building) -> bool {
        b.progress >= 1.0 && b.occupants == 0 && self.def(b).housing == 0 && b.floors > 0 && !self.open_now(b)
    }

    /// Who keeps the household this person belongs to.
    pub fn head(&self, i: usize) -> Handle {
        let mut i = i;
        for _ in 0..3 {
            let c = &self.people[i];
            if self.age(c) >= 25.0 {
                break;
            }
            let Some(p) = [c.mother, c.father].into_iter().find(|&h| self.p(h).is_some_and(|p| p.home == c.home)) else { break };
            i = slot(p);
        }
        let (c, me) = (&self.people[i], self.ph(i));
        if self.p(c.spouse).is_some_and(|p| p.home == c.home) { me.min(c.spouse) } else { me }
    }

    /// The flat of a family. A new household takes an empty one; when there is none it moves in with friends.
    pub fn flat(&mut self, i: usize) -> u16 {
        let (home, head) = (self.people[i].home, self.head(i));
        let Some(b) = self.b(home) else { return 0 };
        if let Some(&(h, k)) = self.flats.get(&head) {
            if h == home {
                return k;
            }
        }
        let c = &self.people[i];
        let kin = [self.ph(i), c.spouse, c.mother, c.father].into_iter().find_map(|h| self.flats.get(&h).filter(|f| f.0 == home && h != 0));
        if let Some(&flat) = kin {
            self.flats.insert(head, flat);
            return flat.1;
        }
        let n = if self.def(b).style == 0 { 1 } else { b.floors as u16 * b.w as u16 * b.d as u16 };
        let gone: Vec<Handle> = self.flats.iter().filter(|(&h, v)| v.0 == home && self.p(h).is_none_or(|p| p.home != home)).map(|(&h, _)| h).collect();
        for h in gone {
            self.flats.remove(&h);
        }
        let taken: std::collections::BTreeSet<u16> = self.flats.values().filter(|v| v.0 == home).map(|v| v.1).collect();
        let first = (hash(head) % n.max(1) as u32) as u16;
        let k = (0..n).map(|k| (first + k) % n).find(|k| !taken.contains(k)).unwrap_or(first);
        self.flats.insert(head, (home, k));
        k
    }

    /// Everybody has a few friends of about the same age for life.
    pub fn friends(&self, i: usize) -> Vec<Handle> {
        let (c, n) = (&self.people[i], self.people.len());
        let age = self.age(c);
        let key = c.seed;
        let mut friends=Vec::with_capacity(4);
        if n<2 {return friends;}
        for k in 0..48u32 {
            let j=hash(key^k.wrapping_mul(0x9e37)) as usize%n;
            if j==i {continue;}
            let p=&self.people[j];
            if p.alive&&p.state!=State::Corpse&&p.health>0.0&&p.city==c.city&&p.home!=c.home&&(self.age(p)-age).abs()<11.0 {
                let h=self.ph(j);
                if !friends.contains(&h) {friends.push(h);}
                if friends.len()==4 {break;}
            }
        }
        friends
    }

    /// What this person wants from life right now; what has been reached makes room for the next thing.
    pub fn aim(&self, i: usize) -> &'static str {
        let c = &self.people[i];
        let age = self.age(c);
        if c.home == 0 { return "home"; }
        if age < 6.0 { return "play"; }
        if age < 18.0 { return "school"; }
        if age >= 65.0 { return "rest"; }
        if c.job == 0 { return "job"; }
        for k in 0..5 {
            match (c.seed / 7 + k) % 5 {
                0 if !c.has_car => return "car",
                1 if c.spouse == 0 => return "love",
                1 if c.children == 0 && age < 42.0 => return "child",
                2 if c.money < 3000.0 => return "money",
                3 if c.skill < 1.7 => return "skill",
                4 => return "friends",
                _ => {}
            }
        }
        "money"
    }

    /// Stable individual schedules, derived from the saved resident seed.
    /// No per-frame randomness, extra save fields or shared city-wide clocks.
    fn schedule_fraction(&self, i: usize, salt: u32, daily: bool) -> f32 {
        let day = if daily { (self.day() as u32).wrapping_mul(0x9e37_79b9) } else { 0 };
        (hash(self.people[i].seed ^ salt ^ day) >> 8) as f32 / 16_777_216.0
    }

    fn work_start(&self, i: usize) -> f32 {
        let shift=self.people[i].shift as f32;
        if self.frontier { return shift; }
        // Flexible starts around the existing shift, rather than everyone
        // making the same decision when the clock reaches the integer hour.
        shift - 0.35 + self.schedule_fraction(i, 0x340b_2c65, false) * 1.3
    }

    fn school_start(&self, i: usize) -> f32 {
        if self.frontier { 7.0 } else { 7.0 + self.schedule_fraction(i, 0xb437_1acf, false) * 1.5 }
    }

    fn school_end(&self, i: usize) -> f32 {
        14.0 + self.schedule_fraction(i, 0x1863_4ab1, false) * 0.8
    }

    /// An absolute dismissal tick; an early arrival and a later one share
    /// the same bell. Use the full day length even when not divisible by 24.
    fn school_ticks_left(&self,i:usize)->u32 {
        let day=self.cfg.day_ticks;
        let bell=(self.school_end(i) as f64 * day as f64 / 24.).ceil() as u32;
        bell.saturating_sub(self.tick%day)
    }

    pub fn on_shift(&self, i: usize) -> bool {
        let c = &self.people[i];
        c.job != 0 && (self.hour() - self.work_start(i)).rem_euclid(24.0) < 7.0 && !self.activity_closed(c.job,Act::Work)
    }

    /// Food outings are chosen from businesses that are actually open and
    /// affordable. They never require a global scan: the city's market stock
    /// and price are authoritative for both grocers and restaurants.
    fn food_outing(&mut self,i:usize)->Option<(Handle,Act)> {
        let p=&self.people[i];
        let city=self.cities.get(p.city.checked_sub(1)? as usize)?;
        if city.stock[FOOD]<1.0 {return None;}
        let price=city.price[FOOD];
        if !price.is_finite()||price<=0.0 {return None;}
        let money=p.money;
        let needs_groceries=p.meals<self.grocery_target(i);
        // A resident in a hurry or without a kitchen prefers a meal if
        // affordable. Save-minded households usually buy groceries instead.
        // Frontier residents keep their wealth-based venue preference, but
        // reject the same empty or unaffordable baskets as established towns.
        let meal_first=money>60.0 && (self.frontier||p.home==0||p.hunger>=0.95||self.aim(i)!="money");
        let order=if meal_first {[Role::Meal,Role::Shop]}else{[Role::Shop,Role::Meal]};
        for role in order {
            // The shopping task buys only up to the household's desired
            // pantry target. Choosing a shop with no room to buy anything
            // strands hungry residents in repeated empty grocery trips.
            if role==Role::Shop && !needs_groceries {continue;}
            let markup=if role==Role::Meal {2.2}else{1.25};
            if money<(price*markup) as f64*1.05 {continue;}
            let to=self.pick(i,role);
            if to!=0 {return Some((to,if role==Role::Meal{Act::Eat}else{Act::Shop}));}
        }
        None
    }
    /// Pick a real, available friend for a visit. Ranking is cheap because
    /// friends() returns at most four handles, and closer hosts avoid long,
    /// repetitive cross-city errands. No invitation is fabricated.
    fn social_host(&self,i:usize)->Option<Handle> {
        let me=&self.people[i];
        self.friends(i).into_iter().filter_map(|h|{
            let p=self.p(h)?;
            let b=self.b(p.home)?;
            if p.state!=State::Inside||p.place!=p.home||p.goal!=0||!matches!(p.act,Act::Home|Act::Read|Act::Relax|Act::Phone)
                || b.fire>0.0||b.integrity()<0.55||b.occupants as u32>=crowd_capacity(b) {return None;}
            let distance=(me.x-b.door.0).hypot(me.z-b.door.1);
            let score=distance+(hash(me.seed^p.seed^(self.day() as u32))%47) as f32;
            Some((h,score))
        }).min_by(|a,b|a.1.total_cmp(&b.1).then(a.0.cmp(&b.0))).map(|v|v.0)
    }

    fn decide(&mut self, i: usize) {
        if self.people[i].state != State::Inside {
            self.update_needs(i);
            if self.people[i].health <= 0.0 {
                return self.kill(i);
            }
        }
        let city = self.people[i].city;
        let age = self.age(&self.people[i]);
        let hour = self.hour();
        let alarm = self.cities.get(city.wrapping_sub(1) as usize).is_some_and(|c| c.alarm > self.tick);

        if self.b(self.people[i].home).is_none() {
            self.people[i].home = 0;
            self.find_home(i);
        }
        if self.b(self.people[i].job).is_none() {
            self.people[i].job = 0;
            if (18.0..65.0).contains(&age) {
                self.find_job(i);
            }
        }
        let (home, job) = (self.people[i].home, self.people[i].job);
        let home=if self.b(home).is_some_and(|b|b.fire<=0.0 && b.integrity()>=0.55)&&self.home_floor_available(i,home) {home} else {0};
        if self.people[i].hunger > 0.5 {
            self.share_meals(i);
        }
        let c = &self.people[i];
        let (hunger, energy, joy, health, meals, money) = (c.hunger, c.energy, c.joy, c.health, c.meals, c.money);
        let soldier = self.b(job).is_some_and(|b| matches!(self.def(b).role, Role::Barracks | Role::AirDefense | Role::DroneBase));
        if alarm && !soldier {
            if self.people[i].state==State::Inside{
                let place=self.people[i].place;
                if self.allowed_destination(i,place,Act::Shelter){return self.stay(i,Act::Shelter);}
                self.take_cover(i,None);
                if self.people[i].goal==0&&self.b(place).is_some_and(|b|b.floors>0){
                    self.start_exit(i,0,Act::Shelter,false,0);
                }
                return;
            }
            if self.people[i].act!=Act::Shelter||self.people[i].goal==0||!self.shelter_available(i,self.people[i].goal){self.take_cover(i,None);}
            return;
        }
        if health < 0.5 {
            let to = self.pick(i, Role::Hospital);
            if to != 0 {
                return self.go(i, to, Act::Heal);
            }
        }
        if hunger > 0.5 {
            if meals > 0 && home != 0 && (hunger < 1.0 || self.people[i].place == home) {
                let prepared=self.diary(i).prepared;
                // Cooking is a real timed task, then the resident sits down and eats.
                let act=if !prepared && age>=12.0 && hunger<1.15 && energy>0.18 && !self.on_shift(i) {Act::Cook}else{Act::Eat};
                return self.go(i, home, act);
            }
            if age>=12.0 {
                if let Some((to,act))=self.food_outing(i) {
                    return self.go(i,to,act);
                }
            }
            // A resident already has a meal at home. If no worthwhile
            // outing is available, eat it instead of delaying hunger.
            if meals>0 && home!=0 {return self.go(i,home,Act::Eat);}
        }
        if self.frontier && (18.0..65.0).contains(&age) && energy > 0.25 && hunger < 1.2
            && (job == 0 || (self.on_shift(i) && self.b(job).is_some_and(|b| b.kind == kind::BUILDERS))) {
            if let Some(c) = self.cities.get(city.wrapping_sub(1) as usize) {
                let site = c.buildings.iter().filter(|&&j| {
                    let b = &self.buildings[j as usize];
                    b.progress < 1.0 && b.fire <= 0.0 && b.occupants < 6
                }).min_by_key(|&&j| (self.buildings[j as usize].occupants, (j ^ i as u32) % 17));
                if let Some(&j) = site { return self.go(i, self.bh(j as usize), Act::Build); }
            }
        }
        if !self.frontier && home != 0 && energy < 0.12 { return self.go(i, home, Act::Sleep); }
        let school_start=self.school_start(i);
        let school_age=(6.0..18.0).contains(&age);
        let commute_soon=(job!=0 && (self.work_start(i)-hour).rem_euclid(24.0)<1.25 && !self.activity_closed(job,Act::Work))
            || (school_age && hour>=6.0 && hour<school_start);
        if self.on_shift(i) {
            return self.go(i, job, Act::Work);
        }
        if !alarm && hunger < 0.75 && energy > 0.35 && health > 0.65 && self.visit_dealer(i) { return; }
        // Small children go wherever their parents go for a walk.
        if (2.0..13.0).contains(&age) && (!school_age || !(school_start..13.0).contains(&hour)) && self.diary(i).done&WALKED==0 {
            let kin = [self.people[i].mother, self.people[i].father];
            let walk = kin.iter().filter_map(|&h| self.p(h)).find(|p| matches!(p.act,Act::Leisure|Act::Walk) && p.home == home && p.goal != 0).map(|p| p.goal);
            if let Some(to) = walk.filter(|&to| self.b(to).is_some_and(|b| self.def(b).role == Role::Park)) {
                return self.go(i, to, Act::Walk);
            }
        }
        if school_age && (school_start..13.0).contains(&hour) {
            let to = self.pick(i, Role::School);
            if to != 0 {
                return self.go(i, to, Act::Study);
            }
        }
        if home != 0 && (energy < 0.25 || energy < 0.8 && !(6.5..22.0).contains(&hour)) {
            return self.go(i, home, Act::Sleep);
        }
        // Stock-up trips have individual times. An actually empty cupboard or
        // hunger is never delayed by the convenience schedule.
        let shop_time=8.0+self.schedule_fraction(i,0x6b1b_d17e,true)*11.0;
        let shop_ready=self.frontier||home==0||meals<=2||(!commute_soon&&hour>=shop_time);
        let stocked=self.cities.get(city.wrapping_sub(1) as usize).is_some_and(|c|
            c.stock[FOOD]>=1.0 && c.price[FOOD].is_finite() && c.price[FOOD]>0.0
            && money>=(c.price[FOOD]*1.25) as f64*1.05);
        if shop_ready && stocked && (meals as u32) < 4 + 3 * self.dependants(i) && age >= 14.0 && money > 5.0 && (7.0..22.0).contains(&hour) {
            let to = self.pick(i, Role::Shop);
            if to != 0 {
                return self.go(i, to, Act::Shop);
            }
        }
        let r=*self.diary(i);
        // Only consider routines when basic needs and obligations allow it. Each task
        // is completed once per day (washing twice); no per-frame deliberation.
        if home!=0 && self.people[i].state==State::Inside && self.people[i].place==home && age>=4.0 && energy>0.25 && hunger<0.85 && (6.0..23.0).contains(&hour) {
            let before=hour<14.0;
            let wash=if before {AM_WASH}else{PM_WASH};
            let head=self.head(i)==self.ph(i);
            let seed=self.people[i].seed;
            // Different households do the same chores at different times,
            // and leisure routines follow their own interests. A long task
            // does not start just before an existing work/school obligation.
            let due=|salt,start:f32,span:f32| self.frontier||hour>=start+self.schedule_fraction(i,salt,true)*span;
            let free=!commute_soon||self.frontier;
            let task=if r.done&wash==0 || self.hygiene(i)<0.3 {Some(Act::Wash)}
                else if age>=10.0 && r.dishes {Some(Act::Dishes)}
                else if free&&hour>=18.0 && r.done&BATH==0 && due(0x8d71_81cb,18.0,2.5) {Some(Act::Bathe)}
                else if free&&head && age>=12.0 && r.done&CLEAN==0 && (8.0..21.0).contains(&hour) && due(0x0175_42e9,8.0,6.0) {Some(Act::Clean)}
                else if free&&age>=14.0 && head && seed%3==self.day() as u32%3 && r.done&LAUNDRY==0 && due(0xbf2a_8d13,9.0,7.0) {Some(Act::Laundry)}
                else if free&&age>=8.0 && seed%3==0 && r.done&PLANTS==0 && due(0x4240_a574,8.0,4.5) {Some(Act::Plants)}
                else if free&&age>=6.0 && r.done&READ==0 && (seed%3!=0 || joy<0.65) && hour>=14.0 && due(0x9881_56de,14.0,4.0) {Some(Act::Read)}
                else if free&&age>=10.0 && seed%5!=0 && r.done&PHONE==0 && hour>=13.0 && due(0x1902_2ace,13.0,4.0) {Some(Act::Phone)}
                else if free&&r.done&RELAX==0 && (hour>=17.0 || (joy<0.65 && hour>=9.0+self.schedule_fraction(i,0xbde9_0123,true)*7.0)) {Some(Act::Relax)}
                else {None};
            if let Some(act)=task {return self.go(i,home,act);}
        }
        // Leisure is a preference, not a compulsory parade out of every
        // apartment at 10:00. Some residents choose a home day, others
        // leave at a personal time in the morning or afternoon. Return home
        // after an outing instead of chaining identical trips indefinitely.
        let leisure_time=9.5+self.schedule_fraction(i,0xd1a5_9e27,true)*8.0;
        let home_day=self.schedule_fraction(i,0x5da2_f41a,true)<0.48;
        let leisure_ready=self.frontier||home==0||(!commute_soon&&hour>=leisure_time
            && (!home_day||joy<0.32) && (r.done&(WALKED|OUTING)==0||joy<0.32));
        if self.frontier {
        if leisure_ready && !self.frontier && r.done&WALKED==0 && joy<0.86 && age>=10.0 && energy>0.4 && hunger<0.75 && (10.0..20.0).contains(&hour) {
            let to=self.pick(i,Role::Park);
            if to!=0 {return self.go(i,to,Act::Walk);}
        }
        if leisure_ready && joy < 0.75 && age >= 5.0 && (9.0..22.0).contains(&hour) {
            let aim = self.aim(i);
            let social = match aim { "friends" | "play" | "school" | "rest" => 0.5, _ => 0.25 };
            if (10.0..21.0).contains(&hour) && age >= 8.0 && self.rng.chance(social) {
                let awake = |h: &Handle| self.p(*h).is_some_and(|p| p.home != 0 && p.state == State::Inside && p.place == p.home && p.goal == 0 && matches!(p.act,Act::Home|Act::Read|Act::Relax));
                if let Some(h) = self.friends(i).into_iter().find(awake) {
                    let (me, to) = (self.ph(i), self.p(h).map_or(0, |p| p.home));
                    self.hosts.insert(me, h);
                    return self.go(i, to, Act::Visit);
                }
            }
            let role = if money > 150.0 && aim != "money" && self.rng.chance(0.5) { Role::Meal } else { Role::Park };
            let to = self.pick(i, role);
            if to != 0 {
                return self.go(i, to, if role==Role::Park {Act::Walk}else{Act::Leisure});
            }
        }
        } else {
        // One daily outing is selected by preferences instead of always
        // walking to the park first (which formerly starved visits/dining).
        // Social residents, learners and children more often visit a friend;
        // those with spare money can choose a restaurant, otherwise walking.
        if leisure_ready && joy < 0.86 && age>=5.0 && energy>0.35 && hunger<0.8 && (9.0..22.0).contains(&hour) {
            let aim=self.aim(i);
            let preference=self.schedule_fraction(i,0x74fb_9d21,true);
            let social=if matches!(aim,"friends"|"play"|"school"|"rest"|"love"){0.48}else{0.23};
            if joy<0.75 && age>=8.0 && (10.0..21.0).contains(&hour) && preference<social {
                if let Some(h)=self.social_host(i) {
                    let (me,to)=(self.ph(i),self.p(h).map_or(0,|p|p.home));
                    self.hosts.insert(me,h);
                    return self.go(i,to,Act::Visit);
                }
            }
            if joy<0.75 && money>150.0 && aim!="money" && preference>0.68 {
                let to=self.pick(i,Role::Meal);
                if to!=0 {return self.go(i,to,Act::Leisure);}
            }
            if (10.0..20.0).contains(&hour) && age>=10.0 && r.done&WALKED==0 {
                let to=self.pick(i,Role::Park);
                if to!=0 {return self.go(i,to,Act::Walk);}
            }
        }
        }
        if home != 0 {
            self.go(i, home, Act::Home);
        } else if self.people[i].state != State::Inside {
            let to = self.pick(i, Role::CityHall);
            if to != 0 {
                self.go(i, to, Act::Shelter);
            }
        } else {
            self.stay(i, Act::Shelter);
        }
    }

    pub fn find_home(&mut self, i: usize) {
        let city = self.people[i].city;
        // Follow the spouse or parents first.
        let kin = [self.people[i].spouse, self.people[i].mother, self.people[i].father];
        let age = self.age(&self.people[i]);
        let mut to = 0;
        for (k, h) in kin.into_iter().enumerate() {
            if k > 0 && age > 25.0 {
                break;
            }
            let Some(p) = self.p(h) else { continue };
            if p.state != State::Corpse && p.city == city && self.has_room(p.home) {
                to = p.home;
                break;
            }
        }
        if to == 0 {
            let Some(c) = self.cities.get(city.wrapping_sub(1) as usize) else { return };
            let n = c.stats.open_homes.len();
            for _ in 0..4.min(n) {
                let h = c.stats.open_homes[self.rng.below(n)];
                if self.has_room(h) {
                    to = h;
                    break;
                }
            }
            // Earlier admissions may fill most of the cached candidates.
            // Keep the inexpensive randomized selection in the common case,
            // but don't miss a real vacancy solely because sampling failed.
            if to == 0 {
                to = c.stats.open_homes.iter().copied()
                    .find(|&h| self.has_room(h)).unwrap_or(0);
            }
        }
        if to != 0 {
            self.leave_home(i);
            self.people[i].home = to;
            self.b_mut(to).expect("checked").residents += 1;
        }
    }

    pub fn has_room(&self, h: Handle) -> bool {
        self.b(h).is_some_and(|b| {
            let cap = self.def(b).housing as u32 * b.floors as u32 / self.def(b).floors.max(1) as u32;
            b.progress >= 1.0 && (b.residents as u32) < cap
                && !self.unsafe_destination(h,b,Act::Home)
        })
    }

    pub fn find_job(&mut self, i: usize) {
        self.find_job_impl(i, true);
    }

    /// Founding a prebuilt city also consumes the generator used for its
    /// streets and neighbouring towns. Preserve its established initial
    /// employment allocation; municipal fallback remains available during
    /// the resident's first ordinary decision or later arrivals.
    pub(crate) fn find_initial_job(&mut self, i: usize) {
        self.find_job_impl(i, false);
    }

    fn find_job_impl(&mut self, i: usize, municipal: bool) {
        // Every hiring entry point, including relocation to a new city,
        // uses the same working-age limits as the resident's daily routine.
        // Finding housing must not reserve an office job for a child or a retiree.
        if !(18.0..65.0).contains(&self.age(&self.people[i])) {
            return;
        }
        let city = self.people[i].city;
        let Some(c) = self.cities.get(city.wrapping_sub(1) as usize) else { return };
        let n = c.stats.open_jobs.len();
        for _ in 0..4.min(n) {
            // The randomized path is retained for the normal case.
            let h = self.cities[city.wrapping_sub(1) as usize].stats.open_jobs[self.rng.below(n)];
            if self.try_hire_at(i,h) {return;}
        }
        // The cache is shared by admissions: previous workers may have
        // filled most of the listed civilian employers, including schools
        // and hospitals.
        // If sampling missed a vacancy, check the remaining civilian jobs.
        // The additional municipal fallback must not put a hungry
        // resident on a new shift just before their normal meal decision.
        let person=&self.people[i];
        let municipal=municipal && person.hunger<=0.5;
        let vacancy=self.cities[city.wrapping_sub(1) as usize].stats.open_jobs.iter().copied().find(|&h|{
            self.b(h).is_some_and(|b|{
                let d=self.def(b);
                // A public service can be the only remaining vacancy after
                // a group of residents has filled the cached jobs. Builders
                // are private materials producers but also staff city works.
                b.city==city && (matches!(d.role,Role::Shop|Role::Meal|Role::School|Role::Hospital)
                    || municipal && d.public && matches!(d.role,Role::CityHall|Role::Depot|Role::Fire)
                    || d.role==Role::Producer && matches!(b.kind,kind::FARM|kind::FACTORY|kind::OFFICE)
                        && matches!(d.output as usize,FOOD|GOODS|SERVICE)
                    || municipal && d.role==Role::Producer && b.kind==kind::BUILDERS && d.output as usize==MATERIALS)
                    && self.job_vacant(h,b)
            })
        });
        if let Some(h)=vacancy {self.try_hire_at(i,h);}
    }

    pub(crate) fn job_vacant(&self,h:Handle,b:&Building)->bool {
        let d=self.def(b);
        b.progress>=1.0 && b.workers<d.jobs && (d.public||b.company!=0) && !self.civilian_venue_closed(h,b)
    }

    pub(crate) fn try_hire_at(&mut self,i:usize,h:Handle)->bool {
        let Some(b)=self.b(h) else{return false;};
        let def=self.def(b);
        if !self.job_vacant(h,b){return false;}
        let shift = if self.runs_nights(b) {
            [6, 14, 22][b.workers as usize % 3]
        } else if matches!(def.role, Role::Shop | Role::Meal) {
            [7, 14][b.workers as usize % 2]
        } else {
            7 + (b.workers % 3) as u8
        };
        self.b_mut(h).expect("checked").workers += 1;
        self.people[i].job = h;
        self.people[i].shift = shift;
        true
    }

    /// Children who live on this person's purchases.
    fn dependants(&self, i: usize) -> u32 {
        let c = &self.people[i];
        if self.age(c) < 58.0 { c.children as u32 } else { 0 }
    }

    fn grocery_target(&self,i:usize)->u8 {
        (14 + self.dependants(i) * 7).min(crate::economy::PANTRY_CAP as u32) as u8
    }

    /// Real household supplies: children can take a parent's food, and
    /// spouses share their spare reserves. No food is created or moved from
    /// unrelated neighbors or a different address.
    fn share_meals(&mut self,i:usize) {
        let p=&self.people[i];
        if p.meals>0 {return;}
        let child=self.age(p)<18.0;
        let home=p.home;
        if home==0 {return;}
        let kin=if child {[p.mother,p.father]}else{[p.spouse,0]};
        // Draw the remaining portion from the second parent if needed,
        // without increasing the total three-meal sharing limit.
        let mut remaining=3u8;
        for h in kin {
            if let Some(p)=self.p_mut(h).filter(|p|p.home==home&&p.state!=State::Corpse&&p.health>0.0) {
                let reserve=if child{0}else{2};
                let n=p.meals.saturating_sub(reserve).min(remaining);
                p.meals-=n;
                remaining-=n;
                if remaining==0 {break;}
            }
        }
        self.people[i].meals=3-remaining;
    }

    // ---- daily life -----------------------------------------------------------------------

    fn daily(&mut self, i: usize, city: u16) {
        let age = self.age(&self.people[i]);
        let year = self.cfg.year_days as f32;
        // Gompertz mortality.
        let risk = 0.000_08 * (0.088 * age).exp() / year;
        if self.rng.chance(risk) {
            return self.kill(i);
        }
        if age < 18.0 {
            // Parents feed their children.
            let (m, f) = (self.people[i].mother, self.people[i].father);
            // Share at most three meals total, drawing the remainder from
            // the other parent if the first one's pantry is short. Keep
            // the monetary allowance separate and pay it only once.
            let mut remaining = 14u8.saturating_sub(self.people[i].meals).min(3);
            let mut allowance_paid = false;
            for h in [m, f] {
                // A corpse handle remains valid until collection, but a
                // deceased parent can no longer provide daily assistance.
                let Some(parent) = self.p_mut(h).filter(|p| p.state != State::Corpse && p.health > 0.0) else { continue };
                let n = parent.meals.min(remaining);
                parent.meals -= n;
                let gift = if !allowance_paid {
                    let gift = (parent.money * 0.1).clamp(0.0, 25.0);
                    // An empty wallet does not fulfil the daily allowance.
                    // The other parent may still pay even if food is settled.
                    allowance_paid = gift > 0.0;
                    parent.money -= gift;
                    gift
                } else { 0.0 };
                self.people[i].meals += n;
                self.people[i].money += gift;
                remaining -= n;
                if remaining == 0 && allowance_paid { break; }
            }
        } else {
            self.pay_bills(i, city);
        }
        // Nobody starves next to a full warehouse.
        if self.people[i].meals == 0 && self.people[i].money < 20.0 {
            self.people[i].meals = self.food_aid(city, 4.0);
        }
        if age >= 65.0 && self.people[i].job != 0 && self.people[i].rank == Rank::None {
            self.quit_job(i);
        }
        if (18.0..50.0).contains(&age) && self.people[i].spouse == 0 && self.rng.chance(if self.aim(i) == "love" { 2.0 } else { 1.0 } / year) {
            self.find_spouse(i, age);
        }
        let c = &self.people[i];
        if !c.male && (19.0..42.0).contains(&age) && c.children < 4 && c.joy > 0.25 && c.hunger < 1.5 {
            if let Some((father, family)) = self.p(c.spouse).map(|s| (c.spouse, s.family)) {
                if self.b(c.home).is_some() && self.rng.chance(0.16 / year) {
                    self.birth(i, father, family);
                }
            }
        }
    }

    fn birth(&mut self, i: usize, father: Handle, family: u32) {
        let mother = self.ph(i);
        let (home, city, sk) = (self.people[i].home, self.people[i].city, self.people[i].skill);
        let male = self.rng.chance(0.51);
        let Some(k) = self.spawn(city, 0.0, male, family) else { return };
        self.people[i].children += 1;
        // Newborns count toward both parents' grocery target, just as
        // children in initially populated households do.
        if father != mother {
            if let Some(p) = self.p_mut(father) {
                p.children = p.children.saturating_add(1);
            }
        }
        self.people[k].mother = mother;
        self.people[k].father = father;
        self.people[k].has_car = false;
        self.people[k].skill = 0.5 + sk * 0.4;
        self.people[k].home = home;
        self.births += 1;
        if let Some(b) = self.b_mut(home) {
            b.residents += 1;
        }
        self.put_inside(k, home, Act::Sleep, 600);
        let (x, z) = (self.people[k].x, self.people[k].z);
        self.emit(Event::Birth, x, 0.0, z, self.ph(k) as f32, 0.0, 0.0);
    }

    fn find_spouse(&mut self, i: usize, age: f32) {
        let me = &self.people[i];
        let (male, city, family, h) = (me.male, me.city, me.family, self.ph(i));
        for _ in 0..24 {
            let k = self.rng.below(self.people.len());
            let p = &self.people[k];
            if p.alive && p.state != State::Corpse && p.male != male && p.city == city && p.spouse == 0 && p.family != family {
                let a = self.age(p);
                if a >= 18.0 && (a - age).abs() < 12.0 {
                    let kh = self.ph(k);
                    self.people[i].spouse = kh;
                    self.people[k].spouse = h;
                    let home = self.people[i].home;
                    if self.has_room(home) {
                        self.leave_home(k);
                        self.people[k].home = home;
                        self.b_mut(home).expect("checked").residents += 1;
                    }
                    return;
                }
            }
        }
    }

    // ---- possession: the player lives as a citizen -----------------------------------------

    pub fn possess(&mut self, h: Handle) -> bool {
        let Some(c) = self.p(h) else { return false };
        if matches!(c.state, State::Corpse | State::Transit | State::Duty | State::Hurt) {
            return false;
        }
        let i = slot(h);
        let inside = c.state == State::Inside;
        if !self.cancel_drive(i) { return false; }
        self.part(i);
        self.leave(i);
        self.release_lane(i);
        // Release the old admission while the resident is still a mover.
        // Changing state first would lose the destination's cached count.
        self.clear_destination(i);
        let c = &mut self.people[i];
        c.state = State::Possessed;
        c.ride = Ride::Foot;
        c.front = 0;
        if inside {
            self.movers.push(i as u32);
        }
        true
    }
    pub fn unpossess(&mut self, h: Handle) {
        if self.p(h).is_some() { self.part(slot(h)); }
        if let Some(c) = self.p_mut(h).filter(|c| c.state == State::Possessed) {
            c.state = State::Moving;
            c.ride = Ride::Foot;
            c.goal = 0;
        }
    }
    pub fn drive(&mut self, h: Handle, x: f32, z: f32, heading: f32, _car: bool) {
        let size = self.map.size() - 0.1;
        if let Some(c) = self.p_mut(h).filter(|c| c.state == State::Possessed) {
            if x.is_finite() && z.is_finite() && heading.is_finite() {
                c.x = x.clamp(0.1, size);
                c.z = z.clamp(0.1, size);
                c.heading = heading;
                c.ride = Ride::Foot;
            }
        }
    }

    /// Nearest street point ahead of somebody, used by the renderer's debug tools.
    pub fn nearest_road(&self, x: f32, z: f32) -> Option<usize> {
        let c = self.map.at(x, z)?;
        let (cx, cz) = self.map.xz(c);
        for r in 0..24i32 {
            for d in DIRS {
                for k in -r..=r {
                    let (px, pz) = (cx + d.0 * r + d.1 * k, cz + d.1 * r + d.0 * k);
                    if let Some(j) = self.map.idx(px, pz).filter(|&j| self.map.road[j]) {
                        return Some(j);
                    }
                }
            }
        }
        None
    }
}

#[cfg(test)]
mod life50_tests {
    use super::*;

    fn civilian_city()->World {
        let mut w=World::new(192,7);
        w.cfg.auto_war=false;
        w.cfg.auto_growth=false;
        w.populate(1,1,550);
        w
    }

    #[test]
    fn hungry_resident_uses_available_affordable_business_or_stays_home() {
        let mut w=civilian_city();
        let i=w.people.iter().position(|c|c.alive&&c.home!=0&&w.age(c)>=18.0).unwrap();
        w.tick=w.hour_ticks()*10;
        w.people[i].hunger=1.2;
        w.people[i].money=100.0;
        w.cities[0].stock[FOOD]=100.0;
        w.cities[0].price[FOOD]=2.0;
        let (to,act)=w.food_outing(i).expect("restaurant at lunchtime");
        assert_eq!(act,Act::Eat);
        assert_eq!(w.def(w.b(to).unwrap()).role,Role::Meal);
        let meal_ids:Vec<_>=w.cities[0].buildings.iter().copied().filter(|&j|w.role(j as usize)==Role::Meal).collect();
        for j in meal_ids {w.buildings[j as usize].progress=0.5;}
        let (to,act)=w.food_outing(i).expect("grocery fallback when restaurants close");
        assert_eq!(act,Act::Shop);
        assert_eq!(w.def(w.b(to).unwrap()).role,Role::Shop);
        w.people[i].money=0.0;
        assert!(w.food_outing(i).is_none());
        w.people[i].money=100.0;
        w.cities[0].stock[FOOD]=0.0;
        assert!(w.food_outing(i).is_none());
    }

    #[test]
    fn hungry_resident_with_stocked_pantry_returns_home_when_cafes_closed() {
        let mut w=civilian_city();
        let i=w.people.iter().position(|c|c.alive&&c.home!=0&&w.age(c)>=18.0&&c.children==0).unwrap();
        w.tick=w.hour_ticks()*10;
        let home=w.people[i].home;
        w.people[i].hunger=1.2;
        w.people[i].money=100.0;
        w.people[i].meals=14;
        w.cities[0].stock[FOOD]=100.0;
        w.cities[0].price[FOOD]=2.0;
        let meal_ids:Vec<_>=w.cities[0].buildings.iter().copied().filter(|&j|w.role(j as usize)==Role::Meal).collect();
        for j in meal_ids {w.buildings[j as usize].progress=0.5;}
        // Their next grocery basket would be empty (already at desired stock).
        assert!(w.food_outing(i).is_none(),"do not send a hungry resident to buy zero groceries");
        // Stocking up is still allowed if below the desired supply.
        w.people[i].meals=13;
        assert_eq!(w.food_outing(i).unwrap().1,Act::Shop);
        w.people[i].meals=14;
        w.leave(i);
        let (x,z) = w.b(home).unwrap().door;
        w.people[i].x=x;
        w.people[i].z=z;
        w.people[i].place=0;
        w.people[i].state=State::Moving;
        w.people[i].since=w.tick;
        w.people[i].goal=0;
        w.decide(i);
        assert_eq!(w.people[i].act,Act::Eat);
        assert!(w.people[i].goal==home||w.people[i].place==home);
    }

    #[test]
    fn newborn_counts_toward_both_parents_household_grocery_target() {
        let mut w=civilian_city();
        let home=w.people.iter().find(|p|p.home!=0).unwrap().home;
        let mother=w.spawn(1,31.,false,1201).unwrap();
        let father=w.spawn(1,33.,true,1201).unwrap();
        let mh=w.ph(mother);
        let fh=w.ph(father);
        w.people[mother].home=home;
        w.people[father].home=home;
        w.people[mother].spouse=fh;
        w.people[father].spouse=mh;
        let before=w.births;
        w.birth(mother,fh,1201);
        assert_eq!(w.births,before+1);
        assert_eq!(w.people[mother].children,1);
        assert_eq!(w.people[father].children,1,"the newborn is a dependant of both parents");
        assert_eq!(w.grocery_target(mother),21);
        assert_eq!(w.grocery_target(father),21);
        let child=w.people.iter().find(|p|p.alive&&p.mother==mh&&p.father==fh).unwrap();
        assert_eq!(child.home,home);
        let loaded=World::load(&w.save()).unwrap();
        assert_eq!(loaded.p(mh).unwrap().children,1);
        assert_eq!(loaded.p(fh).unwrap().children,1);
    }

    #[test]
    fn hungry_child_draws_both_household_pantries_up_to_three_meals() {
        let mut w=civilian_city();
        let child=w.spawn(1,10.,false,1200).unwrap();
        let mother=w.spawn(1,32.,false,1200).unwrap();
        let father=w.spawn(1,34.,true,1200).unwrap();
        let home=w.people.iter().find(|p|p.home!=0).unwrap().home;
        for i in [child,mother,father] {w.people[i].home=home;}
        w.people[child].mother=w.ph(mother);
        w.people[child].father=w.ph(father);
        w.people[child].meals=0;
        w.people[mother].meals=1;
        w.people[father].meals=5;
        w.share_meals(child);
        assert_eq!((w.people[child].meals,w.people[mother].meals,w.people[father].meals),(3,0,3));
        // A second request with an existing supply cannot transfer more.
        w.share_meals(child);
        assert_eq!((w.people[child].meals,w.people[mother].meals,w.people[father].meals),(3,0,3));
        // Parents at another address cannot give food through this local sharing path.
        w.people[child].meals=0;
        w.people[mother].meals=1;
        w.people[father].home=0;
        w.share_meals(child);
        assert_eq!((w.people[child].meals,w.people[mother].meals,w.people[father].meals),(1,0,3));
    }

    #[test]
    fn spouses_share_surplus_without_creating_food_or_feeding_from_another_address() {
        let mut w=civilian_city();
        let (a,b)=(w.spawn(1,30.0,true,1001).unwrap(),w.spawn(1,30.0,false,1001).unwrap());
        let home=w.people.iter().find(|p|p.home!=0).unwrap().home;
        w.people[a].home=home;w.people[b].home=home;
        w.people[a].spouse=w.ph(b);w.people[b].spouse=w.ph(a);
        w.people[a].meals=0;w.people[b].meals=4;
        w.share_meals(a);
        assert_eq!((w.people[a].meals,w.people[b].meals),(2,2));
        w.people[a].meals=0;
        w.share_meals(a);
        assert_eq!(w.people[a].meals,0,"keep two meals for donor");
        w.people[b].meals=8;w.people[b].home=0;
        w.share_meals(a);
        assert_eq!((w.people[a].meals,w.people[b].meals),(0,8));
    }

    #[test]
    fn friends_are_unique_and_hosts_must_be_awake_at_their_own_home() {
        let mut w=civilian_city();
        let (i,fs)=(0..w.people.len()).find_map(|i| {
            let friends=w.friends(i);
            (!friends.is_empty()&&w.people[i].home!=0).then_some((i,friends))
        }).unwrap();
        assert!(fs.len()<=4);
        assert_eq!(fs.iter().collect::<BTreeSet<_>>().len(),fs.len());
        for h in fs.iter().copied() {
            let j=slot(h);let home=w.people[j].home;
            w.put_inside(j,home,Act::Sleep,600);
        }
        assert!(w.social_host(i).is_none());
        let host=fs.into_iter().find(|&h|w.p(h).is_some_and(|p|p.home!=0)).unwrap();
        let j=slot(host);let home=w.people[j].home;
        w.put_inside(j,home,Act::Relax,600);
        assert_eq!(w.social_host(i),Some(host));
    }
}

#[cfg(test)]
mod route51_tests {
    use super::*;
    use crate::map::terrain;

    fn fixture()->(World,usize) {
        let mut w=World::new(128,42);
        w.map.kind.fill(terrain::GRASS);
        w.map.height.fill(4.0);
        let country=w.add_country().unwrap();
        w.found_city(country,84,84,0).unwrap();
        w.cfg.auto_growth=false;w.cfg.auto_war=false;
        let i=w.spawn(1,25.0,true,1).unwrap();
        w.people[i].seed=42;
        (w,i)
    }

    #[test]
    fn lawn_anchors_keep_personal_lane_across_many_cells_and_turns() {
        let (mut w,i)=fixture();
        w.people[i].path=(10..18).map(|x|w.map.idx(x,20).unwrap() as u32).collect();
        let points:Vec<_>=(0..w.people[i].path.len()).map(|k|w.footstep(i,k)).collect();
        for pair in points.windows(2) {
            assert!((pair[1].1-pair[0].1).abs()<0.0001,"straight lawn route must not zigzag");
            assert!((pair[1].0-pair[0].0-CELL).abs()<0.0001);
        }
        let reference=w.footstep(i,0);
        w.people[i].seed=900;
        assert_ne!(w.footstep(i,0),reference,"people keep different personal lanes");
        w.people[i].path=vec![w.map.idx(10,20).unwrap() as u32,w.map.idx(11,20).unwrap() as u32,w.map.idx(11,21).unwrap() as u32];
        let (a,b,c)=(w.footstep(i,0),w.footstep(i,1),w.footstep(i,2));
        assert!((a.1-b.1).abs()<0.0001);
        assert!((b.0-c.0).abs()<0.0001);
    }

    #[test]
    fn waypoint_passage_preserves_forward_progress_but_not_turns() {
        let(mut w,i)=fixture();
        w.people[i].path=(10..13).map(|x|w.map.idx(x,20).unwrap() as u32).collect();
        let target=w.footstep(i,1);
        w.people[i].x=target.0+1.1;
        w.people[i].z=target.1+1.0;
        assert!(w.ordinary_anchor_passed(i,1,target));
        w.people[i].x=target.0-1.1;
        assert!(!w.ordinary_anchor_passed(i,1,target));
        w.people[i].x=target.0+1.1;
        w.people[i].path[2]=w.map.idx(11,21).unwrap() as u32;
        assert!(!w.ordinary_anchor_passed(i,1,target),"corner cannot be cut");
        w.people[i].path[2]=w.map.idx(12,20).unwrap() as u32;
        let cell=w.people[i].path[1] as usize;
        w.map.road[cell]=true;w.map.road[w.people[i].path[2] as usize]=true;
        // A road/lawn transition or carriageway must not use lawn passage.
        assert!(!w.ordinary_anchor_passed(i,1,target));
    }

    #[test]
    fn displaced_walker_keeps_forward_corridor_across_cell_boundary_but_not_a_signal() {
        let (mut w,i)=fixture();
        w.draw_road(10,20,30,20);
        w.roads.rebuild(&w.map);
        w.people[i].path=vec![w.map.idx(10,20).unwrap() as u32,w.map.idx(12,20).unwrap() as u32,w.map.idx(16,20).unwrap() as u32];
        let anchor=w.footstep(i,1);
        // A person passing a shoulder can be beyond the waypoint's own
        // cell while still well before the next node of a compressed route.
        w.people[i].x=anchor.0+CELL*0.67;
        w.people[i].z=anchor.1+0.13;
        assert!(w.ordinary_anchor_passed(i,1,anchor),"ordinary corridor must not send a walker backwards");
        // Nobody can use the same shortcut from the opposite sidewalk.
        let (_,cz)=w.map.center(w.map.idx(12,20).unwrap());
        w.people[i].z=cz-4.8;
        assert!(!w.ordinary_anchor_passed(i,1,anchor));
        w.people[i].z=anchor.1;
        // A real junction added inside this old compressed path can never
        // be skipped. Route validation must repair it from the pavement.
        w.draw_road(13,18,13,22);
        assert!(!w.ordinary_anchor_passed(i,1,anchor));
    }

    #[test]
    fn corner_lane_stays_on_the_actual_rounded_pavement() {
        let(mut w,i)=fixture();
        w.draw_road(10,20,12,20);
        w.draw_road(12,20,12,23);
        w.people[i].path=vec![w.map.idx(10,20).unwrap() as u32,w.map.idx(12,20).unwrap() as u32,w.map.idx(12,23).unwrap() as u32];
        // Cover all possible individual lane hashes, including innermost.
        for seed in 0..4096 {
            w.people[i].seed=seed;
            let p=w.footstep(i,1);
            assert!(!w.pedestrian_roadway(p),"corner sent seed {seed} into a traffic lane: {p:?}");
        }
    }

    #[test]
    fn damaged_saved_leg_escapes_to_curb_physically_before_replanning() {
        let(mut w,i)=fixture();
        w.draw_road(10,20,50,20);w.roads.rebuild(&w.map);
        let home=w.place(kind::HOUSE,40,21,1,1.0).unwrap();
        let road=w.map.idx(20,20).unwrap();
        let p=&mut w.people[i];
        p.home=home;p.goal=home;p.act=Act::Home;p.state=State::Moving;
        p.ride=Ride::Foot;p.path=vec![road as u32,u32::MAX];p.leg=0;
        (p.x,p.z)=w.map.center(road);
        let origin=(p.x,p.z);
        for _ in 0..80 {
            let a=(w.people[i].x,w.people[i].z);
            let speed=w.look(i).speed;
            w.index_pedestrians();
            w.advance(i);
            let b=(w.people[i].x,w.people[i].z);
            assert!((a.0-b.0).hypot(a.1-b.1)<=speed+0.00008,"invalid save recovery teleported");
            if !w.pedestrian_roadway(b){
                assert!((b.0-origin.0).hypot(b.1-origin.1)>3.5);
                return;
            }
            w.tick+=1;
        }
        panic!("malformed route left a civilian in the carriageway");
    }

    #[test]
    fn lawn_sway_keeps_a_real_walking_step_budget() {
        let(mut w,i)=fixture();
        w.draw_road(25,20,30,20);w.roads.rebuild(&w.map);
        let home=w.place(kind::HOUSE,29,21,1,1.0).unwrap();
        let (access_x,_)=w.map.xz(w.b(home).unwrap().access as usize);
        let pth=(12..=access_x).map(|x|w.map.idx(x,20).unwrap() as u32).collect::<Vec<_>>();
        let (x,z)=w.map.center(pth[0] as usize);
        let p=&mut w.people[i];
        p.home=home;p.goal=home;p.act=Act::Home;p.ride=Ride::Foot;p.state=State::Moving;
        p.path=pth;p.leg=1;p.x=x;p.z=z+1.;p.seed=147;
        for _ in 0..50 {
            let a=(w.people[i].x,w.people[i].z);
            let speed=w.look(i).speed;
            w.index_pedestrians();
            w.advance(i);
            let b=(w.people[i].x,w.people[i].z);
            assert!((a.0-b.0).hypot(a.1-b.1)<=speed+0.00008,"sway must rotate, not lengthen the physical step");
            w.tick+=1;
        }
        assert!(w.people[i].x>x+4.0,"not an inert walker test");
    }

    #[test]
    fn repeated_route_search_keeps_forward_leg_and_existing_errand() {
        let(mut w,i)=fixture();
        w.draw_road(10,20,60,20);
        w.roads.rebuild(&w.map);
        let job=w.place(crate::catalog::kind::OFFICE,39,21,1,1.0).unwrap();
        let from=w.map.idx(15,20).unwrap();
        let access=w.b(job).unwrap().access as usize;
        let path=w.roads.route(&w.map,from,access).unwrap();
        let path=w.walking_path(path);
        assert!(path.len()>1);
        let (x,z)=w.map.center(from);
        let c=&mut w.people[i];
        c.goal=job;c.act=Act::Work;c.ride=Ride::Foot;c.state=State::Moving;
        c.path=path.clone();c.leg=1;c.x=x;c.z=z+4.8;
        w.repath(i);
        assert_eq!(w.people[i].path,path);
        assert_eq!(w.people[i].leg,1,"do not revisit a completed waypoint when recovering");
        assert_eq!(w.people[i].goal,job);
        assert_eq!(w.people[i].act,Act::Work);
    }

    #[test]
    fn reconsidering_route_inside_junction_keeps_turn_anchor() {
        let(mut w,i)=fixture();
        w.draw_road(10,20,60,20);
        w.draw_road(30,10,30,30);
        w.roads.rebuild(&w.map);
        let job=w.place(crate::catalog::kind::OFFICE,31,10,1,1.0).unwrap();
        let from=w.map.idx(15,20).unwrap();
        let junction=w.map.idx(30,20).unwrap();
        let access=w.b(job).unwrap().access as usize;
        let path=w.roads.route(&w.map,from,access).unwrap();let path=w.walking_path(path);
        let leg=path.iter().position(|&k|k==junction as u32).unwrap();
        assert!(leg>0&&leg+1<path.len());
        let (x,z)=w.map.center(junction);
        let c=&mut w.people[i];
        c.goal=job;c.act=Act::Work;c.ride=Ride::Foot;c.state=State::Moving;
        c.path=path.clone();c.leg=leg as u16;c.x=x-4.8;c.z=z+4.8;
        let anchor=w.footstep(i,leg);
        w.repath(i);
        assert_eq!(w.people[i].path,path);
        assert_eq!(w.people[i].leg as usize,leg);
        assert_eq!(w.footstep(i,leg),anchor);
    }

    #[test]
    fn unreachable_ordinary_route_releases_inbound_admission_immediately() {
        let(mut w,i)=fixture();
        w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
        let job=w.place(crate::catalog::kind::OFFICE,39,21,1,1.0).unwrap();
        let from=w.map.idx(15,20).unwrap();let access=w.b(job).unwrap().access as usize;
        let path=w.roads.route(&w.map,from,access).unwrap();
        let (x,z)=w.map.center(from);
        let c=&mut w.people[i];c.goal=job;c.act=Act::Work;c.ride=Ride::Foot;c.state=State::Moving;
        c.path=path;c.leg=0;c.x=x;c.z=z+4.8;
        w.prepare_crowd();
        assert_eq!(w.admissions.incoming.get(&job),Some(&1));
        // Ordinary terrain edit separates both banks, including the former street.
        for zz in 0..128 {let j=w.map.idx(32,zz).unwrap();w.set_road(j,false);w.map.kind[j]=terrain::DEEP;}
        w.roads.rebuild(&w.map);
        let at=(w.people[i].x,w.people[i].z);
        w.repath(i);
        assert_eq!(w.people[i].goal,0);
        assert!(w.people[i].path.is_empty());
        assert_eq!((w.people[i].x,w.people[i].z),at,"cancellation does not teleport");
        assert_eq!(w.admissions.incoming.get(&job).copied().unwrap_or(0),0,"unreachable walker must not reserve admission to the destination this tick");
    }

    #[test]
    fn taking_control_of_a_walking_resident_releases_their_inbound_place() {
        let(mut w,i)=fixture();
        w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
        let job=w.place(crate::catalog::kind::OFFICE,39,21,1,1.0).unwrap();
        let from=w.map.idx(15,20).unwrap();let access=w.b(job).unwrap().access as usize;
        let path=w.roads.route(&w.map,from,access).unwrap();
        let (x,z)=w.map.center(from);
        let c=&mut w.people[i];c.goal=job;c.act=Act::Work;c.ride=Ride::Foot;c.state=State::Moving;
        c.path=path;c.leg=0;c.x=x;c.z=z+4.8;
        let at=(c.x,c.z);
        w.prepare_crowd();
        assert_eq!(w.admissions.incoming.get(&job),Some(&1));
        assert!(w.possess(w.ph(i)));
        assert_eq!(w.people[i].state,State::Possessed);
        assert_eq!((w.people[i].x,w.people[i].z),at);
        assert_eq!(w.admissions.incoming.get(&job).copied().unwrap_or(0),0,
            "player-controlled resident must no longer reserve the abandoned errand during this tick");
    }

    #[test]
    fn visitor_cancels_unavailable_host_before_reaching_the_door() {
        let(mut w,i)=fixture();
        w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
        let home=w.place(kind::HOUSE,15,21,1,1.0).unwrap();
        let destination=w.place(kind::HOUSE,39,21,1,1.0).unwrap();
        let host=w.spawn(1,30.,true,11).unwrap();
        w.people[host].home=destination;
        w.put_inside(host,destination,Act::Home,5000);
        w.people[i].home=home;w.people[i].has_car=false;
        let start=w.door_approach(w.b(home).unwrap());
        w.people[i].x=start.0;w.people[i].z=start.1;
        w.hosts.insert(w.ph(i),w.ph(host));
        w.go(i,destination,Act::Visit);
        assert_eq!(w.people[i].goal,destination);
        assert!(!w.pedestrian_roadway(start));
        assert!((start.0-w.b(destination).unwrap().door.0).abs()>100.);
        w.people[host].act=Act::Sleep;
        w.advance(i);
        assert_eq!(w.people[i].goal,0,"a guest must not walk the length of town to a sleeping host");
        assert!(!w.hosts.contains_key(&w.ph(i)));
        assert_eq!((w.people[i].x,w.people[i].z),start);
    }

    #[test]
    fn foot_search_never_promises_a_route_through_unwalkable_water() {
        let(mut w,_)=fixture();
        let from=w.map.idx(30,20).unwrap();
        let to=w.map.idx(34,20).unwrap();
        for z in 0..128 {let k=w.map.idx(32,z).unwrap();w.map.kind[k]=terrain::DEEP;}
        assert!(w.map.detour(from,to,1,2).is_none());
        let bridge=w.map.idx(32,22).unwrap();
        w.map.road[bridge]=true;
        let path=w.map.detour(from,to,1,2).unwrap();
        assert!(path.contains(&(bridge as u32)));
        assert!(path.iter().all(|&k|!w.map.is_water(k as usize)||w.map.road[k as usize]));
    }
}

#[cfg(test)]
mod family_pantry67_tests {
    use super::*;

    #[test]
    fn daily_assistance_uses_living_parent_not_deceased_persons_pantry() {
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.0);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        let mother=w.spawn(1,30.0,false,1001).unwrap();
        let father=w.spawn(1,30.0,true,1001).unwrap();
        let child=w.spawn(1,7.0,true,1001).unwrap();
        w.people[child].mother=w.ph(mother);w.people[child].father=w.ph(father);
        w.people[mother].meals=10;w.people[father].meals=10;w.people[child].meals=0;
        w.people[mother].money=0.;w.people[father].money=100.;w.people[child].money=100.;
        // The mother has passed away outdoors; her identity remains until
        // municipal collection, but her pantry is not a source of daily aid.
        w.people[mother].state=State::Corpse;
        w.people[mother].health=0.0;
        let total=w.total_money();
        let mut w=World::load(&w.save()).unwrap();
        w.daily(child,1);
        assert_eq!((w.people[mother].meals,w.people[father].meals,w.people[child].meals),(10,7,3));
        assert_eq!((w.people[mother].money,w.people[father].money,w.people[child].money),(0.,90.,110.));
        assert_eq!(w.total_money(),total);
    }

    #[test]
    fn daily_parent_transfer_uses_both_pantry_reserves_without_double_allowance() {
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.0);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        let mother=w.spawn(1,30.0,false,1001).unwrap();
        let father=w.spawn(1,30.0,true,1001).unwrap();
        let child=w.spawn(1,7.0,true,1001).unwrap();
        w.people[child].mother=w.ph(mother);w.people[child].father=w.ph(father);
        w.people[mother].meals=1;w.people[father].meals=10;w.people[child].meals=0;
        w.people[mother].money=100.;w.people[father].money=100.;w.people[child].money=100.;
        let total=w.total_money();
        w.daily(child,1);
        assert_eq!((w.people[mother].meals,w.people[father].meals,w.people[child].meals),(0,8,3));
        assert_eq!((w.people[mother].money,w.people[father].money,w.people[child].money),(90.,100.,110.));
        assert_eq!(w.total_money(),total);
        let mut loaded=World::load(&w.save()).unwrap();
        loaded.daily(child,1);
        assert_eq!((loaded.people[mother].meals,loaded.people[father].meals,loaded.people[child].meals),(0,5,6));
    }

    #[test]
    fn daily_allowance_uses_second_parent_if_first_has_no_money() {
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.0);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        let mother=w.spawn(1,30.0,false,1001).unwrap();
        let father=w.spawn(1,30.0,true,1001).unwrap();
        let child=w.spawn(1,7.0,true,1001).unwrap();
        w.people[child].mother=w.ph(mother);w.people[child].father=w.ph(father);
        w.people[mother].meals=10;w.people[father].meals=10;w.people[child].meals=0;
        w.people[mother].money=0.;w.people[father].money=100.;w.people[child].money=100.;
        let total=w.total_money();
        w.daily(child,1);
        assert_eq!((w.people[mother].meals,w.people[father].meals,w.people[child].meals),(7,10,3));
        assert_eq!((w.people[mother].money,w.people[father].money,w.people[child].money),(0.,90.,110.));
        assert_eq!(w.total_money(),total);
        // A full pantry must not suppress the existing daily allowance.
        let mut loaded=World::load(&w.save()).unwrap();
        loaded.people[child].meals=14;
        loaded.daily(child,1);
        assert_eq!((loaded.people[mother].meals,loaded.people[father].meals,loaded.people[child].meals),(7,10,14));
        assert_eq!((loaded.people[mother].money,loaded.people[father].money,loaded.people[child].money),(0.,81.,119.));
        assert_eq!(loaded.total_money(),total);
        // Reverse which parent has funds. The original preference still
        // applies, so the first parent pays exactly once when able.
        loaded.people[mother].money=81.;loaded.people[father].money=0.;
        loaded.people[child].meals=12;
        loaded.daily(child,1);
        assert_eq!((loaded.people[mother].meals,loaded.people[father].meals,loaded.people[child].meals),(5,10,14));
        assert!((loaded.people[mother].money-72.9).abs()<1e-9);
        assert!((loaded.people[child].money-127.1).abs()<1e-9);
        assert_eq!(loaded.people[father].money,0.);
        assert!((loaded.total_money()-total).abs()<1e-7);
    }

    #[test]
    fn daily_parent_transfer_preserves_food_when_child_pantry_nearly_full() {
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS);
        w.map.height.fill(4.0);
        let country=w.add_country().unwrap();
        w.found_city(country,84,84,0).unwrap();
        let mother=w.spawn(1,30.0,false,1001).unwrap();
        let child=w.spawn(1,7.0,true,1001).unwrap();
        w.people[child].mother=w.ph(mother);
        w.people[mother].meals=10;
        w.people[child].meals=13;
        let total=w.people[mother].meals+w.people[child].meals;
        w.daily(child,1);
        assert_eq!((w.people[mother].meals,w.people[child].meals),(9,14));
        assert_eq!(w.people[mother].meals+w.people[child].meals,total);
        w.daily(child,1);
        assert_eq!((w.people[mother].meals,w.people[child].meals),(9,14));
        // Shopping can already have filled the child's pantry beyond the
        // parental assistance cap; do not delete those meals either.
        w.people[child].meals=16;
        w.daily(child,1);
        assert_eq!((w.people[mother].meals,w.people[child].meals),(9,16));
        let loaded=World::load(&w.save()).unwrap();
        assert_eq!((loaded.people[mother].meals,loaded.people[child].meals),(9,16));
    }
}

#[cfg(test)]
mod civilian_hospital_meal013_tests {
    use super::*;
    use crate::map::terrain;

    #[test]
    fn visiting_patient_eats_from_hospital_city_not_home_city() {
        let mut w=World::new(128,42);
        w.map.kind.fill(terrain::GRASS);
        w.map.height.fill(4.);
        let country=w.add_country().unwrap();
        w.found_city(country,24,24,0).unwrap();
        w.found_city(country,84,84,0).unwrap();
        w.cfg.auto_growth=false;
        w.cfg.auto_war=false;
        w.draw_road(10,70,100,70);
        w.roads.rebuild(&w.map);
        let hospital=w.place(crate::catalog::kind::HOSPITAL,64,71,2,1.).unwrap();
        let i=w.spawn(1,30.,true,1).unwrap();
        w.put_inside(i,hospital,Act::Heal,600);
        w.people[i].day=w.day();
        w.people[i].hunger=1.5;
        w.people[i].health=0.5;
        w.cities[0].stock[FOOD]=0.;
        w.cities[1].stock[FOOD]=20.;
        assert_eq!(w.b(hospital).unwrap().city,2);
        assert_eq!(w.people[i].city,1);
        w.finish_activity(i);
        assert_eq!(w.cities[0].stock[FOOD],0.);
        assert_eq!(w.cities[1].stock[FOOD],17.);
        assert!(w.people[i].hunger<0.1);
        assert!(w.people[i].health>0.5);
        let bytes=w.save();
        let mut w=World::load(&bytes).unwrap();
        assert_eq!(w.cities[0].stock[FOOD],0.);
        assert_eq!(w.cities[1].stock[FOOD],17.);
        assert!(w.people[i].hunger<0.1);
        let stable=w.save();assert!(World::load(&stable).unwrap().save()==stable);
        // The opposite shortage must not withdraw food from the home city
        // when the hospital's own warehouse has no meals left.
        w.people[i].hunger=1.5;
        w.cities[0].stock[FOOD]=20.;
        w.cities[1].stock[FOOD]=0.;
        w.finish_activity(i);
        assert_eq!(w.cities[0].stock[FOOD],20.);
        assert_eq!(w.cities[1].stock[FOOD],0.);
        assert_eq!(w.people[i].hunger,1.5);
    }
}

#[cfg(test)]
mod civilian_frontier_food015_tests {
    use super::*;
    use crate::map::terrain;

    fn town() -> (World, usize, Handle, Handle, Handle) {
        let mut w=World::new(128,42);
        w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
        let country=w.add_country().unwrap();
        w.frontier=true;w.cfg.auto_growth=false;w.cfg.auto_war=false;
        w.found_city(country,84,84,0).unwrap();
        // Only the three test venues below are relevant; do not start an
        // unrelated builders' shift while evaluating civilian errands.
        for b in &mut w.buildings {b.progress=1.0;}
        w.cities[0].stats.open_jobs.clear();
        w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
        w.tick=12*w.hour_ticks();
        let home=w.place(kind::HOUSE,20,21,1,1.).unwrap();
        let shop=w.place(kind::SHOP,25,21,1,1.).unwrap();
        let cafe=w.place(kind::RESTAURANT,32,21,1,1.).unwrap();
        let i=w.spawn(1,35.,true,1).unwrap();
        w.b_mut(home).unwrap().residents=1;
        let start=w.map.center(w.b(shop).unwrap().access as usize);
        let p=&mut w.people[i];
        p.home=home;(p.x,p.z)=start;p.energy=0.85;p.joy=0.95;
        p.money=50.;p.meals=14;p.hunger=1.2;
        w.cities[0].stock[FOOD]=100.;w.cities[0].price[FOOD]=2.;
        (w,i,home,shop,cafe)
    }

    #[test]
    fn hungry_frontier_resident_returns_to_real_pantry_if_grocery_trip_is_impossible() {
        for (meals,stock,price,wallet) in [(14,100.,2.,50.),(4,0.,2.,50.),(4,100.,8.,9.)] {
            let (mut w,i,home,_,cafe)=town();
            w.b_mut(cafe).unwrap().progress=0.5;
            w.people[i].meals=meals;w.people[i].money=wallet;
            w.cities[0].stock[FOOD]=stock;w.cities[0].price[FOOD]=price;
            let mut w=World::load(&w.save()).unwrap();
            let start=(w.people[i].x,w.people[i].z);
            w.decide(i);
            assert_eq!((w.people[i].goal,w.people[i].act),(home,Act::Eat),"a useless grocery trip delays a real meal: meals={meals} stock={stock} price={price} wallet={wallet}");
            assert_eq!((w.people[i].x,w.people[i].z),start);
            let mut ate=false;
            for _ in 0..1600 {
                w.tick+=1;w.update_people();
                if w.people[i].meals<meals {
                    assert_eq!(w.people[i].place,home);ate=true;break;
                }
            }
            assert!(ate,"the resident actually completes a meal after walking home");
            assert_eq!(w.cities[0].stock[FOOD],stock);
            assert_eq!(w.people[i].money,wallet);
            assert!(w.people[i].hunger<0.8);
        }
    }

    #[test]
    fn frontier_stock_up_only_when_food_is_for_sale_and_can_still_use_preferred_shops() {
        for (stock,price,wallet) in [(0.,2.,50.),(100.,8.,9.)] {
            let (mut w,i,_,shop,_)=town();
            w.people[i].hunger=0.;w.people[i].meals=1;w.people[i].money=wallet;
            w.cities[0].stock[FOOD]=stock;w.cities[0].price[FOOD]=price;
            w.decide(i);
            assert_ne!(w.people[i].goal,shop,"unavailable groceries must not trigger a stock-up trip");
        }
        let (mut w,i,_,shop,_)=town();
        w.people[i].meals=1;w.people[i].hunger=0.;
        w.decide(i);
        assert_eq!((w.people[i].goal,w.people[i].act),(shop,Act::Shop));
        let mut bought=false;
        for _ in 0..900 {
            w.tick+=1;w.update_people();
            if w.people[i].meals>1 {bought=true;break;}
        }
        assert!(bought,"affordable groceries are actually purchased after arrival");
        assert!(w.cities[0].stock[FOOD]<100.);
        assert!(w.people[i].money<50.);
        // The frontier's existing wealth preference still sends an adult
        // who can afford a restaurant to an open cafe rather than a shop.
        let (mut w,i,_,_,cafe)=town();
        w.people[i].meals=1;w.people[i].money=100.;
        w.decide(i);
        assert_eq!((w.people[i].goal,w.people[i].act),(cafe,Act::Eat));
    }
}

#[cfg(test)]
mod civilian_grocer_queue013_tests {
    use super::*;
    use crate::{map::terrain,rng::Rng};

    fn market(frontier:bool)->(World,Handle,Handle,Handle) {
        let mut w=World::new(128,42);
        w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
        let country=w.add_country().unwrap();
        // An empty founded town; same hand-built ordinary shopping district
        // exercises both small-frontier and established-city choices.
        w.frontier=true;w.cfg.auto_growth=false;w.cfg.auto_war=false;
        w.found_city(country,84,84,0).unwrap();w.frontier=frontier;
        w.cities[0].stats.open_jobs.clear();
        w.draw_road(8,20,68,20);w.roads.rebuild(&w.map);
        w.tick=12*w.hour_ticks();
        let home=w.place(kind::HOUSE,12,21,1,1.).unwrap();
        let near=w.place(kind::SHOP,28,21,1,1.).unwrap();
        let alt=w.place(kind::SHOP,30,21,1,1.).unwrap();
        w.cities[0].stock[FOOD]=3000.;w.cities[0].price[FOOD]=2.;
        (w,home,near,alt)
    }
    fn shopper(w:&mut World,home:Handle,seed:u32)->usize {
        let i=w.spawn(1,35.,true,seed).unwrap();w.b_mut(home).unwrap().residents+=1;
        let p=&mut w.people[i];p.home=home;p.has_car=false;p.meals=1;p.money=30.;p.hunger=0.6;p.energy=0.9;
        w.put_inside(i,home,Act::Home,10000);i
    }
    fn prefer(w:&mut World,h:Handle) {
        let bs=&w.cities[0].buildings;
        let index=bs.iter().position(|&i|w.bh(i as usize)==h).unwrap();
        w.rng=(0..10000).find_map(|seed|{let r=Rng::new(seed);let mut probe=r.clone();(probe.below(bs.len())==index).then_some(r)}).unwrap();
    }
    #[test]
    fn full_batch_chooses_another_reachable_grocer_while_residents_are_still_on_the_stairs() {
        for (frontier,reload) in [(true,false),(true,true),(false,true)] {
            let (mut w,home,shop,alt)=market(frontier);
            let visitor=shopper(&mut w,home,1000);let away=w.place(kind::HOUSE,52,21,1,1.).unwrap();
            // Materialize this tick's derived index BEFORE the departures,
            // so it must track committed trips, not just the previous tick.
            w.prepare_crowd();
            let cap=crowd_capacity(w.b(shop).unwrap());
            for k in 0..cap{
                let i=shopper(&mut w,away,100+k);w.go(i,shop,Act::Shop);
                assert_eq!(w.people[i].place,away);
                assert_eq!(w.indoor_journeys[&w.ph(i)].phase,2);
            }
            assert_eq!(w.b(shop).unwrap().occupants,0);
            if reload {w=World::load(&w.save()).unwrap();}
            prefer(&mut w,shop);let (to,act)=w.food_outing(visitor).unwrap();
            assert_eq!(to,alt,"a full service batch is already on the way to the preferred shop");
            assert_eq!(act,Act::Shop);w.go(visitor,to,act);
            let mut bought=false;let mut prev=(w.people[visitor].x,w.people[visitor].z);
            for _ in 0..4200 {
                let previous_state=w.people[visitor].state;
                w.tick+=1;w.update_people();
                let p=&w.people[visitor];
                if previous_state==State::Moving && p.state==State::Moving {
                    assert!((p.x-prev.0).hypot(p.z-prev.1)<0.301);
                }
                prev=(p.x,p.z);
                if p.meals>1 {
                    assert_eq!(p.place,alt);assert!(p.money<30.);bought=true;break;
                }
            }
            assert!(bought,"physical alternative-shop arrival and paid purchase");
        }
    }

    #[test]
    fn cancelled_stair_booking_releases_space_and_closed_outlets_are_not_substituted() {
        let (mut w,home,shop,alt)=market(true);
        let newcomer=shopper(&mut w,home,2000);
        let mut ids=vec![];
        for k in 0..crowd_capacity(w.b(shop).unwrap()){
            let i=shopper(&mut w,home,100+k);w.go(i,shop,Act::Shop);ids.push(i);
        }
        w.prepare_crowd();
        prefer(&mut w,shop);assert_eq!(w.food_outing(newcomer).unwrap().0,alt);
        w.go(ids[0],home,Act::Home);
        prefer(&mut w,shop);assert_eq!(w.food_outing(newcomer).unwrap().0,shop,"cancelled commitment leaves a real place");
        w.go(ids[0],shop,Act::Shop);w.b_mut(alt).unwrap().progress=0.5;
        prefer(&mut w,shop);assert_eq!(w.food_outing(newcomer).unwrap().0,shop,"don't abandon the only open grocer");
    }

    #[test]
    fn stalled_saved_shopper_changes_destination_on_pavement_but_not_on_the_road() {
        for safe in [true,false] {
            let (mut w,home,shop,alt)=market(true);
            let away=w.place(kind::HOUSE,52,21,1,1.).unwrap();
            for k in 0..48{
                let i=shopper(&mut w,away,100+k);w.go(i,shop,Act::Shop);
            }
            let i=w.spawn(1,35.,true,1024).unwrap();
            let k=w.map.idx(25,20).unwrap();
            let (x,z)=w.map.center(k);let p=&mut w.people[i];
            p.home=home;p.has_car=false;p.meals=1;p.money=30.;p.hunger=0.6;p.energy=0.9;
            (p.x,p.z)=(x,z+if safe{4.8}else{0.});
            w.go(i,shop,Act::Shop);
            assert_eq!(w.people[i].goal,shop);
            w.people[i].waited=36;
            w.tick+=(120-(w.tick+i as u32)%120)%120;
            w=World::load(&w.save()).unwrap();w.index_pedestrians();
            let p=&w.people[i];let prev=(p.x,p.z);assert_eq!(w.pedestrian_roadway(prev),!safe);
            w.advance(i);
            let p=&w.people[i];assert_eq!(p.goal,if safe{alt}else{shop});
            assert!((p.x-prev.0).hypot(p.z-prev.1)<0.301,"no jump on a route change");
            if safe{
                let mut bought=false;
                for _ in 0..2400{w.tick+=1;w.update_people();if w.people[i].meals>1{assert_eq!(w.people[i].place,alt);bought=true;break;}}
                assert!(bought,"rerouted shopper completes the new purchase");
            }
        }
    }
}

#[cfg(test)]
mod route_rework_civilian_tests {
    use super::*;
    use crate::map::terrain;
    fn fixture()->(World,usize) {
        let mut w=World::new(128,42);
        w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
        let country=w.add_country().unwrap();
        w.found_city(country,84,84,0).unwrap();
        w.cfg.auto_growth=false;w.cfg.auto_war=false;
        let i=w.spawn(1,25.,true,1).unwrap();
        w.people[i].seed=42;w.people[i].has_car=false;
        (w,i)
    }
    fn corridor(w:&World,path:&[u32],a:usize,b:usize) {
        assert_eq!(path.first().copied(),Some(a as u32));
        assert_eq!(path.last().copied(),Some(b as u32));
        assert!(path.iter().all(|&k|w.walk_cell_open(k as usize)));
        assert!(path.windows(2).all(|s|w.walk_segment_open(s[0] as usize,s[1] as usize)));
    }

    #[test]
    fn closed_compressed_edge_is_replanned_with_real_parallel_road(){
        let(mut w,i)=fixture();
        w.draw_road(10,20,48,20);
        w.roads.rebuild(&w.map);
        // Fix the entrance to the main street before building its bypass.
        let job=w.place(kind::OFFICE,42,21,1,1.).unwrap();
        w.draw_road(10,20,10,25);w.draw_road(10,25,48,25);w.draw_road(48,20,48,25);
        w.roads.rebuild(&w.map);
        let a=w.map.idx(13,20).unwrap();
        let b=w.b(job).unwrap().access as usize;
        let path=w.roads.route(&w.map,a,b).unwrap();let path=w.walking_path(path);
        let pos=w.map.center(a);
        let c=&mut w.people[i];c.goal=job;c.act=Act::Work;c.state=State::Moving;c.ride=Ride::Foot;
        c.path=path;c.leg=0;c.x=pos.0;c.z=pos.1+4.8;
        let crossed=w.map.idx(25,20).unwrap();
        assert_eq!(w.map.xz(b).1,20);
        assert!(w.people[i].path.windows(2).any(|s|{
            let((x,z),(xx,zz))=(w.map.xz(s[0] as usize),w.map.xz(s[1] as usize));
            z==20&&zz==20&&x.min(xx)<=25&&x.max(xx)>=25
        }));
        assert!(w.set_road(crossed,false));w.map.kind[crossed]=terrain::DEEP;
        w.tick+= (31+i as u32%31-w.tick%31)%31;
        assert!(w.pedestrian_route_stale(i),"stale route detected before reaching the hole");
        let feet=(w.people[i].x,w.people[i].z);
        w.repath(i);
        let p=&w.people[i];assert_eq!(p.goal,job);assert_eq!((p.x,p.z),feet);
        corridor(&w,&p.path,a,b);assert!(!p.path.contains(&(crossed as u32)));
        assert!(p.path.iter().any(|&k|w.map.xz(k as usize).1==25));
        assert!(!w.pedestrian_route_stale(i));
    }

    #[test]
    fn alternate_component_connector_uses_real_lawn_and_road_cells(){
        let(mut w,_)=fixture();
        // The nearest road is a disconnected dead end; the useful road sits
        // two cells farther south with no continuous street between them.
        w.draw_road(8,20,12,20);w.draw_road(8,23,60,23);
        w.roads.rebuild(&w.map);
        let a=w.map.idx(10,21).unwrap();let b=w.map.idx(55,23).unwrap();
        let path=w.plan_walk(a,b,w.map.center(a),false,None).unwrap();
        corridor(&w,&path,a,b);
        assert!(path.iter().any(|&k|w.map.xz(k as usize).1==22));
        let walk=w.walking_path(path);corridor(&w,&walk,a,b);
    }

    #[test]
    fn removed_road_on_dry_ground_remains_a_real_walking_connection(){
        let(mut w,_)=fixture();
        w.draw_road(10,20,40,20);
        let a=w.map.idx(10,20).unwrap();let b=w.map.idx(40,20).unwrap();
        let gap=w.map.idx(25,20).unwrap();
        assert!(w.set_road(gap,false));
        // A deleted road surface does not magically become impassable
        // water. Its land cell may provide a legitimate pedestrian detour.
        assert!(!w.map.is_water(gap)&&!w.map.road[gap]);
        let path=w.plan_walk(a,b,w.map.center(a),false,None).unwrap();
        corridor(&w,&path,a,b);
        assert!(path.contains(&(gap as u32)));
    }

    #[test]
    fn deleted_destination_access_still_reachable_from_connected_road(){
        let(mut w,_)=fixture();
        w.draw_road(10,20,40,20);
        let a=w.map.idx(10,20).unwrap();let b=w.map.idx(40,20).unwrap();
        assert!(w.set_road(b,false));
        let path=w.plan_walk(a,b,w.map.center(a),false,None).unwrap();
        corridor(&w,&path,a,b);
        assert!(!w.map.road[b],"endpoint is safe land, no imaginary road restored");
        assert!(!w.roads.dirty);
    }

    #[test]
    fn wider_bounded_detour_can_reach_gap_outside_legacy_window(){
        let(mut w,_)=fixture();
        let a=w.map.idx(30,20).unwrap();let b=w.map.idx(34,20).unwrap();
        for z in 0..128 {let k=w.map.idx(32,z).unwrap();w.map.kind[k]=terrain::DEEP;w.map.road[k]=false;}
        let gap=w.map.idx(32,35).unwrap();w.map.kind[gap]=terrain::GRASS;
        w.roads.rebuild(&w.map);
        assert!(w.map.detour(a,b,1,2).is_none());
        let path=w.plan_walk(a,b,w.map.center(a),false,None).unwrap();
        corridor(&w,&path,a,b);assert!(path.contains(&(gap as u32)));
    }

    #[test]
    fn corrupt_or_obsolete_anchor_replans_without_teleport_or_panic(){
        let(mut w,i)=fixture();
        w.draw_road(10,20,48,20);w.roads.rebuild(&w.map);
        let job=w.place(kind::OFFICE,42,21,1,1.).unwrap();
        let a=w.map.idx(13,20).unwrap();let b=w.b(job).unwrap().access as usize;let pos=w.map.center(a);
        let c=&mut w.people[i];c.goal=job;c.act=Act::Work;c.state=State::Moving;c.ride=Ride::Foot;
        c.path=vec![a as u32,u32::MAX,b as u32];c.leg=1;c.waited=180;c.x=pos.0;c.z=pos.1+4.8;
        let feet=(c.x,c.z);
        assert!(w.pedestrian_route_stale(i));
        w.repath(i);
        assert_eq!((w.people[i].x,w.people[i].z),feet);
        corridor(&w,&w.people[i].path,a,b);
    }
}

#[cfg(test)]
mod portal_watchdog_tests {
    use super::*;
    use crate::map::terrain;

    #[test]
    fn ordinary_portal_retry_age_survives_reload_and_mobile_blocker_walks_off() {
        let mut w=World::new(128,29);
        w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
        w.cfg.auto_growth=false;w.cfg.auto_war=false;
        let c=w.add_country().unwrap();w.found_city(c,84,84,0).unwrap();
        w.draw_road(11,20,58,20);w.roads.rebuild(&w.map);
        let room=w.place(kind::OFFICE,34,21,1,1.).unwrap();
        let b=w.b(room).unwrap();let door=w.door_approach(b);
        let leaving=w.spawn(1,30.,true,101).unwrap();let id=w.ph(leaving);
        w.people[leaving].has_car=false;
        w.put_inside(leaving,room,Act::Work,3000);
        let blocker=w.spawn(1,33.,true,102).unwrap();
        let p=&mut w.people[blocker];p.has_car=false;p.state=State::Duty;p.x=door.0;p.z=door.1;
        let first=w.tick+2;
        w.indoor_journeys.insert(id,IndoorJourney{phase:2,start:w.tick,end:first,from:1.,floor:0});
        w.schedule(leaving,first);

        let pop=w.population;
        for t in first..first+39{
            w.tick=t;w.index_pedestrians();w.watchdog_portals();
            if w.people[leaving].wake==t {
                assert!(!w.finish_exit_slot(leaving),"must not move through a stationary worker");
            }
            assert!(!w.watchdog_portal_moved(blocker));
            assert_eq!((w.people[blocker].x,w.people[blocker].z),door);
            assert_eq!(w.people[leaving].place,room);
            let j=w.indoor_journeys[&id];
            assert_eq!(j.start,first,"retry must preserve initial blocked time");
            assert_eq!(j.progress(t),0.0);
            if t==first+25 {
                let loaded=World::load(&w.save()).unwrap();
                assert_eq!(loaded.indoor_journeys[&id].start,first);
                w=loaded;
            }
        }
        // The obstruction is now free to move. The watchdog gets a legal
        // step before other residents use the gate; it cannot move twice.
        w.people[blocker].state=State::Moving;
        let mut forced=0;
        for _ in 0..36{
            w.tick+=1;w.index_pedestrians();
            let from=(w.people[blocker].x,w.people[blocker].z);
            w.watchdog_portals();
            let to=(w.people[blocker].x,w.people[blocker].z);
            w.watchdog_portals();
            assert_eq!(to,(w.people[blocker].x,w.people[blocker].z));
            if w.watchdog_portal_moved(blocker){
                forced+=1;
                let step=(to.0-from.0).hypot(to.1-from.1);
                assert!((0.001..=0.241).contains(&step));
                assert!(!w.pedestrian_roadway(to));
            }else{assert_eq!(to,from);}
            if w.people[leaving].wake==w.tick&&w.finish_exit_slot(leaving) {
                w.exit_to_street(leaving,false);
                assert_eq!(w.people[leaving].state,State::Moving);
                assert_eq!(w.people[leaving].place,0);
                assert_eq!(w.population,pop);
                assert!((to.0-door.0).hypot(to.1-door.1)>=DOOR_BODY_GAP);
                assert!(forced>=3,"several physical steps were required to clear the aperture");
                return;
            }
        }
        panic!("an available legal patch of porch never freed the stalled door");
    }
}

#[cfg(test)]
mod watchdog_route_tests {
    use super::*;
    use crate::map::terrain;

    fn fixture()->(World,usize) {
        let mut w=World::new(128,57);
        w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
        let country=w.add_country().unwrap();
        w.found_city(country,94,94,0).unwrap();
        w.cfg.auto_growth=false;w.cfg.auto_war=false;
        w.tick=10*w.hour_ticks();
        let i=w.spawn(1,25.,true,901).unwrap();
        w.people[i].seed=42;w.people[i].has_car=false;
        (w,i)
    }
    fn foot_route(w:&mut World,i:usize,cell:usize,goal:Handle,act:Act) {
        let pos=w.map.center(cell);
        let to=w.b(goal).unwrap().access as usize;
        let path=w.plan_walk(cell,to,pos,false,None).unwrap();
        let path=w.walking_path(path);
        let p=&mut w.people[i];
        p.x=pos.0;p.z=pos.1+4.55;p.state=State::Moving;p.ride=Ride::Foot;
        p.goal=goal;p.act=act;p.path=path;p.leg=0;
    }

    #[test]
    fn watchdog_splices_real_crowd_bypass_and_uses_it_without_a_jump() {
        let (mut w,i)=fixture();
        w.draw_road(7,20,49,20);w.roads.rebuild(&w.map);
        let job=w.place(kind::OFFICE,34,21,1,1.).unwrap();
        let from=w.map.idx(12,20).unwrap();
        foot_route(&mut w,i,from,job,Act::Work);w.people[i].job=job;
        let old=w.people[i].path.clone();
        w.index_pedestrians();
        assert!(!w.watchdog_replan(i,2),"unchanged unoccupied route isn't a recovery");

        // Live stationary residents occupy the narrow same-side curb
        // across three successive cells. The other cells remain traversable.
        for cell_x in 13..=15 {
            let k=w.map.idx(cell_x,20).unwrap();
            let (cx,cz)=w.map.center(k);
            for n in 0..24 {
                let j=w.spawn(1,25.,true,700+n).unwrap();
                let p=&mut w.people[j];p.state=State::Duty;p.ride=Ride::Foot;p.has_car=false;
                p.x=cx-4.2+(n%8)as f32*1.2;p.z=cz+4.0+(n/8) as f32*0.6;
            }
        }
        w.index_pedestrians();
        let feet=(w.people[i].x,w.people[i].z,w.people[i].heading);
        assert!(w.watchdog_replan(i,2),"a real occupied corridor justifies a material detour");
        let p=&w.people[i];
        assert_eq!((p.x,p.z,p.heading),feet,"a changed route never offsets the body");
        assert_eq!(p.goal,job);assert_eq!(p.job,job);
        assert_ne!(p.path,old);
        assert!(p.path.iter().any(|&k|w.map.xz(k as usize).1!=20));
        assert!(p.path.windows(2).all(|s|w.walk_segment_open(s[0] as usize,s[1] as usize)));
        let mut crossed=false;
        let mut reached=false;
        let mut prev=(p.x,p.z);
        for _ in 0..5000 {
            w.tick+=1;w.index_pedestrians();w.advance(i);
            let p=&w.people[i];
            if p.state==State::Inside{assert_eq!(p.place,job);reached=true;break;}
            assert!((p.x-prev.0).hypot(p.z-prev.1)<0.301,"physical walk budget");
            let k=w.map.at(p.x,p.z).unwrap();
            assert!(!w.map.is_water(k)||w.map.road[k]);
            crossed|=w.map.xz(k).1!=20&&p.x<20.*CELL;
            prev=(p.x,p.z);
        }
        assert!(crossed&&reached,"the same citizen follows the bypass and actually enters their original destination");
    }

    #[test]
    fn closed_public_goal_uses_accessible_same_role_instead_of_altering_assignments() {
        let (mut w,i)=fixture();
        w.draw_road(7,20,41,20);w.roads.rebuild(&w.map);
        let old=w.place(kind::SHOP,29,21,1,1.).unwrap();
        let alternate=w.place(kind::SHOP,22,21,1,1.).unwrap();
        let home=w.place(kind::HOUSE,11,21,1,1.).unwrap();
        let from=w.map.idx(16,20).unwrap();
        foot_route(&mut w,i,from,old,Act::Shop);
        w.people[i].home=home;w.people[i].money=100.;
        w.cities[0].stock[FOOD]=10.;w.cities[0].price[FOOD]=4.;
        w.b_mut(old).unwrap().fire=1.;
        let before=(w.people[i].x,w.people[i].z,w.people[i].home,w.people[i].job);
        assert!(!w.watchdog_replan(i,2),"not a stage-two cancellation");
        assert!(w.watchdog_replan(i,3));
        let p=&w.people[i];
        assert_eq!((p.x,p.z,p.home,p.job),before);
        assert_eq!(p.goal,alternate);assert_eq!(p.act,Act::Shop);
        assert_eq!(p.path.last().copied(),Some(w.b(alternate).unwrap().access));
    }

    #[test]
    fn disconnected_component_releases_route_without_reassigning_work() {
        let (mut w,i)=fixture();
        w.draw_road(7,20,41,20);w.roads.rebuild(&w.map);
        let job=w.place(kind::OFFICE,30,21,1,1.).unwrap();
        let from=w.map.idx(12,20).unwrap();
        foot_route(&mut w,i,from,job,Act::Work);w.people[i].job=job;
        for x in 11..=13 {for z in 19..=21 {
            if (x,z)==(12,20){continue;}
            let k=w.map.idx(x,z).unwrap();
            w.set_road(k,false);w.map.kind[k]=terrain::DEEP;
        }}
        w.roads.rebuild(&w.map);
        let before=(w.people[i].x,w.people[i].z);
        assert!(!w.watchdog_replan(i,2));
        assert_eq!(w.people[i].goal,job);
        assert!(w.watchdog_replan(i,3));
        assert_eq!(w.people[i].goal,0);assert_eq!(w.people[i].job,job);
        assert_eq!((w.people[i].x,w.people[i].z),before);
    }

    #[test]
    fn live_signal_corridor_and_valid_unblocked_work_are_not_abandoned() {
        let (mut w,i)=fixture();
        w.draw_road(7,20,41,20);
        let job=w.place(kind::OFFICE,30,21,1,1.).unwrap();
        w.draw_road(17,12,17,28);w.roads.rebuild(&w.map);
        let from=w.map.idx(16,20).unwrap();
        foot_route(&mut w,i,from,job,Act::Work);
        let (x,z)=w.map.center(w.map.idx(17,20).unwrap());
        w.people[i].x=x-4.8;w.people[i].z=z+4.5;
        assert!(!w.pedestrian_chat_safe((w.people[i].x,w.people[i].z)));
        let path=w.people[i].path.clone();
        assert!(!w.watchdog_replan(i,4));
        assert_eq!(w.people[i].path,path);assert_eq!(w.people[i].goal,job);
        let from=w.map.idx(9,20).unwrap();
        foot_route(&mut w,i,from,job,Act::Work);
        assert!(!w.watchdog_replan(i,4));
        assert_eq!(w.people[i].goal,job);
    }
}
