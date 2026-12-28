//! Persistent civilian vehicles and the parking spaces reserved for their trips.
use crate::catalog::MATERIALS;
use crate::map::{CELL, DIRS};
use crate::types::{slot, Act, Handle, Ride, State};
use crate::world::World;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

pub const FACTORY: u8 = 27;
pub const DEALER: u8 = 28;
pub const PARKING: u8 = 29;
pub const MAX_CARS: usize = 50_000;
const PRICE: f64 = 360.0;
const PARTS: f32 = 12.0;
const SEATS: usize = 3;
/// How far people walk between a building and a parked car, metres.
const NEAR: f32 = 105.0;
const REACH: f32 = 210.0;
/// Bays a neighbourhood keeps free for arriving drivers.
const SPARE_BAYS: usize = 5;
type Point = (f32, f32);

/// Reused sparse-linked grid: one cell lookup per walking step instead of eighteen tree lookups.
/// Cars may move later in the tick, so their indexed bounds include the maximum step margin.
#[derive(Default)]
pub(crate) struct PedestrianObstacles { heads:Vec<u32>, links:Vec<(u32,u32)>, touched:Vec<usize>, tick:Option<u32> }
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
    fn iter(&self,cell:usize)->impl Iterator<Item=u32>+'_ {
        let mut head=self.heads.get(cell).copied().unwrap_or(u32::MAX);
        std::iter::from_fn(move||{let &(id,next)=self.links.get(head as usize)?;head=next;Some(id)})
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

impl Vehicle {
    pub fn driving(&self) -> bool {
        self.trip.as_ref().is_some_and(|t| t.stage != Stage::Walk)
    }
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

    /// A bay's position, orientation and manoeuvring points from the entrance.
    fn bay_geometry(&self, bay: Bay) -> Option<(Point, f32, Vec<Point>)> {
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
        Some((p, (dx * dir).atan2(dz * dir), vec![b.door, gate, aisle, p]))
    }

    /// Vacant bays around a building, nearest first; the wider circle is searched only when the close one is full.
    fn free_bays(&self, near: Handle, exclude: Option<Bay>) -> Vec<(f32, Bay)> {
        let close = self.bays_within(near, exclude, NEAR);
        if close.is_empty() {
            self.bays_within(near, exclude, REACH)
        } else {
            close
        }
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
                    if let Some((point, _, _)) = self.bay_geometry(bay) {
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
        let candidates = self.free_bays(near, None);
        let bay = candidates
            .iter()
            .find(|(_, bay)| bay.lot == near)
            .or_else(|| candidates.first())?
            .1;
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

    pub fn cancel_drive(&mut self, i: usize) {
        let h = self.ph(i);
        if let Some(id) = self.traffic.riders.remove(&h) {
            if let Some(t) = self.traffic.vehicles[id].trip.as_mut() {
                t.passengers.retain(|&r| r != h);
            }
            self.people[i].ride = Ride::Foot;
        }
        if let Some(id) = self.traffic.drivers.remove(&h) {
            self.finish_drive(id, false);
        }
    }

    pub fn inherit_car(&mut self, i: usize) {
        self.cancel_drive(i);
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
                .filter(|&id| self.traffic.vehicles[id].trip.is_none())
        };
        let Some(id) = idle(&h).or_else(|| idle(&self.people[i].spouse)) else {
            return false;
        };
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
            return false;
        }
        self.plan_drive(i, id, from, goal, false)
    }

    fn plan_drive(
        &mut self,
        i: usize,
        id: usize,
        from: Handle,
        goal: Handle,
        delivery: bool,
    ) -> bool {
        let h = self.ph(i);
        let car = &self.traffic.vehicles[id];
        let start = (car.x, car.z);
        let old_bay = car.bay;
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
        let mut pickup: Vec<Point> = match start_walk {
            Some(a) => match self.roads.route(&self.map, a, road) {
                Some(path) => path
                    .iter()
                    .enumerate()
                    .map(|(i, _)| self.corner(&path, i, 4.3))
                    .collect(),
                None => return false,
            },
            None => {
                let at = self.map.at(self.people[i].x, self.people[i].z);
                let path = at.and_then(|a| self.map.detour(a, road, 1, 2)).unwrap_or_default();
                (0..path.len()).map(|i| self.corner(&path, i, 4.3)).collect()
            }
        };
        if let Some((_, _, mut points)) = old_bay.and_then(|bay| self.bay_geometry(bay)) {
            pickup.append(&mut points);
        } else {
            pickup.push(start);
        }
        let chosen = self
            .free_bays(goal, old_bay)
            .into_iter()
            .take(12)
            .find_map(|(_, bay)| {
                let end = self.bay_road(bay)?;
                if road == end {
                    return None;
                }
                self.roads
                    .route(&self.map, road, end)
                    .map(|path| (bay, path))
            });
        let Some((bay, path)) = chosen else {
            return false;
        };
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
        true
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
        let bay = reserved
            .filter(|&bay| {
                self.bay_road(bay).is_some()
                    && self.traffic.bays.get(&bay).is_none_or(|&owner| owner == id)
            })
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
                            .find(|bay| !self.traffic.bays.contains_key(bay))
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
                self.finish_drive(id, false);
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

    fn finish_drive(&mut self, id: usize, parked: bool) {
        let car = &mut self.traffic.vehicles[id];
        let Some(t) = car.trip.take() else { return };
        if parked {
            car.bay = Some(t.bay);
        } else {
            self.traffic.bays.remove(&t.bay);
        }
        let point = (car.x, car.z);
        let needs_recovery = !parked && t.stage != Stage::Walk && car.bay.is_none();
        self.release_parking(id);
        if needs_recovery {
            self.recover_car(id, Some(t.bay));
        }
        if parked && t.delivery {
            self.complete_delivery(id, t.goal);
        }
        self.traffic.drivers.remove(&t.driver);
        self.leave_boarding(id, &t);
        self.release_crossing(t.driver);
        let i = slot(t.driver);
        self.release_lane(i);
        let exit = if t.stage != Stage::Walk && !needs_recovery { Some(self.door_side(id, point)) } else { None };
        let c = &mut self.people[i];
        if let Some(exit) = exit { (c.x, c.z) = exit; }
        c.ride = Ride::Foot;
        c.path.clear();
        c.leg = 0;
        if t.delivery {
            c.goal = 0;
        }
        self.repath(i);
        for h in t.passengers {
            self.traffic.riders.remove(&h);
            if let Some(p) = self.p_mut(h) {
                if p.state == State::Transit {
                    p.state = State::Moving;
                    (p.x, p.z) = exit.unwrap_or(point);
                }
                p.ride = Ride::Foot;
                p.leg = 0;
                self.repath(slot(h));
            }
        }
    }

    /// The body of the rendered civilian car, expanded by a pedestrian's shoulder radius.
    pub fn car_clearance(point: Point, center: Point, heading: f32) -> f32 {
        let (sin, cos) = heading.sin_cos();
        let (dx, dz) = (point.0 - center.0, point.1 - center.1);
        ((dx * cos - dz * sin).abs() - 1.20).max((dx * sin + dz * cos).abs() - 2.42)
    }

    /// Test a proposed walking step against actual oriented parked and moving cars in nearby cells.
    /// If a person was already overlapping a car (old save, dismount), they may only move out.
    pub fn pedestrian_clear(&self, from: Point, to: Point) -> bool {
        let Some(cell)=self.map.at(to.0,to.1) else{return false};
        if self.map.is_water(cell)&&!self.map.road[cell]{return false;}
        let midpoint=((from.0+to.0)*0.5,(from.1+to.1)*0.5);
        let clear=|id:u32| {
            if id&0x8000_0000==0 {
                let Some(car)=self.traffic.vehicles.get(id as usize)else{return true};
                if (car.x-to.0).abs()>3.5||(car.z-to.1).abs()>3.5{return true;}
                let(s,c)=car.heading.sin_cos();let gap=|p:Point|{let(x,z)=(p.0-car.x,p.1-car.z);((x*c-z*s).abs()-1.20).max((x*s+z*c).abs()-2.42)};
                let end=gap(to);let start=gap(from);
                if end<0.0&&(start>=0.0||end<=start+0.00001){return false;}
                if start>=0.0&&end>=0.0&&gap(midpoint)<0.0{return false;}
                true
            }else{
                let Some(car)=self.services.fleet.get((id&0x7fff_ffff) as usize)else{return true};
                if (car.x-to.0).abs()>6.5||(car.z-to.1).abs()>6.5{return true;}
                let(s,c)=car.yaw.sin_cos();let half=Self::half(car.duty)+0.32;let gap=|p:Point|{let(x,z)=(p.0-car.x,p.1-car.z);((x*c-z*s).abs()-1.55).max((x*s+z*c).abs()-half)};
                let start=gap(from);let end=gap(to);
                !(end<0.0&&(start>=0.0||end<=start+0.00001)||start>=0.0&&end>=0.0&&gap(midpoint)<0.0)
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

    /// A blocked sidewalk waypoint gets a deterministic replacement on the
    /// same pavement. Do not change the alternative based on the walker's
    /// current position every tick: that created oscillating goals.
    pub(crate) fn clear_walk_target(&self,i:usize,target:Point,allow_lot:bool)->Point {
        if self.pedestrian_clear(target,target){return target;}
        let c=&self.people[i];
        let h=crate::rng::hash(c.seed^target.0.to_bits()^target.1.to_bits());
        let base=(h&7) as f32*std::f32::consts::FRAC_PI_4;
        let sidewalk=!self.pedestrian_roadway(target);
        for r in [1.0f32,1.8,2.7,3.6,4.8,6.0] {
            for k in 0..8{
                let a=base+k as f32*std::f32::consts::FRAC_PI_4;let (s,q)=a.sin_cos();let p=(target.0+s*r,target.1+q*r);
                if sidewalk&&(self.pedestrian_roadway(p)||self.pedestrian_roadway(((p.0+target.0)*0.5,(p.1+target.1)*0.5))){continue;}
                if self.pedestrian_surface(i,p,allow_lot)&&self.pedestrian_clear(p,p){return p;}
            }
        }
        target
    }

    /// A walker stranded in an adjacent road when a signal changes must
    /// leave the traffic lane, not wait in it or enter the next junction.
    fn pedestrian_retreat(&self,i:usize,from:Point,len:f32,allow_lot:bool)->Option<Point>{
        let cell=self.map.at(from.0,from.1)?;
        let (x,z)=self.map.center(cell);
        let targets=[(x-4.8,from.1),(x+4.8,from.1),(from.0,z-4.8),(from.0,z+4.8),(x-5.55,z-5.55),(x-5.55,z+5.55),(x+5.55,z-5.55),(x+5.55,z+5.55)];
        let mut best=None::<(f32,Point)>;
        for goal in targets{
            if self.pedestrian_roadway(goal)||!self.pedestrian_surface(i,goal,allow_lot){continue;}
            let d=distance(from,goal);if d<0.001{continue;}
            let t=len.min(d)/d;let p=(from.0+(goal.0-from.0)*t,from.1+(goal.1-from.1)*t);
            if self.pedestrian_surface(i,p,allow_lot)&&self.pedestrian_clear(from,p)&&self.pedestrian_signal_open(from,p)&&best.is_none_or(|old|d<old.0){best=Some((d,p));}
        }
        best.map(|v|v.1)
    }

    /// Local steering prefers forward progress and remembers heading, rather than flipping at every kerb.
    pub(crate) fn pedestrian_step(&self, i: usize, desired: Point, allow_lot: bool) -> Option<Point> {
        let c = &self.people[i];let from=(c.x,c.z);
        if !self.pedestrian_signal_open(from,desired) {
            if self.pedestrian_roadway(from){return Some(self.pedestrian_retreat(i,from,distance(from,desired),allow_lot).unwrap_or(from));}
            return Some(from);
        }
        if self.traffic.vehicles.is_empty() && self.service_cells.is_empty() && self.pedestrian_surface(i,desired,allow_lot) { return Some(desired); }
        let (dx,dz)=(desired.0-c.x,desired.1-c.z);let len=dx.hypot(dz);
        if len<0.0001{return Some(from);}
        let legal=|p:Point|self.pedestrian_surface(i,p,allow_lot)&&self.pedestrian_clear(from,p)&&self.pedestrian_signal_open(from,p);
        let direct=self.pedestrian_surface(i,desired,allow_lot)&&self.pedestrian_clear(from,desired);
        if direct&&(c.waited==0||len<0.06||legal((desired.0+dx/len*0.55,desired.1+dz/len*0.55))){return Some(desired);}
        // A service truck and a passing car can block both sides. The alternative should
        // continue along a clear edge or across the empty apron, not bounce into the body.
        let side=if c.seed&1==0 {1.0}else{-1.0};
        let (hs,hc)=c.heading.sin_cos();let mut best=None::<(f32,Point)>;
        for offset in [0.55f32,1.05,1.57,2.10,2.62,3.14] {
            for sign in [side,-side] {let(s,q)=(offset*sign).sin_cos();let(px,pz)=(dx*q-dz*s,dx*s+dz*q);let p=(c.x+px,c.z+pz);
                if !legal(p){continue;}
                let ahead=(p.0+px/len*0.85,p.1+pz/len*0.85);
                let clear_ahead=self.pedestrian_surface(i,ahead,allow_lot)&&self.pedestrian_clear(p,ahead)&&self.pedestrian_signal_open(p,ahead);
                let score=q*1.4+(px*hs+pz*hc)/len*1.05+if clear_ahead{1.2}else{0.0};
                if best.is_none_or(|old|score>old.0){best=Some((score,p));}
            }
        }
        best.map(|v|v.1).or_else(||direct.then_some(desired))
    }

    /// Keep a personal bubble in crowded arrivals using the existing local
    /// pedestrian index. Already overlapping bodies may separate, never tighten.
    pub(crate) fn crowd_step(&self,i:usize,desired:Point,allow_lot:bool)->Option<Point>{
        let c=&self.people[i];let from=(c.x,c.z);let (dx,dz)=(desired.0-c.x,desired.1-c.z);
        let len=dx.hypot(dz);if len<0.0001{return Some(desired);}
        let mut nearby=Vec::new();let r=1.35;
        let minx=((c.x-r)/CELL).floor() as i32;let maxx=((c.x+r)/CELL).floor() as i32;
        let minz=((c.z-r)/CELL).floor() as i32;let maxz=((c.z+r)/CELL).floor() as i32;
        for z in minz..=maxz {for x in minx..=maxx {
            for &j in self.map.idx(x,z).and_then(|k|self.pedestrian_cells.get(&k)).into_iter().flatten(){
                if j as usize==i{continue;}let p=&self.people[j as usize];
                if !p.alive||p.ride!=Ride::Foot||!matches!(p.state,State::Moving|State::Possessed|State::Duty){continue;}
                let d=(p.x-c.x).powi(2)+(p.z-c.z).powi(2);
                if d<r*r {nearby.push((p.x,p.z,d));}
            }
        }}
        let clear=|q:Point|nearby.iter().all(|&(x,z,old)|{
            let d=(q.0-x).powi(2)+(q.1-z).powi(2);d>=0.49*0.49||d>old+0.00001
        });
        if clear(desired){return Some(desired);}
        let side=if c.seed&1==0{1.0}else{-1.0};
        for angle in [0.55f32,1.0,1.55,2.1,2.8] {for sign in [side,-side] {
            let (s,q)=(angle*sign).sin_cos();let p=(c.x+dx*q-dz*s,c.z+dx*s+dz*q);
            if clear(p)&&self.pedestrian_surface(i,p,allow_lot)&&self.pedestrian_clear(from,p)&&self.pedestrian_signal_open(from,p){return Some(p);}
        }}
        None
    }

    fn door_side(&self, id: usize, from: Point) -> Point {
        let car = &self.traffic.vehicles[id];
        let (sin, cos) = car.heading.sin_cos();
        let sides = [(car.x + cos * 1.26, car.z - sin * 1.26), (car.x - cos * 1.26, car.z + sin * 1.26)];
        sides.into_iter().filter(|&p| self.pedestrian_clear(p, p)).min_by(|&a, &b| distance(a, from).total_cmp(&distance(b, from))).unwrap_or(sides[0])
    }

    fn walk_to_car(&mut self, i: usize, pickup: &[Point], id: usize) -> bool {
        loop {
            let c = &self.people[i];
            let leg = c.leg as usize;
            let Some(&old_point) = pickup.get(leg) else { return true };
            let point = if leg + 1 == pickup.len() { self.door_side(id, (c.x,c.z)) } else if distance((c.x,c.z),old_point)<8.0 {self.clear_walk_target(i,old_point,true)}else{old_point};
            let (dx, dz) = (point.0 - c.x, point.1 - c.z);
            let d = dx.hypot(dz);
            if d < 0.35 { self.people[i].leg += 1; self.people[i].waited=0; continue; }
            let from = (c.x, c.z);
            let desired = (c.x + dx / d * 0.28f32.min(d), c.z + dz / d * 0.28f32.min(d));
            // The normal signal wait must not be mistaken for a failed pickup.
            let signal_wait=!self.pedestrian_signal_open(from,desired);
            if signal_wait&&!self.pedestrian_roadway(from){return false;}
            if let Some(next) = self.pedestrian_step(i, desired, true) {
                let c = &mut self.people[i];
                if next!=from{c.heading = (next.0-from.0).atan2(next.1-from.1);}
                (c.x, c.z) = next;
                if !signal_wait {c.waited=if distance(next,point)<d-0.08 {c.waited.saturating_sub(1)}else{c.waited.saturating_add(1)};}
            } else if !signal_wait{self.people[i].waited=self.people[i].waited.saturating_add(1);}
            return false;
        }
    }

    /// Index only people actually on foot, once per simulation tick. Cars look locally rather than scanning city population.
    pub(crate) fn index_pedestrians(&mut self) {
        self.pedestrian_cells.clear();
        self.service_cells.clear();
        self.pedestrian_obstacles.reset(self.map.n*self.map.n,self.tick);
        for (id,car) in self.traffic.vehicles.iter().enumerate(){self.pedestrian_obstacles.insert(&self.map,car.x,car.z,5.7,id as u32);}
        for (id,car) in self.services.fleet.iter().enumerate().filter(|(_,car)|car.phase!=crate::services::Phase::Unload) {
            if let Some(k)=self.map.at(car.x,car.z) { self.service_cells.entry(k).or_default().push(id); }
            self.pedestrian_obstacles.insert(&self.map,car.x,car.z,7.5,id as u32|0x8000_0000);
        }
        for &i in &self.movers {
            let c = &self.people[i as usize];
            if c.alive && c.ride == Ride::Foot && matches!(c.state, State::Moving | State::Possessed | State::Duty) {
                if let Some(k) = self.map.at(c.x, c.z) { self.pedestrian_cells.entry(k).or_default().push(i); }
            }
        }
    }

    fn pedestrian_ahead(&self, driver: Handle, at: Point, heading: f32, next: Point, yaw: f32) -> bool {
        let Some(cell) = self.map.at(next.0, next.1) else { return false };
        let (cx, cz) = self.map.xz(cell);
        for dz in -1..=1 {
            for dx in -1..=1 {
                for &i in self.map.idx(cx + dx, cz + dz).and_then(|k| self.pedestrian_cells.get(&k)).into_iter().flatten() {
                    let c = &self.people[i as usize];
                    if self.ph(i as usize) == driver || !c.alive || c.ride != Ride::Foot || !matches!(c.state, State::Moving | State::Possessed | State::Duty) { continue; }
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
            let c=&self.people[i as usize];if !c.alive||c.ride!=Ride::Foot||!matches!(c.state,State::Moving|State::Possessed){continue;}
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
        let valid = self.b(t.goal).is_some() && self.bay_road(t.bay).is_some();
        if !valid {
            self.traffic.vehicles[id].trip = Some(t);
            self.finish_drive(id, false);
            return false;
        }

        if t.stage == Stage::Walk {
            let here = self.walk_to_car(i, &t.pickup, id);
            if !here && self.people[i].waited>=200 {self.traffic.vehicles[id].trip=Some(t);self.people[i].waited=0;self.finish_drive(id,false);return false;}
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
            if start.is_some_and(|bay| self.parking_is_busy(bay.lot, id))
                || self.service_at_car(at.0, at.1, heading)
            {
                t.wait = t.wait.saturating_add(1);
                self.traffic.vehicles[id].trip = Some(t);
                if self.traffic.vehicles[id].trip.as_ref().unwrap().wait >= 600 {
                    self.finish_drive(id, false);
                    return false;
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

        let leg = self.people[i].leg as usize;
        let target = if t.stage == Stage::Road {
            self.waypoint(i, leg, 1.8)
        } else {
            t.turns[t.next]
        };
        let (dx, dz) = (target.0 - at.0, target.1 - at.1);
        let d = dx.hypot(dz);
        let max_speed = if t.stage == Stage::Road && d > 3.0 {
            1.35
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
            self.traffic.vehicles[id].trip = Some(t);
            self.finish_drive(id, false);
            return false;
        }

        let mut blocked = false;
        let mut waiting_signal=false;
        if d > 1e-4 {
            let wanted = dx.atan2(dz);
            let delta = wanted - heading;
            let turn = if t.stage != Stage::Road && delta.cos() < -0.5 {
                (-delta.sin()).atan2(-delta.cos())
            } else {
                delta.sin().atan2(delta.cos())
            };
            let yaw = heading + turn.clamp(-0.18, 0.18);
            let on_street =
                t.stage == Stage::Road || t.stage == Stage::Exit && t.next + 1 == t.turns.len();
            let crossing = next_cell.filter(|&k| self.protected_cell(k));
            let held = self.traffic.crossing.get(&h).copied();
            let road_end = self.bay_road(t.bay);
            let entering_lot = t.stage == Stage::Road && next_cell == road_end;
            let no_exit = crossing.is_some_and(|k| {
                if Some(k) == held || t.stage == Stage::Park {
                    return false;
                }
                if entering_lot {
                    return self.parking_is_busy(t.bay.lot, id);
                }
                let path = &self.people[i].path;
                self.road_exit(path, if t.stage == Stage::Exit { 0 } else { leg }, k)
                    .is_some_and(|(next, dir)| {
                        !self.lane_open(i, next, dir)
                            || self
                                .traffic
                                .intersections
                                .get(&next)
                                .is_some_and(|&other| other != h)
                    })
            });
            waiting_signal=on_street&&!self.vehicle_signal_open(at,next,(dx,dz));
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
                if crossing != self.traffic.crossing.get(&h).copied() {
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
            if t.wait >= 600 {
                self.traffic.vehicles[id].trip = Some(t);
                self.finish_drive(id, false);
                return false;
            }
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
                                self.traffic.vehicles[id].trip = Some(t);
                                self.finish_drive(id, true);
                                return false;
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
                    Stage::Walk => unreachable!(),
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

        let mut stock = BTreeMap::<Handle, Vec<usize>>::new();
        let mut inbound = BTreeMap::<Handle, usize>::new();
        for (id, car) in self.traffic.vehicles.iter().enumerate() {
            if let Some(trip) = &car.trip {
                if trip.delivery {
                    *inbound.entry(trip.goal).or_default() += 1;
                }
            } else if let Owner::Business(h) = car.owner {
                stock.entry(h).or_default().push(id);
            }
        }

        let mut staff = BTreeMap::<Handle, Vec<usize>>::new();
        let mut buyers = BTreeMap::<u16, Vec<usize>>::new();
        for (i, p) in self.people.iter().enumerate() {
            if !p.alive || p.state != State::Inside {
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
                let on_sale = stock.get(&dealer).map_or(0, Vec::len);
                let orders = self
                    .traffic
                    .orders
                    .values()
                    .filter(|&&h| h == dealer)
                    .count();
                for i in customers.by_ref().take(on_sale.saturating_sub(orders)) {
                    self.traffic.orders.insert(self.ph(i), dealer);
                }
                let need =
                    6usize.saturating_sub(on_sale + inbound.get(&dealer).copied().unwrap_or(0));
                let Some(facilities) = factories.get(&city) else {
                    continue;
                };
                let mut sent = 0;
                for &h in facilities {
                    let (Some(workers), Some(cars)) = (staff.get_mut(&h), stock.get_mut(&h)) else {
                        continue;
                    };
                    while sent < need {
                        let (Some(&i), Some(&id)) = (workers.last(), cars.last()) else {
                            break;
                        };
                        if !self.plan_drive(i, id, h, dealer, true) {
                            break;
                        }
                        workers.pop();
                        cars.pop();
                        self.leave(i);
                        let p = &mut self.people[i];
                        p.state = State::Moving;
                        p.leg = 0;
                        p.goal = dealer;
                        self.movers.push(i as u32);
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
        if seller != buyer && seller != 0 && buyer != 0 {
            let (buyer, seller) = (buyer as usize - 1, seller as usize - 1);
            let amount = self.companies[buyer].cash.min(PRICE * 0.55).max(0.0);
            self.companies[buyer].cash -= amount;
            self.companies[buyer].spent += amount;
            self.companies[seller].cash += amount;
            self.companies[seller].income += amount;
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
        let Some(dealer) = self.traffic.orders.remove(&who) else {
            return false;
        };
        if !self.business_ready(dealer)
            || p.has_car
            || p.money < PRICE
            || p.hunger > 1.0
            || p.energy < 0.3
        {
            return false;
        }
        self.go(i, dealer, Act::Shop);
        true
    }

    pub fn buy_vehicle(&mut self, i: usize, dealer: Handle) {
        let c = &self.people[i];
        if c.has_car || c.money < PRICE || !self.business_ready(dealer) {
            return;
        }
        let Some(id) = self
            .traffic
            .vehicles
            .iter()
            .position(|car| car.owner == Owner::Business(dealer) && car.trip.is_none())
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
