//! Persistent civilian vehicles and the parking spaces reserved for their trips.
use crate::catalog::MATERIALS;
use crate::map::{CELL, DIRS};
use crate::types::{handle, slot, Act, Handle, Ride, State};
use crate::world::World;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

pub const FACTORY: u8 = 27;
pub const DEALER: u8 = 28;
pub const PARKING: u8 = 29;
pub const MAX_CARS: usize = 50_000;
/// Half-length including clearance for a pedestrian at either bumper.
pub(crate) const CAR_HALF: f32 = 2.42;
const PRICE: f64 = 360.0;
const WHOLESALE: f64 = PRICE * 55.0 / 100.0;
const PARTS: f32 = 12.0;
const SEATS: usize = 3;
/// How far people walk between a building and a parked car, metres.
const NEAR: f32 = 105.0;
const REACH: f32 = 210.0;
/// Bays a neighbourhood keeps free for arriving drivers.
const SPARE_BAYS: usize = 5;
type Point = (f32, f32);

/// Braking envelope in metres per tick. No square root during cruising.
fn road_speed_limit(distance: f32, straight: bool) -> f32 {
    if straight || distance >= 5.1 { 1.35 }
    else { (0.55_f32.powi(2)+0.30*distance).sqrt().min(1.35) }
}

/// Reused sparse-linked grid: one cell lookup per walking step instead of eighteen tree lookups.
/// Cars may move later in the tick, so their indexed bounds include the maximum step margin.
#[derive(Default)]
pub(crate) struct PedestrianObstacles {
    heads:Vec<u32>, links:Vec<(u32,u32)>, touched:Vec<usize>, tick:Option<u32>,
    private_heading:Vec<(u32,Point)>,
}

impl PedestrianObstacles {
    fn reset(&mut self,n:usize,tick:u32){
        if self.heads.len()!=n {self.heads=vec![u32::MAX;n];self.touched.clear();}
        for k in self.touched.drain(..){self.heads[k]=u32::MAX;}
        self.links.clear();self.tick=Some(tick);
    }
    fn insert(&mut self,map:&crate::map::Map,x:f32,z:f32,r:f32,id:u32){
        for cz in ((z-r)/CELL).floor() as i32..=((z+r)/CELL).floor() as i32{
            for cx in ((x-r)/CELL).floor() as i32..=((x+r)/CELL).floor() as i32{
                if let Some(k)=map.idx(cx,cz){let old=self.heads[k];if old==u32::MAX{self.touched.push(k);}self.heads[k]=self.links.len() as u32;self.links.push((id,old));}
            }
        }
    }
    /// Parked cars keep the same yaw over many ticks. Cache its exact trig
    /// result; check the angle bits again at query time because an earlier
    /// driver may have turned since the beginning-of-tick survey.
    fn update_private_heading(&mut self,id:usize,yaw:f32){
        let bits=yaw.to_bits();
        if let Some(entry)=self.private_heading.get_mut(id){
            if entry.0!=bits{*entry=(bits,yaw.sin_cos());}
        }else{self.private_heading.push((bits,yaw.sin_cos()));}
    }
    fn private_heading(&self,id:usize,yaw:f32)->Point{
        self.private_heading.get(id).filter(|e|e.0==yaw.to_bits()).map_or_else(||yaw.sin_cos(),|e|e.1)
    }
    fn iter(&self,cell:usize)->impl Iterator<Item=u32>+'_ {
        let mut head=self.heads.get(cell).copied().unwrap_or(u32::MAX);
        std::iter::from_fn(move||{let &(id,next)=self.links.get(head as usize)?;head=next;Some(id)})
    }
}

/// Dense lookup into a pool of occupied pedestrian cells. Cell lists preserve
/// insertion order, just as the former BTreeMap did; neither walkers nor
/// collision samples are dropped. Only touched cells are reset between ticks.
#[derive(Default)]
pub(crate) struct PedestrianCells {
    index: Vec<u32>,
    lists: Vec<Vec<u32>>,
    touched: Vec<usize>,
}
impl PedestrianCells {
    pub(crate) fn reset(&mut self, size:usize) {
        if self.index.len()!=size {
            self.index.clear();self.index.resize(size,u32::MAX);
            self.touched.clear();
        }else{
            for k in self.touched.drain(..){self.index[k]=u32::MAX;}
        }
    }
    pub(crate) fn get(&self,k:&usize)->Option<&Vec<u32>> {
        let id=*self.index.get(*k)?;
        self.lists.get(id as usize)
    }
    pub(crate) fn cell_mut(&mut self,k:usize)->&mut Vec<u32> {
        if k>=self.index.len(){self.index.resize(k+1,u32::MAX);}
        let id=self.index[k];
        if id!=u32::MAX{return &mut self.lists[id as usize];}
        let id=self.touched.len();
        self.touched.push(k);self.index[k]=id as u32;
        if id==self.lists.len(){self.lists.push(Vec::new());}
        self.lists[id].clear();
        &mut self.lists[id]
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Bay {
    lot: Handle,
    stall: u8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Owner {
    Citizen(Handle),
    Business(Handle),
    City(u16),
}

#[derive(Serialize, Deserialize)]
pub struct Trip {
    pub driver: Handle,
    pub from: Handle,
    pub goal: Handle,
    pub bay: Bay,
    pub passengers: Vec<Handle>,
    delivery: bool,
    stage: Stage,
    pickup: Vec<Point>,
    speed: f32,
    wait: u16,
    turns: Vec<Point>,
    next: usize,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
enum Stage {
    Walk,
    Exit,
    Road,
    Park,
    /// A stopped trip safely unloads before the empty car is recovered.
    Abort,
}

#[derive(Serialize, Deserialize)]
pub struct Vehicle {
    pub owner: Owner,
    pub x: f32,
    pub z: f32,
    pub heading: f32,
    pub bay: Option<Bay>,
    pub trip: Option<Trip>,
    #[serde(skip)]
    pub shown: (f32, f32, u32),
}

#[derive(Default, Serialize, Deserialize)]
pub struct Traffic {
    pub vehicles: Vec<Vehicle>,
    pub owned: BTreeMap<Handle, usize>,
    bays: BTreeMap<Bay, usize>,
    drivers: BTreeMap<Handle, usize>,
    riders: BTreeMap<Handle, usize>,
    boarding: BTreeMap<(Handle, Handle), Vec<usize>>,
    intersections: BTreeMap<usize, Handle>,
    crossing: BTreeMap<Handle, usize>,
    orders: BTreeMap<Handle, Handle>,
    locations: BTreeMap<usize, BTreeSet<usize>>,
    #[serde(skip)]
    pub rules: TrafficRules,
}

#[derive(Default, Serialize, Deserialize)]
pub struct TrafficRules {
    parking: BTreeMap<Handle, usize>,
    pub towed: u32,
}

impl Traffic {
    /// Physical registry, including empty cars which couldn't be recovered
    /// to a stall. Only read the spatial cells near a service manoeuvre.
    pub(crate) fn stationary_at(&self,cell:usize)->impl Iterator<Item=&Vehicle> {
        self.locations.get(&cell).into_iter().flatten()
            .filter_map(|&id|self.vehicles.get(id)).filter(|v|!v.driving())
    }
}

impl Vehicle {
    pub fn driving(&self) -> bool {
        self.trip.as_ref().is_some_and(|t| !matches!(t.stage,Stage::Walk|Stage::Abort) && !(t.stage == Stage::Park && t.next >= t.turns.len()))
    }
}

/// Body diameter (metres) and preferred following space. Collision is
/// swept over the whole step, so even a fast pedestrian cannot tunnel through.
const PERSON_GAP:f32=0.50;
const FOLLOW_GAP:f32=0.78;
#[derive(Clone,Copy)]
struct LocalPerson { id:usize, p:Point, heading:f32, mobile:bool, intent:Point }
/// Soft flow forecast for a routed walker. Actual collision still uses the
/// current swept bodies below. Predict just a few walking steps, not an
/// artificial reservation across the entire street. Higher-ID walkers have
/// slightly more incentive to yield where two streams meet.
fn flow_room(from:Point,step:Point,near:&[LocalPerson],who:usize)->f32 {
    let (dx,dz)=(step.0-from.0,step.1-from.1);
    let len=dx.hypot(dz);
    if len<0.001{return 0.0;}
    let motion=(dx/len*0.55,dz/len*0.55);
    let mut room=1.0f32;
    for n in near {
        if !n.mobile{continue;}
        let (x,z)=(from.0-n.p.0,from.1-n.p.1);
        let (vx,vz)=(motion.0-n.intent.0*0.55,motion.1-n.intent.1*0.55);
        let vv=vx*vx+vz*vz;
        if vv<0.00001{continue;}
        let t=(-(x*vx+z*vz)/vv).clamp(0.0,1.0);
        if t<0.04{continue;} // separating or already shoulder-to-shoulder
        let d2=(x+vx*t).powi(2)+(z+vz*t).powi(2);
        let target=if n.id<who{0.88}else{0.72};
        room=room.min((d2/(target*target)).min(1.0));
    }
    room
}
fn gap2(a:Point,b:Point)->f32{(a.0-b.0).powi(2)+(a.1-b.1).powi(2)}
fn clear_people(from:Point,to:Point,near:&[LocalPerson])->bool{
    let (dx,dz)=(to.0-from.0,to.1-from.1);
    let len2=dx*dx+dz*dz;
    if len2<1e-9{return true;}
    near.iter().all(|n|{
        #[cfg(test)] STEERING_BODY_CHECKS.with(|n|n.set(n.get()+1));
        let (x,z)=(from.0-n.p.0,from.1-n.p.1);
        let old=x*x+z*z;
        let end=gap2(to,n.p);
        let dot=x*dx+z*dz;
        if old<PERSON_GAP*PERSON_GAP {
            // Legacy save/dismount overlaps may separate, but cannot burrow
            // further into the other person before escaping.
            return dot>=-0.000001&&end>old+0.000001;
        }
        let t=(-dot/len2).clamp(0.0,1.0);
        (x+t*dx).powi(2)+(z+t*dz).powi(2)>=PERSON_GAP*PERSON_GAP-0.000001
    })
}
// A cluster loaded from an old save can be interpenetrating in several
// directions. Requiring each individual old overlap to shrink on *every*
// move makes a person surrounded by other people mathematically immobile.
// Only for already-overlapping bodies, reduce total penetration energy,
// and never create an overlap with somebody previously clear.
fn separation_gain(from:Point,to:Point,near:&[LocalPerson])->Option<f32>{
    let (dx,dz)=(to.0-from.0,to.1-from.1);
    let length=dx*dx+dz*dz;
    if length<1e-9{return None;}
    let radius2=PERSON_GAP*PERSON_GAP;
    let mut gain=0.0;
    for n in near {
        let (x,z)=(from.0-n.p.0,from.1-n.p.1);
        let old=x*x+z*z;
        let end=gap2(to,n.p);
        if old>=radius2 {
            let t=(-(x*dx+z*dz)/length).clamp(0.0,1.0);
            if (x+t*dx).powi(2)+(z+t*dz).powi(2)<radius2-0.000001{return None;}
        } else {
            let before=radius2-old;let after=(radius2-end).max(0.0);
            gain+=before*before-after*after;
        }
    }
    (gain>0.000002).then_some(gain)
}
#[cfg(test)]
thread_local! {
    static STEERING_LOOKAHEAD:std::cell::Cell<usize>=const{std::cell::Cell::new(0)};
    static STEERING_BODY_CHECKS:std::cell::Cell<usize>=const{std::cell::Cell::new(0)};
}
fn room_at(p:Point,near:&[LocalPerson])->f32{
    near.iter().map(|n|gap2(p,n.p)).fold(FOLLOW_GAP*FOLLOW_GAP,f32::min)
}
/// Does a short step with two clear endpoints enter the open rectangle?
/// Check the intervals on both local axes rather than just the midpoint,
/// which misses shallow corner cuts. Tangential contact stays walkable.
pub(crate) fn enters_car_rectangle(from:Point,to:Point,width:f32,length:f32)->bool {
    let mut first=0.0f32;let mut last=1.0f32;
    for (a,b,half) in [(from.0,to.0,width),(from.1,to.1,length)] {
        if (a>=half&&b>=half)||(a<=-half&&b<=-half){return false;}
        if a==b{continue;}
        let p=(-half-a)/(b-a);let q=(half-a)/(b-a);
        first=first.max(p.min(q));last=last.min(p.max(q));
        if first>=last{return false;}
    }
    true
}
fn distance(a: Point, b: Point) -> f32 {
    (a.0 - b.0).hypot(a.1 - b.1)
}

impl World {
    pub fn motor_kind(&self, style: u8) -> u8 {
        self.defs
            .iter()
            .position(|d| d.style == style)
            .unwrap_or(style as usize) as u8
    }

    fn bay_road(&self, bay: Bay) -> Option<usize> {
        self.b(bay.lot)
            .filter(|b| b.progress >= 1.0 && self.map.road[b.access as usize])
            .map(|b| b.access as usize)
    }

    pub fn parking_entrance(&self, h: Handle) -> Option<f32> {
        let b = self.b(h).filter(|b| self.def(b).style == PARKING)?;
        let (dx, dz) = DIRS[b.side as usize];
        let center = self.center_of(slot(h));
        Some((b.door.0 - center.0) * -dz as f32 + (b.door.1 - center.1) * dx as f32)
    }

    /// The allocation-free parking layout shared by search and manoeuvring.
    fn bay_layout(&self, bay: Bay) -> Option<(Point, f32, [Point;4])> {
        self.bay_road(bay)?;
        let b = self.b(bay.lot)?;
        let (dx, dz) = DIRS[b.side as usize];
        let (dx, dz) = (dx as f32, dz as f32);
        let entrance = self.parking_entrance(bay.lot)?;
        let front = bay.stall < 6;
        let across = if front {
            (0..8)
                .map(|k| k as f32 * 3.0 - 10.5)
                .filter(|x| (x - entrance).abs() >= 3.0)
                .nth(bay.stall as usize)?
        } else {
            (bay.stall - 6) as f32 * 3.0 - 10.5
        };
        let center = self.center_of(slot(bay.lot));
        let aisle = (center.0 - dz * across, center.1 + dx * across);
        let gate = (b.door.0 - dx * 12.0, b.door.1 - dz * 12.0);
        let dir = if front { 1.0 } else { -1.0 };
        let p = (aisle.0 + dx * 7.0 * dir, aisle.1 + dz * 7.0 * dir);
        Some((p, (dx * dir).atan2(dz * dir), [b.door, gate, aisle, p]))
    }

    /// Materialize a route only for a bay actually used by a vehicle.
    fn bay_geometry(&self, bay: Bay) -> Option<(Point, f32, Vec<Point>)> {
        self.bay_layout(bay).map(|(point,yaw,path)| (point,yaw,path.to_vec()))
    }

    /// A bay reservation is not proof that the physical stall is vacant.
    /// Older saves and cancelled trips can leave unreserved vehicles.
    /// For trip planning, ignore cars currently travelling through the lot.
    fn private_car_position_clear(&self,id:usize,at:Point,yaw:f32,stationary_only:bool)->bool {
        let Some(cell)=self.map.at(at.0,at.1)else{return false;};
        let (cx,cz)=self.map.xz(cell);
        let (s,c)=yaw.sin_cos();
        let clear=|other:usize|{
            if other==id{return true;}
            let Some(car)=self.traffic.vehicles.get(other)else{return true;};
            if stationary_only&&car.driving(){return true;}
            if (car.x-at.0).abs()>5.0||(car.z-at.1).abs()>5.0{return true;}
            let (os,oc)=car.heading.sin_cos();
            ![-1.25f32,0.,1.25].into_iter().any(|k|
                [-1.25f32,0.,1.25].into_iter().any(|j|
                    gap2((at.0+s*k,at.1+c*k),(car.x+os*j,car.z+oc*j))<1.75f32.powi(2)))
        };
        for dz in -1..=1{for dx in -1..=1{
            if let Some(k)=self.map.idx(cx+dx,cz+dz){
                if !self.traffic.locations.get(&k).into_iter().flatten().all(|&other|clear(other)){return false;}
            }
        }}
        true
    }

    /// Immediate placement must also account for temporary obstacles.
    fn parked_position_clear(&self,id:usize,at:Point,yaw:f32)->bool {
        self.private_car_position_clear(id,at,yaw,false)
            && !self.service_at_car(at.0,at.1,yaw)
            && self.nearby_people(usize::MAX,at,3.5).iter().all(|p|Self::car_clearance(p.p,at,yaw)>=0.)
    }

    /// Prefer a real vacant stall in the requested lot, then nearby lots.
    /// Only inspect physical occupancy until the first clear candidate;
    /// city population seeding must not rescan every free stall.
    fn free_spawn_bay(&self,near:Handle)->Option<Bay>{
        let from=self.b(near)?.access as usize;
        // Distance alone is insufficient: the closest parking lot might
        // be on another bank of an unbridged river. The usual connected
        // road network is a cheap proof; for isolated streets and pending
        // road edits, check the actual walkable terrain once per entrance.
        let mut reachable=BTreeMap::new();
        let mut clear=|bay:Bay|{
            let Some(end)=self.bay_road(bay)else{return false;};
            let connected=from==end || !self.roads.dirty
                && self.roads.net.get(from).is_some_and(|&net|net!=0 && self.roads.net.get(end)==Some(&net));
            if !connected && !*reachable.entry(end).or_insert_with(||self.map.detour(from,end,1,2).is_some()){
                return false;
            }
            self.bay_layout(bay)
                .is_some_and(|(point,yaw,_)|self.parked_position_clear(usize::MAX,point,yaw))
        };
        for reach in [NEAR,REACH]{
            let candidates=self.bays_within(near,None,reach);
            if let Some((_,bay))=candidates.iter().find(|(_,b)|b.lot==near&&clear(*b))
                .or_else(||candidates.iter().find(|(_,b)|clear(*b))){return Some(*bay);}
        }
        None
    }

    /// With most bays taken nobody could park at the other end of a trip.
    fn parking_tight(&self, city: u16) -> bool {
        let Some(k) = city.checked_sub(1).and_then(|k| self.cities.get(k as usize)) else {
            return true;
        };
        let (mut bays, mut taken) = (0, 0);
        for &i in &k.buildings {
            let b = &self.buildings[i as usize];
            if b.alive && b.progress >= 1.0 && self.def(b).style == PARKING {
                let lot = self.bh(i as usize);
                bays += 14;
                taken += self
                    .traffic
                    .bays
                    .range(Bay { lot, stall: 0 }..=Bay { lot, stall: 13 })
                    .count();
            }
        }
        taken * 10 >= bays * 7
    }

    /// Gives a resident a car when the neighbourhood has room to keep it.
    pub fn settle_car(&mut self, i: usize) -> bool {
        let home = self.people[i].home;
        !self.parking_tight(self.people[i].city)
            && self.bays_within(home, None, REACH).len() > SPARE_BAYS
            && self.add_vehicle(Owner::Citizen(self.ph(i)), home).is_some()
    }

    fn bays_within(&self, near: Handle, exclude: Option<Bay>, reach: f32) -> Vec<(f32, Bay)> {
        let Some(b) = self.b(near) else { return vec![] };
        let (x, z) = self.map.xz(b.access as usize);
        let mut result = Vec::new();
        let span = (reach / CELL).ceil() as i32;
        for dz in -span..=span {
            for dx in -span..=span {
                let Some(k) = self.map.idx(x + dx, z + dz) else {
                    continue;
                };
                let slot = self.map.building[k].wrapping_sub(1) as usize;
                let Some(lot) = self.buildings.get(slot).filter(|lot| {
                    lot.alive
                        && lot.progress >= 1.0
                        && self.def(lot).style == PARKING
                        && lot.x as i32 == x + dx
                        && lot.z as i32 == z + dz
                }) else {
                    continue;
                };
                if !self.map.road[lot.access as usize] {
                    continue;
                }
                let h = self.bh(slot);
                for stall in 0..14 {
                    let bay = Bay { lot: h, stall };
                    if Some(bay) == exclude || self.traffic.bays.contains_key(&bay) {
                        continue;
                    }
                    if let Some((point, _, _)) = self.bay_layout(bay) {
                        let d = distance(point, b.door);
                        if d <= reach {
                            result.push((d, bay));
                        }
                    }
                }
            }
        }
        result.sort_unstable_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        result
    }

    pub fn add_vehicle(&mut self, owner: Owner, near: Handle) -> Option<usize> {
        if self.traffic.vehicles.len() >= MAX_CARS
            || matches!(owner, Owner::Citizen(h) if self.p(h).is_none() || self.traffic.owned.contains_key(&h))
        {
            return None;
        }
        let bay = self.free_spawn_bay(near)?;
        let ((x, z), heading, _) = self.bay_geometry(bay)?;
        let id = self.traffic.vehicles.len();
        self.traffic.vehicles.push(Vehicle {
            owner,
            x,
            z,
            heading,
            bay: Some(bay),
            trip: None,
            shown: Default::default(),
        });
        self.traffic.bays.insert(bay, id);
        if let Some(cell) = self.map.at(x, z) {
            self.traffic.locations.entry(cell).or_default().insert(id);
        }
        if let Owner::Citizen(h) = owner {
            self.traffic.owned.insert(h, id);
            self.people[slot(h)].has_car = true;
            self.traffic.orders.remove(&h);
        }
        Some(id)
    }

    pub fn import_cars(&mut self, start: usize) {
        for i in start..self.people.len() {
            let c = &mut self.people[i];
            let hinted = std::mem::take(&mut c.has_car);
            if hinted && c.alive && c.state != State::Corpse && c.home != 0 {
                self.settle_car(i);
            }
        }
    }

    /// A living person may only leave a private car at a verified exit.
    /// A cancelled trip stops and retries every tick if either door is blocked.
    /// Callers must defer their state change until this person is on foot.
    pub fn cancel_drive(&mut self, i: usize) -> bool {
        let h = self.ph(i);
        let Some(id) = self.traffic.drivers.get(&h).or_else(|| self.traffic.riders.get(&h)).copied() else { return true };
        if self.traffic.riders.contains_key(&h) && self.people[i].state != State::Transit {
            if let Some(t) = self.traffic.vehicles[id].trip.as_mut() { t.passengers.retain(|&r| r != h); }
            self.release_unboarded(h);
            return true;
        }
        if let Some(t) = self.traffic.vehicles[id].trip.take() {
            self.abort_trip(id, t);
        }
        !self.boarding_vehicle(h)
    }

    /// Death cannot wait for a vacant door. Remove the deceased from the
    /// registry without spawning a pedestrian. A surviving rider becomes
    /// the stopped trip's caretaker, not a new moving driver.
    fn detach_deceased(&mut self, i: usize) {
        let h = self.ph(i);
        if let Some(id) = self.traffic.riders.remove(&h) {
            if let Some(t) = self.traffic.vehicles[id].trip.as_mut() {
                t.passengers.retain(|&r| r != h);
            }
        }
        if let Some(id) = self.traffic.drivers.remove(&h) {
            let Some(mut t) = self.traffic.vehicles[id].trip.take() else { return };
            self.leave_boarding(id, &t);
            self.release_crossing(h);
            self.release_lane(i);
            self.release_parking(id);
            if let Some(k) = t.passengers.iter().position(|&r| self.p(r).is_some_and(|p| p.state == State::Transit)) {
                let next = t.passengers.remove(k);
                self.traffic.riders.remove(&next);
                self.traffic.drivers.insert(next, id);
                t.driver = next;
                t.stage = Stage::Abort;
                t.speed = 0.0;
                t.wait = 0;
                let p = &mut self.people[slot(next)];
                p.state = State::Moving;
                p.ride = Ride::Car;
                // The caretaker remains in the cab until a door is clear.
                self.traffic.vehicles[id].trip = Some(t);
            } else {
                for r in t.passengers.drain(..) {
                    self.release_unboarded(r);
                }
                self.finish_empty_drive(id, t, false);
            }
        }
    }

    pub fn inherit_car(&mut self, i: usize) {
        self.detach_deceased(i);
        let h = self.ph(i);
        self.traffic.orders.remove(&h);
        let Some(id) = self.traffic.owned.remove(&h) else {
            return;
        };
        let c = &mut self.people[i];
        c.has_car = false;
        let (spouse, city) = (c.spouse, c.city);
        self.traffic.vehicles[id].owner =
            if self.p(spouse).is_some_and(|p| p.state != State::Corpse)
                && !self.traffic.owned.contains_key(&spouse)
            {
                self.traffic.owned.insert(spouse, id);
                self.people[slot(spouse)].has_car = true;
                self.traffic.orders.remove(&spouse);
                Owner::Citizen(spouse)
            } else {
                Owner::City(city)
            };
    }

    pub fn retire_parking(&mut self, h: Handle) {
        for car in &mut self.traffic.vehicles {
            if car.owner == Owner::Business(h) {
                car.owner = Owner::City(self.buildings[slot(h)].city);
            }
            if let Some(bay) = car.bay.filter(|bay| bay.lot == h) {
                self.traffic.bays.remove(&bay);
                car.bay = None;
            }
        }
    }

    pub fn start_drive(
        &mut self,
        i: usize,
        from: Handle,
        goal: Handle,
        foot_distance: i32,
    ) -> bool {
        let h = self.ph(i);
        // Prefer an available seat when a neighbour is going to the same building.
        if let Some(id) = self
            .traffic
            .boarding
            .get(&(from, goal))
            .filter(|_| from != 0)
            .and_then(|ids| {
                ids.iter().copied().find(|&id| {
                    self.traffic.vehicles[id]
                        .trip
                        .as_ref()
                        .is_some_and(|t| t.stage == Stage::Walk && t.passengers.len() < SEATS)
                })
            })
        {
            let t = self.traffic.vehicles[id].trip.as_mut().unwrap();
            t.passengers.push(h);
            self.traffic.riders.insert(h, id);
            self.people[i].path.clear();
            return true;
        }
        let idle = |who: &Handle| {
            self.traffic
                .owned
                .get(who)
                .copied()
                .filter(|&id| {
                    let car=&self.traffic.vehicles[id];
                    // A closed driveway makes this otherwise idle car
                    // unusable. Try the spouse's accessible car instead.
                    car.trip.is_none() && car.bay.is_none_or(|bay| self.bay_road(bay).is_some())
                })
        };
        // Availability of the driveway alone is insufficient: a car can
        // still be too far away or disconnected from the intended trip.
        // Try the other household car before falling back to walking.
        let candidates = [idle(&h), idle(&self.people[i].spouse)];
        for id in candidates.into_iter().flatten() {
            let c = &self.people[i];
            let car = &self.traffic.vehicles[id];
            let start = (car.x, car.z);
            let walk = distance((c.x, c.z), start);
            if car.trip.is_some()
                || self.age(c) < 18.0
                || walk > REACH + 10.0
                || walk > NEAR + 10.0 && walk * 2.0 > foot_distance as f32 * CELL
                || foot_distance < 10 && (goal != c.home || foot_distance < 1)
            {
                continue;
            }
            if self.plan_drive(i, id, from, goal, false, Some(foot_distance)) {
                return true;
            }
        }
        false
    }

    fn plan_drive(
        &mut self,
        i: usize,
        id: usize,
        from: Handle,
        goal: Handle,
        delivery: bool,
        direct_walk: Option<i32>,
    ) -> bool {
        let h = self.ph(i);
        let car = &self.traffic.vehicles[id];
        let start = (car.x, car.z);
        let old_bay = car.bay;
        // A registered parked car may not leave through a closed driveway.
        // The nearest-road fallback is intended for unreserved cars, not
        // for crossing a different parcel to escape an inaccessible lot.
        if old_bay.is_some_and(|bay| self.bay_road(bay).is_none()) {
            return false;
        }
        let Some(road) = old_bay
            .and_then(|bay| self.bay_road(bay))
            .or_else(|| self.map.at(start.0, start.1).filter(|&k| self.map.road[k]))
            .or_else(|| self.nearest_road(start.0, start.1))
        else {
            return false;
        };
        let start_walk = self.b(from).map(|b| b.access as usize).or_else(|| {
            self.map
                .at(self.people[i].x, self.people[i].z)
                .filter(|&k| self.map.road[k])
        });
        let route_cells=|map:&crate::map::Map,path:&[u32]|->i32 {
            path.windows(2).map(|p|{
                let (ax,az)=map.xz(p[0] as usize);let (bx,bz)=map.xz(p[1] as usize);
                (ax-bx).abs()+(az-bz).abs()
            }).sum()
        };
        let mut pickup_cells=None;
        let mut pickup: Vec<Point> = match start_walk {
            Some(a) => match self.roads.route(&self.map, a, road) {
                Some(path) => {
                    pickup_cells=Some(route_cells(&self.map,&path));
                    path.iter().enumerate().map(|(i, _)| self.corner(&path, i, 4.3)).collect()
                },
                None => return false,
            },
            None => {
                let at = self.map.at(self.people[i].x, self.people[i].z);
                // No foot route means the car is not reachable. An empty
                // route here would reserve a car and send its driver straight
                // towards the parking entrance across the obstruction.
                let Some(path) = at.and_then(|a| self.map.detour(a, road, 1, 2)) else {
                    return false;
                };
                (0..path.len()).map(|i| self.corner(&path, i, 4.3)).collect()
            }
        };
        if let Some((_, _, mut points)) = old_bay.and_then(|bay| self.bay_geometry(bay)) {
            pickup.append(&mut points);
        } else {
            pickup.push(start);
        }
        // Stock left unpaid at the dealership may already occupy a real
        // receiving stall. Have the worker walk back to it to sign it over;
        // do not tow the car or require a second lot on the same street.
        let onsite=old_bay.filter(|&bay|delivery && self.traffic.bays.get(&bay)==Some(&id)
            && self.bay_layout(bay).is_some_and(|(p,_,_)|distance(start,p)<0.05)
            && self.b(from).zip(self.b(goal)).is_some_and(|(factory,dealer)|{
                let d=distance(start,dealer.door);
                d<=REACH && d<distance(start,factory.door)
                    && self.roads.net.get(road).is_some_and(|&n|n!=0&&self.roads.net.get(dealer.access as usize)==Some(&n))
            }));
        let chosen = onsite.map(|bay|(bay,vec![road as u32]))
            .or_else(||self.choose_drive_bay(road, goal, old_bay, delivery));
        let Some((bay, path)) = chosen else {
            return false;
        };
        // Avoid obviously wasteful autonomous outward errands: if both
        // actual street walking legs already exceed the resident's available
        // direct walk by three cells, the car cannot save walking even before
        // its drive and parking time. Keep a margin for different sidewalks
        // and door positions. Returning a vehicle home and explicit delivery
        // trips have a purpose other than merely saving walking, so retain them.
        if !delivery && from!=0 && goal!=self.people[i].home {
            if let (Some(direct),Some(pickup),Some(end),Some(to))=(direct_walk,pickup_cells,
                path.last().map(|&i|i as usize),self.b(goal).map(|b|b.access as usize)) {
                if let Some(walk)=self.roads.route(&self.map,end,to) {
                    if pickup+route_cells(&self.map,&walk)>=direct+3 {return false;}
                }
            }
        }
        self.traffic.bays.insert(bay, id);
        self.traffic.drivers.insert(h, id);
        if !delivery {
            self.traffic
                .boarding
                .entry((from, goal))
                .or_default()
                .push(id);
        }
        self.traffic.vehicles[id].trip = Some(Trip {
            driver: h,
            from,
            goal,
            bay,
            passengers: vec![],
            delivery,
            stage: Stage::Walk,
            pickup,
            speed: 0.0,
            wait: 0,
            turns: vec![],
            next: 0,
        });
        self.people[i].path = path;
        if !delivery&&from!=0{self.late_boarders(i,id,from,goal);}
        true
    }

    /// Pick parking by the entire trip, not by the closest parking space alone.
    /// Adjacent spaces share the same entrance and road route, so searching
    /// their routes again wastes work and can hide a reachable second lot.
    /// Search the wider walking radius only when the close lots are unusable.
    fn choose_drive_bay(&mut self,road:usize,goal:Handle,exclude:Option<Bay>,delivery:bool)->Option<(Bay,Vec<u32>)>{
        let to=self.b(goal)?.access as usize;
        // The off-street pickup path may have used terrain rather than a
        // road-route query. Refresh before prefiltering parking by component.
        self.roads.ensure_current(&self.map);
        let mut tried = BTreeSet::new();
        for reach in [NEAR, REACH] {
            let mut best: Option<(f32, Bay, Vec<u32>)> = None;
            // A few distinct, connected entrances are enough to choose a
            // practical car+walk itinerary. Cheap component checks avoid
            // repeatedly searching a road island disconnected from the car.
            let mut searched = 0;
            for (walk, bay) in self.bays_within(goal, exclude, reach) {
                let Some(end) = self.bay_road(bay) else { continue };
                if end == road || self.roads.net.get(road) != self.roads.net.get(end) || tried.contains(&end) {
                    continue;
                }
                // A lot must serve the destination as well as the car. A
                // commuter may finish on foot around an inlet; dealer stock
                // must stay reachable by road, or it cannot be handed over.
                let connected=self.roads.net.get(end).is_some_and(|&n|n!=0 && self.roads.net.get(to)==Some(&n));
                if !connected && (delivery || self.map.detour(end,to,1,2).is_none()) {
                    tried.insert(end);continue;
                }
                let (a,b) = (self.map.xz(road), self.map.xz(end));
                let lower = walk + ((a.0-b.0).abs()+(a.1-b.1).abs()) as f32*CELL*0.35;
                if best.as_ref().is_some_and(|(score,_,_)| lower > *score) { tried.insert(end); continue; }
                // Do not reject the whole entrance because one nominally free
                // stall contains a stationary unregistered private car.
                let Some((point,yaw,_))=self.bay_layout(bay) else {continue;};
                if !self.private_car_position_clear(usize::MAX,point,yaw,true){continue;}
                tried.insert(end);
                searched += 1;
                let Some(path) = self.roads.route(&self.map, road, end) else { continue };
                let distance: f32 = path.windows(2).map(|w| {
                    let (a,b) = (self.map.xz(w[0] as usize),self.map.xz(w[1] as usize));
                    ((a.0-b.0).abs()+(a.1-b.1).abs()) as f32*CELL
                }).sum();
                // Walking is slower than driving; a slightly farther lot
                // can win when it avoids a long drive around the district.
                let score = walk + distance*0.35;
                if best.as_ref().is_none_or(|(prev,old,_)| score < *prev || score == *prev && bay < *old) {
                    best = Some((score,bay,path));
                }
                if searched >= 4 { break; }
            }
            if let Some((_,bay,path)) = best { return Some((bay,path)); }
        }
        None
    }

    /// Room/door exit times are staggered, so somebody leaving the same
    /// building a few seconds earlier may already be walking when their
    /// neighbour's car trip is created. Offer the still-empty seats before
    /// departing, using only the nearby cells rather than scanning a city.
    fn late_boarders(&mut self,driver:usize,id:usize,from:Handle,goal:Handle){
        let Some((door,access))=self.b(from).map(|b|(b.door,b.access))else{return;};
        let mut candidates=BTreeSet::new();
        let r=15.0;
        for z in ((door.1-r)/CELL).floor() as i32..=((door.1+r)/CELL).floor() as i32{
            for x in ((door.0-r)/CELL).floor() as i32..=((door.0+r)/CELL).floor() as i32{
                if let Some(cell)=self.map.idx(x,z){candidates.extend(self.pedestrian_cells.get(&cell).into_iter().flatten().map(|&n|n as usize));}
            }
        }
        // Residents who exited earlier in this tick are appended to movers
        // after the previous index was built.
        candidates.extend(self.movers.iter().rev().take(24).map(|&n|n as usize));
        let mut nearby:Vec<_>=candidates.into_iter().filter(|&j|{
            if j==driver{return false;}
            let p=&self.people[j];let h=self.ph(j);
            p.alive&&p.state==State::Moving&&p.ride==Ride::Foot&&p.goal==goal
                && !matches!(p.act,Act::Walk|Act::Shelter)
                && !self.boarding_vehicle(h)&&p.leg<=2
                && (p.path.first()==Some(&access)||p.leg==0)
                && distance(door,(p.x,p.z))<=r
        }).map(|j|(distance(door,(self.people[j].x,self.people[j].z)),j)).collect();
        nearby.sort_by(|a,b|a.0.total_cmp(&b.0).then_with(||a.1.cmp(&b.1)));
        let free=SEATS-self.traffic.vehicles[id].trip.as_ref().unwrap().passengers.len();
        for (_,j) in nearby.into_iter().take(free){
            let h=self.ph(j);self.part(j);
            self.traffic.riders.insert(h,id);
            self.traffic.vehicles[id].trip.as_mut().unwrap().passengers.push(h);
            let p=&mut self.people[j];p.path.clear();p.leg=0;p.waited=0;
        }
    }

    fn leave_boarding(&mut self, id: usize, t: &Trip) {
        let key = (t.from, t.goal);
        if let Some(ids) = self.traffic.boarding.get_mut(&key) {
            ids.retain(|&k| k != id);
            if ids.is_empty() {
                self.traffic.boarding.remove(&key);
            }
        }
    }

    fn release_crossing(&mut self, h: Handle) {
        if let Some(cell) = self.traffic.crossing.remove(&h) {
            self.traffic.intersections.remove(&cell);
        }
    }

    /// A recovery leaves the registered vehicle in a real, vacant stall.
    fn recover_car(&mut self, id: usize, reserved: Option<Bay>) -> bool {
        let car = &self.traffic.vehicles[id];
        let from = (car.x, car.z);
        // A vacant stall on the far side of a severed road cannot receive
        // even an empty car by tow. Retain the off-road legacy fallback
        // when no actual road can be identified at the car's position.
        let origin_net=self.map.at(from.0,from.1).filter(|&k|self.map.road[k]).map(|k|{
            self.roads.ensure_current(&self.map);self.roads.net[k]
        });
        // Never recover an empty vehicle onto a pedestrian, including a
        // driver or passenger who just left that vehicle this same tick.
        let available=|bay:Bay| self.traffic.bays.get(&bay).is_none_or(|&owner|owner==id)
            && origin_net.is_none_or(|net|self.bay_road(bay).is_some_and(|k|self.roads.net[k]==net))
            && self.bay_layout(bay).is_some_and(|(at,yaw,_)|self.parked_position_clear(id,at,yaw));
        let bay = reserved
            .filter(|&bay| available(bay))
            .or_else(|| {
                self.buildings
                    .iter()
                    .enumerate()
                    .filter(|(_, b)| {
                        b.alive
                            && b.progress >= 1.0
                            && self.def(b).style == PARKING
                            && self.map.road[b.access as usize]
                    })
                    .filter_map(|(i, b)| {
                        let lot = self.bh(i);
                        (0..14)
                            .map(|stall| Bay { lot, stall })
                            .find(|&bay| available(bay))
                            .map(|bay| (distance(b.door, from), bay))
                    })
                    .min_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)))
                    .map(|(_, bay)| bay)
            });
        let Some(bay) = bay else { return false };
        let Some((point, heading, _)) = self.bay_geometry(bay) else {
            return false;
        };
        self.track_vehicle(id, from, point);
        let car = &mut self.traffic.vehicles[id];
        (car.x, car.z) = point;
        car.heading = heading;
        car.bay = Some(bay);
        car.shown = Default::default();
        self.traffic.bays.insert(bay, id);
        if self.pedestrian_obstacles.tick==Some(self.tick) {
            self.pedestrian_obstacles.insert(&self.map,point.0,point.1,5.7,id as u32);
        }
        self.traffic.rules.towed += 1;
        true
    }

    pub(crate) fn repair_legacy_traffic(&mut self) {
        self.traffic.locations.clear();
        self.traffic.bays.clear();
        for (id, car) in self.traffic.vehicles.iter().enumerate() {
            if let Some(cell) = self.map.at(car.x, car.z) {
                self.traffic.locations.entry(cell).or_default().insert(id);
            }
            if let Some(bay) = car.bay {
                self.traffic.bays.insert(bay, id);
            }
            if let Some(trip) = &car.trip {
                self.traffic.bays.insert(trip.bay, id);
            }
        }
        for id in 0..self.traffic.vehicles.len() {
            let car = &self.traffic.vehicles[id];
            if car.driving() || car.trip.is_some() && car.bay.is_none() {
                if let Some(t) = self.traffic.vehicles[id].trip.take() { self.abort_trip(id, t); }
            }
            let car = &self.traffic.vehicles[id];
            if car.trip.is_none() && car.bay.is_none() {
                self.recover_car(id, None);
            }
        }
        self.traffic.intersections.clear();
        self.traffic.crossing.clear();
    }

    fn parking_is_busy(&self, lot: Handle, id: usize) -> bool {
        self.traffic
            .rules
            .parking
            .get(&lot)
            .is_some_and(|&other| other != id)
    }

    fn release_parking(&mut self, id: usize) {
        self.traffic.rules.parking.retain(|_, &mut car| car != id);
    }

    fn protected_cell(&self, cell: usize) -> bool {
        self.map.road[cell]
            && (self.map.road_mask(cell).count_ones() >= 3
                || (0..4)
                    .filter_map(|side| self.map.step(cell, side))
                    .any(|adjacent| {
                        let i = self.map.building[adjacent].wrapping_sub(1) as usize;
                        self.buildings.get(i).is_some_and(|b| {
                            b.alive
                                && b.progress >= 1.0
                                && b.access as usize == cell
                                && self.def(b).style == PARKING
                        })
                    }))
    }

    fn road_exit(&self, path: &[u32], leg: usize, cell: usize) -> Option<(usize, usize)> {
        let index = if path.get(leg) == Some(&(cell as u32)) {
            leg + 1
        } else {
            leg
        };
        let end = *path.get(index)? as usize;
        let (x, z) = self.map.xz(cell);
        let (ex, ez) = self.map.xz(end);
        let dir = DIRS
            .iter()
            .position(|&d| d == ((ex - x).signum(), (ez - z).signum()))?;
        self.map.step(cell, dir).map(|next| (next, dir))
    }

    /// Finish only after the living occupants have left; never choose an
    /// exit here or move the car while somebody is still aboard.
    fn finish_empty_drive(&mut self, id: usize, t: Trip, parked: bool) {
        debug_assert!(t.passengers.is_empty());
        let car = &mut self.traffic.vehicles[id];
        if parked && self.traffic.bays.get(&t.bay) == Some(&id) {
            car.bay = Some(t.bay);
        }
        if car.bay != Some(t.bay) && self.traffic.bays.get(&t.bay) == Some(&id) {
            self.traffic.bays.remove(&t.bay);
        }
        let needs_recovery = car.bay.is_none();
        self.release_parking(id);
        self.leave_boarding(id, &t);
        self.release_crossing(t.driver);
        self.traffic.drivers.remove(&t.driver);
        if let Some(_) = self.p(t.driver) { self.release_lane(slot(t.driver)); }
        if needs_recovery { self.recover_car(id, Some(t.bay)); }
        if parked && t.delivery { self.complete_delivery(id, t.goal); }
    }

    fn release_unboarded(&mut self, h: Handle) {
        self.traffic.riders.remove(&h);
        if self.p(h).is_some_and(|p| p.state == State::Moving && p.ride == Ride::Foot) {
            let i = slot(h);
            self.people[i].path.clear();
            self.people[i].leg = 0;
            self.repath(i);
        }
    }

    fn leave_cab(&mut self, i: usize, exit: Point) {
        let p = &mut self.people[i];
        p.state = State::Moving;
        p.ride = Ride::Foot;
        (p.x,p.z) = exit;
        p.path.clear();
        p.leg = 0;
        p.waited = 0;
        self.repath(i);
        self.register_foot_exit(i);
    }

    /// The body of the rendered civilian car, expanded by a pedestrian's shoulder radius.
    pub fn car_clearance(point: Point, center: Point, heading: f32) -> f32 {
        let (sin, cos) = heading.sin_cos();
        let (dx, dz) = (point.0 - center.0, point.1 - center.1);
        ((dx * cos - dz * sin).abs() - 1.20).max((dx * sin + dz * cos).abs() - CAR_HALF)
    }

    /// Test a proposed walking step against actual oriented parked and moving cars in nearby cells.
    /// If a person was already overlapping a car (old save, dismount), they may only move out.
    pub fn pedestrian_clear(&self, from: Point, to: Point) -> bool {
        if !from.0.is_finite()||!from.1.is_finite()||!to.0.is_finite()||!to.1.is_finite(){return false;}
        // Commands and longer local probes must sweep intermediate cells,
        // not only the destination's spatial bucket. Ordinary walking
        // steps still use the single fast local query.
        let length2=gap2(from,to);
        if length2>0.81 {
            let length=length2.sqrt();
            if self.map.at(from.0,from.1).is_none()||self.map.at(to.0,to.1).is_none(){return false;}
            let steps=(length/0.65).ceil() as u32;
            let mut previous=from;
            for n in 1..=steps {
                let f=n as f32/steps as f32;
                let next=(from.0+(to.0-from.0)*f,from.1+(to.1-from.1)*f);
                if !self.pedestrian_clear(previous,next){return false;}
                previous=next;
            }
            return true;
        }
        let Some(cell)=self.map.at(to.0,to.1) else{return false};
        if self.map.is_water(cell)&&!self.map.road[cell]{return false;}
        if !self.service_snapshot_clear(from,to) {return false;}
        let min=(from.0.min(to.0),from.1.min(to.1));let max=(from.0.max(to.0),from.1.max(to.1));
        let clear=|id:u32| {
            if id&0x8000_0000==0 {
                let Some(car)=self.traffic.vehicles.get(id as usize)else{return true};
                if car.x<min.0-3.0||car.x>max.0+3.0||car.z<min.1-3.0||car.z>max.1+3.0{return true;}
                let(s,c)=self.pedestrian_obstacles.private_heading(id as usize,car.heading);
                let local=|p:Point|{let(x,z)=(p.0-car.x,p.1-car.z);(x*c-z*s,x*s+z*c)};
                let a=local(from);let b=local(to);
                let gap=|p:Point|(p.0.abs()-1.20).max(p.1.abs()-CAR_HALF);
                let end=gap(b);let start=gap(a);
                if end<0.0&&(start>=0.0||end<=start+0.00001){return false;}
                if start>=0.0&&end>=0.0&&enters_car_rectangle(a,b,1.20,CAR_HALF){return false;}
                true
            }else{
                let Some(car)=self.services.fleet.get((id&0x7fff_ffff) as usize)else{return true};
                if car.x<min.0-6.0||car.x>max.0+6.0||car.z<min.1-6.0||car.z>max.1+6.0{return true;}
                let(s,c)=car.yaw.sin_cos();let half=Self::half(car.duty)+0.32;
                let local=|p:Point|{let(x,z)=(p.0-car.x,p.1-car.z);(x*c-z*s,x*s+z*c)};
                let gap=|p:Point|(p.0.abs()-1.55).max(p.1.abs()-half);
                let a=local(from);let b=local(to);let start=gap(a);let end=gap(b);
                !(end<0.0&&(start>=0.0||end<=start+0.00001)||start>=0.0&&end>=0.0&&enters_car_rectangle(a,b,1.55,half))
            }
        };
        if self.pedestrian_obstacles.tick==Some(self.tick){return self.pedestrian_obstacles.iter(cell).all(clear);}
        // Commands and tests before the first tick use the live index instead.
        let(cx,cz)=self.map.xz(cell);
        for dz in -1..=1{for dx in -1..=1{if let Some(k)=self.map.idx(cx+dx,cz+dz){
            if !self.traffic.locations.get(&k).into_iter().flatten().all(|&id|clear(id as u32)){return false;}
            if !self.service_cells.get(&k).into_iter().flatten().all(|&id|clear(id as u32|0x8000_0000)){return false;}
        }}}true
    }

    /// The outer apron of a building lot is walkable: its walls are set back 2.5 metres.
    /// This is the escape lane when a service van occupies the pavement.
    pub(crate) fn pedestrian_surface(&self,i:usize,p:Point,allow_lot:bool)->bool {
        let Some(cell)=self.map.at(p.0,p.1) else{return false};
        if self.map.is_water(cell)&&!self.map.road[cell]{return false;}
        let lot=self.map.building[cell]; if lot==0{return true;}
        let c=&self.people[i];
        let Some(b)=self.buildings.get(lot as usize-1) else{return false};
        let apron=2.5-0.32;
        let x0=b.x as f32*CELL+apron;let x1=(b.x as f32+b.w as f32)*CELL-apron;
        let z0=b.z as f32*CELL+apron;let z1=(b.z as f32+b.d as f32)*CELL-apron;
        let depth=|q:Point|(q.0-x0).min(x1-q.0).min(q.1-z0).min(z1-q.1);
        b.floors==0 || depth(p)<0.0 || self.map.at(c.x,c.z).is_some_and(|k|self.map.building[k]==lot) && depth((c.x,c.z))>=0.0 && depth(p)<depth((c.x,c.z))-0.0001
            || allow_lot && (c.state==State::Duty || self.def(b).style==PARKING || c.goal!=0 && slot(c.goal)==lot as usize-1)
    }

    /// A local detour around parked cars and working vans is a geometric
    /// walk, not a replacement of the road route. Consider all nearby
    /// stopped footprints together, so two adjacent obstacles cannot send
    /// somebody endlessly around alternating corners of the same cars.
    pub(crate) fn service_walk_detour(&self,i:usize,target:Point,allow_lot:bool)->Option<Point>{
        let c=&self.people[i];let from=(c.x,c.z);
        let service_snapshot=self.service_walk_snapshot(from);
        if self.service_cells.is_empty()&&self.traffic.vehicles.is_empty()&&service_snapshot.is_empty(){return None;}
        let len=distance(from,target);if len<0.1||!len.is_finite(){return None;}
        let cell=self.map.at(from.0,from.1)?;
        // The spatial buckets already cover the body plus a movement margin.
        // Collect the current and adjacent buckets at a bounded local scale;
        // never scan the entire persistent car registry for a pedestrian.
        let (cx,cz)=self.map.xz(cell);
        let indexed=self.pedestrian_obstacles.tick==Some(self.tick);
        // No body in the immediate expanded bucket: ordinary sidewalk
        // walking pays one lookup, not a multi-cell graph search. Farther
        // obstacles will be indexed before the person's feet reach them.
        if indexed&&service_snapshot.is_empty()&&self.pedestrian_obstacles.iter(cell).next().is_none(){return None;}
        let mut ids=Vec::new();
        for dz in -1..=1{for dx in -1..=1{
            let Some(k)=self.map.idx(cx+dx,cz+dz)else{continue;};
            if indexed{ids.extend(self.pedestrian_obstacles.iter(k));}
            else{
                ids.extend(self.traffic.locations.get(&k).into_iter().flatten().map(|&id|id as u32));
                ids.extend(self.service_cells.get(&k).into_iter().flatten().map(|&id|id as u32|0x8000_0000));
            }
        }}
        ids.sort_unstable();ids.dedup();
        let mut bodies:Vec<(Point,f32,f32,f32,f32)>=service_snapshot
            .into_iter().map(|(p,s,q,h)|(p,s,q,1.55,h)).collect();
        let snapshot=!bodies.is_empty();
        for raw in ids {
            if raw&0x8000_0000==0{
                let Some(v)=self.traffic.vehicles.get(raw as usize)else{continue;};
                if v.trip.as_ref().is_some_and(|t|t.speed>0.03)||distance(from,(v.x,v.z))>11.0 {continue;}
                let (s,q)=self.pedestrian_obstacles.private_heading(raw as usize,v.heading);
                bodies.push(((v.x,v.z),s,q,1.20,CAR_HALF));
            }else if !snapshot{
                let Some(v)=self.services.fleet.get((raw&0x7fff_ffff) as usize)else{continue;};
                if !matches!(v.phase,crate::services::Phase::Work|crate::services::Phase::Board)||distance(from,(v.x,v.z))>11.0{continue;}
                let (s,q)=v.yaw.sin_cos();bodies.push(((v.x,v.z),s,q,1.55,Self::half(v.duty)+0.32));
            }
        }
        if bodies.is_empty(){return None;}
        let hits=|body:&(Point,f32,f32,f32,f32),a:Point,b:Point|{
            let (center,s,q,w,h)=*body;
            let local=|p:Point|{let (x,z)=(p.0-center.0,p.1-center.1);(x*q-z*s,x*s+z*q)};
            enters_car_rectangle(local(a),local(b),w,h)
        };
        // Only plan a detour when the immediate corridor is obstructed.
        // Prefer containing the actual blocker in the bounded set even if
        // other parked cars happen to be closer behind the walker.
        let ratio=(9.0/len).min(1.0);
        let probe=(from.0+(target.0-from.0)*ratio,from.1+(target.1-from.1)*ratio);
        if !bodies.iter().any(|b|hits(b,from,probe)){return None;}
        if bodies.iter().any(|b|hits(b,from,from)||hits(b,target,target)){return None;}
        bodies.sort_by(|a,b| {
            let blocked_a=hits(a,from,probe);let blocked_b=hits(b,from,probe);
            blocked_b.cmp(&blocked_a).then_with(||distance(from,a.0).total_cmp(&distance(from,b.0)))
                .then_with(||a.0.0.total_cmp(&b.0.0)).then_with(||a.0.1.total_cmp(&b.0.1))
        });
        bodies.truncate(6);
        // Each footprint contributes real exterior corner points, with a
        // little room to pass the other person's shoulder. A complete
        // segment is sampled against live vehicle bodies and terrain.
        let mut nodes=vec![from];
        for &(center,s,q,w,h) in &bodies {
            let w=w+0.36;let h=h+0.36;
            let mut corners=[(-w,-h),(w,-h),(w,h),(-w,h)];
            if c.seed&1!=0{corners.reverse();}
            for (a,b) in corners {
                let p=(center.0+a*q+b*s,center.1-a*s+b*q);
                if distance(from,p)>13.0||distance(from,p)<0.10{continue;}
                if self.pedestrian_surface(i,p,allow_lot)&&self.pedestrian_clear(p,p){nodes.push(p);}
            }
        }
        let sidewalk=!self.pedestrian_roadway(from)&&!self.pedestrian_roadway(target);
        let clear=|a:Point,b:Point,stay:bool|{
            if bodies.iter().any(|body|hits(body,a,b)){return false;}
            let length=distance(a,b);let steps=(length/0.42).ceil().max(1.0) as u32;
            let mut previous=a;
            for k in 1..=steps {
                let f=k as f32/steps as f32;
                let p=(a.0+(b.0-a.0)*f,a.1+(b.1-a.1)*f);
                if stay&&self.pedestrian_roadway(p)||!self.pedestrian_surface(i,p,allow_lot)
                    ||!self.pedestrian_clear(previous,p)||!self.pedestrian_signal_open(previous,p){return false;}
                previous=p;
            }
            true
        };
        // Try the all-pavement graph first. A legal short road detour is
        // only considered when the sidewalk is actually severed.
        for stay in [sidewalk,false]{
            let n=nodes.len();let mut costs=vec![f32::INFINITY;n];
            let mut first=vec![usize::MAX;n];let mut used=vec![false;n];
            costs[0]=0.0;
            let mut best=None::<(f32,usize)>;
            for _ in 0..n {
                let Some(a)=(0..n).filter(|&j|!used[j]&&costs[j].is_finite())
                    .min_by(|&j,&k|costs[j].total_cmp(&costs[k]))else{break;};
                used[a]=true;
                if a!=0{
                    let p=nodes[a];let left=distance(p,target);
                    let score=costs[a]+left;
                    // For distant route anchors, validate the first part
                    // of the rejoining path and every nearby footprint;
                    // successive ticks still resolve whatever lies ahead.
                    if best.is_none_or(|old|score<old.0)&&!bodies.iter().any(|body|hits(body,p,target)){
                        let f=(if left<=10.0{1.0}else{2.0/left}).min(1.0);
                        let ahead=(p.0+(target.0-p.0)*f,p.1+(target.1-p.1)*f);
                        if clear(p,ahead,stay){best=Some((score,first[a]));}
                    }
                }
                for b in 1..n{
                    if used[b]||b==a{continue;}
                    let d=distance(nodes[a],nodes[b]);
                    if d<0.01{continue;}
                    let continuity=if a==0{
                        let (s,q)=c.heading.sin_cos();
                        let (x,z)=(nodes[b].0-from.0,nodes[b].1-from.1);
                        0.12*(1.0-(x*s+z*q)/d)
                    }else{0.0};
                    let candidate=costs[a]+d+continuity;
                    if candidate>=costs[b]||best.is_some_and(|old|candidate+distance(nodes[b],target)>=old.0){continue;}
                    if clear(nodes[a],nodes[b],stay){costs[b]=candidate;first[b]=if a==0{b}else{first[a]};}
                }
            }
            if let Some((_,index))=best{if index<n{return Some(nodes[index]);}}
            if !sidewalk{break;}
        }
        None
    }

    /// A blocked sidewalk waypoint gets a deterministic replacement on the
    /// same pavement. Do not change the alternative based on the walker's
    /// current position every tick: that created oscillating goals.
    pub(crate) fn clear_walk_target(&self,i:usize,target:Point,allow_lot:bool)->Point {
        if self.pedestrian_clear(target,target){return target;}
        let c=&self.people[i];
        let h=crate::rng::hash(c.seed^target.0.to_bits()^target.1.to_bits());
        let base=(h&7) as f32*std::f32::consts::FRAC_PI_4;
        let sidewalk=!self.pedestrian_roadway(target);
        let crossing=self.pedestrian_crossing_zone(target);
        for r in [1.0f32,1.8,2.7,3.6,4.8,6.0] {
            for k in 0..8{
                let a=base+k as f32*std::f32::consts::FRAC_PI_4;let (s,q)=a.sin_cos();let p=(target.0+s*r,target.1+q*r);
                if crossing.is_some()&&self.pedestrian_crossing_zone(p)!=crossing{continue;}
                if sidewalk&&(1..=6).any(|n|{
                    let f=n as f32/6.0;
                    self.pedestrian_roadway((target.0+(p.0-target.0)*f,target.1+(p.1-target.1)*f))
                }){continue;}
                if self.pedestrian_surface(i,p,allow_lot)&&self.pedestrian_clear(p,p){return p;}
            }
        }
        target
    }

    /// Nearby outdoor bodies, including stationary conversations, waiting
    /// citizens and people who cannot walk. Reuse the coarse map-cell index built for cars,
    /// scanning only cells within a few metres; no population-wide loops
    /// in hot walking updates. Read their *current* positions because earlier
    /// citizens in the same tick may already have moved.
    fn nearby_people(&self,i:usize,from:Point,radius:f32)->Vec<LocalPerson>{
        let mut near=Vec::new();
        let limit=radius*radius;
        let mut include=|j:usize|{
            if j==i{return;}
            let Some(p)=self.people.get(j)else{return};
            if !p.alive||p.ride!=Ride::Foot||!matches!(p.state,State::Moving|State::Possessed|State::Duty|State::Hurt|State::Corpse){return;}
            if gap2(from,(p.x,p.z))<limit {
                // Live foot exits can be inserted into the same coarse
                // snapshot after a cell transition. A person must count
                // once, including when resolving legacy overlapping saves.
                if near.iter().any(|n:&LocalPerson|n.id==j) {return;}
                let forward=p.heading.sin_cos();
                let intent=self.straight_walk_axis(j,p.leg as usize)
                    .filter(|&(u,v)|u*forward.0+v*forward.1>0.20)
                    .map_or(forward,|(u,v)|{
                        let x=0.68*forward.0+0.32*u;
                        let z=0.68*forward.1+0.32*v;
                        let l=x.hypot(z).max(0.001);
                        (x/l,z/l)
                    });
                near.push(LocalPerson{id:j,p:(p.x,p.z),heading:p.heading,mobile:p.state==State::Moving&&!self.talks.contains_key(&self.ph(j)),intent});
            }
        };
        if self.pedestrian_obstacles.tick==Some(self.tick){
            // Index positions are from the beginning of this tick; allow
            // for crossing a coarse cell boundary since indexing.
            let r=radius+1.45;
            let minx=((from.0-r)/CELL).floor() as i32;
            let maxx=((from.0+r)/CELL).floor() as i32;
            let minz=((from.1-r)/CELL).floor() as i32;
            let maxz=((from.1+r)/CELL).floor() as i32;
            for z in minz..=maxz{for x in minx..=maxx{
                for &j in self.map.idx(x,z).and_then(|k|self.pedestrian_cells.get(&k)).into_iter().flatten(){include(j as usize);}
            }}
        }else{
            // A command or test may step a walker before the tick runs.
            for &j in &self.movers{include(j as usize);}
        }
        near
    }

    /// A walker stranded in an adjacent road when a signal changes must
    /// leave the traffic lane, not wait in it or enter the next junction.
    fn pedestrian_retreat(&self,i:usize,from:Point,len:f32,allow_lot:bool,near:&[LocalPerson])->Option<Point>{
        let cell=self.map.at(from.0,from.1)?;
        let (x,z)=self.map.center(cell);
        let targets=[(x-4.8,from.1),(x+4.8,from.1),(from.0,z-4.8),(from.0,z+4.8),(x-5.55,z-5.55),(x-5.55,z+5.55),(x+5.55,z-5.55),(x+5.55,z+5.55)];
        let mut best=None::<(f32,Point)>;
        for goal in targets{
            if self.pedestrian_roadway(goal)||!self.pedestrian_surface(i,goal,allow_lot){continue;}
            let d=distance(from,goal);if d<0.001{continue;}
            let t=len.min(d)/d;let p=(from.0+(goal.0-from.0)*t,from.1+(goal.1-from.1)*t);
            if clear_people(from,p,near)&&self.pedestrian_surface(i,p,allow_lot)&&self.pedestrian_clear(from,p)&&self.pedestrian_signal_open(from,p)&&best.is_none_or(|old|d<old.0){best=Some((d,p));}
        }
        best.map(|v|v.1)
    }

    /// Break old overlapping clusters even when the route is momentarily
    /// blocked or the desired step is a red-light wait. No teleports and no
    /// new contacts: a bounded physical step must lower penetration energy.
    fn separate_pedestrians(&self,i:usize,from:Point,len:f32,allow_lot:bool,near:&[LocalPerson])->Option<Point>{
        let c=&self.people[i];
        let base=(crate::rng::hash(c.seed^i as u32)%32) as f32*std::f32::consts::TAU/32.0;
        let on_road=self.pedestrian_roadway(from);
        let mut best=None::<(f32,Point)>;
        for factor in [1.0f32,0.5,0.25]{
            let step=len.min(0.20)*factor;
            for k in 0..16{
                let (s,q)=(base+k as f32*std::f32::consts::TAU/16.0).sin_cos();
                let to=(from.0+s*step,from.1+q*step);
                if !on_road&&self.pedestrian_roadway(to){continue;}
                let Some(gain)=separation_gain(from,to,near)else{continue};
                if !self.pedestrian_surface(i,to,allow_lot)||!self.pedestrian_clear(from,to)||!self.pedestrian_signal_open(from,to){continue;}
                if best.is_none_or(|v|gain>v.0){best=Some((gain,to));}
            }
            if let Some((_,to))=best{return Some(to);}
        }
        None
    }

    /// Somebody who has stepped into the crossing has priority to clear
    /// it, even when the next group gets a pedestrian green phase.
    fn crossing_exit_walker<'a>(&self,from:Point,near:&'a[LocalPerson])->Option<&'a LocalPerson>{
        near.iter().filter(|n|{
            if !n.mobile||gap2(n.p,from)>1.8*1.8||!self.pedestrian_roadway(n.p){return false;}
            let (s,c)=n.heading.sin_cos();
            let (dx,dz)=(from.0-n.p.0,from.1-n.p.1);
            dx*s+dz*c>0.1&&(dx*c-dz*s).abs()<0.83
        }).min_by(|a,b|gap2(a.p,from).total_cmp(&gap2(b.p,from)))
    }
    fn crossing_exit_approaching(&self,from:Point,near:&[LocalPerson])->bool{
        self.crossing_exit_walker(from,near).is_some()
    }

    /// Waiters normally stand still. Only make room when somebody already
    /// on the crossing is trying to reach the kerb beside us.
    fn yield_to_crossing(&self,i:usize,from:Point,len:f32,allow_lot:bool,near:&[LocalPerson])->Option<Point>{
        let crossing=self.crossing_exit_walker(from,near)?;
        let (dx,dz)=(from.0-crossing.p.0,from.1-crossing.p.1);
        let d=dx.hypot(dz).max(0.01);
        let (hs,hc)=crossing.heading.sin_cos();
        let old_side=(dx*hc-dz*hs).abs();
        let mut best=None::<(f32,Point)>;
        for factor in [1.0f32,0.5] {
            let step=len.min(0.19)*factor;
            for k in 0..12 {
                let (s,q)=(k as f32*std::f32::consts::TAU/12.).sin_cos();
                let p=(from.0+s*step,from.1+q*step);
                if gap2(p,crossing.p)<=gap2(from,crossing.p)+0.015
                    || self.pedestrian_roadway(p)||!self.pedestrian_surface(i,p,allow_lot)||!self.pedestrian_clear(from,p)
                    ||!clear_people(from,p,near)||!self.pedestrian_signal_open(from,p){continue;}
                // Step sideways out of the exit corridor rather than
                // retreating backwards down the pavement in a chain.
                let side=((p.0-crossing.p.0)*hc-(p.1-crossing.p.1)*hs).abs();
                let score=(dx*s+dz*q)/d+1.8*(side-old_side)/step+room_at(p,near)/(FOLLOW_GAP*FOLLOW_GAP);
                if best.is_none_or(|v|score>v.0){best=Some((score,p));}
            }
            if let Some((_,p))=best{return Some(p);}
        }
        None
    }

    /// Avoid filling a zebra behind a walker whose landing has no personal
    /// space left. No blanket "junction occupied" lock: the first person,
    /// the opposite stripe and every physically open landing keep flowing.
    fn landing_full_behind_walker(&self,i:usize,from:Point,to:Point,cell:usize)->bool{
        let (cx,cz)=self.map.center(cell);
        let (dx,dz)=(to.0-from.0,to.1-from.1);
        let horizontal=(from.1-cz).abs()>=(from.0-cx).abs();
        let (forward,side,offset)=if horizontal{(dx,dz,from.1-cz)}else{(dz,dx,from.0-cx)};
        if !(3.59..=6.65).contains(&offset.abs())||forward.abs()<side.abs()*0.72||forward.abs()<0.001{return false;}
        let sign=forward.signum();
        if (if horizontal{from.0-cx}else{from.1-cz})*sign>=-3.0{return false;}
        let axis=if horizontal{(sign,0.0)}else{(0.0,sign)};
        let land=if horizontal{(cx+4.85*sign,from.1)}else{(from.0,cz+4.85*sign)};
        let near=self.nearby_people(i,land,3.3);
        if near.len()<6{return false;}
        // With nobody already committed to this exit, let a pioneer
        // enter even if both opposite kerbs are backed up.
        if !near.iter().any(|n|{
            let (x,z)=(n.p.0-land.0,n.p.1-land.1);
            n.mobile&&self.pedestrian_crossing_zone(n.p)==Some(cell)
                &&(-3.2..0.0).contains(&(x*axis.0+z*axis.1))
                &&(x*axis.1-z*axis.0).abs()<1.25
                &&n.intent.0*axis.0+n.intent.1*axis.1>0.35
        }){return false;}
        if near.iter().filter(|n|!self.pedestrian_roadway(n.p)&&gap2(n.p,land)<2.4*2.4).count()<5{return false;}
        for push in [0.0,0.55,1.10]{for flank in [0.0,-0.55,0.55,-1.10,1.10]{
            let q=(land.0+axis.0*push-axis.1*flank,land.1+axis.1*push+axis.0*flank);
            if !self.pedestrian_roadway(q)&&self.pedestrian_surface(i,q,false)
                &&self.pedestrian_clear(q,q)&&near.iter().all(|n|gap2(n.p,q)>=0.58*0.58){return false;}
        }}
        true
    }

    /// A narrow gap between two blockers can be smaller than one angular
    /// sample of a fan. Add its exact bisector and both lead-ins, then walk
    /// the visible perimeter of the blocking bodies. Only stage 2+ and a
    /// cluster of stationary neighbours reach this bounded local search.
    fn foot_pocket_path(&self,i:usize,from:Point,anchor:Point,axis:Point,near:&[LocalPerson],
        legal:&impl Fn(Point,Point)->bool)->Vec<Point>{
        let mut fixed:Vec<_>=near.iter().filter(|n|!n.mobile&&gap2(n.p,anchor)<2.15*2.15).collect();
        fixed.sort_by(|a,b|gap2(a.p,anchor).total_cmp(&gap2(b.p,anchor)).then(a.id.cmp(&b.id)));
        fixed.truncate(8);
        if fixed.len()<2{return vec![];}
        let valid=|q:Point|!self.pedestrian_roadway(q)&&self.pedestrian_surface(i,q,false)
            &&self.pedestrian_clear(q,q)&&near.iter().all(|n|gap2(n.p,q)>=PERSON_GAP*PERSON_GAP+0.00002);
        let mut nodes=vec![from];let mut goals=vec![];
        let front=fixed.iter().map(|n|(n.p.0-anchor.0)*axis.0+(n.p.1-anchor.1)*axis.1)
            .fold(0.0f32,f32::max);
        let advance=(front+0.94).clamp(1.45,2.6);
        for side in [0.0,0.70,-0.70,1.35,-1.35]{
            let q=(anchor.0+axis.0*advance-axis.1*side,anchor.1+axis.1*advance+axis.0*side);
            if valid(q){goals.push((nodes.len(),side.abs()*0.55));nodes.push(q);}
        }
        if goals.is_empty(){return vec![];}
        let mut add=|p:Point|{
            // 1 + 5 goals + 8*8 flank samples + 28*3 possible portals.
            // Dedupe near-coincident points before any graph work.
            if nodes.len()<128&&valid(p)&&nodes.iter().all(|&q|gap2(p,q)>0.035*0.035){nodes.push(p);}
        };
        // Order narrow doors before perimeter samples. At distance 1.06m
        // a 10cm uniform lattice alone can entirely miss the opening.
        for (j,a) in fixed.iter().enumerate(){for b in &fixed[j+1..]{
            let (dx,dz)=(b.p.0-a.p.0,b.p.1-a.p.1);let d=dx.hypot(dz);
            if !(1.0005..=1.85).contains(&d){continue;}
            let m=((a.p.0+b.p.0)*0.5,(a.p.1+b.p.1)*0.5);
            for t in [0.0,0.68,-0.68] {add((m.0-dz/d*t,m.1+dx/d*t));}
        }}
        const OCT:[Point;8]=[(1.,0.),(0.70710677,0.70710677),(0.,1.),(-0.70710677,0.70710677),
            (-1.,0.),(-0.70710677,-0.70710677),(0.,-1.),(0.70710677,-0.70710677)];
        for b in &fixed{for &(x,z) in &OCT{add((b.p.0+x*0.566,b.p.1+z*0.566));}}
        let n=nodes.len();let mut dist=vec![f32::INFINITY;n];dist[0]=0.;
        let mut parent=vec![usize::MAX;n];let mut done=vec![false;n];
        let mut best=None::<(f32,usize)>;
        for _ in 0..n{
            let Some(a)=(0..n).filter(|&j|!done[j]&&dist[j].is_finite())
                .min_by(|&j,&k|dist[j].total_cmp(&dist[k]).then(j.cmp(&k)))else{break;};
            if best.is_some_and(|(v,_)|dist[a]>=v){break;}
            done[a]=true;
            if let Some((_,penalty))=goals.iter().find(|&&(j,_)|j==a){
                let cost=dist[a]+penalty;if best.is_none_or(|(v,_)|cost<v){best=Some((cost,a));}
                continue;
            }
            for j in 1..n{
                if done[j]{continue;}
                let len=distance(nodes[a],nodes[j]);let cost=dist[a]+len+0.002;
                if len<0.015||cost>=dist[j]||best.is_some_and(|(v,_)|cost>=v){continue;}
                if legal(nodes[a],nodes[j]){dist[j]=cost;parent[j]=a;}
            }
        }
        let Some((_,mut last))=best else{return vec![];};
        let mut path=vec![];
        while last!=0&&path.len()<12{path.push(nodes[last]);last=parent[last];}
        if last!=0{return vec![];}
        path.reverse();path
    }

    // A short diagonal can graze a wall or a shoreline corner between two
    // samples. Exact rectangle sweeps over the few cells in this local edge
    // close that gap. A pre-existing wall embedding may only move outward
    // (the regular surface rule checks increasing clearance along the edge).
    fn recovery_ground_sweep(&self,from:Point,to:Point)->bool{
        let (Some(a),Some(b))=(self.map.at(from.0,from.1),self.map.at(to.0,to.1))else{return false;};
        let (ax,az)=self.map.xz(a);let (bx,bz)=self.map.xz(b);
        for z in az.min(bz)..=az.max(bz){for x in ax.min(bx)..=ax.max(bx){
            let Some(k)=self.map.idx(x,z)else{return false;};
            let (centre,hw,hd,water)=if self.map.is_water(k)&&!self.map.road[k]{
                (self.map.center(k),CELL*0.5,CELL*0.5,true)
            }else if let Some(id)=self.map.building[k].checked_sub(1){
                let Some(lot)=self.buildings.get(id as usize)else{return false};
                if lot.floors==0{continue;}
                let (w,h)=(lot.w as f32*CELL*0.5,lot.d as f32*CELL*0.5);
                ((lot.x as f32*CELL+w,lot.z as f32*CELL+h),w-2.18,h-2.18,false)
            }else{continue;};
            let l=(from.0-centre.0,from.1-centre.1);let r=(to.0-centre.0,to.1-centre.1);
            if enters_car_rectangle(l,r,hw,hd)
                &&(water||l.0.abs()>=hw||l.1.abs()>=hd){return false;}
        }}
        true
    }

    /// The watchdog may request a short yield, but it never owns the route.
    /// Only commit a real swept step; no free repositioning, leg/goal changes
    /// or discarding remaining waits. The ordinary walker handles arrival.
    pub(crate) fn recover_stalled_foot(&mut self,i:usize,stage:u8)->bool{
        let Some(c)=self.people.get(i) else {return false};
        if stage==0||!c.alive||c.health<=0.0||c.state!=State::Moving||c.ride!=Ride::Foot
            ||c.goal==0||c.path.is_empty()||self.talks.contains_key(&self.ph(i))
            ||self.boarding_vehicle(self.ph(i)){return false;}
        let leg=c.leg as usize;
        if !self.adjacent_walk_nodes_valid(i,leg.min(c.path.len()-1)){return false;}
        let from=(c.x,c.z);
        let Some(b)=self.b(c.goal)else{return false};
        let target=if leg<c.path.len(){self.footstep(i,leg)}
            else if leg==c.path.len(){b.door}else{self.door_approach(b)};
        // The door's own queue owns the launch/arrival point.
        if leg>=c.path.len()&&distance(from,self.door_approach(b))<1.35{return false;}
        let (dx,dz)=(target.0-from.0,target.1-from.1);
        let d=dx.hypot(dz);
        if !d.is_finite()||d<0.16{return false;}
        let mut axis=(dx/d,dz/d);
        let road=self.pedestrian_roadway(from);
        let zone=self.pedestrian_crossing_zone(from);
        let mut stripe=None;
        if let Some(cell)=zone{
            // Lock the signed travel axis to the *itinerary*. A sideways
            // dodge or a just-passed zebra midpoint is not a U-turn.
            let centre=self.map.center(cell);
            let horizontal=(from.1-centre.1).abs()>=(from.0-centre.0).abs();
            let start=leg.saturating_sub(1).min(c.path.len()-1);
            let end=(leg+2).min(c.path.len());
            let signed=c.path[start..end].windows(2).find_map(|q|{
                let a=self.map.xz(q[0] as usize);let b=self.map.xz(q[1] as usize);
                let (x,z)=(b.0-a.0,b.1-a.1);
                if horizontal&&z==0&&x!=0{Some((x.signum() as f32,0.0))}
                else if !horizontal&&x==0&&z!=0{Some((0.0,z.signum() as f32))}else{None}
            });
            if let Some(travel)=signed{axis=travel;}else{return false;}
            // Do not search laterally into the middle of the junction or a
            // different arm. A walker displaced just inside the stripe may
            // slide back outwards; it cannot widen that displacement.
            let offset=if horizontal{from.1-centre.1}else{from.0-centre.0};
            stripe=Some((centre,horizontal,offset));
        }
        let pace=self.foot_recovery_pace(i).min(0.20);
        let anchor=self.watchdog_checkpoint(i).unwrap_or(from);
        let committed=self.watchdog_local_target(i);
        let clustered=stage>=2&&!road&&gap2(from,anchor)<3.2*3.2;
        let mut near=self.nearby_people(i,from,2.35);
        if clustered&&(committed.is_some()||near.iter().filter(|p|!p.mobile).take(2).count()==2){
            near=self.nearby_people(i,from,4.0);
        }
        // Sample terrain and kerb transitions too. Vehicles and pedestrian
        // bodies already have exact swept tests; the candidate is < 20 cm.
        let legal=|from:Point,q:Point|{
            if !clear_people(from,q,&near)||!self.pedestrian_clear(from,q)
                ||!self.recovery_ground_sweep(from,q)||!self.pedestrian_signal_open(from,q){return false;}
            let count=(distance(from,q)/0.07).ceil().max(1.0) as i32;let mut previous=from;
            for n in 1..=count{
                let t=n as f32/count as f32;
                let s=(from.0+(q.0-from.0)*t,from.1+(q.1-from.1)*t);
                if !self.pedestrian_surface(i,s,false)||!self.pedestrian_signal_open(previous,s){return false;}
                let now_road=self.pedestrian_roadway(s);
                // New entry belongs exclusively to normal traffic steering.
                if !road&&now_road||zone.is_some()&&now_road&&self.pedestrian_crossing_zone(s)!=zone{return false;}
                if let Some((centre,h,old))=stripe{
                    let offset=if h{s.1-centre.1}else{s.0-centre.0};
                    if now_road&&offset*old.signum()<old.abs().min(3.72)-0.002{return false;}
                }
                previous=s;
            }
            true
        };
        let at=|side:f32,forward:f32,len:f32|{
            (from.0+(axis.0*forward-axis.1*side)*len,from.1+(axis.1*forward+axis.0*side)*len)
        };
        let ahead=at(0.0,1.0,0.82f32.min(d));
        // Follow a geometrically complete little escape, not a sequence of
        // unrelated one-step wins. A newer collider invalidates the cached
        // path immediately. Seeking the normal route again too early puts an
        // agent straight back into the open mouth of a U-shaped group.
        let pocket=clustered&&near.iter().filter(|n|!n.mobile&&gap2(n.p,anchor)<2.15*2.15).take(2).count()==2;
        let mut planned=None;let mut drop_plan=false;let mut reached_point=false;
        let toward=|p:Point|{let d=distance(from,p);let f=(pace/d.max(0.0001)).min(1.0);
            (from.0+(p.0-from.0)*f,from.1+(p.1-from.1)*f)};
        let cache=committed.filter(|&q|pocket&&distance(from,q)>0.001&&legal(from,q));
        let q=if let Some(target)=cache{
            let q=toward(target);reached_point=distance(q,target)<0.002;q
        }else if pocket{
            // A corrupted/moved cache is never executed; plan on the actual
            // current bodies. The anchor remains fixed through the bypass.
            let (x,z)=(target.0-anchor.0,target.1-anchor.1);let l=x.hypot(z);
            let intent=self.straight_walk_axis(i,leg).or_else(||(l>0.001).then(||(x/l,z/l))).unwrap_or(axis);
            let path=self.foot_pocket_path(i,from,anchor,intent,&near,&legal);
            let Some(&target)=path.first()else{
                if committed.is_some(){self.watchdog_set_local_plan(i,&[]);}
                return false;
            };
            let q=toward(target);reached_point=distance(q,target)<0.002;
            planned=Some(path);q
        }else{
            drop_plan=committed.is_some();
            if legal(from,ahead)&&!self.crossing_exit_approaching(from,&near){return false;}
            let slope=0.70710677;
            // Stage 1 supplies an actual shoulder, stage 2+ will also back out
            // into a free pocket. Never retreat once committed to a crossing.
            let choices=[(slope,slope),(-slope,slope),(1.,0.),(-1.,0.),
                (0.38268343,0.9238795),(-0.38268343,0.9238795),(0.,1.),
                (slope,-slope),(-slope,-slope),(0.,-1.)];
            let mut best=None::<(f32,Point)>;
            for factor in [1.,0.5] {
                for &(side,forward) in &choices{
                    if forward<0.0&&(road||stage<2){continue;}
                    let q=at(side,forward,pace*factor);
                    if !legal(from,q){continue;}
                    let sight=at(side,forward,pace*factor+0.54);
                    let next=(q.0+axis.0*0.55,q.1+axis.1*0.55);
                    let open=legal(q,sight);
                    // Choose a *usable* pocket, not whichever direction permits
                    // a 1 cm jitter. If everything is boxed in, wait and retry.
                    if !open&&forward<0.10{continue;}
                    let room=room_at(q,&near)/(FOLLOW_GAP*FOLLOW_GAP);
                    let score=forward*(if road{1.8}else{0.72})+room*1.2
                        +if open{1.30}else{0.0}+if legal(q,next){0.94}else{0.0}
                        +if side>0.0{0.23}else{0.0}
                        +if road&&!self.pedestrian_roadway(q){1.6}else{0.0};
                    if best.is_none_or(|(v,_)|score>v){best=Some((score,q));}
                }
                if best.is_some(){break;}
            }
            let Some((_,q))=best else{return false;};q
        };
        if !legal(from,q)||distance(from,q)<0.001{return false;}
        if let Some(path)=planned{self.watchdog_set_local_plan(i,&path);}
        else if drop_plan{self.watchdog_set_local_plan(i,&[]);}
        if reached_point{self.watchdog_next_local(i);}
        let changed_cell=self.map.at(from.0,from.1)!=self.map.at(q.0,q.1);
        let c=&mut self.people[i];c.heading=(q.0-from.0).atan2(q.1-from.1);
        (c.x,c.z)=q;
        if changed_cell{self.register_foot_exit(i);}
        true
    }

    /// One local steering pass for *every* foot step. Predict a head-on
    /// encounter before reaching shoulder contact, keep a consistent side
    /// through the encounter, and give a narrow passage to the lower-ID
    /// walker rather than having both directions reverse every few ticks.
    pub(crate) fn pedestrian_step(&self,i:usize,desired:Point,allow_lot:bool)->Option<Point>{
        self.pedestrian_step_search::<true,true>(i,desired,allow_lot)
    }

    fn pedestrian_step_search<const PRUNE:bool,const NEAREST_FIRST:bool>(&self,i:usize,desired:Point,allow_lot:bool)->Option<Point>{
        let c=&self.people[i];let from=(c.x,c.z);
        let (dx,dz)=(desired.0-from.0,desired.1-from.1);let len=dx.hypot(dz);
        if len<0.0001{return Some(from);}
        let mut near=self.nearby_people(i,from,len+2.05);
        let mut nearest=0;
        let mut starting_room=FOLLOW_GAP*FOLLOW_GAP;
        if NEAREST_FIRST{
            for (k,n) in near.iter().enumerate(){
                let d=gap2(from,n.p);
                if d<starting_room{starting_room=d;nearest=k;}
            }
        }else{starting_room=room_at(from,&near);}
        let overlapping=starting_room<PERSON_GAP*PERSON_GAP-0.000001;
        if overlapping{
            if let Some(p)=self.separate_pedestrians(i,from,len,allow_lot,&near){return Some(p);}
        }
        // Release the existing pedestrian flow before adding a new one,
        // including when the next group has a green signal.
        let approach=if self.pedestrian_roadway(from){None}else{self.pedestrian_crossing_zone(desired)};
        if approach.is_some()&&self.crossing_exit_approaching(from,&near){
            return Some(self.yield_to_crossing(i,from,len,allow_lot,&near).unwrap_or(from));
        }

        if !self.pedestrian_signal_open(from,desired){
            if self.pedestrian_roadway(from){return Some(self.pedestrian_retreat(i,from,len,allow_lot,&near).unwrap_or(from));}
            return Some(self.yield_to_crossing(i,from,len,allow_lot,&near).unwrap_or(from));
        }
        if approach.is_some_and(|cell|self.landing_full_behind_walker(i,from,desired,cell)){
            return Some(from);
        }
        // The overlap solver sums penetration energy in the original
        // order, and the crossing exit chooses among potentially tied
        // approaching walkers; both ran above with untouched neighbours.
        // The ordinary steering search below uses this list only for
        // boolean collision/presence tests and finite non-negative minima.
        // Check the closest likely blocker first in each swept-body test.
        if NEAREST_FIRST&&nearest!=0{near.swap(0,nearest);}
        let terrain_clear=|p:Point|self.pedestrian_surface(i,p,allow_lot)&&self.pedestrian_clear(from,p)&&self.pedestrian_signal_open(from,p);
        let direct_terrain=self.pedestrian_surface(i,desired,allow_lot)&&self.pedestrian_clear(from,desired);
        let direct_person=clear_people(from,desired,&near);
        if direct_terrain&&direct_person&&near.is_empty()&&c.waited==0{return Some(desired);}
        let (ux,uz)=(dx/len,dz/len);
        // Preserve the same handedness along a compressed straight route
        // even while a sidestep is pointing back toward the centre line.
        // For a car door, park stroll or sharp corner retain the exact
        // current desired heading; those do not have a corridor contract.
        let route_axis=self.straight_walk_axis(i,c.leg as usize)
            .filter(|&(u,v)|u*ux+v*uz>0.20);
        let (ix,iz)=route_axis.unwrap_or((ux,uz));
        let forecast=route_axis.is_some()&&!allow_lot;
        let forecast_direct=if forecast {flow_room(from,desired,&near,i)}else{1.0};
        let meeting=near.iter().any(|n|{
            let (nx,nz)=(n.p.0-from.0,n.p.1-from.1);
            let forward=nx*ux+nz*uz;
            if !(0.05..1.85).contains(&forward)||(nx*uz-nz*ux).abs()>0.67{return false;}
            let (s,q)=if route_axis.is_some(){n.intent}else{n.heading.sin_cos()};
            !n.mobile||n.mobile&&(s*ix+q*iz)<0.45
        }) || forecast&&forecast_direct<0.63;
        let direct_room=room_at(desired,&near);
        let soft_block=direct_room<FOLLOW_GAP*FOLLOW_GAP-0.015&&direct_room<starting_room-0.012;
        let forward_clear=|p:Point|{
            let ahead=(p.0+ux*0.62,p.1+uz*0.62);
            clear_people(p,ahead,&near)&&self.pedestrian_surface(i,ahead,allow_lot)&&self.pedestrian_clear(p,ahead)&&self.pedestrian_signal_open(p,ahead)
        };
        // Match the pace of a person immediately ahead rather than
        // attempting to overtake at every small change in their position.
        // A stationary or opposing blocker is not a leader: the full
        // steering search below remains available for those encounters.
        if !meeting&&direct_terrain&&!overlapping&&c.waited<12{
            // On a crossing or a detour around a service vehicle, two
            // staggered files need room to merge. Keep the wider following
            // distance for a single queue approaching a building entrance.
            let passing = !allow_lot && (!self.pedestrian_chat_safe(from)
                || self.map.at(from.0, from.1).is_some_and(|cell|
                    self.pedestrian_obstacles.iter(cell).any(|id| id & 0x8000_0000 != 0)));
            let (width, alignment) = if passing { (0.24, 0.94) } else { (0.43, 0.82) };
            let mut lead=f32::INFINITY;
            for n in &near{
                if !n.mobile{continue;}
                let (nx,nz)=(n.p.0-from.0,n.p.1-from.1);
                let forward=nx*ux+nz*uz;
                if !(0.05..1.45).contains(&forward) || (nx * uz - nz * ux).abs() > width { continue; }
                let(s,q)=n.heading.sin_cos();
                if s*ux+q*uz>alignment{lead=lead.min(forward);}
            }
            if lead.is_finite(){
                let step=(lead-0.68).clamp(0.0,len);
                if step<len-0.015{
                    let p=(from.0+ux*step,from.1+uz*step);
                    if step>0.055&&clear_people(from,p,&near)&&terrain_clear(p){return Some(p);}
                    // Only a brief yielding pause; once the front stops
                    // making progress, normal passing/recovery can act.
                    if step<=0.055&&c.waited<5{return Some(from);}
                }
            }
        }
        let (hs,hc)=c.heading.sin_cos();
        if direct_terrain&&direct_person&&!soft_block&&!meeting&&(c.waited<24||len<0.06||forward_clear(desired)){
            // After a sidestep, merge gently back into the intended walking
            // direction instead of snapping instantly toward the waypoint.
            // Keep terminal steps and unoccupied pavement exact.
            let alignment=hs*ux+hc*uz;
            if len>0.10&&!near.is_empty()&&alignment>0.35&&alignment<0.96{
                let sx=ux*0.67+hs*0.33;let sz=uz*0.67+hc*0.33;
                let scale=len/sx.hypot(sz);
                let p=(from.0+sx*scale,from.1+sz*scale);
                if clear_people(from,p,&near)&&terrain_clear(p)
                    && (self.pedestrian_roadway(from)||!self.pedestrian_roadway(desired)&&!self.pedestrian_roadway(p))
                    && room_at(p,&near)>=direct_room.min(FOLLOW_GAP*FOLLOW_GAP)-0.025{return Some(p);}
            }
            return Some(desired);
        }
        let crowd_block=!direct_person||soft_block||meeting;
        let yield_back=near.iter().any(|n|n.id<i&&gap2(n.p,from)<1.4*1.4)
            ||near.iter().any(|n|!n.mobile&&gap2(n.p,from)<1.2*1.2);
        let sidewalk=!self.pedestrian_roadway(from)&&!self.pedestrian_roadway(desired);
        let side=if crowd_block||c.seed&1==0{1.0}else{-1.0};
        let mut best=None::<(f32,Point)>;
        if direct_terrain&&direct_person{
            let score=1.45+(dx*hs+dz*hc)/len*0.88+1.15*direct_room/(FOLLOW_GAP*FOLLOW_GAP)
                +if forward_clear(desired){1.05}else{0.0}-if soft_block||meeting{0.85}else{0.0}
                +if forecast{0.45*forecast_direct}else{0.0};
            best=Some((score,desired));
        }
        static ANGLES:std::sync::OnceLock<[[Point;2];10]>=std::sync::OnceLock::new();
        let angles=ANGLES.get_or_init(||[0.20f32,0.40,0.68,0.94,1.22,1.57,1.96,2.35,2.72,3.14].map(|angle|[(angle*1.0).sin_cos(),(angle*-1.0).sin_cos()]));
        for factor in [1.0f32,0.55,0.28]{
            for pair in angles{for sign in [side,-side]{
                let (s,q)=pair[(sign<0.0) as usize];
                // The higher-priority resident advances, the other resident
                // moves aside or backs into a pocket. Both never retreat
                // simply because they happened to share a timer.
                if crowd_block&&direct_terrain&&!overlapping&&!yield_back&&q< -0.20{continue;}
                let (px,pz)=((dx*q-dz*s)*factor,(dx*s+dz*q)*factor);
                let p=(from.0+px,from.1+pz);
                // Candidate order and the exact score arithmetic stay unchanged.
                // Before expensive terrain and two forward-clearance queries, a
                // candidate with maximal room and both bonuses still cannot win
                // if its optimistic score is <= the incumbent (ties keep it).
                let heading_score=q*1.45+(px*hs+pz*hc)/(len*factor)*0.88;
                let lateral=(px*(-iz)+pz*ix)/(len*factor);
                let has_right=if route_axis.is_some(){lateral>0.06}else{sign>0.0};
                let mut side_bonus=if crowd_block&&has_right{if meeting{0.55}else{0.24}}else{0.0};
                if forecast&&meeting&&crowd_block {
                    // Reuse existing heading as a short-lived lateral
                    // commitment. This discourages two neighbours from
                    // exchanging their chosen passing side every frame,
                    // without prohibiting a safe alternative in a narrow lane.
                    let current_side=-iz*hs+ix*hc;
                    if current_side.abs()>0.24&&lateral*current_side>0.08{
                        side_bonus+=0.26*lateral.abs();
                    }
                }
                let retreat=c.waited>=36&&yield_back&&q<0.0;
                let maximum_flow=if forecast{0.45}else{0.0};
                let score=|room:f32,forward:f32,ahead:f32,road:f32,flow:f32|
                    heading_score+1.15*room+forward+ahead+side_bonus+flow
                    +if retreat{0.40*room}else{0.0}-road-(1.0-factor)*0.95;
                if PRUNE&&best.is_some_and(|old|score(1.0,1.05,0.35,0.0,maximum_flow)<=old.0){continue;}
                if !clear_people(from,p,&near)||!terrain_clear(p){continue;}
                let road=sidewalk&&self.pedestrian_roadway(p);
                if road&&crowd_block&&direct_terrain{continue;}
                let room=room_at(p,&near)/(FOLLOW_GAP*FOLLOW_GAP);
                let road_penalty=if road{0.85}else{0.0};
                if PRUNE&&best.is_some_and(|old|score(room,1.05,0.35,road_penalty,maximum_flow)<=old.0){continue;}
                let flow=if forecast{0.45*flow_room(from,p,&near,i)}else{0.0};
                // Looking ahead along the intended route avoids oscillating;
                // if that bonus is absent, the alternative direction alone
                // may still be insufficient to improve the chosen step.
                #[cfg(test)] STEERING_LOOKAHEAD.with(|n|n.set(n.get()+1));
                let forward=if forward_clear(p){1.05}else{0.0};
                if PRUNE&&best.is_some_and(|old|score(room,forward,0.35,road_penalty,flow)<=old.0){continue;}
                let ahead=(p.0+px/(len*factor)*0.52,p.1+pz/(len*factor)*0.52);
                #[cfg(test)] STEERING_LOOKAHEAD.with(|n|n.set(n.get()+1));
                let clear_ahead=clear_people(p,ahead,&near)&&self.pedestrian_surface(i,ahead,allow_lot)&&self.pedestrian_clear(p,ahead)&&self.pedestrian_signal_open(p,ahead);
                let score=score(room,forward,if clear_ahead{0.35}else{0.0},road_penalty,flow);
                if best.is_none_or(|old|score>old.0){best=Some((score,p));}
            }}
            if best.is_some(){break;}
        }
        if let Some((_,p))=best{
            if crowd_block&&p==desired&&direct_room<0.61*0.61&&direct_room<starting_room{
                for f in [0.5,0.25]{let q=(from.0+dx*f,from.1+dz*f);
                    if clear_people(from,q,&near)&&room_at(q,&near)>direct_room+0.008&&terrain_clear(q){return Some(q);}
                }
                if !overlapping{return Some(from);}
            }
            return Some(p);
        }
        if crowd_block||near.iter().any(|n|gap2(n.p,from)<1.0){Some(from)}else{None}
    }

    /// Yielding at an occupied gate is a short local foot movement, not a
    /// new route. Under dense compression the normal preferred sidestep
    /// can point exactly into another body. Search short legal directions
    /// that clear the exit while still sweeping every body and vehicle.
    pub(crate) fn porch_clearance_step(&self,i:usize,door:Point,normal:Point,speed:f32,to_pavement:bool)->Option<Point>{
        let p=&self.people[i];let from=(p.x,p.z);
        let tangent=(-normal.1,normal.0);
        let off=(from.0-door.0,from.1-door.1);
        let lateral=off.0*tangent.0+off.1*tangent.1;
        let out=off.0*normal.0+off.1*normal.1;
        let near=self.nearby_people(i,from,speed+1.25);
        // Once a person is out of the outbound lane they only need to
        // make extra space if someone is still immediately beside them.
        if !to_pavement && lateral.abs()>=1.25 && room_at(from,&near)>0.72*0.72 {return None;}
        let old_dist=off.0.hypot(off.1);
        let sign=if lateral.abs()>0.05 {lateral.signum()}else if p.seed&1==0{1.0}else{-1.0};
        let mut best=None::<(f32,Point)>;
        const DIR:[(f32,f32);16]=[(1.,0.),(0.9238795,0.3826834),(0.7071068,0.7071068),(0.3826834,0.9238795),(0.,1.),(-0.3826834,0.9238795),(-0.7071068,0.7071068),(-0.9238795,0.3826834),(-1.,0.),(-0.9238795,-0.3826834),(-0.7071068,-0.7071068),(-0.3826834,-0.9238795),(0.,-1.),(0.3826834,-0.9238795),(0.7071068,-0.7071068),(0.9238795,-0.3826834)];
        for factor in [1.0,0.5,0.25] {
            let step=speed.min(0.24)*factor;
            for &(side,forward) in &DIR {
                let q=(from.0+(side*sign*tangent.0+forward*normal.0)*step,
                    from.1+(side*sign*tangent.1+forward*normal.1)*step);
                let lat=lateral+side*sign*step;let depth=out+forward*step;
                let gain=lat.hypot(depth)-old_dist;
                if gain<0.001 || to_pavement&&forward< -0.001 || self.pedestrian_roadway(q) || !self.pedestrian_surface(i,q,false)
                    || !self.pedestrian_signal_open(from,q)||!clear_people(from,q,&near)
                    || !self.pedestrian_clear(from,q){continue;}
                let lateral_gain=lat.abs()-lateral.abs();
                let score=if to_pavement{1.6*forward*step+0.4*lateral_gain+0.1*gain}
                    else {gain+0.8*lateral_gain+0.1*forward*step} +0.12*room_at(q,&near);
                if best.is_none_or(|v|score>v.0){best=Some((score,q));}
            }
            if best.is_some(){break;}
        }
        best.map(|v|v.1)
    }

    /// Driver and rider are not available for a conversation while boarding.
    pub(crate) fn boarding_vehicle(&self,h:Handle)->bool{
        self.traffic.drivers.contains_key(&h)||self.traffic.riders.contains_key(&h)
    }

    fn boarding_door(&self,i:usize,id:usize,from:Point)->Option<Point>{
        let car=&self.traffic.vehicles[id];let (s,c)=car.heading.sin_cos();
        let driver=self.traffic.drivers.get(&self.ph(i))==Some(&id);
        let along=if driver{0.8}else{-0.8};
        let sides=[(car.x+c*1.27+s*along,car.z-s*1.27+c*along),(car.x-c*1.27+s*along,car.z+s*1.27+c*along)];
        // Prefer the nearest physically free door, not just free terrain:
        // a civilian can be standing at the nearest otherwise valid point.
        // If both doors are occupied, wait rather than board through them.
        sides.into_iter().filter(|&p|self.foot_exit_clear(i,p)).min_by(|&a,&b|distance(a,from).total_cmp(&distance(b,from)))
    }

    /// A newly visible resident was not in the foot index at tick start.
    /// Register immediately before any other car/crew tries the same door.
    pub(crate) fn register_foot_exit(&mut self,i:usize){
        let p=&self.people[i];
        if let Some(k)=self.map.at(p.x,p.z){
            let ids=self.pedestrian_cells.cell_mut(k);
            if !ids.contains(&(i as u32)){ids.push(i as u32);}
        }
    }

    /// Service crew and private passengers use the same live body/ground test.
    pub(crate) fn foot_exit_clear(&self,i:usize,p:Point)->bool{
        self.pedestrian_surface(i,p,true)&&self.pedestrian_clear(p,p)&&
            self.nearby_people(i,p,1.0).iter().all(|n|gap2(p,n.p)>=PERSON_GAP*PERSON_GAP)
    }

    fn safe_disembark_point(&self,i:usize,point:Point,heading:f32,wide:bool)->Option<Point>{
        let (s,c)=heading.sin_cos();
        let near=self.nearby_people(i,point,6.0);
        let goal=self.b(self.people[i].goal).map_or(point,|b|b.door);
        let mut best=None::<(f32,Point)>;
        for r in [1.34f32,1.94,2.54,3.14,3.74,4.34]{
            if !wide&&r>1.94{break;}
            for along in [0.85f32,-0.85,0.0,1.7,-1.7,2.55,-2.55]{for side in [1.0f32,-1.0]{
                let p=(point.0+c*r*side+s*along,point.1-s*r*side+c*along);
                if Self::car_clearance(p,point,heading)<0.0 || !self.pedestrian_surface(i,p,!wide) || !self.pedestrian_clear(p,p)
                    || near.iter().any(|n|gap2(p,n.p)<PERSON_GAP*PERSON_GAP){continue;}
                let score=distance(p,goal)+r*2.5+along.abs()*0.75;
                if best.is_none_or(|old|score<old.0){best=Some((score,p));}
            }}
            // Don't teleport farther than the first free ring of doors.
            if let Some((_,p))=best{return Some(p);}
        }
        None
    }

    /// One actual dismount per update. A blocked person remains in the
    /// stopped cab and retries; no unchecked coordinate or forced recovery.
    fn unload_stopped(&mut self,id:usize,mut t:Trip,parked:bool)->bool{
        // A bay may have disappeared while the car was waiting for its doors.
        let parked = parked && self.bay_road(t.bay).is_some();
        if parked { self.traffic.vehicles[id].bay=Some(t.bay); }
        self.leave_boarding(id,&t);
        self.release_parking(id);
        self.release_crossing(t.driver);
        self.release_lane(slot(t.driver));
        let car=&self.traffic.vehicles[id];let point=(car.x,car.z);let heading=car.heading;
        let mut removed=None;
        for (k,&h) in t.passengers.iter().enumerate(){
            if !self.p(h).is_some_and(|p|p.state==State::Transit){
                self.release_unboarded(h);
                removed=Some(k);break;
            }
            let i=slot(h);
            if let Some(exit)=self.safe_disembark_point(i,point,heading,!parked){
                self.leave_cab(i,exit);
                removed=Some(k);break;
            }
        }
        if let Some(k)=removed{
            self.traffic.riders.remove(&t.passengers.remove(k));
            self.traffic.vehicles[id].trip=Some(t);
            return true;
        }
        if t.passengers.is_empty() {
            let i=slot(t.driver);
            let aboard=self.people[i].ride==Ride::Car;
            if !aboard {
                // Cancellation during pickup: the driver never boarded.
                self.people[i].path.clear();self.people[i].leg=0;
                if t.delivery {self.people[i].goal=0;}
                self.repath(i);
            } else if let Some(exit)=self.safe_disembark_point(i,point,heading,!parked){
                if t.delivery {self.people[i].goal=0;}
                let waited=self.people[i].waited;
                self.leave_cab(i,exit);
                if parked {self.people[i].waited=waited;}
            } else {
                self.traffic.vehicles[id].trip=Some(t);
                return true;
            }
            self.finish_empty_drive(id,t,parked);
            return false;
        }
        self.traffic.vehicles[id].trip=Some(t);true
    }

    fn abort_trip(&mut self,id:usize,mut t:Trip)->bool{
        // If parking already completed, retain that stall on cancellation.
        let parked=t.stage==Stage::Park&&t.next>=t.turns.len();
        if !parked {t.stage=Stage::Abort;}
        t.speed=0.0;t.wait=0;
        // A person who never boarded does not occupy a seat or require an
        // exit slot. Cancel those pickups immediately, preserving their
        // existing street position and giving them a normal walking route.
        t.passengers.retain(|&h| {
            if self.p(h).is_some_and(|p|p.state==State::Transit) {true}
            else {self.release_unboarded(h);false}
        });
        self.unload_stopped(id,t,parked)
    }

    fn walk_to_car(&mut self, i: usize, pickup: &[Point], id: usize) -> bool {
        loop {
            let c = &self.people[i];
            let leg = c.leg as usize;
            let Some(&old_point) = pickup.get(leg) else { return true };
            let point = if leg + 1 == pickup.len() {
                let Some(p)=self.boarding_door(i,id,(c.x,c.z)) else {
                    self.people[i].waited=self.people[i].waited.saturating_add(1);return false;
                };p
            } else if distance((c.x,c.z),old_point)<8.0 {self.clear_walk_target(i,old_point,true)}else{old_point};
            let (dx, dz) = (point.0 - c.x, point.1 - c.z);
            let d = dx.hypot(dz);
            let tolerance=if leg+1==pickup.len(){0.38}else{0.70};
            if d<tolerance {self.people[i].leg+=1;self.people[i].waited=0;continue;}
            let from = (c.x, c.z);
            let desired = (c.x + dx / d * 0.28f32.min(d), c.z + dz / d * 0.28f32.min(d));
            // The normal signal wait must not be mistaken for a failed pickup.
            let signal_wait=!self.pedestrian_signal_open(from,desired);
            if signal_wait&&!self.pedestrian_roadway(from){return false;}
            if let Some(next) = self.pedestrian_step(i, desired, true) {
                let c = &mut self.people[i];
                if next!=from{
                    c.heading=(next.0-from.0).atan2(next.1-from.1);
                    (c.x,c.z)=next;
                    if !signal_wait{c.waited=if distance(next,point)<d-0.04{c.waited.saturating_sub(1)}else{c.waited.saturating_add(1)};}
                } else if !signal_wait {
                    // A local crowd stop is Some(from), not None. The old
                    // counter never advanced and pickups waited forever.
                    c.waited=c.waited.saturating_add(1);
                }
            } else if !signal_wait{self.people[i].waited=self.people[i].waited.saturating_add(1);}
            return false;
        }
    }

    /// Index outdoor foot occupants, including people lying down, once per
    /// simulation tick. Local walkers and doorway admission use the same
    /// authoritative positions. Vehicle tests keep their own state filters.
    pub(crate) fn index_pedestrians(&mut self) {
        self.pedestrian_cells.reset(self.map.n*self.map.n);
        self.service_cells.clear();
        self.index_service_bodies();
        self.pedestrian_obstacles.reset(self.map.n*self.map.n,self.tick);
        self.pedestrian_obstacles.private_heading.truncate(self.traffic.vehicles.len());
        for (id,car) in self.traffic.vehicles.iter().enumerate(){
            self.pedestrian_obstacles.update_private_heading(id,car.heading);
            self.pedestrian_obstacles.insert(&self.map,car.x,car.z,5.7,id as u32);
        }
        for (id,car) in self.services.fleet.iter().enumerate().filter(|(_,car)|car.phase!=crate::services::Phase::Unload) {
            if let Some(k)=self.map.at(car.x,car.z) { self.service_cells.entry(k).or_default().push(id); }
            self.pedestrian_obstacles.insert(&self.map,car.x,car.z,7.5,id as u32|0x8000_0000);
        }
        for &i in &self.movers {
            let c = &self.people[i as usize];
            if c.alive && c.ride == Ride::Foot && matches!(c.state, State::Moving | State::Possessed | State::Duty | State::Hurt | State::Corpse) {
                if let Some(k) = self.map.at(c.x, c.z) { self.pedestrian_cells.cell_mut(k).push(i); }
            }
        }
    }

    /// People who started on green may still be in the road on a car
    /// phase. Check both arms of the actual turn before entering, including
    /// the far zebra that the normal per-step collision check cannot see.
    fn crossing_occupied(&self, cell: usize, from: Point, exit: usize) -> bool {
        // The private lane table does not contain dispatch vehicles.
        // Their positions were indexed at the start of this tick.
        if self.service_cells.contains_key(&cell) { return true; }
        let (x, z) = self.map.center(cell);
        let (dx, dz) = (x - from.0, z - from.1);
        let incoming = if dx.abs() > dz.abs() { (dx.signum(), 0.) } else { (0., dz.signum()) };
        let outgoing = (DIRS[exit].0 as f32, DIRS[exit].1 as f32);
        // The grid is built before the movers advance. Include bodies
        // which have taken a step across a cell boundary on this tick.
        std::iter::once(cell).chain((0..4).filter_map(|d| self.map.step(cell, d)))
            .filter_map(|k| self.pedestrian_cells.get(&k)).flatten().any(|&i| {
                let p = &self.people[i as usize];
                if !p.alive || p.ride != Ride::Foot || !matches!(p.state,
                    State::Moving | State::Possessed | State::Duty | State::Hurt | State::Corpse) {
                    return false;
                }
                let (u, v) = (p.x - x, p.z - z);
                let in_arm = |(a, b): Point, side: f32| {
                    let along = (u * a + v * b) * side;
                    // A walker on the other half of the same zebra can
                    // reach this lane before a turning car has cleared it.
                    (-2.0..=7.0).contains(&along) && (v * a - u * b).abs() < 3.6
                };
                in_arm(incoming, -1.) || in_arm(outgoing, 1.)
            })
    }

    fn pedestrian_ahead(&self, driver: Handle, at: Point, heading: f32, next: Point, yaw: f32) -> bool {
        let Some(cell) = self.map.at(next.0, next.1) else { return false };
        let (cx, cz) = self.map.xz(cell);
        for dz in -1..=1 {
            for dx in -1..=1 {
                for &i in self.map.idx(cx + dx, cz + dz).and_then(|k| self.pedestrian_cells.get(&k)).into_iter().flatten() {
                    let c = &self.people[i as usize];
                    if self.ph(i as usize) == driver || !c.alive || c.ride != Ride::Foot || !matches!(c.state, State::Moving | State::Possessed | State::Duty | State::Hurt | State::Corpse) { continue; }
                    let p = (c.x,c.z);
                    if distance(p, next) > 4.0 { continue; }
                    let end = Self::car_clearance(p, next, yaw);
                    if end < 0.20 && end < Self::car_clearance(p, at, heading) - 0.0001 { return true; }
                }
            }
        }
        false
    }

    pub(crate) fn service_pedestrian_ahead(&self,from:Point,heading:f32,to:Point,yaw:f32,half:f32)->bool {
        let Some(cell)=self.map.at(to.0,to.1) else{return false};let (cx,cz)=self.map.xz(cell);
        let gap=|p:Point,c:Point,a:f32|{let(s,q)=a.sin_cos();let(x,z)=(p.0-c.0,p.1-c.1);((x*q-z*s).abs()-1.55).max((x*s+z*q).abs()-half-0.32)};
        for dz in -1..=1{for dx in -1..=1{for &i in self.map.idx(cx+dx,cz+dz).and_then(|k|self.pedestrian_cells.get(&k)).into_iter().flatten(){
            let c=&self.people[i as usize];if !c.alive||c.ride!=Ride::Foot||!matches!(c.state,State::Moving|State::Possessed|State::Duty|State::Hurt|State::Corpse){continue;}
            let p=(c.x,c.z);if distance(p,to)>half+2.5{continue;}let end=gap(p,to,yaw);
            if end<0.0&&end<gap(p,from,heading)-0.0001{return true;}
        }}}false
    }

    fn other_car_ahead(&self, id: usize, at: Point, heading: f32, next: Point, yaw: f32) -> bool {
        let Some(cell) = self.map.at(next.0, next.1) else {
            return false;
        };
        let (x, z) = self.map.xz(cell);
        let (dx, dz) = (next.0 - at.0, next.1 - at.1);
        let length = dx.hypot(dz);
        let forward = (dx / length, dz / length);
        for dz in -1..=1 {
            for dx in -1..=1 {
                let positions = self
                    .map
                    .idx(x + dx, z + dz)
                    .and_then(|cell| self.traffic.locations.get(&cell));
                for &other in positions.into_iter().flatten() {
                    if other == id {
                        continue;
                    }
                    let car = &self.traffic.vehicles[other];
                    let (dx, dz) = (car.x - at.0, car.z - at.1);
                    if dx.abs() > 7.0 || dz.abs() > 7.0 {
                        continue;
                    }
                    let (s, c) = car.heading.sin_cos();
                    let ahead = dx * forward.0 + dz * forward.1;
                    let across = (dx * forward.1 - dz * forward.0).abs();
                    if ahead > 0.0
                        && ahead < 5.2
                        && across < 1.55
                        && s * forward.0 + c * forward.1 > 0.8
                    {
                        return true;
                    }
                    // Compare the swept clearance of the front, middle and rear.
                    let gap = |p: Point, yaw: f32| {
                        let (sin, cos) = yaw.sin_cos();
                        [-1.25, 0.0, 1.25]
                            .into_iter()
                            .flat_map(|k| {
                                [-1.25, 0.0, 1.25].map(|j| {
                                    (car.x + s * j - p.0 - sin * k)
                                        .hypot(car.z + c * j - p.1 - cos * k)
                                })
                            })
                            .fold(f32::MAX, f32::min)
                    };
                    let clearance = gap(next, yaw);
                    if clearance < 1.75 && clearance + 0.001 < gap(at, heading) {
                        return true;
                    }
                }
            }
        }
        false
    }

    fn track_vehicle(&mut self, id: usize, previous: Point, next: Point) {
        let from = self.map.at(previous.0, previous.1);
        let to = self.map.at(next.0, next.1);
        if from == to {
            return;
        }
        if let Some(k) = from {
            if let Some(ids) = self.traffic.locations.get_mut(&k) {
                ids.remove(&id);
                if ids.is_empty() {
                    self.traffic.locations.remove(&k);
                }
            }
        }
        if let Some(k) = to {
            self.traffic.locations.entry(k).or_default().insert(id);
        }
    }

    pub(crate) fn private_curb_clear(&self, x: f32, z: f32) -> bool {
        let Some(cell) = self.map.at(x, z) else {
            return true;
        };
        let (cx, cz) = self.map.xz(cell);
        (-1..=1).all(|dz| {
            (-1..=1).all(|dx| {
                self.map
                    .idx(cx + dx, cz + dz)
                    .and_then(|k| self.traffic.locations.get(&k))
                    .is_none_or(|ids| {
                        ids.iter().all(|&id| {
                            let car = &self.traffic.vehicles[id];
                            car.driving() || (car.x - x).hypot(car.z - z) > 4.4
                        })
                    })
            })
        })
    }

    pub fn car_on_cell(&self, cell: usize) -> bool {
        self.traffic.locations.contains_key(&cell)
    }

    pub fn advance_vehicle(&mut self, i: usize) -> bool {
        let h = self.ph(i);
        if let Some(&id) = self.traffic.riders.get(&h) {
            let car = &mut self.traffic.vehicles[id];
            let mut trip = car.trip.take().expect("registered passenger");
            if trip.stage != Stage::Walk {
                trip.passengers.retain(|&p| p != h);
                self.traffic.vehicles[id].trip=Some(trip);
                self.release_unboarded(h);
                return false;
            }
            let here = self.walk_to_car(i, &trip.pickup, id);
            if !here && self.people[i].waited>=200 {
                trip.passengers.retain(|&p|p!=h);self.traffic.riders.remove(&h);self.traffic.vehicles[id].trip=Some(trip);self.people[i].waited=0;self.repath(i);return false;
            }
            self.traffic.vehicles[id].trip = Some(trip);
            if !here {return true;}
            self.people[i].state = State::Transit;
            self.people[i].ride = Ride::Car;
            return true;
        }
        let Some(&id) = self.traffic.drivers.get(&h) else {
            return false;
        };
        let mut t = self.traffic.vehicles[id]
            .trip
            .take()
            .expect("registered trip");
        let car = &self.traffic.vehicles[id];
        let at = (car.x, car.z);
        let heading = car.heading;
        if t.stage==Stage::Abort{return self.unload_stopped(id,t,false);}
        if self.b(t.goal).is_none() {return self.abort_trip(id,t);}
        let bay_gate = self.bay_road(t.bay);
        // A road edit can isolate a parking lot without touching its actual
        // driveway. Compare the car's current road, NOT the trip origin:
        // a cut behind the vehicle must not cancel its valid reservation.
        // One lazy graph refresh per edit; no new route search on intact trips.
        let isolated = t.stage == Stage::Road && bay_gate.is_some_and(|gate| {
            self.roads.ensure_current(&self.map);
            self.roads.nets > 1 && self.map.at(at.0, at.1).is_some_and(|k|
                self.map.road[k] && self.roads.net[k] != self.roads.net[gate])
        });
        if bay_gate.is_none() || isolated {
            // The destination is still open, but its planned parking has
            // disappeared or lost road access. Keep occupants in the car if another
            // reachable stall serves the same destination. Do not invent
            // routes out of an unfinished or already occupied parking turn.
            let replacement=if t.stage==Stage::Road {
                self.map.at(at.0,at.1).filter(|&k|self.map.road[k])
                    .and_then(|k|self.choose_drive_bay(k,t.goal,None,t.delivery))
            }else{None};
            let Some((bay,path))=replacement else{return self.abort_trip(id,t);};
            // If the lane anchor in the current cell is already behind
            // us on this straight, don't reverse to the cell centre first.
            let first=self.corner(&path,0,1.8);
            let leg=path.get(1).is_some_and(|&b|{
                let (a,b)=(self.map.xz(path[0] as usize),self.map.xz(b as usize));
                let dir=((b.0-a.0).signum() as f32,(b.1-a.1).signum() as f32);
                dir.0*heading.sin()+dir.1*heading.cos()>0.9
                    && (at.0-first.0)*dir.0+(at.1-first.1)*dir.1>=0.
            }) as u16;
            if self.traffic.bays.get(&t.bay)==Some(&id){self.traffic.bays.remove(&t.bay);}
            self.release_parking(id);
            self.traffic.bays.insert(bay,id);
            t.bay=bay;t.wait=0;
            self.people[i].path=path;self.people[i].leg=leg;
            self.traffic.vehicles[id].trip=Some(t);
            return true;
        }
        if t.stage==Stage::Park&&t.next>=t.turns.len(){return self.unload_stopped(id,t,true);}
        if t.stage == Stage::Walk {
            // A road edit may invalidate the departure after this pickup
            // was reserved. Cancel before the driver boards; keep the car
            // parked in its actual stall and release the destination bay.
            if car.bay.is_some_and(|bay| self.bay_road(bay).is_none())
                || self.people[i].path.first().is_none_or(|&k| !self.map.road[k as usize])
            {
                return self.abort_trip(id,t);
            }
            let here = self.walk_to_car(i, &t.pickup, id);
            if !here && self.people[i].waited>=200 {self.people[i].waited=0;return self.abort_trip(id,t);}
            if !here
                || t.passengers
                    .iter()
                    .any(|&p| self.p(p).is_some_and(|c| c.state != State::Transit))
                    && t.wait < 160
            {
                if here {
                    t.wait += 1;
                }
                self.traffic.vehicles[id].trip = Some(t);
                return true;
            }
            let start = self.traffic.vehicles[id].bay;
            if t.delivery && start==Some(t.bay) {
                // The employee has physically reached the parked stock.
                // Recheck the receiving road if it changed during the walk.
                self.roads.ensure_current(&self.map);
                let connected=self.bay_road(t.bay).zip(self.b(t.goal)).is_some_and(|(a,b)|
                    self.roads.net.get(a).is_some_and(|&n|n!=0 && self.roads.net.get(b.access as usize)==Some(&n)));
                return if connected { self.unload_stopped(id,t,true) } else { self.abort_trip(id,t) };
            }
            if start.is_some_and(|bay| self.parking_is_busy(bay.lot, id))
                || self.service_at_car(at.0, at.1, heading)
            {
                t.wait = t.wait.saturating_add(1);
                self.traffic.vehicles[id].trip = Some(t);
                if self.traffic.vehicles[id].trip.as_ref().unwrap().wait >= 600 {
                    let t=self.traffic.vehicles[id].trip.take().unwrap();
                    return self.abort_trip(id,t);
                }
                return true;
            }
            let (aboard, late) = t.passengers.iter().partition(|&&p| self.people[slot(p)].state == State::Transit);
            t.passengers = aboard;
            let late: Vec<Handle> = late;
            for p in late {
                self.traffic.riders.remove(&p);
                self.repath(slot(p));
            }
            self.leave_boarding(id, &t);
            let start = self.traffic.vehicles[id].bay.take();
            if let Some(bay) = start {
                self.traffic.rules.parking.insert(bay.lot, id);
                self.traffic.bays.remove(&bay);
                if let Some((_, _, mut exit)) = self.bay_geometry(bay) {
                    exit.reverse();
                    t.turns.extend(exit.into_iter().skip(1));
                }
            }
            t.turns.push(self.waypoint(i, 0, 1.8));
            t.stage = Stage::Exit;
            t.wait = 0;
            let driver = &mut self.people[i];
            driver.ride = Ride::Car;
            (driver.x, driver.z) = at;
            driver.heading = heading;
        }

        // The driveway can be removed after the driver has boarded but
        // before the car joins the street. Do not keep following the old
        // parking manoeuvre across a cell that is no longer a road.
        if t.stage == Stage::Exit
            && self.people[i].path.first().is_none_or(|&k| self.map.road.get(k as usize)!=Some(&true))
        {
            return self.abort_trip(id,t);
        }

        let leg = self.people[i].leg as usize;
        let target = if t.stage == Stage::Road {
            self.waypoint(i, leg, 1.8)
        } else {
            t.turns[t.next]
        };
        let (dx, dz) = (target.0 - at.0, target.1 - at.1);
        let d = dx.hypot(dz);
        let straight = t.stage == Stage::Road && d < 5.1 && {
            let path = &self.people[i].path;
            leg > 0 && leg+1 < path.len() && {
                let (a,b,c) = (self.map.xz(path[leg-1] as usize),self.map.xz(path[leg] as usize),self.map.xz(path[leg+1] as usize));
                ((b.0-a.0).signum(),(b.1-a.1).signum()) == ((c.0-b.0).signum(),(c.1-b.1).signum())
            }
        };
        // Keep cruising along straight road segments. On approach to a bend
        // or the parking turn, progressively brake to the manoeuvring speed,
        // rather than dropping from full speed to 0.55 in one step.
        let max_speed = if t.stage == Stage::Road {
            road_speed_limit(d,straight)
        } else {
            0.55
        };
        t.speed = (t.speed + 0.075).min(max_speed);
        let step = t.speed.min(d);
        let next = if d > 1e-4 {
            (at.0 + dx / d * step, at.1 + dz / d * step)
        } else {
            target
        };
        let next_cell = self.map.at(next.0, next.1);
        if t.stage == Stage::Road && next_cell.is_none_or(|k| !self.map.road[k]) {
            let route = self
                .map
                .at(at.0, at.1)
                .zip(self.bay_road(t.bay))
                .and_then(|(a, b)| self.roads.route(&self.map, a, b));
            if let Some(path) = route.filter(|path| *path != self.people[i].path) {
                self.people[i].path = path;
                self.people[i].leg = 0;
                self.traffic.vehicles[id].trip = Some(t);
                return true;
            }
            return self.abort_trip(id,t);
        }

        let mut blocked = false;
        let mut waiting_signal=false;
        if d > 1e-4 {
            // Start steering into the turn before reaching its lane anchor.
            // Otherwise the car slides sideways for the next few metres and
            // its front corner gets stuck on people waiting on the pavement.
            let mut wanted = dx.atan2(dz);
            if t.stage == Stage::Road && d < 3.6 && !straight && leg + 1 < self.people[i].path.len() {
                let out = self.waypoint(i, leg + 1, 1.8);
                let (ox, oz) = (out.0 - target.0, out.1 - target.1);
                let length = ox.hypot(oz);
                if length > 0.01 && (dx * ox + dz * oz).abs() < 0.1 * d * length {
                    let ahead = (3.6 - d) / length;
                    wanted = (dx + ox * ahead).atan2(dz + oz * ahead);
                }
            }
            let delta = wanted - heading;
            let turn = if t.stage != Stage::Road && delta.cos() < -0.5 {
                (-delta.sin()).atan2(-delta.cos())
            } else {
                delta.sin().atan2(delta.cos())
            };
            let yaw = heading + turn.clamp(-0.18, 0.18);
            let on_street =
                t.stage == Stage::Road || t.stage == Stage::Exit && t.next + 1 == t.turns.len();
            let held = self.traffic.crossing.get(&h).copied();
            let entry = if on_street { self.vehicle_entry(at, next, (dx, dz)) } else { None };
            // The reservation is serialized with the trip. Do not stop a
            // committed car on amber while its centre is still upstream.
            // Keep a following car outside until the rear leaves the zebra.
            let crossing = entry.or_else(|| next_cell.filter(|&k| self.protected_cell(k)))
                .or_else(|| held.filter(|&k| {
                    on_street && crate::signals::signalized(&self.map, k)
                        && self.map.at(next.0 - dx / d * CAR_HALF, next.1 - dz / d * CAR_HALF) == Some(k)
                }));
            waiting_signal = entry.is_some_and(|k| Some(k) != held && !self.approach_signal_open(k, at));
            let road_end = self.bay_road(t.bay);
            let entering_lot = t.stage == Stage::Road && next_cell == road_end;
            let no_exit = !waiting_signal && crossing.is_some_and(|k| {
                if Some(k) == held || t.stage == Stage::Park {
                    return false;
                }
                if t.stage == Stage::Road && Some(k) == road_end {
                    return self.parking_is_busy(t.bay.lot, id);
                }
                let path = &self.people[i].path;
                self.road_exit(path, if t.stage == Stage::Exit { 0 } else { leg }, k)
                    .is_some_and(|(next, dir)| {
                        !self.lane_open(i, next, dir)
                            || entry == Some(k) && self.crossing_occupied(k, at, dir)
                            || self
                                .traffic
                                .intersections
                                .get(&next)
                                .is_some_and(|&other| other != h)
                    })
            });
            blocked = waiting_signal || no_exit
                || crossing.is_some_and(|k| {
                    self.traffic
                        .intersections
                        .get(&k)
                        .is_some_and(|&other| other != h)
                })
                || self.other_car_ahead(id, at, heading, next, yaw)
                || self.pedestrian_ahead(h, at, heading, next, yaw)
                || self.blocked(at.0, at.1, (dx, dz))
                || self.collides(at, heading, next, yaw)
                || on_street && !self.claim_lane(i, next.0, next.1, dx, dz);
            if !blocked {
                if entering_lot {
                    self.traffic.rules.parking.insert(t.bay.lot, id);
                }
                if crossing != held {
                    self.release_crossing(h);
                    if let Some(k) = crossing {
                        self.traffic.intersections.insert(k, h);
                        self.traffic.crossing.insert(h, k);
                    }
                }
                self.track_vehicle(id, at, next);
                let car = &mut self.traffic.vehicles[id];
                car.heading = yaw;
                (car.x, car.z) = next;
                let heading = car.heading;
                let c = &mut self.people[i];
                (c.x, c.z) = next;
                c.heading = heading;
                for &p in &t.passengers {
                    if let Some(c) = self.p_mut(p) {
                        (c.x, c.z) = next;
                        c.heading = heading;
                    }
                }
            }
        }

        if blocked {
            t.speed = 0.0;
            if !waiting_signal {t.wait=t.wait.saturating_add(1);}
            if t.wait >= 600 {return self.abort_trip(id,t);}
        } else {
            t.wait = 0;
            if step >= d {
                match t.stage {
                    Stage::Exit | Stage::Park => {
                        t.next += 1;
                        if t.next == t.turns.len() {
                            if t.stage == Stage::Park {
                                if let Some((_, heading, _)) = self.bay_geometry(t.bay) {
                                    self.traffic.vehicles[id].heading = heading;
                                }
                                return self.unload_stopped(id,t,true);
                            }
                            self.release_parking(id);
                            t.stage = Stage::Road;
                            self.people[i].leg = 1.min(self.people[i].path.len() as u16 - 1);
                        }
                    }
                    Stage::Road if leg + 1 < self.people[i].path.len() => self.people[i].leg += 1,
                    Stage::Road => {
                        t.stage = Stage::Park;
                        t.turns = self.bay_geometry(t.bay).unwrap().2;
                        t.next = 0;
                    }
                    Stage::Walk|Stage::Abort => unreachable!(),
                }
            }
        }
        self.traffic.vehicles[id].trip = Some(t);
        true
    }

    fn business_ready(&self, h: Handle) -> bool {
        self.b(h).is_some_and(|b| {
            b.progress >= 1.0
                && b.powered
                && b.fire <= 0.0
                && b.integrity() > 0.65
                && b.workers > 0
                && b.company > 0
                && self.map.road[b.access as usize]
        })
    }

    /// A sale must reserve stock the customer can actually reach and drive
    /// from the showroom. The road graph is refreshed at the call sites.
    fn retail_stock_reachable(&self, dealer: Handle, car: &Vehicle) -> bool {
        if car.owner != Owner::Business(dealer) || car.trip.is_some() { return false; }
        let Some(building) = self.b(dealer) else { return false; };
        let from = building.access as usize;
        if distance(building.door, (car.x, car.z)) > REACH + 10.0 { return false; }
        let end = if let Some(bay) = car.bay {
            // A real reserved stall cannot use a different nearest road
            // when its own driveway is closed.
            self.bay_road(bay)
        } else {
            self.map.at(car.x, car.z).and_then(|at| {
                if self.map.road[at] { Some(at) } else {
                    // A cancelled/unreserved car on ordinary land can
                    // still be reached, but not by crossing water or walls.
                    self.nearest_road(car.x, car.z).filter(|&road| self.map.detour(road, at, 1, 2).is_some())
                }
            })
        };
        end.is_some_and(|end| self.roads.net.get(from).is_some_and(|&n| n != 0 && self.roads.net.get(end) == Some(&n)))
    }

    pub fn vehicle_market(&mut self, produce: bool) {
        let mut factories = BTreeMap::<u16, Vec<Handle>>::new();
        let mut shops = BTreeMap::<u16, Vec<Handle>>::new();
        for (i, b) in self.buildings.iter().enumerate() {
            let style = self.def(b).style;
            if matches!(style, FACTORY | DEALER) && self.business_ready(self.bh(i)) {
                (if style == FACTORY {
                    &mut factories
                } else {
                    &mut shops
                })
                .entry(b.city)
                .or_default()
                .push(self.bh(i));
            }
        }
        if factories.is_empty() && shops.is_empty() {
            return;
        }
        if !shops.is_empty() { self.roads.ensure_current(&self.map); }

        // Old saves may still hold reservations belonging to residents who
        // acquired cars elsewhere. They no longer count against shop stock.
        let people = &self.people;
        self.traffic.orders.retain(|&h, _| h != 0 &&
            people.get(slot(h)).is_some_and(|p| p.alive && p.state != State::Corpse &&
                handle(slot(h), p.gen) == h && !p.has_car));

        let mut stock = BTreeMap::<Handle, Vec<usize>>::new();
        let mut inbound = BTreeMap::<Handle, usize>::new();
        // A shipment is paid on arrival. Derive commitments from the live
        // trips, so cancelling a trip releases its budget and loading a
        // save cannot book the same money again. Branches share one till.
        let mut committed = BTreeMap::<u16,usize>::new();
        for (id, car) in self.traffic.vehicles.iter().enumerate() {
            if let Some(trip) = &car.trip {
                if trip.delivery {
                    *inbound.entry(trip.goal).or_default() += 1;
                    if let Owner::Business(h)=car.owner {
                        if let (Some(to),Some(from))=(self.b(trip.goal),self.b(h)) {
                            if to.company!=0 && from.company!=0 && to.company!=from.company {
                                *committed.entry(to.company).or_default()+=1;
                            }
                        }
                    }
                }
            } else if let Owner::Business(h) = car.owner {
                stock.entry(h).or_default().push(id);
            }
        }

        let mut staff = BTreeMap::<Handle, Vec<usize>>::new();
        let mut buyers = BTreeMap::<u16, Vec<usize>>::new();
        let mut attending = BTreeMap::<Handle, usize>::new();
        for (i, p) in self.people.iter().enumerate() {
            if !p.alive { continue; }
            // An appointment becomes a shopping journey when accepted.
            // Count customers descending at home, travelling, or waiting
            // inside a dealership until their actual sale. Otherwise the
            // same parked car can be promised again at each market pass.
            let shopping = match p.state {
                State::Inside if p.goal != 0 && p.leg == Act::Shop as u16 => p.goal,
                State::Inside if p.goal == 0 && p.act == Act::Shop => p.place,
                State::Moving | State::Transit if p.act == Act::Shop => p.goal,
                _ => 0,
            };
            if !p.has_car && p.money >= PRICE && self.b(shopping).is_some_and(|b| self.def(b).style == DEALER) {
                *attending.entry(shopping).or_default() += 1;
                // Legacy worlds may also hold a duplicate waiting order.
                self.traffic.orders.remove(&self.ph(i));
                continue;
            }
            if p.state != State::Inside {
                continue;
            }
            if p.act == Act::Work
                && self
                    .b(p.place)
                    .is_some_and(|b| self.def(b).style == FACTORY)
            {
                staff.entry(p.place).or_default().push(i);
            } else if shops.contains_key(&p.city)
                && !p.has_car
                && p.money >= PRICE + 100.0
                && p.home != 0
                && p.health >= 0.65
                && (18.0..70.0).contains(&self.age(p))
                && !self.traffic.orders.contains_key(&self.ph(i))
            {
                buyers.entry(p.city).or_default().push(i);
            }
        }

        for (&city, facilities) in &factories {
            let k = city.wrapping_sub(1) as usize;
            for &h in facilities {
                if !produce {
                    continue;
                }
                let Some(workers) = staff.get(&h).filter(|workers| !workers.is_empty()) else {
                    continue;
                };
                let capacity = (workers.len() / 4).clamp(1, 6);
                let cars = stock.entry(h).or_default();
                for _ in 0..capacity.min(8usize.saturating_sub(cars.len())) {
                    if self.cities[k].stock[MATERIALS] < PARTS {
                        break;
                    }
                    let Some(id) = self.add_vehicle(Owner::Business(h), h) else {
                        break;
                    };
                    self.cities[k].stock[MATERIALS] -= PARTS;
                    cars.push(id);
                }
            }
        }
        for (city, dealers) in shops {
            if self.parking_tight(city) {
                buyers.remove(&city);
            }
            let mut customers = buyers.remove(&city).unwrap_or_default().into_iter();
            for dealer in dealers {
                // Inaccessible stock still exists physically and counts
                // towards inventory capacity, but cannot be advertised.
                let on_hand = stock.get(&dealer).map_or(0, Vec::len);
                let on_sale = stock.get(&dealer).map_or(0, |cars| cars.iter().filter(|&&id| self.retail_stock_reachable(dealer, &self.traffic.vehicles[id])).count());
                let orders = self
                    .traffic
                    .orders
                    .values()
                    .filter(|&&h| h == dealer)
                    .count();
                for i in customers.by_ref().take(on_sale.saturating_sub(orders + attending.get(&dealer).copied().unwrap_or(0))) {
                    self.traffic.orders.insert(self.ph(i), dealer);
                }
                let need =
                    6usize.saturating_sub(on_hand + inbound.get(&dealer).copied().unwrap_or(0));
                let Some(facilities) = factories.get(&city) else {
                    continue;
                };
                let buyer = self.b(dealer).unwrap().company;
                let Some(till) = self.companies.get(buyer as usize - 1).filter(|firm|firm.alive) else {continue;};
                let budget = (till.cash.max(0.0)/WHOLESALE).floor() as usize;
                let mut sent = 0;
                for &h in facilities {
                    let external = self.b(h).unwrap().company != buyer;
                    let (Some(workers), Some(cars)) = (staff.get_mut(&h), stock.get_mut(&h)) else {
                        continue;
                    };
                    while sent < need {
                        if external && committed.get(&buyer).copied().unwrap_or(0)>=budget {break;}
                        let Some(&i) = workers.last() else { break; };
                        // Preserve the usual newest-first stock order, but
                        // a blocked driveway or unreachable pickup for one
                        // vehicle must not starve every usable factory car.
                        // Keep failed candidates in stock for other dealers
                        // and future market passes, including reopened roads.
                        let Some(index) = cars.iter().rposition(|&id| self.plan_drive(i, id, h, dealer, true, None)) else {
                            break;
                        };
                        workers.pop();
                        cars.remove(index);
                        self.leave(i);
                        let p = &mut self.people[i];
                        p.state = State::Moving;
                        p.leg = 0;
                        p.goal = dealer;
                        self.movers.push(i as u32);
                        if external { *committed.entry(buyer).or_default()+=1; }
                        sent += 1;
                    }
                }
            }
        }
    }

    fn complete_delivery(&mut self, id: usize, dealer: Handle) {
        let Some(b) = self.b(dealer) else { return };
        let seller = match self.traffic.vehicles[id].owner {
            Owner::Business(from) => self.b(from).map(|b| b.company).unwrap_or(0),
            _ => 0,
        };
        let buyer = b.company;
        // If another expense consumed the funds during the drive (or a
        // firm closed), the physical car stays parked in the seller's stock.
        // Never surrender a whole registration for a fraction of its price.
        if ![seller,buyer].into_iter().all(|c|c.checked_sub(1).and_then(|i|self.companies.get(i as usize)).is_some_and(|firm|firm.alive)) {return;}
        if seller != buyer {
            let (buyer, seller) = (buyer as usize - 1, seller as usize - 1);
            if self.companies[buyer].cash < WHOLESALE {return;}
            self.companies[buyer].cash -= WHOLESALE;
            self.companies[buyer].spent += WHOLESALE;
            self.companies[seller].cash += WHOLESALE;
            self.companies[seller].income += WHOLESALE;
        }
        self.traffic.vehicles[id].owner = Owner::Business(dealer);
    }

    pub fn visit_dealer(&mut self, i: usize) -> bool {
        let p = &self.people[i];
        let who = self.ph(i);
        let place = p.place;
        let at_dealer = self.b(place).is_some_and(|b| self.def(b).style == DEALER);
        if at_dealer
            && p.act == Act::Shop
            && p.has_car
            && self.b(p.home).is_some()
            && p.home != place
        {
            self.go(i, p.home, Act::Home);
            return true;
        }
        let Some(&dealer) = self.traffic.orders.get(&who) else {
            return false;
        };
        if !self.business_ready(dealer)
            || p.has_car
            || p.money < PRICE
            || p.hunger > 1.0
            || p.energy < 0.3
        {
            self.traffic.orders.remove(&who);
            return false;
        }
        // A normal appointment can wait until the dealership reopens.
        // Do not send a customer to a closed door or discard a valid order.
        if !self.b(dealer).is_some_and(|b| self.open_now(b)) {
            return false;
        }
        // Keep an existing appointment while its only car is temporarily
        // unreachable, just as when the showroom is closed.
        self.roads.ensure_current(&self.map);
        if !self.traffic.vehicles.iter().any(|car| self.retail_stock_reachable(dealer, car)) { return false; }
        self.traffic.orders.remove(&who);
        self.go(i, dealer, Act::Shop);
        true
    }

    pub fn buy_vehicle(&mut self, i: usize, dealer: Handle) {
        let c = &self.people[i];
        if c.has_car || c.money < PRICE || !self.business_ready(dealer)
            || !self.b(dealer).is_some_and(|b| self.open_now(b)) {
            return;
        }
        self.roads.ensure_current(&self.map);
        let Some(id) = self
            .traffic
            .vehicles
            .iter()
            .position(|car| self.retail_stock_reachable(dealer, car))
        else {
            return;
        };
        let seller = self.buildings[slot(dealer)].company as usize - 1;
        let who = self.ph(i);
        self.people[i].money -= PRICE;
        self.companies[seller].cash += PRICE;
        self.companies[seller].income += PRICE;
        self.people[i].has_car = true;
        self.traffic.owned.insert(who, id);
        self.traffic.orders.remove(&who);
        self.traffic.vehicles[id].owner = Owner::Citizen(who);
    }

    pub fn is_road_trip(&self, h: Handle) -> bool {
        self.traffic.drivers.get(&h).is_some_and(|&id| {
            self.traffic.vehicles[id]
                .trip
                .as_ref()
                .is_some_and(|t| t.stage == Stage::Road)
        })
    }

    pub fn active_car(&self, h: Handle) -> Option<usize> {
        self.p(h).filter(|p| p.ride == Ride::Car)?;
        self.traffic
            .drivers
            .get(&h)
            .or_else(|| self.traffic.riders.get(&h))
            .copied()
    }

    pub fn business_cars(&self, h: Handle) -> usize {
        self.traffic
            .vehicles
            .iter()
            .filter(|car| car.owner == Owner::Business(h))
            .count()
    }

    pub fn parking_count(&self, h: Handle) -> usize {
        (0..14)
            .filter(|&j| self.traffic.bays.contains_key(&Bay { lot: h, stall: j }))
            .count()
    }
}

#[cfg(test)]
mod pedestrian_tests {
    use super::*;

    #[test]
    fn stopped_trip_waits_for_clear_doors_and_unloads_separately_after_reload(){
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.0);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
        let work=w.place(crate::catalog::kind::OFFICE,39,21,1,1.0).unwrap();
        let lot=w.place(PARKING,39,18,1,1.0).unwrap();
        let a=w.spawn(1,25.,true,1).unwrap();let b=w.spawn(1,25.,true,2).unwrap();
        let ah=w.ph(a);let bh=w.ph(b);
        let id=w.add_vehicle(Owner::Citizen(ah),lot).unwrap();
        let car=&w.traffic.vehicles[id];
        let (x,z,yaw,bay)=(car.x,car.z,car.heading,car.bay.unwrap());let(s,c)=yaw.sin_cos();
        for (i,state) in [(a,State::Moving),(b,State::Transit)]{
            let p=&mut w.people[i];p.x=x;p.z=z;p.goal=work;p.ride=Ride::Car;p.state=state;
        }
        w.traffic.drivers.insert(ah,id);w.traffic.riders.insert(bh,id);
        w.traffic.vehicles[id].trip=Some(Trip{driver:ah,from:0,goal:work,bay,passengers:vec![bh],delivery:false,
            stage:Stage::Park,pickup:vec![],speed:0.,wait:0,turns:vec![],next:0});
        let mut blocks=vec![];
        for r in [1.34f32,1.94]{for along in [0.85f32,-0.85,0.0,1.7,-1.7,2.55,-2.55]{for side in [1.0f32,-1.0]{
            let i=w.spawn(1,55.,true,3).unwrap();let p=&mut w.people[i];p.state=State::Moving;p.ride=Ride::Foot;
            (p.x,p.z)=(x+c*r*side+s*along,z-s*r*side+c*along);blocks.push(i);
        }}}
        w.index_pedestrians();
        for _ in 0..10{
            assert!(w.advance_vehicle(a),"must wait when doors are occupied");
            assert_eq!(w.people[b].state,State::Transit);
            assert_eq!(w.people[a].ride,Ride::Car);
            w.tick+=1;w.index_pedestrians();
        }
        for i in 0..w.people.len(){w.people[i].has_car=w.traffic.owned.contains_key(&w.ph(i));}
        let saved=w.save();let mut w=World::load(&saved).unwrap();
        assert!(saved==w.save(), "stopped trip save must roundtrip");
        assert_eq!(w.active_car(ah),Some(id));assert_eq!(w.active_car(bh),Some(id));
        assert_eq!(w.people[b].state,State::Transit);
        assert!(w.traffic.vehicles[id].trip.is_some());
        for (k,i) in blocks.into_iter().enumerate(){let p=&mut w.people[i];(p.x,p.z)=(100.0+k as f32,100.0);}
        w.index_pedestrians();
        assert!(w.advance_vehicle(a));
        assert_eq!(w.people[b].state,State::Moving);
        assert_eq!(w.people[b].ride,Ride::Foot);
        let p=(w.people[b].x,w.people[b].z);
        assert!(World::car_clearance(p,(x,z),yaw)>=0.);
        // Second release in the same tick must still see the first passenger.
        assert!(!w.advance_vehicle(a));
        let q=(w.people[a].x,w.people[a].z);
        assert!(distance(p,q)>=0.499,"overlap after dismount");
        assert!(World::car_clearance(q,(x,z),yaw)>=0.);
        assert!(w.traffic.vehicles[id].trip.is_none());
        assert_eq!(w.population,30);
    }
    // A fully blocked roadside cancellation reproduces the old unchecked
    // 1.4m fallback. Run a real trip state with both seats occupied.
    fn blocked_abort_fixture(stage: Stage)->(World,usize,usize,usize,Vec<usize>) {
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.0);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
        let work=w.place(crate::catalog::kind::OFFICE,39,21,1,1.0).unwrap();
        let lot=w.place(PARKING,39,18,1,1.0).unwrap();
        let a=w.spawn(1,25.,true,1).unwrap();let b=w.spawn(1,25.,true,2).unwrap();
        let ah=w.ph(a);let bh=w.ph(b);
        let id=w.add_vehicle(Owner::Citizen(ah),lot).unwrap();
        let car=&w.traffic.vehicles[id];
        let bay=car.bay.unwrap();
        let old=(car.x,car.z);
        let (x,z) = if stage==Stage::Walk {old} else {(300.0,246.0)};
        let yaw=0.0;
        if stage!=Stage::Walk {
            w.track_vehicle(id,old,(x,z));w.traffic.vehicles[id].bay=None;
        }
        let car=&mut w.traffic.vehicles[id];(car.x,car.z)=(x,z);car.heading=yaw;
        for (i,state) in [(a,State::Moving),(b,State::Transit)]{
            let p=&mut w.people[i];p.x=x;p.z=z;p.goal=work;p.ride=Ride::Car;p.state=state;
        }
        if stage==Stage::Walk {
            w.people[a].ride=Ride::Foot;(w.people[a].x,w.people[a].z)=(x+9.,z);
        }
        w.traffic.drivers.insert(ah,id);w.traffic.riders.insert(bh,id);
        w.traffic.vehicles[id].trip=Some(Trip{driver:ah,from:0,goal:work,bay,passengers:vec![bh],delivery:false,
            stage,pickup:vec![],speed:0.,wait:0,turns:vec![],next:0});
        let mut blocks=vec![];
        for r in [1.34f32,1.94,2.54,3.14,3.74,4.34]{for along in [0.85f32,-0.85,0.0,1.7,-1.7,2.55,-2.55]{for side in [1.0f32,-1.0]{
            let i=w.spawn(1,55.,true,3).unwrap();
            let p=&mut w.people[i];p.state=State::Moving;p.ride=Ride::Foot;
            (p.x,p.z)=(x+r*side,z+along);blocks.push(i);
        }}}
        for i in 0..w.people.len(){w.people[i].has_car=w.traffic.owned.contains_key(&w.ph(i));}
        w.index_pedestrians();
        (w,id,a,b,blocks)
    }
    fn clear_abort_fixture(w:&mut World,blocks:&[usize]){
        for (k,&i) in blocks.iter().enumerate(){(w.people[i].x,w.people[i].z)=(100.+k as f32,100.);}
        w.index_pedestrians();
    }

    #[test]
    fn forced_cancel_waits_for_clear_exit_and_preserves_seats_after_reload(){
        let (mut w,id,a,b,blocks)=blocked_abort_fixture(Stage::Road);
        let ah=w.ph(a);let bh=w.ph(b);
        let car=(w.traffic.vehicles[id].x,w.traffic.vehicles[id].z);
        assert!(!w.cancel_drive(b));
        assert!(!w.possess(ah));
        assert_eq!(w.active_car(ah),Some(id));assert_eq!(w.active_car(bh),Some(id));
        for _ in 0..15 {
            assert!(w.advance_vehicle(a));
            assert_eq!(w.people[b].state,State::Transit);
            assert_eq!((w.people[a].x,w.people[a].z),car);
            assert_eq!((w.traffic.vehicles[id].x,w.traffic.vehicles[id].z),car);
            w.tick+=1;w.index_pedestrians();
        }
        let saved=w.save();let mut w=World::load(&saved).unwrap();
        assert!(saved==w.save());
        w.index_pedestrians();
        assert!(w.advance_vehicle(a));assert_eq!(w.active_car(bh),Some(id));
        clear_abort_fixture(&mut w,&blocks);
        assert!(w.advance_vehicle(a));
        assert_eq!(w.people[b].ride,Ride::Foot);
        assert_eq!(w.active_car(bh),None);
        let p=(w.people[b].x,w.people[b].z);
        assert!(World::car_clearance(p,car,0.)>=0.);
        assert!(!w.advance_vehicle(a));
        let q=(w.people[a].x,w.people[a].z);
        assert!(distance(p,q)>=PERSON_GAP);
        assert!(World::car_clearance(q,car,0.)>=0.);
        assert!(w.traffic.vehicles[id].trip.is_none());
    }

    #[test]
    fn death_of_driver_does_not_force_surviving_passenger_into_crowd(){
        let (mut w,id,a,b,blocks)=blocked_abort_fixture(Stage::Road);
        let ah=w.ph(a);let bh=w.ph(b);
        w.kill(a);
        assert_eq!(w.people[a].state,State::Corpse);
        assert_eq!(w.active_car(ah),None);
        assert_eq!(w.active_car(bh),Some(id));
        assert_eq!(w.traffic.vehicles[id].trip.as_ref().unwrap().stage as u8,Stage::Abort as u8);
        assert!(w.advance_vehicle(b));
        let saved=w.save();let mut w=World::load(&saved).unwrap();
        assert_eq!(w.active_car(bh),Some(id));
        clear_abort_fixture(&mut w,&blocks);
        assert!(!w.advance_vehicle(b));
        assert_eq!(w.people[b].ride,Ride::Foot);
        assert!(w.traffic.vehicles[id].trip.is_none());
    }

    #[test]
    fn cancelled_pickup_keeps_unboarded_driver_in_place(){
        let (mut w,id,a,b,blocks)=blocked_abort_fixture(Stage::Walk);
        let before=(w.people[a].x,w.people[a].z);
        assert!(!w.cancel_drive(a));assert_eq!(w.people[b].state,State::Transit);
        assert_eq!((w.people[a].x,w.people[a].z),before);
        clear_abort_fixture(&mut w,&blocks);
        assert!(w.advance_vehicle(a));assert!(!w.advance_vehicle(a));
        assert_eq!((w.people[a].x,w.people[a].z),before);
        assert_eq!(w.people[b].ride,Ride::Foot);
        assert!(w.traffic.vehicles[id].trip.is_none());
        assert!(w.traffic.vehicles[id].bay.is_some());
    }

    #[test]
    fn recovery_does_not_move_empty_car_onto_pedestrian(){
        let (mut w,id,a,b,blocks)=blocked_abort_fixture(Stage::Road);
        clear_abort_fixture(&mut w,&blocks);
        let bay=w.traffic.vehicles[id].trip.as_ref().unwrap().bay;
        let (target,_,_)=w.bay_geometry(bay).unwrap();
        let i=blocks[0];(w.people[i].x,w.people[i].z)=target;
        w.index_pedestrians();
        assert!(!w.cancel_drive(a));
        assert_eq!(w.people[b].ride,Ride::Foot);
        assert!(!w.advance_vehicle(a));
        let car=&w.traffic.vehicles[id];
        assert!(World::car_clearance(target,(car.x,car.z),car.heading)>=0.,"recovery parked on a pedestrian");
        assert!(car.trip.is_none());assert!(car.bay!=Some(bay));
    }

    #[test]
    fn boarding_chooses_a_free_door_instead_of_one_occupied_by_a_pedestrian(){
        let mut w=World::new(128,7);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.0);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        let a=w.spawn(1,25.,true,1).unwrap();
        let blocker=w.spawn(1,25.,true,2).unwrap();
        let other=w.spawn(1,25.,true,3).unwrap();
        let center=(100.,100.);
        w.traffic.vehicles.push(Vehicle{owner:Owner::City(1),x:center.0,z:center.1,
            heading:0.,bay:None,trip:None,shown:Default::default()});
        w.traffic.drivers.insert(w.ph(a),0);
        let near=(101.27,100.8);
        let far=(98.73,100.8);
        (w.people[a].x,w.people[a].z)=(102.5,100.8);
        (w.people[blocker].x,w.people[blocker].z)=near;
        w.people[blocker].state=State::Possessed;w.people[blocker].ride=Ride::Foot;
        (w.people[other].x,w.people[other].z)=(90.,90.);
        w.people[other].state=State::Possessed;w.people[other].ride=Ride::Foot;
        w.index_pedestrians();
        let from=(w.people[a].x,w.people[a].z);
        assert_eq!(w.boarding_door(a,0,from),Some(far),"choose free car door");
        (w.people[other].x,w.people[other].z)=far;
        w.index_pedestrians();
        assert_eq!(w.boarding_door(a,0,from),None,"both doors blocked: wait without overlapping");
        (w.people[blocker].x,w.people[blocker].z)=(110.,110.);
        w.index_pedestrians();
        assert_eq!(w.boarding_door(a,0,from),Some(near),"released door becomes available");
        (w.people[blocker].x,w.people[blocker].z)=near;
        (w.people[other].x,w.people[other].z)=(90.,90.);
        let mut arrived=false;
        for _ in 0..195 {
            w.index_pedestrians();
            if w.walk_to_car(a,&[near],0){arrived=true;break;}
            let p=(w.people[a].x,w.people[a].z);
            assert!(World::car_clearance(p,center,0.)>=-0.001);
            assert!(distance(p,near)>=PERSON_GAP-0.001);
            w.tick+=1;
        }
        assert!(arrived,"walker must reach opposite free door, at {:?}",
            (w.people[a].x,w.people[a].z));
    }

    #[test]
    fn standing_pickup_counts_blocked_ticks(){
        let mut w=World::new(128,7);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.0);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        let road=w.map.idx(10,10).unwrap();w.map.road[road]=true;
        let a=w.spawn(1,25.,true,1).unwrap();
        (w.people[a].x,w.people[a].z)=(100.,100.);
        for k in 0..6{
            let i=w.spawn(1,25.,true,2).unwrap();let angle=k as f32*std::f32::consts::TAU/6.;
            (w.people[i].x,w.people[i].z)=(100.+angle.cos()*0.5,100.+angle.sin()*0.5);
        }
        for _ in 0..220{
            w.index_pedestrians();
            assert!(!w.walk_to_car(a,&[(110.,100.),(120.,100.)],0));w.tick+=1;
        }
        assert!(w.people[a].waited>=200,"blocked pickup must reach recovery timeout: {}",w.people[a].waited);
        assert!(distance((w.people[a].x,w.people[a].z),(100.,100.))<0.05);
    }

    #[test]
    fn opposite_walkers_pass_on_separate_sides_without_body_intersections(){
        let mut w=World::new(128,7);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.0);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        let a=w.spawn(1,25.,true,1).unwrap();let b=w.spawn(1,25.,true,2).unwrap();
        let mut arrived=[false;2];let mut turns=[0;2];let mut max_lateral:[f32;2]=[0.0,0.0];
        for(i,x,heading)in [(a,100.0,std::f32::consts::FRAC_PI_2),(b,108.0,-std::f32::consts::FRAC_PI_2)]{
            w.people[i].x=x;w.people[i].z=100.0;w.people[i].heading=heading;
        }
        for _ in 0..110{
            w.index_pedestrians();
            for(k,i,target)in [(0,a,(108.0f32,100.0f32)),(1,b,(100.0f32,100.0f32))]{
                let p=(w.people[i].x,w.people[i].z);let d=distance(p,target);
                if d<0.12{arrived[k]=true;continue;}
                let t=0.22f32.min(d)/d;let desired=(p.0+(target.0-p.0)*t,p.1+(target.1-p.1)*t);
                if let Some(q)=w.pedestrian_step(i,desired,false).filter(|&q|q!=p){
                    if (q.0-p.0)*(if k==0{1.0}else{-1.0})< -0.05{turns[k]+=1;}
                    let c=&mut w.people[i];c.heading=(q.0-p.0).atan2(q.1-p.1);(c.x,c.z)=q;
                    max_lateral[k]=max_lateral[k].max((q.1-100.0).abs());
                }
                let gap=distance((w.people[a].x,w.people[a].z),(w.people[b].x,w.people[b].z));
                assert!(gap>=0.499,"swept body overlap {gap}");
            }
            if arrived.iter().all(|&x|x){break;}
            w.tick+=1;
        }
        assert!(arrived.iter().all(|&x|x),"head-on meeting deadlocked");
        assert!(max_lateral.iter().any(|&x|x>0.24),"should step aside rather than walk through");
        assert!(turns.iter().sum::<u32>()<12,"pedestrian dance/backtracking {turns:?}");
    }
    #[test]
    fn crossing_crowds_make_progress() {
        let mut w=World::new(128,7);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.0);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        let origin=(100.0f32,100.0f32);
        // Stream of opposing and crossing trajectories, with narrow
        // initial spacing. Citizens at the end leave the test area.
        let mut walkers=vec![];
        for d in 0..4 {
            let (fx,fz)=[(1.,0.),(-1.,0.),(0.,1.),(0.,-1.)][d];
            for n in 0..5 {
                let i=w.spawn(1,25.,true,(d*5+n) as u32+1).unwrap();
                let c=&mut w.people[i];
                let start=8.+n as f32*0.78;
                c.x=origin.0-fx*start+fz*0.15;
                c.z=origin.1-fz*start-fx*0.15;
                c.heading=fx.atan2(fz);
                let target=(origin.0+fx*(8.+n as f32*0.78)+fz*0.15,origin.1+fz*(8.+n as f32*0.78)-fx*0.15);
                walkers.push((i,target,false));
            }
        }
        let mut gap=f32::MAX;let mut stopped=0u32;
        for t in 0..700 {
            w.index_pedestrians();
            for (i,target,arrived) in &mut walkers {
                if *arrived{continue;}
                let c=&w.people[*i];let p=(c.x,c.z);let d=distance(p,*target);
                if d<0.18{*arrived=true;w.people[*i].state=State::Inside;continue;}
                let k=0.22f32.min(d)/d;
                let desired=(p.0+(target.0-p.0)*k,p.1+(target.1-p.1)*k);
                let step=w.pedestrian_step(*i,desired,false).unwrap_or(p);
                let n=&mut w.people[*i];
                if step==p{n.waited=n.waited.saturating_add(1);}else{
                    n.heading=(step.0-p.0).atan2(step.1-p.1);(n.x,n.z)=step;
                    n.waited=if distance(step,*target)<d-0.04{n.waited.saturating_sub(2)}else{n.waited.saturating_add(1)};
                }
                if n.waited>220 && t%100==0 {stopped+=1;}
            }
            for (n,(i,_,arrived)) in walkers.iter().enumerate(){if *arrived{continue;}for (j,_,done) in &walkers[n+1..]{if *done{continue;}gap=gap.min(distance((w.people[*i].x,w.people[*i].z),(w.people[*j].x,w.people[*j].z)));}}
            if walkers.iter().all(|&(_,_,a)|a){break;}
            w.tick+=1;
        }
        let arrived=walkers.iter().filter(|&&(_,_,a)|a).count();
        eprintln!("CROSS arrived {arrived}/{} gap {gap} stopped {stopped}",walkers.len());
        assert_eq!(arrived,walkers.len(),"crowd still blocked");
        assert!(gap>=0.499,"body overlap {gap}");
    }

    #[test]
    fn opposite_crowds_on_narrow_pavement() {
        let mut w=World::new(128,7);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.0);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.draw_road(10,20,60,20);
        let (cx,cz)=w.map.center(w.map.idx(30,20).unwrap());
        for x in 11..59 {
            // A hard boundary on the norrow riverwalk.
            let cell=w.map.idx(x,21).unwrap();w.map.kind[cell]=crate::map::terrain::SHALLOW;
        }
        let mut walkers=vec![];
        let z=cz+4.2;
        for d in [1.0f32,-1.0] {
            for n in 0..8 {
                let i=w.spawn(1,25.,true,n+1).unwrap();
                let c=&mut w.people[i];c.x=cx-d*(5.+n as f32*0.65);c.z=z;c.heading=d.atan2(0.0);
                walkers.push((i,(cx+d*(8.+n as f32*0.85),z),false));
            }
        }
        let mut min_gap=f32::MAX;let mut worst=0u8;
        for _ in 0..1100 {
            w.index_pedestrians();
            for (i,target,arrived) in &mut walkers {
                if *arrived{continue;}
                let c=&w.people[*i];let p=(c.x,c.z);let d=distance(p,*target);
                if d<0.18{*arrived=true;w.people[*i].state=State::Inside;continue;}
                let k=0.22f32.min(d)/d;
                let desired=(p.0+(target.0-p.0)*k,p.1+(target.1-p.1)*k);
                let step=w.pedestrian_step(*i,desired,false).unwrap_or(p);
                let n=&mut w.people[*i];
                if step==p{n.waited=n.waited.saturating_add(1);}else{
                    n.heading=(step.0-p.0).atan2(step.1-p.1);(n.x,n.z)=step;
                    n.waited=if distance(step,*target)<d-0.04{n.waited.saturating_sub(2)}else{n.waited.saturating_add(1)};
                }
                worst=worst.max(n.waited);
            }
            for (n,(i,_,arrived)) in walkers.iter().enumerate(){if *arrived{continue;}for (j,_,done) in &walkers[n+1..]{if *done{continue;}min_gap=min_gap.min(distance((w.people[*i].x,w.people[*i].z),(w.people[*j].x,w.people[*j].z)));}}
            if walkers.iter().all(|&(_,_,a)|a){break;}
            w.tick+=1;
        }
        let arrived=walkers.iter().filter(|&&(_,_,a)|a).count();
        eprintln!("NARROW arrived {arrived}/{} gap {min_gap} worst waiting {worst}",walkers.len());
        assert_eq!(arrived,walkers.len(),"crowd still blocked");
        assert!(min_gap>=0.499,"body overlap {min_gap}");
    }

    #[test]
    fn routed_bidirectional_pavement_streams_do_not_dance_or_enter_traffic() {
        let mut w=World::new(128,7);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.0);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.draw_road(10,20,60,20);
        // Riverwalk on one side, road on the other. Give every person an
        // actual compressed straight route so predictive corridor steering
        // is exercised, not merely target-to-target manual motion.
        for x in 11..59 {
            let cell=w.map.idx(x,21).unwrap();w.map.kind[cell]=crate::map::terrain::SHALLOW;
        }
        let (cx,cz)=w.map.center(w.map.idx(30,20).unwrap());
        let mut walkers=vec![];
        for dir in [1.0f32,-1.0] {
            for n in 0..10 {
                let i=w.spawn(1,25.,true,n+1).unwrap();
                let path=[30-5*dir as i32,30,30+5*dir as i32].map(|x|w.map.idx(x,20).unwrap() as u32).to_vec();
                let z=cz+4.55+0.08*(n%3) as f32;
                let c=&mut w.people[i];c.x=cx-dir*(5.0+n as f32*0.63);c.z=z;
                c.heading=dir.atan2(0.0);c.path=path;c.leg=1;c.ride=Ride::Foot;
                walkers.push((i,(cx+dir*(8.0+n as f32*0.73),z),false));
            }
        }
        let mut min_gap=f32::MAX;
        let mut max_wait=0u8;
        for _ in 0..1300 {
            w.index_pedestrians();
            for (i,target,arrived) in &mut walkers {
                if *arrived{continue;}
                let c=&w.people[*i];let p=(c.x,c.z);let d=distance(p,*target);
                if d<0.18 {*arrived=true;w.people[*i].state=State::Inside;continue;}
                let k=0.21f32.min(d)/d;let desired=(p.0+(target.0-p.0)*k,p.1+(target.1-p.1)*k);
                let step=w.pedestrian_step(*i,desired,false).unwrap_or(p);
                assert!(distance(p,step)<=0.2101,"movement budget violated");
                assert!(!w.pedestrian_roadway(step),"crowd sidestep used traffic lane");
                let n=&mut w.people[*i];
                if step==p {n.waited=n.waited.saturating_add(1);}
                else {
                    n.heading=(step.0-p.0).atan2(step.1-p.1);(n.x,n.z)=step;
                    n.waited=if distance(step,*target)<d-0.012{n.waited.saturating_sub(2)}else{n.waited.saturating_add(1)};
                }
                max_wait=max_wait.max(n.waited);
            }
            for (k,(i,_,a)) in walkers.iter().enumerate() {
                if *a{continue;}
                for (j,_,b) in &walkers[k+1..] {
                    if !*b {min_gap=min_gap.min(distance((w.people[*i].x,w.people[*i].z),(w.people[*j].x,w.people[*j].z)));}
                }
            }
            if walkers.iter().all(|&(_,_,a)|a){break;}
            w.tick+=1;
        }
        let arrived=walkers.iter().filter(|&&(_,_,a)|a).count();
        eprintln!("routed pavement: {arrived}/{} minimum gap {min_gap:.4}m max wait {max_wait}",walkers.len());
        assert_eq!(arrived,walkers.len(),"routed crowd cannot stagnate when a passing lane exists");
        assert!(min_gap>=0.499);
    }

    #[test]
    fn previously_interpenetrating_cluster_spreads_without_new_collisions() {
        let mut w=World::new(128,9);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        let mut ids=vec![];
        // The central person overlaps bodies in four directions; no strict
        // per-pair-monotonic full step is possible. The older solver froze.
        for n in 0..12 {
            let i=w.spawn(1,25.,true,n).unwrap();
            let a=n as f32*std::f32::consts::TAU/12.;
            let (s,c)=a.sin_cos();
            w.people[i].x=100.+s*0.22;w.people[i].z=100.+c*0.22;w.people[i].heading=a;
            ids.push((i,(100.+s*5.,100.+c*5.)));
        }
        let original:Vec<_>=ids.iter().map(|&(i,_)|(w.people[i].x,w.people[i].z)).collect();
        for _ in 0..160 {
            w.index_pedestrians();
            for &(i,target) in &ids {
                let p=(w.people[i].x,w.people[i].z);
                let d=distance(p,target);if d<0.1{continue;}
                let k=0.18f32.min(d)/d;
                let desired=(p.0+(target.0-p.0)*k,p.1+(target.1-p.1)*k);
                let before:Vec<_>=ids.iter().filter(|&&(j,_)|j!=i).map(|&(j,_)|(w.people[j].x,w.people[j].z)).collect();
                let q=w.pedestrian_step(i,desired,false).unwrap_or(p);
                assert!(distance(p,q)<=0.181,"movement teleported");
                for old in before {
                    assert!(distance(p,old)<0.499||distance(q,old)>=0.499,"newly overlapped a clear pedestrian");
                }
                let c=&mut w.people[i];if p!=q{c.heading=(q.0-p.0).atan2(q.1-p.1);(c.x,c.z)=q;}
            }
            w.tick+=1;
        }
        for (k,&(i,target)) in ids.iter().enumerate(){
            let p=(w.people[i].x,w.people[i].z);
            assert!(distance(p,target)<0.2,"a legacy overlapped resident never resumed walking: original {:?}, now {:?}, target {:?}",original[k],p,target);
            for &(j,_) in &ids[k+1..] {assert!(distance(p,(w.people[j].x,w.people[j].z))>=0.499);}
        }
    }

    #[test]
    fn red_light_waiter_yields_on_pavement_to_person_clearing_crossing() {
        let mut w=World::new(128,10);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.draw_road(20,16,20,24);w.draw_road(16,20,24,20);
        let (cx,cz)=w.map.center(w.map.idx(20,20).unwrap());
        // Find a pavement-to-road boundary along the far end of a zebra.
        let mut found=None;
        for n in 0..36{
            let x=-5.1+n as f32*0.05;
            let p=(cx+x,cz+4.8);let q=(p.0+0.19,p.1);
            if !w.pedestrian_roadway(p)&&w.pedestrian_roadway(q){found=Some((p,q));break;}
        }
        let (p,q)=found.expect("crossing boundary");
        while w.pedestrian_signal_open(p,q){w.tick+=1;}
        let i=w.spawn(1,25.,true,1).unwrap();
        w.people[i].x=p.0;w.people[i].z=p.1;
        w.index_pedestrians();
        assert_eq!(w.pedestrian_step(i,q,false),Some(p),"normal red wait");
        let j=w.spawn(1,25.,true,2).unwrap();
        w.people[j].x=q.0+0.42;w.people[j].z=q.1;w.people[j].heading=-std::f32::consts::FRAC_PI_2;
        assert!(w.pedestrian_roadway((w.people[j].x,w.people[j].z)));
        w.index_pedestrians();
        assert!(w.crossing_exit_approaching(p,&w.nearby_people(i,p,2.1)));
        let next=w.pedestrian_step(i,q,false).unwrap();
        assert_ne!(next,p,"red waiter made no room for crossing exit");
        assert!(!w.pedestrian_roadway(next),"red waiter entered roadway");
        assert!(distance(next,(w.people[j].x,w.people[j].z))>distance(p,(w.people[j].x,w.people[j].z)));
    }

    #[test]
    fn swept_people_collision_and_legacy_overlap_escape(){
        let n=[LocalPerson{id:1,p:(0.0,0.0),heading:0.,mobile:false,intent:(0.,1.)}];
        assert!(!clear_people((-0.8,0.0),(0.8,0.0),&n),"cannot tunnel through in one long step");
        assert!(!clear_people((0.4,0.0),(0.2,0.0),&n),"legacy overlap must not deepen");
        assert!(clear_people((0.4,0.0),(0.55,0.0),&n),"old overlap can escape");
        assert!(clear_people((0.0,0.0),(0.25,0.0),&n),"exactly stacked old residents can separate");
    }

    fn civilian_parking_fixture()->(World,Handle) {
        let mut w=World::new(96,64);
        w.map.kind.fill(crate::map::terrain::GRASS);
        w.map.height.fill(4.0);
        let country=w.add_country().unwrap();
        w.found_city(country,60,60,0).unwrap();
        w.draw_road(10,20,70,20);
        w.roads.rebuild(&w.map);
        let lot=w.place(PARKING,30,18,1,1.0).unwrap();
        (w,lot)
    }
    #[test]
    fn unreserved_physical_car_does_not_share_a_new_civilian_parking_stall() {
        let(mut w,lot)=civilian_parking_fixture();
        let first=w.add_vehicle(Owner::City(1),lot).unwrap();
        let bay=w.traffic.vehicles[first].bay.take().unwrap();
        w.traffic.bays.remove(&bay);
        let old=(w.traffic.vehicles[first].x,w.traffic.vehicles[first].z);
        let next=w.add_vehicle(Owner::City(1),lot).unwrap();
        let v=&w.traffic.vehicles[next];
        assert_ne!(v.bay,Some(bay),"an unregistered stall is not physically vacant");
        assert!(distance(old,(v.x,v.z))>=2.9,"new car physically overlaps existing car");
    }
    #[test]
    fn destination_parking_avoids_an_unreserved_stationary_car_in_same_lot() {
        let(mut w,lot)=civilian_parking_fixture();
        let goal=w.place(crate::catalog::kind::OFFICE,30,21,1,1.0).unwrap();
        let start=w.map.idx(15,20).unwrap();
        let (occupied,_)=w.choose_drive_bay(start,goal,None,false).unwrap();
        assert_eq!(occupied.lot,lot);
        let id=w.add_vehicle(Owner::City(1),lot).unwrap();
        let old=w.traffic.vehicles[id].bay.take().unwrap();
        w.traffic.bays.remove(&old);
        let (point,heading,_)=w.bay_layout(occupied).unwrap();
        let previous=(w.traffic.vehicles[id].x,w.traffic.vehicles[id].z);
        w.track_vehicle(id,previous,point);
        let car=&mut w.traffic.vehicles[id];
        (car.x,car.z,car.heading)=(point.0,point.1,heading);
        let (chosen,path)=w.choose_drive_bay(start,goal,None,false).expect("another physically free stall");
        assert_eq!(chosen.lot,lot,"the same entrance still has usable stalls");
        assert_ne!(chosen,occupied,"an unreserved physical car is not a vacant destination");
        let (next,_,_)=w.bay_layout(chosen).unwrap();
        assert!(distance(next,point)>=2.9);
        assert_eq!((w.traffic.vehicles[id].x,w.traffic.vehicles[id].z),point);
        assert_eq!(path.first().copied(),Some(start as u32));
        assert_eq!(path.last().copied(),Some(w.b(lot).unwrap().access));
    }
    #[test]
    fn recovery_respects_unreserved_physical_car_and_does_not_move_it() {
        let(mut w,lot)=civilian_parking_fixture();
        let first=w.add_vehicle(Owner::City(1),lot).unwrap();
        let next=w.add_vehicle(Owner::City(1),lot).unwrap();
        let bay=w.traffic.vehicles[first].bay.take().unwrap();
        w.traffic.bays.remove(&bay);
        let old=(w.traffic.vehicles[first].x,w.traffic.vehicles[first].z);
        let v=&mut w.traffic.vehicles[next];
        let own=v.bay.take().unwrap();
        w.traffic.bays.remove(&own);
        assert!(w.recover_car(next,Some(bay)));
        let v=&w.traffic.vehicles[next];
        assert_ne!(v.bay,Some(bay),"reserved candidate is physically occupied");
        assert!(distance(old,(v.x,v.z))>=2.9);
        assert_eq!((w.traffic.vehicles[first].x,w.traffic.vehicles[first].z),old);
    }
    #[test]
    fn stopped_prone_citizens_are_road_obstacles_for_private_and_service_vehicles() {
        let mut w=World::new(64,64);
        w.map.kind.fill(crate::map::terrain::GRASS);
        w.map.height.fill(4.0);
        let country=w.add_country().unwrap();
        w.found_city(country,40,40,0).unwrap();
        let i=w.spawn(1,30.,true,1).unwrap();
        if !w.movers.contains(&(i as u32)){w.movers.push(i as u32);}
        let at=(240.,240.);
        for heading in [0.0f32,std::f32::consts::FRAC_PI_2,std::f32::consts::PI,-std::f32::consts::FRAC_PI_2] {
            let(s,c)=heading.sin_cos();
            let ahead=(at.0+s*0.55,at.1+c*0.55);
            let back=(at.0-s*0.55,at.1-c*0.55);
            for state in [State::Moving,State::Hurt,State::Corpse] {
                // This manually staged outdoor body is independent of any
                // source of the state, and all four travel headings agree.
                let p=&mut w.people[i];p.state=state;p.ride=Ride::Foot;
                (p.x,p.z)=(at.0+s*2.65,at.1+c*2.65);
                w.index_pedestrians();
                assert!(w.pedestrian_ahead(0,at,heading,ahead,heading),"private road body: {state:?} yaw={heading}");
                assert!(!w.pedestrian_ahead(0,at,heading,back,heading),"reversing away must be allowed");
                let p=&mut w.people[i];
                (p.x,p.z)=(at.0+s*3.9,at.1+c*3.9);
                w.index_pedestrians();
                assert!(w.service_pedestrian_ahead(at,heading,ahead,heading,3.4),"service road body: {state:?} yaw={heading}");
                assert!(!w.service_pedestrian_ahead(at,heading,back,heading,3.4));
            }
        }
        let p=&mut w.people[i];p.state=State::Transit;p.ride=Ride::Car;
        (p.x,p.z)=(at.0,at.1+2.65);
        w.index_pedestrians();
        assert!(!w.pedestrian_ahead(0,at,0.,(at.0,at.1+0.55),0.));
        assert!(!w.service_pedestrian_ahead(at,0.,(at.0,at.1+0.55),0.,3.4));
    }

    #[test]
    fn pedestrian_step_cannot_clip_an_oriented_parked_car_corner() {
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.0);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
        let lot=w.place(PARKING,39,18,1,1.0).unwrap();
        let id=w.add_vehicle(Owner::City(1),lot).unwrap();
        let (x,z)=(w.traffic.vehicles[id].x,w.traffic.vehicles[id].z);
        for yaw in [0.0f32,0.37,1.57,2.7] {
            w.traffic.vehicles[id].heading=yaw;
            w.index_pedestrians();
            let (s,c)=yaw.sin_cos();
            let pos=|a:f32,b:f32|(x+c*a+s*b,z-s*a+c*b);
            let from=pos(1.17,2.49);let to=pos(1.27,2.19);
            let midpoint=((from.0+to.0)*0.5,(from.1+to.1)*0.5);
            let quarter=(from.0+(to.0-from.0)*0.25,from.1+(to.1-from.1)*0.25);
            for p in [from,to,midpoint]{assert!(World::car_clearance(p,(x,z),yaw)>0.0);}
            assert!(World::car_clearance(quarter,(x,z),yaw)<0.0);
            assert!(!w.pedestrian_clear(from,to),"diagonal clips corner yaw={yaw}");
            assert!(w.pedestrian_clear(pos(1.29,2.49),to),"clear detour");
            assert!(w.pedestrian_clear(pos(1.18,2.40),pos(1.30,2.40)),"old overlap escapes");
        }
    }

    fn stationary_detour_fixture()->(World,usize){
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.0);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        let i=w.spawn(1,25.,true,7).unwrap();
        (w.people[i].x,w.people[i].z)=(100.,100.);
        w.people[i].heading=std::f32::consts::FRAC_PI_2;
        for (x,z) in [(104.,100.),(106.65,102.)] {
            w.traffic.vehicles.push(Vehicle{owner:Owner::City(1),x,z,heading:0.,bay:None,trip:None,shown:Default::default()});
        }
        w.index_pedestrians();
        (w,i)
    }

    #[test]
    fn long_walking_probe_checks_every_intermediate_vehicle_cell(){
        let (w,_)=stationary_detour_fixture();
        let a=(94.,100.);let b=(114.,100.);
        assert!(w.pedestrian_clear(a,a)&&w.pedestrian_clear(b,b));
        assert!(!w.pedestrian_clear(a,b),"a long probe tunneled through a stationary car");
        assert!(!w.pedestrian_clear(b,a),"the reverse sweep is equally solid");
        assert!(w.pedestrian_clear((94.,96.),(114.,96.)),"clear long walk remains possible");
    }

    #[test]
    fn blocked_zebra_anchor_never_moves_to_the_wrong_pavement(){
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.draw_road(20,16,20,24);w.draw_road(16,20,24,20);
        let cell=w.map.idx(20,20).unwrap();let (cx,cz)=w.map.center(cell);
        let target=(cx-2.75,cz-5.55);
        let i=w.spawn(1,25.,true,7).unwrap();
        (w.people[i].x,w.people[i].z)=(cx-4.4,cz-5.55);
        w.traffic.vehicles.push(Vehicle{owner:Owner::City(1),x:target.0,z:target.1,
            heading:0.,bay:None,trip:None,shown:Default::default()});
        w.index_pedestrians();
        assert_eq!(w.pedestrian_crossing_zone(target),Some(cell));
        assert!(!w.pedestrian_clear(target,target));
        let adjusted=w.clear_walk_target(i,target,false);
        assert_ne!(adjusted,target);
        assert_eq!(w.pedestrian_crossing_zone(adjusted),Some(cell));
        assert!(w.pedestrian_clear(adjusted,adjusted));
    }

    #[test]
    fn parked_cars_detour_before_a_wait_and_without_repeated_corner_traps(){
        let (mut w,i)=stationary_detour_fixture();
        let target=(114.,100.);
        assert_eq!(w.people[i].waited,0);
        assert!(w.service_walk_detour(i,target,false).is_some(),"no need to wait 24 ticks beside a known stopped obstacle");
        let mut reached=false;
        let mut max_wait=0;
        for _ in 0..200{
            w.index_pedestrians();
            let from=(w.people[i].x,w.people[i].z);
            if distance(from,target)<0.18{reached=true;break;}
            let aim=w.service_walk_detour(i,target,false).unwrap_or(target);
            let d=distance(from,aim);let f=0.22_f32.min(d)/d.max(0.001);
            let desired=(from.0+(aim.0-from.0)*f,from.1+(aim.1-from.1)*f);
            let next=w.pedestrian_step(i,desired,false).unwrap_or(from);
            assert!(distance(from,next)<=0.221,"detour jumped rather than walked");
            assert!(w.pedestrian_clear(from,next),"detour crossed an actual car");
            for v in &w.traffic.vehicles{
                assert!(World::car_clearance(next,(v.x,v.z),v.heading)>=-0.001);
            }
            let c=&mut w.people[i];
            if next==from{c.waited=c.waited.saturating_add(1);}
            else{c.heading=(next.0-from.0).atan2(next.1-from.1);(c.x,c.z)=next;c.waited=c.waited.saturating_sub(1);}
            max_wait=max_wait.max(c.waited);
            w.tick+=1;
        }
        assert!(reached,"still stuck beside two parked vehicles at {:?}",(w.people[i].x,w.people[i].z));
        assert!(max_wait<24,"detour waited {max_wait} ticks");
    }

    #[test]
    fn a_walking_npc_steers_and_a_car_yields() {
        let mut w=World::new(192,7);
        w.populate(1,1,600);
        let car=w.traffic.vehicles.first().unwrap();
        let center=(car.x,car.z); let yaw=car.heading; let (s,c)=yaw.sin_cos();
        let id=w.ph(5); assert!(w.possess(id));
        let side=(center.0+1.32*c,center.1-1.32*s);
        w.drive(id,side.0,side.1,yaw,false);
        let blocked=(center.0+1.10*c,center.1-1.10*s);
        assert!(!w.pedestrian_clear(side,blocked));
        let step=w.pedestrian_step(slot(id),blocked,true).expect("walk around car");
        assert_ne!(step,blocked); assert!(w.pedestrian_clear(side,step));
        let ahead=(center.0+2.8*s,center.1+2.8*c);
        w.drive(id,ahead.0,ahead.1,yaw,false); w.index_pedestrians();
        assert!(w.pedestrian_ahead(0,center,yaw,(center.0+0.55*s,center.1+0.55*c),yaw));
        assert!(!w.pedestrian_ahead(0,center,yaw,(center.0-0.55*s,center.1-0.55*c),yaw));
    }
}

#[cfg(test)]
mod pedestrian_cache_tests {
    use super::*;
    #[test]
    fn cell_index_preserves_order_and_clears_without_stale_bodies() {
        let mut cells=PedestrianCells::default();
        cells.reset(100);
        cells.cell_mut(17).extend([9,2]);
        cells.cell_mut(81).push(4);
        cells.cell_mut(17).push(1);
        assert_eq!(cells.get(&17).unwrap(),&[9,2,1]);
        let capacity=cells.lists[0].capacity();
        cells.reset(100);
        assert!(cells.get(&17).is_none());
        assert!(cells.get(&81).is_none());
        cells.cell_mut(51).push(7);
        assert_eq!(cells.get(&51).unwrap(),&[7]);
        assert_eq!(cells.lists[0].capacity(),capacity);
        cells.reset(25);
        assert!(cells.get(&51).is_none());
        cells.cell_mut(2).extend([6,3]);
        assert_eq!(cells.get(&2).unwrap(),&[6,3]);
    }
    #[test]
    fn heading_cache_checks_live_angle_after_a_car_turns() {
        let mut index=PedestrianObstacles::default();
        for yaw in [0.0f32,-0.0,0.13,-1.2,2.1] {
            index.update_private_heading(0,yaw);
            for q in [yaw,-0.0,0.0,2.53] {
                let actual=index.private_heading(0,q);
                let expected=q.sin_cos();
                assert_eq!((actual.0.to_bits(),actual.1.to_bits()),(expected.0.to_bits(),expected.1.to_bits()));
            }
        }
    }
}

#[cfg(test)]
mod arrival_parking50_tests {
    use super::*;
    use crate::catalog::kind;
    use crate::map::terrain;

    #[test]
    fn cars_brake_progressively_for_turns_but_cruise_through_straights() {
        assert_eq!(road_speed_limit(0.0,true),1.35);
        assert_eq!(road_speed_limit(12.0,false),1.35);
        assert_eq!(road_speed_limit(0.0,false),0.55);
        let mut previous=0.0;
        for step in 0..60 {
            let speed=road_speed_limit(step as f32/10.0,false);
            assert!(speed>=previous && speed<=1.35);
            previous=speed;
        }
    }

    #[test]
    fn replacement_parking_skips_unwalkable_entrance_before_choosing_farther_lot() {
        let mut w=World::new(128,42);
        w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.cfg.auto_growth=false;w.cfg.auto_war=false;
        // Parallel riverside streets without a road crossing. A short
        // inlet ends east of the nearest lot's local walking-search area.
        for x in 0..=69 {
            let k=w.map.idx(x,23).unwrap();
            w.map.kind[k]=terrain::SHALLOW;
        }
        w.draw_road(8,20,78,20);w.draw_road(40,25,78,25);w.roads.rebuild(&w.map);
        let goal=w.place(kind::OFFICE,55,26,1,1.).unwrap();
        let near=w.place(PARKING,55,18,1,1.).unwrap();
        let far=w.place(PARKING,65,18,1,1.).unwrap();
        let start=w.map.idx(25,20).unwrap();
        let a=w.b(near).unwrap().access as usize;
        let b=w.b(far).unwrap().access as usize;
        let end=w.b(goal).unwrap().access as usize;
        assert_eq!(w.roads.net[a],w.roads.net[b]);
        assert_ne!(w.roads.net[a],w.roads.net[end]);
        assert!(w.map.detour(a,end,1,2).is_none());
        assert!(w.map.detour(b,end,1,2).is_some());
        assert_eq!(w.bays_within(goal,None,NEAR).first().unwrap().1.lot,near);
        let (bay,path)=w.choose_drive_bay(start,goal,None,false).unwrap();
        assert_eq!(bay.lot,far);assert_eq!(path.first(),Some(&(start as u32)));assert_eq!(path.last(),Some(&(b as u32)));
        assert!(w.choose_drive_bay(start,goal,None,true).is_none());
    }

    #[test]
    fn destination_parking_checks_distinct_reachable_entrances_and_widens_search() {
        let mut w = World::new(128,42);
        w.map.kind.fill(terrain::GRASS);
        w.map.height.fill(4.0);
        let country=w.add_country().unwrap();
        w.found_city(country,84,84,0).unwrap();
        w.cfg.auto_growth=false;
        w.cfg.auto_war=false;
        w.draw_road(10,20,65,20);
        w.draw_road(34,26,47,26);
        w.roads.rebuild(&w.map);
        let goal=w.place(kind::OFFICE,39,21,1,1.0).unwrap();
        let disconnected=w.place(PARKING,39,24,1,1.0).unwrap();
        let reachable=w.place(PARKING,52,18,1,1.0).unwrap();
        let start=w.map.idx(15,20).unwrap();
        let close=w.bays_within(goal,None,NEAR);
        assert!(!close.is_empty());
        assert!(close.iter().all(|(_,b)| b.lot==disconnected));
        assert_ne!(w.roads.net[w.b(disconnected).unwrap().access as usize],w.roads.net[start]);
        let (chosen,path)=w.choose_drive_bay(start,goal,None,false).expect("farther reachable parking");
        assert_eq!(chosen.lot,reachable);
        assert_eq!(path.first().copied(),Some(start as u32));
        assert_eq!(path.last().copied(),Some(w.b(reachable).unwrap().access));
        let near=w.place(PARKING,43,18,1,1.0).unwrap();
        let (chosen,_)=w.choose_drive_bay(start,goal,None,false).unwrap();
        assert_eq!(chosen.lot,near,"near reachable entrance should beat disconnected bay");
    }
}

#[cfg(test)]
mod walk51_tests {
    use super::*;

    #[test]
    fn slower_walker_can_be_followed_without_a_sideways_dance() {
        let mut w=World::new(128,31);
        w.map.kind.fill(crate::map::terrain::GRASS);
        w.map.height.fill(4.0);
        let country=w.add_country().unwrap();
        w.found_city(country,84,84,0).unwrap();
        let lead=w.spawn(1,25.0,true,1).unwrap();
        let follower=w.spawn(1,25.0,true,2).unwrap();
        for(i,x) in [(lead,100.8),(follower,100.0)]{
            w.people[i].x=x;w.people[i].z=100.0;
            w.people[i].heading=std::f32::consts::FRAC_PI_2;
        }
        let mut max_side=0.0f32;
        let mut turns=0;
        let mut min_gap=f32::MAX;
        for tick in 0..72{
            // Alternate walking speeds, including a short ordinary pause.
            w.index_pedestrians();
            if !(24..28).contains(&tick){w.people[lead].x+=if tick%9<4{0.10}else{0.14};}
            let c=&w.people[follower];let p=(c.x,c.z);
            let target=(p.0+0.24,100.0);
            let d=distance(p,target);let length=0.24f32.min(d)/d;
            let desired=(p.0+(target.0-p.0)*length,p.1+(target.1-p.1)*length);
            let q=w.pedestrian_step(follower,desired,false).unwrap_or(p);
            let c=&mut w.people[follower];
            if q!=p{
                let heading=(q.0-p.0).atan2(q.1-p.1);
                let delta=(heading-c.heading+std::f32::consts::PI).rem_euclid(std::f32::consts::TAU)-std::f32::consts::PI;
                if delta.abs()>0.45{turns+=1;}
                c.heading=heading;(c.x,c.z)=q;
                c.waited=if q.0-p.0>0.04{c.waited.saturating_sub(1)}else{c.waited.saturating_add(1)};
            }else{c.waited=c.waited.saturating_add(1);}
            max_side=max_side.max((q.1-100.0).abs());
            min_gap=min_gap.min(distance(q,(w.people[lead].x,w.people[lead].z)));
            w.tick+=1;
        }
        let progress=w.people[follower].x-100.0;
        eprintln!("FOLLOW progress={progress:.3} gap={min_gap:.3} lateral={max_side:.3} abrupt_turns={turns}");
        assert!(progress>6.5,"following cannot stop the pedestrian");
        assert!(min_gap>=0.499,"body overlap {min_gap}");
        assert!(max_side<0.20&&turns<=2,"unnecessary dance behind another walker");
    }
}

#[cfg(test)]
mod civilian_market77_tests {
    use super::*;
    use crate::{catalog::kind, map::terrain};

    fn ordinary_market() -> (World, Handle, Handle, usize, usize) {
        let mut w = World::new(128, 42);
        w.map.kind.fill(terrain::GRASS);
        w.map.height.fill(4.0);
        let country = w.add_country().unwrap();
        w.found_city(country, 84, 84, 0).unwrap();
        w.cfg.auto_growth = false;
        w.cfg.auto_war = false;
        w.draw_road(10, 20, 60, 20);
        w.roads.rebuild(&w.map);
        w.tick = 9 * w.hour_ticks();
        let dealer = w.place(DEALER, 34, 21, 1, 1.0).unwrap();
        let home = w.place(kind::HOUSE, 45, 21, 1, 1.0).unwrap();
        for x in [34, 45] { w.place(PARKING, x, 18, 1, 1.0).unwrap(); }
        let first = w.spawn(1, 30.0, true, 1).unwrap();
        let second = w.spawn(1, 30.0, false, 2).unwrap();
        for i in [first, second] {
            w.people[i].has_car = false;
            w.people[i].home = home;
            w.people[i].money = 800.0;
            w.put_inside(i, home, Act::Home, 5000);
        }
        w.found_company(slot(dealer), w.ph(first));
        w.buildings[slot(dealer)].workers = 1;
        w.buildings[slot(dealer)].powered = true;
        (w, dealer, home, first, second)
    }

    #[test]
    fn old_saved_owned_customer_order_is_removed_without_discarding_valid_orders() {
        let (mut w, dealer, home, first, second) = ordinary_market();
        let first_id = w.ph(first);
        let second_id = w.ph(second);
        let used = w.add_vehicle(Owner::Citizen(first_id), home).unwrap();
        let stock = w.add_vehicle(Owner::Business(dealer), dealer).unwrap();
        // Exact legacy reservation state after a household bought elsewhere.
        w.traffic.orders.insert(first_id, dealer);
        let saved = w.save();
        let mut w = World::load(&saved).unwrap();
        assert_eq!(w.save(), saved);
        let money = w.total_money();
        w.vehicle_market(false);
        assert_eq!(w.traffic.orders.get(&first_id), None);
        assert_eq!(w.traffic.orders.get(&second_id), Some(&dealer));
        assert_eq!(w.traffic.owned[&first_id], used);
        assert_eq!(w.traffic.vehicles[stock].owner, Owner::Business(dealer));
        // A valid reservation survives the next market pass, e.g. while
        // the customer waits to leave home or for the storefront to open.
        w.vehicle_market(false);
        assert_eq!(w.traffic.orders.get(&second_id), Some(&dealer));
        assert_eq!(w.total_money(), money);
    }

    #[test]
    fn successful_retail_sale_clears_outstanding_reservation() {
        let (mut w, dealer, _, first, second) = ordinary_market();
        let first_id = w.ph(first);
        let second_id = w.ph(second);
        let car = w.add_vehicle(Owner::Business(dealer), dealer).unwrap();
        w.traffic.orders.insert(first_id, dealer);
        w.traffic.orders.insert(second_id, dealer);
        let money = w.total_money();
        let before = w.people[first].money;
        w.buy_vehicle(first, dealer);
        assert_eq!(w.traffic.orders.get(&first_id), None);
        assert_eq!(w.traffic.orders.get(&second_id), Some(&dealer));
        assert_eq!(w.traffic.owned[&first_id], car);
        assert_eq!(w.traffic.vehicles[car].owner, Owner::Citizen(first_id));
        assert_eq!(w.people[first].money, before - PRICE);
        assert!((w.total_money() - money).abs() < 1e-7);
    }
}

#[cfg(test)]
mod steering_prune016_tests {
    use super::*;

    #[test]
    fn score_bounds_preserve_exact_walk_choices_and_reduce_lookahead() {
        let mut w=World::new(128,31);
        w.map.kind.fill(crate::map::terrain::GRASS);
        w.map.height.fill(4.);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        let walkers:Vec<_>=(0..48).map(|i|w.spawn(1,25.,true,i+1).unwrap()).collect();
        let mut seed=391u32;
        let mut rng=|| {seed=seed.wrapping_mul(1664525).wrapping_add(1013904223);(seed>>8) as f32/16777216.};
        let mut old_queries=0;let mut new_queries=0;let mut checked=0;
        let mut prior_bodies=0;let mut new_bodies=0;
        for t in 0..320 {
            let (x,z)=(100.,100.);
            // Mix conflicting headings, bottlenecks, old overlapping bodies
            // and quiet free pavement, with all positions in actual map bounds.
            let spacing=if t%5==0{0.44}else{0.65+(t%4) as f32*0.2};
            for (n,&i) in walkers.iter().enumerate(){
                let p=&mut w.people[i];
                p.x=x+(n%8) as f32*spacing+rng()*0.09;
                p.z=z+(n/8) as f32*spacing+rng()*0.09;
                p.heading=rng()*std::f32::consts::TAU;
                p.waited=(rng()*90.) as u8;
                p.state=if n%11==0{State::Possessed}else{State::Moving};
            }
            w.index_pedestrians();
            for &i in &walkers {
                let p=&w.people[i];
                let angle=rng()*std::f32::consts::TAU;
                let (s,c)=angle.sin_cos();let d=0.03+rng()*0.30;
                let goal=(p.x+s*d,p.z+c*d);
                STEERING_LOOKAHEAD.with(|n|n.set(0));
                let old=w.pedestrian_step_search::<false,false>(i,goal,t%2==0);
                old_queries+=STEERING_LOOKAHEAD.with(|n|n.get());
                STEERING_LOOKAHEAD.with(|n|n.set(0));
                STEERING_BODY_CHECKS.with(|n|n.set(0));
                let candidate=w.pedestrian_step_search::<true,true>(i,goal,t%2==0);
                new_queries+=STEERING_LOOKAHEAD.with(|n|n.get());
                new_bodies+=STEERING_BODY_CHECKS.with(|n|n.get());
                STEERING_BODY_CHECKS.with(|n|n.set(0));
                let previous=w.pedestrian_step_search::<true,false>(i,goal,t%2==0);
                prior_bodies+=STEERING_BODY_CHECKS.with(|n|n.get());
                assert_eq!(previous.map(|p|(p.0.to_bits(),p.1.to_bits())),candidate.map(|p|(p.0.to_bits(),p.1.to_bits())));
                assert_eq!(old.map(|p|(p.0.to_bits(),p.1.to_bits())),candidate.map(|p|(p.0.to_bits(),p.1.to_bits())));
                checked+=1;
            }
            w.tick+=1;
        }
        println!("{} exact decisions, lookahead queries old={} new={}",checked,old_queries,new_queries);
        println!("Exact prior-pruned body checks {}, nearest-first {}",prior_bodies,new_bodies);
        assert!(new_bodies<prior_bodies,"fewer per-body swept tests expected");
        assert!(old_queries>10000&&new_queries*4<old_queries*3,"expected >25% fewer expensive lookahead checks");
    }
}

#[cfg(test)]
mod pedestrian_pocket020_tests {
    use super::*;
    fn fixture()->(World,usize,Handle){
        let mut w=World::new(128,24);
        w.cfg.auto_growth=false;w.cfg.auto_war=false;
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.draw_road(10,20,60,20);w.draw_road(30,10,30,30);w.roads.rebuild(&w.map);
        let k=w.map.idx(30,20).unwrap();let job=w.place(crate::catalog::kind::OFFICE,39,21,1,1.).unwrap();
        (w,k,job)
    }
    fn person(w:&mut World,p:Point,state:State)->usize{
        let i=w.spawn(1,25.,true,10).unwrap();let c=&mut w.people[i];
        c.x=p.0;c.z=p.1;c.ride=Ride::Foot;c.state=state;c.has_car=false;c.heading=std::f32::consts::FRAC_PI_2;i
    }
    #[test]
    fn very_short_diagonal_may_not_cut_through_a_wall_or_unbridged_water_corner(){
        let (mut w,_,job)=fixture();
        let b=w.b(job).unwrap();let corner=(b.x as f32*CELL+2.18,b.z as f32*CELL+2.18);
        // Both endpoints are outside. The segment goes inside for < 2 cm.
        let a=(corner.0-0.05,corner.1+0.061);let q=(corner.0+0.05,corner.1-0.039);
        assert!(!w.recovery_ground_sweep(a,q));
        let water=w.map.idx(48,48).unwrap();w.map.kind[water]=crate::map::terrain::SHALLOW;
        let f=48.0*CELL;assert!(!w.recovery_ground_sweep((f-0.05,f+0.061),(f+0.05,f-0.039)));
        assert!(w.recovery_ground_sweep((f-0.05,f+0.04),(f+0.05,f-0.06)));
    }

    #[test]
    fn physically_full_landing_blocks_only_additional_entries_not_pioneers_or_other_stripes(){
        let (mut w,k,_)=fixture();let (cx,cz)=w.map.center(k);
        let (from,to)=(0..44).find_map(|n|{
            let p=(cx-5.2+n as f32*0.05,cz+4.9);let q=(p.0+0.18,p.1);
            (!w.pedestrian_roadway(p)&&w.pedestrian_crossing_zone(q)==Some(k)).then_some((p,q))
        }).unwrap();
        while !w.pedestrian_signal_open(from,to){w.tick+=1;}
        let i=person(&mut w,from,State::Moving);
        let guide=person(&mut w,(cx+2.7,cz+4.9),State::Moving);
        let mut residents=vec![];
        for f in [0.,0.55,1.1]{for flank in [-1.1,-0.55,0.,0.55,1.1]{
            let p=(cx+4.85+f,cz+4.9+flank);
            if !w.pedestrian_roadway(p){let b=person(&mut w,p,State::Duty);residents.push((b,flank));}
        }}
        w.index_pedestrians();
        assert!(w.landing_full_behind_walker(i,from,to,k));assert_eq!(w.pedestrian_step(i,to,false),Some(from));
        w.people[guide].state=State::Inside;w.index_pedestrians();
        assert!(!w.landing_full_behind_walker(i,from,to,k),"two waiting kerbs must not lock each other out");
        w.people[guide].state=State::Moving;
        for &(j,flank) in &residents{if flank>=0.55{w.people[j].state=State::Inside;}}
        w.index_pedestrians();assert!(!w.landing_full_behind_walker(i,from,to,k),"genuine shoulder of space must reopen entry");
    }

    #[test]
    fn forced_mid_zebra_recovery_preserves_forward_direction_and_rechecks_every_body_on_red(){
        let (mut w,k,job)=fixture();let (cx,cz)=w.map.center(k);
        let i=person(&mut w,(cx+1.4,cz+4.8),State::Moving);
        let blocker=person(&mut w,(cx+2.08,cz+4.80),State::Duty);
        let path=vec![w.map.idx(29,20).unwrap() as u32,k as u32,w.map.idx(31,20).unwrap() as u32];
        w.people[i].goal=job;w.people[i].path=path.clone();w.people[i].leg=1;
        let (x,z)=w.map.xz(k);
        w.tick+=(crate::signals::SIGNAL_CYCLE-crate::signals::signal_phase(w.tick,x,z))%crate::signals::SIGNAL_CYCLE;
        let mut accepted=0;
        for _ in 0..12{
            w.index_pedestrians();let p=(w.people[i].x,w.people[i].z);
            if !w.pedestrian_roadway(p){break;}
            let moved=w.recover_stalled_foot(i,2);
            let q=(w.people[i].x,w.people[i].z);let d=distance(p,q);
            assert_eq!(moved,d>0.001);accepted+=moved as usize;
            assert!(q.0>=p.0-0.0001&&d<=w.foot_recovery_pace(i)+0.001);
            assert!(w.pedestrian_signal_open(p,q));
            assert!(distance(q,(w.people[blocker].x,w.people[blocker].z))>=0.499);
            assert_eq!(w.people[i].goal,job);assert_eq!(w.people[i].path,path);assert_eq!(w.people[i].leg,1);
            w.tick+=1;
        }
        assert!(accepted>0,"stuck pedestrian already beyond the midpoint must have a legal lateral exit");
    }
}
