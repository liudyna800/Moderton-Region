//! City crews. Residents ride out from their workplace, do the job on foot and ride back.
use crate::catalog::{kind::*, MATERIALS};
use crate::destruction::Stage;
use crate::map::terrain;
use crate::people::WALK;
use crate::types::*;
use crate::world::World;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

/// In order of urgency.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, Debug)]
#[repr(u8)]
pub enum Duty {
    Fire,
    Medic,
    /// An ambulance takes those killed by violence to the hospital.
    Morgue,
    Police,
    Demolish,
    Haul,
    Loader,
    Supply,
    Repair,
    Funeral,
    /// A mobile crane lifts bricks to the upper storeys.
    Crane,
}
use Duty::*;

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Debug)]
#[repr(u8)]
pub enum Phase {
    Out,
    Work,
    /// The crew walks back to the vehicle.
    Board,
    Back,
    Unload,
}
use Phase::*;

/// What a worker does with the arms, understood by the renderer.
pub mod pose {
    pub const WALK: u8 = 8;
    pub const CARRY: u8 = 9;
    pub const WORK: u8 = 10;
    pub const HOSE: u8 = 11;
    /// Lying, but held up by others.
    pub const CARRIED: u8 = 12;
}
/// What a worker holds.
const RUBBLE: u8 = 1;
const PLANKS: u8 = 2;
const STRETCHER: u8 = 3;

const DAY: u32 = 14_400;
/// Portions of rubble or pallets on one truck.
pub const CAPACITY: u32 = 10;
/// Bays along the kerb, metres from the entrance.
const BAYS: [f32; 9] = [0.0, -9.5, 9.5, -19.0, 19.0, -28.5, 28.5, -38.0, 38.0];

#[derive(Default, Serialize, Deserialize)]
pub struct Waste {
    pub left: u32,
    pub total: u32,
    city: u16,
    road: u32,
    door: (f32, f32),
    /// Cells of a building that is gone.
    lot: Vec<u32>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Hand {
    pub who: Handle,
    step: u8,
    t: u16,
    carry: u8,
}

#[derive(Serialize, Deserialize)]
pub struct Trip {
    id: u32,
    pub duty: Duty,
    pub phase: Phase,
    pub base: Handle,
    pub target: Handle,
    pub crew: Vec<Hand>,
    road: u32,
    aim: (f32, f32),
    way: Vec<(f32, f32)>,
    next: u16,
    pub x: f32,
    pub z: f32,
    yaw: f32,
    bay: u8,
    pub load: u32,
    timer: u32,
    step: u8,
    rounds: u8,
}

#[derive(Serialize, Deserialize)]
struct Body {
    city: u16,
    at: (f32, f32),
    road: u32,
    violent: bool,
    tick: u32,
}

#[derive(Default, Serialize, Deserialize)]
pub struct Dispatch {
    pub fleet: Vec<Trip>,
    pub waste: BTreeMap<Handle, Waste>,
    pub delivered: BTreeMap<Handle, u32>,
    /// Storeys already taken down by the excavator.
    pub cuts: BTreeMap<Handle, u8>,
    /// Rooms put in order, 0-4.
    pub tidy: BTreeMap<Handle, u8>,
    /// Rubble at a landfill, graves in a cemetery.
    pub filled: BTreeMap<Handle, u32>,
    bodies: BTreeMap<Handle, Body>,
    /// Rubble on its way from the loader into the truck.
    scoop: BTreeMap<Handle, u32>,
    next: u32,
    pub demolished: u32,
    pub dumped: u32,
    pub buried: u32,
    pub rescued: u32,
    pub treated: u32,
    pub shipments: u32,
    /// Posture and trade of everybody on duty.
    #[serde(skip)]
    pub poses: BTreeMap<u32, (u8, u8)>,
    #[serde(skip)]
    stale: BTreeSet<u32>,
    /// Progress of every bay under repair: 1 cleaned, 2-5 courses of brick. Saved next to this struct.
    #[serde(skip)]
    pub works: BTreeMap<Handle, Vec<u8>>,
    /// Occupied places along the kerb.
    #[serde(skip)]
    bays: Vec<(f32, f32)>,
    /// Heaps with a truck that can take more.
    #[serde(skip)]
    ready: BTreeSet<Handle>,
}

impl Dispatch {
    pub fn hoses(&self, h: Handle) -> usize {
        self.fleet
            .iter()
            .filter(|t| t.duty == Fire && t.target == h && t.phase == Work)
            .map(|t| t.crew.iter().filter(|c| c.step == 9).count())
            .sum()
    }
    /// Share of the rubble already taken away, in quarters so that the mesh is not rebuilt for every shovel.
    pub fn cleared(&self, h: Handle) -> u32 {
        self.waste.get(&h).map_or(0, |w| 4 - (4 * w.left).div_ceil(w.total.max(1)).min(4))
    }
    /// Extra word of a building for the renderer.
    pub fn flags(&self, h: Handle, b: &Building) -> u32 {
        let level = match b.kind {
            DUMP | CEMETERY => self.filled.get(&h).map_or(0, |&n| (n / if b.kind == DUMP { 20 } else { 1 }).min(31)),
            _ => self.cleared(h) * 7,
        };
        level | self.tidy.get(&h).map_or(0, |&t| t as u32) << 5 | self.cuts.get(&h).map_or(0, |&t| t as u32) << 8
    }
}

/// The kerb next to a target: road centre, direction to the target, driving direction.
struct Site {
    r: (f32, f32),
    n: (f32, f32),
    d: (f32, f32),
}
impl Site {
    /// `out` metres from the middle of the street, `along` metres down the street.
    fn at(&self, out: f32, along: f32) -> (f32, f32) {
        (self.r.0 + self.n.0 * out + self.d.0 * along, self.r.1 + self.n.1 * out + self.d.1 * along)
    }
}

fn angle(v: (f32, f32)) -> f32 {
    v.0.atan2(v.1)
}

fn turn(yaw: &mut f32, to: f32, most: f32) {
    let d = (to - *yaw + std::f32::consts::PI).rem_euclid(std::f32::consts::TAU) - std::f32::consts::PI;
    *yaw += d.clamp(-most, most);
}

impl World {
    // ---- rubble ---------------------------------------------------------------------------

    /// Buildings damaged before the crews existed.
    pub fn restore_sites(&mut self) {
        for i in 0..self.buildings.len() {
            if self.buildings[i].alive {
                let lost = self.buildings[i].damage.as_ref().map_or(0, |d| (d.whole / 255).saturating_sub(d.hp.iter().filter(|&&x| x > 1).count() as u32));
                let torn = self.scars.get(&(i as u32)).map_or(0, |s| s.iter().filter(|&&a| a > 3).count() as u32);
                self.add_waste(i, lost + torn / 2);
            }
        }
    }

    pub fn add_waste(&mut self, i: usize, amount: u32) {
        if amount == 0 {
            return;
        }
        let h = self.bh(i);
        let b = &mut self.buildings[i];
        let w = self.services.waste.entry(h).or_default();
        (w.city, w.road, w.door) = (b.city, b.access, b.door);
        let most = 20 + b.w as u32 * b.d as u32 * (b.floors as u32).min(8) * 5;
        w.left = (w.left + amount).min(most.max(w.left));
        w.total = w.total.max(w.left);
        if amount >= 2 && b.reactor.is_none() && b.progress >= 1.0 {
            // Torn walls take the wiring with them.
            b.fault = u32::MAX;
        }
        self.services.tidy.remove(&h);
    }

    pub fn record_demolition(&mut self, i: usize, rubble: bool) {
        let h = self.bh(i);
        self.services.delivered.remove(&h);
        self.services.cuts.remove(&h);
        self.services.tidy.remove(&h);
        self.services.works.remove(&h);
        self.services.filled.remove(&h);
        if !rubble || self.buildings[i].floors == 0 || self.buildings[i].city == 0 {
            self.services.waste.remove(&h);
            return;
        }
        let b = &self.buildings[i];
        let left = b.damage.as_ref().map_or(b.w as u32 * b.d as u32 * 4 * b.floors as u32, |d| d.hp.iter().filter(|&&x| x > 0).count() as u32);
        let floors = b.floors as u32;
        self.add_waste(i, left / 3 + floors * 2);
        let b = &self.buildings[i];
        let lot = (b.z..b.z + b.d as u16).flat_map(|z| (b.x..b.x + b.w as u16).map(move |x| (x, z)));
        let lot = lot.map(|(x, z)| (z as usize * self.map.n + x as usize) as u32).collect();
        if let Some(w) = self.services.waste.get_mut(&h) {
            w.lot = lot;
        }
    }

    /// Takes rubble from a heap and frees the ground step by step.
    fn take_waste(&mut self, h: Handle, most: u32) -> u32 {
        let before = self.services.cleared(h);
        let Some(w) = self.services.waste.get_mut(&h) else { return 0 };
        let n = most.min(w.left);
        w.left -= n;
        let keep = (w.left as usize * w.lot.len()).div_ceil(w.total.max(1) as usize);
        let free = w.lot.split_off(keep.min(w.lot.len()));
        let gone = w.left == 0 && w.lot.is_empty();
        if self.services.cleared(h) != before {
            self.services.stale.insert(slot(h) as u32);
        }
        for i in free {
            let i = i as usize;
            if self.map.kind[i] == terrain::RUBBLE && self.map.building[i] == 0 {
                self.map.kind[i] = terrain::GRASS;
                self.map.touch(i);
            }
        }
        if gone && self.b(h).is_none() {
            self.services.waste.remove(&h);
        }
        n
    }

    // ---- construction ----------------------------------------------------------------------

    pub fn pallets(&self, i: usize) -> u32 {
        (self.def(&self.buildings[i]).cost / 10.0).ceil().clamp(2.0, 30.0) as u32
    }
    /// How far the building can get with what has been delivered.
    pub fn supplied(&self, i: usize) -> f32 {
        let b = &self.buildings[i];
        let Some(c) = self.cities.get(b.city.wrapping_sub(1) as usize) else { return 1.0 };
        let net = self.roads.net[b.access as usize];
        let depot = |&j: &u32| {
            let w = &self.buildings[j as usize];
            w.kind == WAREHOUSE && w.progress >= 1.0 && w.workers > 0 && w.integrity() > 0.35 && self.roads.net[w.access as usize] == net
        };
        // The settlers bring the materials for the first warehouse themselves.
        if b.kind == WAREHOUSE || !c.buildings.iter().any(depot) {
            return 1.0;
        }
        self.services.delivered.get(&self.bh(i)).copied().unwrap_or(0) as f32 / self.pallets(i) as f32
    }
    pub fn finish_delivery(&mut self, i: usize) {
        self.services.delivered.remove(&self.bh(i));
    }

    // ---- repairs ---------------------------------------------------------------------------

    pub fn condemned(&self, i: usize) -> bool {
        let b = &self.buildings[i];
        b.alive && b.progress >= 1.0 && b.floors > 0 && b.reactor.is_none() && b.damage.is_some() && b.integrity() < 0.3
    }

    fn needs_repair(&self, i: usize) -> bool {
        let b = &self.buildings[i];
        if !b.alive || self.condemned(i) || b.fire > 0.0 || b.progress < 1.0 || self.unstable.contains(&(i as u32))
            || self.services.waste.get(&self.bh(i)).is_some_and(|w| w.left > 0)
        {
            return false;
        }
        b.fault == u32::MAX || self.scars.contains_key(&(i as u32)) || b.damage.as_ref().is_some_and(|d| {
            d.hp.iter().map(|&v| v as u32).sum::<u32>() < d.whole
                || d.glass.iter().any(|&v| v != 0) && (self.tick >= d.glaze || open_window(d))
        })
    }

    /// 0 whole, 1 rubble, 2 rooms, 3 wiring, 4 boards, then `Stage`.
    pub fn repair_state(&self, i: usize) -> u8 {
        let h = self.bh(i);
        let b = &self.buildings[i];
        if self.services.waste.get(&h).is_some_and(|w| w.left > 0) {
            1
        } else if !self.needs_repair(i) && !self.scars.contains_key(&(i as u32)) {
            if b.damage.is_some() { Stage::Glass as u8 } else { 0 }
        } else if self.scars.contains_key(&(i as u32)) && self.services.tidy.get(&h).copied().unwrap_or(0) < 4 {
            2
        } else if b.fault == u32::MAX {
            3
        } else if b.damage.as_ref().is_some_and(|d| open_window(d)) {
            4
        } else {
            self.repair_stage(i) as u8
        }
    }

    /// Storey the bricklayers are at.
    fn wall_floor(&self, i: usize) -> usize {
        let g = self.buildings[i].grid();
        let d = self.buildings[i].damage.as_ref();
        let scar = self.scars.get(&(i as u32));
        let n = g.nx * g.nz * g.floors;
        let j = match self.repair_stage(i) {
            Stage::Frame => (0..n).find(|&j| d.is_some_and(|d| d.hp[j] < 128)),
            _ => (0..n).find(|&j| scar.is_some_and(|s| s[j] & 60 != 0)),
        };
        j.unwrap_or(0) / (g.nx * g.nz)
    }
    fn needs_crane(&self, i: usize) -> bool {
        self.buildings[i].floors >= 3 && matches!(self.repair_state(i), 6 | 7)
    }

    /// One finished job of a builder: rooms, wiring, boards, walls and at last new glass.
    fn fix_one(&mut self, h: Handle) {
        let i = slot(h);
        if self.b(h).is_none() || !self.needs_repair(i) {
            return;
        }
        let k = self.buildings[i].city.wrapping_sub(1) as usize;
        if k >= self.cities.len() {
            return;
        }
        let d = self.buildings[i].damage.as_ref();
        let boards = d.is_some_and(|d| open_window(d));
        let tidy = self.services.tidy.get(&h).copied().unwrap_or(0);
        if self.scars.contains_key(&(i as u32)) && tidy < 4 {
            self.services.tidy.insert(h, tidy + 1);
        } else if self.buildings[i].fault == u32::MAX {
            if self.pay_construction(k, 1.0) {
                self.buildings[i].fault = 0;
            }
        } else if boards {
            self.mend_glass(h);
        } else if self.repair_stage(i) != Stage::Glass {
            self.repair(k, i);
        } else {
            self.mend_glass(h);
        }
        if !self.scars.contains_key(&(i as u32)) {
            self.services.tidy.remove(&h);
            if self.b(h).is_some_and(|b| b.damage.is_none()) {
                self.services.waste.remove(&h);
            }
        }
        self.services.stale.insert(i as u32);
    }

    // ---- casualties ------------------------------------------------------------------------

    fn served(&self, city: u16, kinds: &[u8]) -> bool {
        self.cities.get(city.wrapping_sub(1) as usize).is_some_and(|c| {
            c.buildings.iter().any(|&j| kinds.contains(&self.buildings[j as usize].kind) && self.buildings[j as usize].progress >= 1.0)
        })
    }

    /// Too weak to walk: lies on the ground until help comes.
    pub fn collapse_person(&mut self, i: usize) {
        let c = &self.people[i];
        if !c.alive || c.health >= 0.45 || c.state != State::Moving || !self.served(c.city, &[HOSPITAL]) {
            return;
        }
        self.release_lane(i);
        let wake = self.tick + 4000;
        let c = &mut self.people[i];
        c.state = State::Hurt;
        c.goal = 0;
        c.path.clear();
        c.ride = Ride::Foot;
        c.wake = wake;
    }

    pub fn report_death(&mut self, i: usize) {
        let c = &self.people[i];
        if self.services.bodies.len() >= 300 || !self.served(c.city, &[FUNERAL, HOSPITAL]) {
            return;
        }
        let place = self.b(c.place).filter(|_| c.state == State::Inside);
        let violent = place.is_none_or(|b| b.damage.is_some());
        let at = place.map_or((c.x, c.z), |b| b.door);
        let Some(road) = place.map(|b| b.access).or_else(|| self.nearest_road(c.x, c.z).map(|r| r as u32)) else { return };
        self.services.bodies.insert(self.ph(i), Body { city: c.city, at, road, violent, tick: self.tick });
    }

    /// Someone carried out of a building.
    fn carry_out(&mut self, i: usize, at: (f32, f32)) {
        self.leave(i);
        let wake = self.tick + 4000;
        let c = &mut self.people[i];
        (c.x, c.z) = at;
        c.state = State::Hurt;
        c.goal = 0;
        c.path.clear();
        c.ride = Ride::Foot;
        c.wake = wake;
        self.movers.push(i as u32);
    }

    fn set_free(&mut self, h: Handle) {
        if let Some(c) = self.p_mut(h).filter(|c| matches!(c.state, State::Duty | State::Transit | State::Hurt)) {
            c.state = State::Moving;
            c.goal = 0;
            c.path.clear();
        }
    }

    // ---- dispatch --------------------------------------------------------------------------

    fn dispatch(&mut self) {
        let mut calls: Vec<(Duty, u16, Handle, u32, (f32, f32))> = vec![];
        let mut bases: BTreeMap<(u16, u8), Vec<Handle>> = BTreeMap::new();
        for (i, b) in self.buildings.iter().enumerate() {
            if !b.alive || b.city == 0 {
                continue;
            }
            let h = self.bh(i);
            if b.fire > 0.0 {
                calls.push((Fire, b.city, h, b.access, b.door));
                calls.push((Police, b.city, h, b.access, b.door));
            } else if b.progress < 1.0 {
                if self.supplied(i) < 1.0 {
                    calls.push((Supply, b.city, h, b.access, b.door));
                }
            } else if self.condemned(i) {
                if !self.unstable.contains(&(i as u32)) {
                    calls.push((Demolish, b.city, h, b.access, b.door));
                }
            } else {
                if matches!(b.kind, FIRE | HOSPITAL | DUMP | WAREHOUSE | BUILDERS | FUNERAL | CEMETERY | POLICE) && b.integrity() > 0.35 {
                    bases.entry((b.city, b.kind)).or_default().push(h);
                }
                if self.needs_repair(i) && (self.cities[b.city as usize - 1].stock[MATERIALS] >= 3.0 || matches!(self.repair_state(i), 2 | 5)) {
                    calls.push((Repair, b.city, h, b.access, b.door));
                    if self.needs_crane(i) {
                        calls.push((Crane, b.city, h, b.access, b.door));
                    }
                }
            }
        }
        for (&h, w) in &self.services.waste {
            if w.left > 0 && self.b(h).is_none_or(|b| b.fire <= 0.0 && !self.condemned(slot(h)) && !self.unstable.contains(&(slot(h) as u32))) {
                calls.push((Haul, w.city, h, w.road, w.door));
                if w.left >= 8 && self.services.fleet.iter().any(|t| t.duty == Haul && t.target == h) {
                    calls.push((Loader, w.city, h, w.road, w.door));
                }
            }
        }
        for (&h, b) in &self.services.bodies {
            let duty = if b.violent && bases.contains_key(&(b.city, HOSPITAL)) { Morgue } else { Funeral };
            calls.push((duty, b.city, h, b.road, b.at));
        }
        let mut staff: BTreeMap<Handle, Vec<Handle>> = BTreeMap::new();
        for (i, c) in self.people.iter().enumerate() {
            if !c.alive {
                continue;
            }
            if c.state == State::Inside && c.place == c.job && c.act == Act::Work && c.health >= 0.6 {
                if let Some(b) = self.b(c.job) {
                    if matches!(b.kind, FIRE | HOSPITAL | DUMP | WAREHOUSE | BUILDERS | FUNERAL | POLICE) {
                        staff.entry(c.job).or_default().push(self.ph(i));
                    }
                }
            }
            if c.state == State::Hurt {
                if let Some(r) = self.nearest_road(c.x, c.z) {
                    calls.push((Medic, c.city, self.ph(i), r as u32, (c.x, c.z)));
                }
            } else if c.state == State::Inside && c.health < 0.45 {
                if let Some(b) = self.b(c.place).filter(|b| b.kind != HOSPITAL) {
                    // Firefighters bring people out of ruins, the ambulance waits outside.
                    let trapped = b.damage.is_some() && b.integrity() < 0.97;
                    let (duty, target) = if trapped { (Fire, c.place) } else { (Medic, self.ph(i)) };
                    calls.push((duty, c.city, target, b.access, b.door));
                }
            }
        }
        calls.sort_by_key(|c| c.0);
        let mut running: BTreeMap<(Duty, Handle), usize> = BTreeMap::new();
        for t in &self.services.fleet {
            *running.entry((t.duty, t.target)).or_default() += 1;
        }
        let mut sent = 0;
        // One vehicle at a time through every gate.
        let mut gates: BTreeSet<Handle> = BTreeSet::new();
        for (duty, city, target, road, aim) in calls {
            if sent >= 8 {
                break;
            }
            let most = match duty {
                Fire => 2,
                Repair if self.buildings[slot(target)].floors >= 4 => 2,
                Haul => self.services.waste.get(&target).map_or(0, |w| w.left.div_ceil(CAPACITY).min(3) as usize),
                _ => 1,
            };
            let now = running.entry((duty, target)).or_default();
            if *now >= most {
                continue;
            }
            let net = self.roads.net[road as usize];
            if net == 0 || duty == Funeral && !bases.contains_key(&(city, CEMETERY)) {
                continue;
            }
            let (kinds, wanted): (&[u8], usize) = match duty {
                Fire => (&[FIRE], 3),
                Medic | Morgue => (&[HOSPITAL], 2),
                Police => (&[POLICE], 1),
                Haul => (&[DUMP, BUILDERS], 3),
                Loader => (&[DUMP], 1),
                Supply => (&[WAREHOUSE], 3),
                Repair => (&[BUILDERS], 4),
                Demolish | Crane => (&[BUILDERS], 2),
                Funeral => (&[FUNERAL], 2),
            };
            let (rx, rz) = self.map.xz(road as usize);
            let base = kinds.iter().find_map(|&kind| {
                bases.get(&(city, kind))?.iter().copied().filter(|&h| {
                    h != target && !gates.contains(&h) && staff.get(&h).is_some_and(|s| !s.is_empty()) && self.roads.net[self.buildings[slot(h)].access as usize] == net
                }).min_by_key(|&h| {
                    let (x, z) = self.map.xz(self.buildings[slot(h)].access as usize);
                    (x - rx).abs() + (z - rz).abs()
                })
            });
            let Some(base) = base else { continue };
            *now += 1;
            gates.insert(base);
            let team = staff.get_mut(&base).expect("staffed");
            let team = team.split_off(team.len().saturating_sub(wanted));
            for &w in &team {
                let i = slot(w);
                self.leave(i);
                self.people[i].state = State::Transit;
                self.people[i].goal = 0;
                self.movers.push(i as u32);
            }
            let door = self.buildings[slot(base)].door;
            self.services.next += 1;
            let mut t = Trip {
                id: self.services.next,
                duty,
                phase: Out,
                base,
                target,
                crew: team.into_iter().map(|who| Hand { who, ..Default::default() }).collect(),
                road,
                aim,
                way: vec![],
                next: 0,
                x: door.0,
                z: door.1,
                yaw: 0.0,
                bay: 0,
                load: if matches!(duty, Supply | Repair) { CAPACITY } else { 0 },
                timer: 0,
                step: 0,
                rounds: 0,
            };
            self.drive_out(&mut t);
            self.services.fleet.push(t);
            sent += 1;
        }
    }

    /// Right-hand lane along a route.
    fn lane(&mut self, from: u32, to: u32) -> Vec<(f32, f32)> {
        let path = self.roads.route(&self.map, from as usize, to as usize).unwrap_or_default();
        (0..path.len()).map(|leg| self.corner(&path, leg, 1.8)).collect()
    }
    fn site(&self, road: u32, aim: (f32, f32)) -> Site {
        let r = self.map.center(road as usize);
        let (dx, dz) = (aim.0 - r.0, aim.1 - r.1);
        let across = self.map.road_mask(road as usize);
        // A straight street decides itself which way the kerb runs.
        let x_side = match across {
            0b0101 => true,
            0b1010 => false,
            _ => dx.abs() > dz.abs(),
        };
        let n = if x_side { (if dx < 0.0 { -1.0 } else { 1.0 }, 0.0) } else { (0.0, if dz < 0.0 { -1.0 } else { 1.0 }) };
        Site { r, n, d: (n.1, -n.0) }
    }
    fn drive_out(&mut self, t: &mut Trip) {
        let from = self.buildings[slot(t.base)].access;
        t.way = self.lane(from, t.road);
        t.way.pop();
        (t.phase, t.next, t.timer, t.step) = (Out, 0, 0, 0);
        for h in &mut t.crew {
            (h.step, h.t, h.carry) = (0, 0, 0);
        }
    }
    fn goal_of(&self, t: &Trip) -> Handle {
        // The hearse goes on to the cemetery.
        if t.duty == Funeral && t.load > 0 {
            let city = self.buildings[slot(t.base)].city;
            if let Some(&j) = self.cities[city as usize - 1].buildings.iter().find(|&&j| self.buildings[j as usize].kind == CEMETERY && self.buildings[j as usize].progress >= 1.0) {
                return self.bh(j as usize);
            }
        }
        t.base
    }
    fn drive_back(&mut self, t: &mut Trip) {
        let b = &self.buildings[slot(self.goal_of(t))];
        let (to, door, kind, open) = (b.access, b.door, b.kind, b.floors == 0);
        t.way = self.lane(t.road, to);
        t.way.push(door);
        if open {
            // Straight onto the open ground.
            let s = self.site(to, door);
            let (deep, side) = if kind == DUMP { (12.0 + (t.id / 2 % 2) as f32 * 9.0, (t.id % 2) as f32 * 3.4 - 1.7) } else { (10.0, 0.0) };
            t.way.push((door.0 + s.n.0 * deep + s.d.0 * side, door.1 + s.n.1 * deep + s.d.1 * side));
        }
        (t.phase, t.next, t.timer) = (Back, 0, 0);
    }

    /// Moves a vehicle; true once it stands on the point.
    fn roll(t: &mut Trip, to: (f32, f32), speed: f32) -> bool {
        let (dx, dz) = (to.0 - t.x, to.1 - t.z);
        let d = dx.hypot(dz);
        if d > 0.05 {
            turn(&mut t.yaw, dx.atan2(dz), 0.35);
        }
        if d <= speed {
            (t.x, t.z) = to;
            return true;
        }
        t.x += dx / d * speed;
        t.z += dz / d * speed;
        false
    }
    fn speed(duty: Duty) -> f32 {
        match duty {
            Fire | Medic | Police => 1.7,
            Loader => 0.75,
            Demolish => 0.6,
            Crane => 0.95,
            _ => 1.15,
        }
    }

    /// Service vehicles take their place in the lane like everybody else.
    fn clear_ahead(&mut self, t: &Trip, to: (f32, f32), speed: f32) -> bool {
        let Some(driver) = t.crew.first().map(|w| slot(w.who)) else { return true };
        let (dx, dz) = (to.0 - t.x, to.1 - t.z);
        let d = dx.hypot(dz);
        if d < 0.05 {
            return true;
        }
        let step = speed.min(d);
        let (x, z) = (t.x + dx / d * step, t.z + dz / d * step);
        if !self.map.at(x, z).is_some_and(|c| self.map.road[c]) {
            self.release_lane(driver);
            return true;
        }
        self.claim_lane(driver, x, z, dx, dz)
    }
    fn kerb_free(&self, p: (f32, f32)) -> bool {
        self.services.bays.iter().all(|b| (b.0 - p.0).hypot(b.1 - p.1) > 8.4)
    }

    /// Walks a worker; true on arrival.
    fn walk(&mut self, who: Handle, to: (f32, f32)) -> bool {
        let Some(c) = self.p_mut(who) else { return true };
        let (dx, dz) = (to.0 - c.x, to.1 - c.z);
        let d = dx.hypot(dz);
        if d > 0.05 {
            c.heading = dx.atan2(dz);
        }
        if d <= WALK {
            (c.x, c.z) = to;
            return true;
        }
        c.x += dx / d * WALK;
        c.z += dz / d * WALK;
        false
    }
    fn face(&mut self, who: Handle, to: (f32, f32)) {
        if let Some(c) = self.p_mut(who) {
            c.heading = (to.0 - c.x).atan2(to.1 - c.z);
        }
    }
    fn hide(&mut self, who: Handle, inside: bool) {
        if let Some(c) = self.p_mut(who) {
            c.state = if inside { State::Transit } else { State::Duty };
        }
    }

    // ---- work on site ----------------------------------------------------------------------

    /// One tick of the whole crew; true when there is nothing left to do here.
    fn work(&mut self, t: &mut Trip, s: &Site) -> bool {
        let bay = BAYS[t.bay as usize];
        let rear = s.at(3.9, bay - 4.2);
        let h = t.target;
        let mut crew = std::mem::take(&mut t.crew);
        let done = match t.duty {
            Haul => {
                let mut busy = false;
                if t.bay == 0 {
                    t.load = (t.load + self.services.scoop.remove(&h).unwrap_or(0)).min(CAPACITY + 2);
                    let mut held = crew.iter().filter(|w| w.carry != 0).count() as u32;
                    for (k, w) in crew.iter_mut().enumerate() {
                        let side = k as f32 - 1.0;
                        w.t += 1;
                        match w.step {
                            0 => {
                                if self.services.waste.get(&h).is_none_or(|x| x.left == 0) || t.load + held >= CAPACITY {
                                    continue;
                                }
                                if self.walk(w.who, s.at(6.3, -5.4 + side * 1.1)) {
                                    self.face(w.who, s.at(8.0, -5.4 + side * 1.1));
                                    (w.step, w.t) = (1, 0);
                                }
                            }
                            1 if w.t >= 16 => {
                                w.carry = if self.take_waste(h, 1) > 0 { RUBBLE } else { 0 };
                                held += (w.carry != 0) as u32;
                                w.step = if w.carry != 0 { 2 } else { 0 };
                            }
                            2 => {
                                if self.walk(w.who, (rear.0 + s.n.0 * side * 0.7, rear.1 + s.n.1 * side * 0.7)) {
                                    self.face(w.who, (t.x, t.z));
                                    (w.step, w.t) = (3, 0);
                                }
                            }
                            3 if w.t >= 7 => {
                                t.load += 1;
                                held -= 1;
                                (w.step, w.carry) = (0, 0);
                            }
                            _ => {}
                        }
                    }
                    busy = held > 0;
                }
                let left = self.services.waste.get(&h).map_or(0, |w| w.left) + self.services.scoop.get(&h).copied().unwrap_or(0);
                !busy && (t.load >= CAPACITY || left == 0 && (t.load > 0 || t.timer > 20))
            }
            Loader => {
                // A small loader runs between the heap and the side of the truck.
                let ready = self.services.ready.contains(&h);
                match t.step {
                    0 => {
                        if Self::roll(t, s.at(6.9, -2.6), 0.32) {
                            turn(&mut t.yaw, angle((-s.d.0, -s.d.1)), 0.25);
                            if ready && t.timer > 14 {
                                let n = self.take_waste(h, 2);
                                if n > 0 {
                                    (t.load, t.step, t.timer) = (n, 1, 0);
                                }
                            }
                        } else {
                            t.timer = 0;
                        }
                    }
                    _ => {
                        if Self::roll(t, s.at(7.2, -0.9), 0.32) {
                            turn(&mut t.yaw, angle((-s.n.0, -s.n.1)), 0.25);
                            if ready && t.timer > 14 {
                                *self.services.scoop.entry(h).or_default() += t.load;
                                (t.load, t.step, t.timer) = (0, 0, 0);
                            }
                        } else {
                            t.timer = 0;
                        }
                    }
                }
                // The operator stays in the cab.
                for w in &crew {
                    self.hide(w.who, true);
                }
                t.load == 0 && self.services.waste.get(&h).is_none_or(|w| w.left == 0) || t.timer > 2500
            }
            Supply | Repair => {
                let washing = t.duty == Repair && self.b(h).is_some() && self.repair_state(slot(h)) == Stage::Clean as u8;
                let site = if t.duty == Supply { self.b(h).is_some_and(|b| b.progress < 1.0) } else { self.b(h).is_some() && self.needs_repair(slot(h)) };
                let mut busy = false;
                for (k, w) in crew.iter_mut().enumerate() {
                    let side = k as f32 - 1.0;
                    let inside = t.duty == Repair && k % 2 == 1;
                    let place = match (t.duty, inside) {
                        (Supply, _) => s.at(7.3, 3.2 + side * 0.8),
                        (_, true) => s.at(6.2, 0.0),
                        _ => s.at(7.9, if k == 0 { -3.6 } else { 3.8 }),
                    };
                    w.t += 1;
                    match w.step {
                        0 if site && t.load > 0 => {
                            if self.walk(w.who, (rear.0 + s.n.0 * side * 0.6, rear.1 + s.n.1 * side * 0.6)) && w.t > 8 {
                                t.load -= 1;
                                (w.step, w.t, w.carry) = (1, 0, PLANKS);
                            }
                        }
                        1 => {
                            if self.walk(w.who, place) {
                                (w.step, w.t) = (2, 0);
                                if inside {
                                    self.hide(w.who, true);
                                }
                                if t.duty == Supply {
                                    *self.services.delivered.entry(h).or_default() += 1;
                                    (w.step, w.carry) = (0, 0);
                                } else {
                                    self.face(w.who, s.at(12.0, if k == 0 { -3.6 } else { 3.8 }));
                                    w.carry = 0;
                                    if washing && !inside {
                                        w.step = 9;
                                    }
                                }
                            }
                        }
                        2 | 9 if w.t >= 70 => {
                            self.hide(w.who, false);
                            self.fix_one(h);
                            (w.step, w.t) = (0, 0);
                        }
                        _ => {}
                    }
                    busy |= w.step != 0;
                }
                if !busy && (t.load == 0 || !site) {
                    self.services.shipments += (t.duty == Supply && t.load == 0) as u32;
                    true
                } else {
                    false
                }
            }
            Fire => {
                let burning = self.b(h).is_some_and(|b| b.fire > 0.0);
                let mut inside = vec![];
                if self.b(h).is_some_and(|b| b.occupants > 0) && t.timer % 5 == 0 {
                    inside = (0..self.people.len()).filter(|&i| {
                        let c = &self.people[i];
                        c.alive && c.state == State::Inside && c.place == h && (burning || c.health < 0.45)
                    }).collect();
                    inside.sort_by(|&a, &b| self.people[a].health.total_cmp(&self.people[b].health));
                }
                let waiting = !inside.is_empty() || t.timer % 5 != 0 && t.step == 1;
                t.step = waiting as u8;
                let mut busy = false;
                let alone = crew.len() == 1;
                for (k, w) in crew.iter_mut().enumerate() {
                    w.t += 1;
                    let post = s.at(5.6, bay + 1.6 - k as f32 * 2.4);
                    match w.step {
                        // Somebody always holds the hose unless the crew is a single person.
                        0 | 9 => {
                            if waiting && (k > 0 || alone) {
                                (w.step, w.t) = (1, 0);
                            } else if self.walk(w.who, post) {
                                w.step = if burning { 9 } else { 0 };
                                self.face(w.who, s.at(12.0, 0.0));
                            }
                        }
                        1 => {
                            if self.walk(w.who, s.at(6.2, 0.0)) {
                                self.hide(w.who, true);
                                (w.step, w.t) = (2, 0);
                            }
                        }
                        2 if w.t >= 40 && t.timer % 5 == 0 => {
                            self.hide(w.who, false);
                            w.step = 0;
                            // Those who can walk are shown the way out, one casualty is carried.
                            let mut shown = 0;
                            for &i in &inside {
                                if self.people[i].state != State::Inside {
                                    continue;
                                }
                                let door = s.at(6.2, 0.0);
                                if self.people[i].health < 0.45 {
                                    if w.carry == 0 {
                                        self.carry_out(i, door);
                                        self.services.rescued += 1;
                                        (w.carry, w.step, w.t) = (STRETCHER, 3, 0);
                                        t.load = self.ph(i);
                                        break;
                                    }
                                } else if shown < 5 {
                                    self.leave(i);
                                    let c = &mut self.people[i];
                                    (c.x, c.z) = door;
                                    c.state = State::Moving;
                                    c.goal = 0;
                                    c.path.clear();
                                    self.movers.push(i as u32);
                                    self.services.rescued += 1;
                                    shown += 1;
                                }
                            }
                        }
                        3 => {
                            let to = s.at(4.7, bay + 6.5 + k as f32 * 1.4);
                            let there = self.walk(w.who, to);
                            // The casualty is carried in the arms.
                            let (x, z, yaw) = self.p(w.who).map_or((to.0, to.1, 0.0), |c| (c.x, c.z, c.heading));
                            let tick = self.tick;
                            if let Some(c) = self.p_mut(t.load).filter(|c| c.state == State::Hurt) {
                                (c.x, c.z) = (x + yaw.sin() * 0.45, z + yaw.cos() * 0.45);
                                c.wake = tick + 4000;
                            }
                            if there {
                                (w.step, w.carry) = (0, 0);
                                t.load = 0;
                            }
                        }
                        _ => {}
                    }
                    busy |= matches!(w.step, 1..=3);
                }
                !burning && !busy && !waiting && t.timer > 30
            }
            Medic | Morgue | Funeral => self.bearers(t, &mut crew, s, rear),
            Police => {
                for w in &crew {
                    if self.walk(w.who, s.at(2.6, bay + 3.4)) {
                        self.face(w.who, s.at(2.6, bay + 20.0));
                    }
                }
                t.timer > 200 && self.b(h).is_none_or(|b| b.fire <= 0.0)
            }
            Crane => {
                for (k, w) in crew.iter().enumerate() {
                    if k == 0 {
                        self.hide(w.who, true);
                    } else if self.walk(w.who, s.at(7.0, bay - 3.0)) {
                        self.face(w.who, s.at(9.0, 0.0));
                    }
                }
                let i = slot(h);
                let busy = self.b(h).is_some() && self.needs_crane(i);
                if busy && t.timer % 20 == 1 {
                    t.load = self.wall_floor(i) as u32 + 1;
                }
                !busy
            }
            Demolish => {
                let i = slot(h);
                if self.b(h).is_none() || self.buildings[i].fire > 0.0 || self.unstable.contains(&(i as u32)) || !self.condemned(i) {
                    true
                } else {
                    if Self::roll(t, s.at(5.2, -2.0), 0.25) {
                        turn(&mut t.yaw, angle(s.n), 0.1);
                    }
                    for (k, w) in crew.iter().enumerate() {
                        if k == 0 {
                            self.hide(w.who, true);
                        } else if self.walk(w.who, s.at(3.2, 5.0)) {
                            self.face(w.who, s.at(9.0, 0.0));
                        }
                    }
                    if t.timer % 50 == 10 {
                        self.evict(i);
                    }
                    if t.timer > 250 && t.timer % 60 == 0 {
                        let floors = self.buildings[i].floors;
                        let cut = self.services.cuts.entry(h).or_default();
                        *cut += 1;
                        if *cut >= floors {
                            self.remove_building(i, true);
                            self.services.demolished += 1;
                        } else {
                            self.changed.insert(i as u32);
                        }
                    }
                    false
                }
            }
        };
        t.crew = crew;
        done
    }

    /// Two people fetch a casualty or a body on a stretcher.
    fn bearers(&mut self, t: &mut Trip, crew: &mut [Hand], s: &Site, rear: (f32, f32)) -> bool {
        let h = t.target;
        let medic = t.duty == Medic;
        let state = self.p(h).map(|c| c.state);
        if medic && !matches!(state, Some(State::Hurt | State::Inside)) && t.step != 2 {
            return true;
        }
        if !medic && !self.services.bodies.contains_key(&h) {
            return true;
        }
        let indoors = medic && state == Some(State::Inside);
        let to = if indoors || medic && t.step == 0 && state != Some(State::Hurt) {
            s.at(6.2, 0.0)
        } else if t.step == 0 {
            if medic { self.p(h).map_or(t.aim, |c| (c.x, c.z)) } else { t.aim }
        } else {
            rear
        };
        let ahead = (to.0 - rear.0, to.1 - rear.1);
        let l = ahead.0.hypot(ahead.1).max(0.1);
        let axis = (ahead.0 / l, ahead.1 / l);
        let mut there = true;
        for (k, w) in crew.iter_mut().enumerate() {
            let o = if k == 0 { 0.95 } else { -0.95 };
            let p = if t.step == 0 { (to.0 - axis.1 * o * 0.6, to.1 + axis.0 * o * 0.6) } else { (to.0 + s.d.0 * o, to.1 + s.d.1 * o) };
            there &= self.walk(w.who, p);
            w.t += 1;
        }
        if t.step == 0 {
            if !there {
                t.timer = 0;
                return false;
            }
            for w in crew.iter_mut() {
                self.face(w.who, to);
                w.step = 5;
            }
            if t.timer < 30 {
                return false;
            }
            if medic {
                let i = slot(h);
                if indoors {
                    self.carry_out(i, to);
                }
                let c = &mut self.people[i];
                c.health = (c.health + 0.2).min(1.0);
                if c.health >= 0.55 {
                    self.services.treated += 1;
                    self.set_free(h);
                    return true;
                }
            }
            for w in crew.iter_mut() {
                (w.step, w.carry) = (6, STRETCHER);
            }
            t.step = 1;
            return false;
        }
        // The patient lies between the two.
        let n = crew.len().max(1) as f32;
        let mid = crew.iter().filter_map(|w| self.p(w.who)).fold((0.0, 0.0), |a, c| (a.0 + c.x / n, a.1 + c.z / n));
        let now = self.tick;
        if let Some(c) = self.p_mut(h).filter(|c| matches!(c.state, State::Hurt | State::Corpse)) {
            (c.x, c.z) = mid;
            c.wake = now + 4000;
        }
        if !there {
            return false;
        }
        t.load = 1;
        for w in crew.iter_mut() {
            (w.step, w.carry) = (0, 0);
        }
        if medic {
            if let Some(c) = self.p_mut(h) {
                c.state = State::Transit;
            }
            t.step = 2;
        } else if let Some(c) = self.p_mut(h).filter(|c| c.state == State::Corpse) {
            c.wake = now;
        }
        true
    }

    // ---- trips -----------------------------------------------------------------------------

    /// False once the trip is over.
    fn advance_trip(&mut self, t: &mut Trip) -> bool {
        t.crew.retain(|w| self.p(w.who).is_some_and(|c| matches!(c.state, State::Duty | State::Transit)));
        if t.crew.is_empty() || self.b(t.base).is_none() {
            self.abandon(t);
            return false;
        }
        t.timer += 1;
        let fast = Self::speed(t.duty);
        let s = self.site(t.road, t.aim);
        match t.phase {
            Out => {
                let gone = match t.duty {
                    Fire | Supply | Repair | Police | Demolish | Crane => self.b(t.target).is_none(),
                    Haul | Loader => self.services.waste.get(&t.target).is_none_or(|w| w.left == 0),
                    Medic => self.p(t.target).is_none_or(|c| !matches!(c.state, State::Hurt | State::Inside)),
                    Morgue | Funeral => !self.services.bodies.contains_key(&t.target),
                };
                if gone && t.next > 0 {
                    // Called off on the way.
                    if let Some(r) = self.nearest_road(t.x, t.z) {
                        t.road = r as u32;
                        self.drive_back(t);
                    }
                    return true;
                }
                if let Some(&p) = t.way.get(t.next as usize) {
                    if self.clear_ahead(t, p, fast) && Self::roll(t, p, fast) {
                        t.next += 1;
                    }
                    return true;
                }
                if t.next as usize == t.way.len() {
                    let order: &[u8] = match t.duty {
                        Haul => &[0, 1, 3, 5, 7],
                        Medic | Morgue | Funeral | Police | Crane => &[2, 4, 1, 3, 6, 5, 8, 7, 0],
                        _ => &[0, 2, 1, 4, 3, 6, 5, 8, 7],
                    };
                    if t.duty != Loader {
                        // Nobody parks inside another vehicle, not even one that came to the neighbours.
                        let Some(&bay) = order.iter().find(|&&b| self.kerb_free(s.at(3.9, BAYS[b as usize]))) else {
                            return true;
                        };
                        t.bay = bay;
                        self.services.bays.push(s.at(3.9, BAYS[bay as usize]));
                    }
                    if let Some(w) = t.crew.first() {
                        self.release_lane(slot(w.who));
                    }
                    t.next += 1;
                }
                let place = if t.duty == Loader { s.at(6.9, -2.6) } else { s.at(3.9, BAYS[t.bay as usize]) };
                if Self::roll(t, place, fast * 0.5) {
                    t.yaw = angle(s.d);
                    (t.phase, t.timer) = (Work, 0);
                    for (k, w) in t.crew.iter().enumerate() {
                        // Doors on both sides of the cab.
                        let p = s.at(3.9 + if k % 2 == 0 { 1.5 } else { -1.5 }, BAYS[t.bay as usize] + 1.6 - k as f32 * 0.5);
                        if let Some(c) = self.p_mut(w.who) {
                            (c.x, c.z) = p;
                            c.heading = angle(s.d);
                            c.state = State::Duty;
                        }
                    }
                }
            }
            Work => {
                if t.duty == Haul && t.bay != 0 && self.kerb_free(s.at(3.9, 0.0)) {
                    self.services.bays.push(s.at(3.9, 0.0));
                    t.bay = 0;
                    t.timer = 0;
                }
                if t.duty == Haul {
                    // The next truck moves up as soon as the first one leaves.
                    if !Self::roll(t, s.at(3.9, BAYS[t.bay as usize]), 0.4) {
                        return true;
                    }
                    t.yaw = angle(s.d);
                }
                if self.work(t, &s) {
                    (t.phase, t.timer) = (Board, 0);
                }
            }
            Board => {
                let mut all = true;
                for k in 0..t.crew.len() {
                    let who = t.crew[k].who;
                    if self.p(who).is_some_and(|c| c.state == State::Duty) {
                        let side = if k % 2 == 0 { 1.4 } else { -1.4 };
                        let (sin, cos) = t.yaw.sin_cos();
                        let door = (t.x + sin * 1.5 + cos * side, t.z + cos * 1.5 - sin * side);
                        if self.walk(who, door) {
                            self.hide(who, true);
                        } else {
                            all = false;
                        }
                    }
                }
                if all || t.timer > 400 {
                    for k in 0..t.crew.len() {
                        self.hide(t.crew[k].who, true);
                        (t.crew[k].step, t.crew[k].carry) = (0, 0);
                    }
                    self.drive_back(t);
                }
            }
            Back => {
                if let Some(&p) = t.way.get(t.next as usize) {
                    let speed = if t.next as usize + 1 == t.way.len() { 0.5 } else { fast };
                    if self.clear_ahead(t, p, speed) && Self::roll(t, p, speed) {
                        t.next += 1;
                    }
                } else {
                    (t.phase, t.timer) = (Unload, 0);
                }
            }
            Unload => {
                let long = match t.duty {
                    Haul if t.load > 0 => 60,
                    Funeral if t.load > 0 => 90,
                    _ => 10,
                };
                if t.timer < long {
                    return true;
                }
                return self.finish_trip(t);
            }
        }
        true
    }

    fn finish_trip(&mut self, t: &mut Trip) -> bool {
        let base = slot(t.base);
        let kind = self.buildings[base].kind;
        match t.duty {
            Haul if t.load > 0 => {
                self.services.dumped += t.load;
                if kind == DUMP {
                    *self.services.filled.entry(t.base).or_default() += t.load;
                    self.services.stale.insert(base as u32);
                }
                t.load = 0;
                t.rounds += 1;
                if t.rounds < 8 && self.services.waste.get(&t.target).is_some_and(|w| w.left > 0) {
                    self.drive_out(t);
                    // Leave the tipping place through the gate first.
                    let door = self.buildings[base].door;
                    t.way.insert(0, door);
                    return true;
                }
            }
            Medic if t.load > 0 && self.p(t.target).is_some_and(|c| c.state == State::Transit) => {
                let i = slot(t.target);
                self.people[i].health = (self.people[i].health + 0.15).min(1.0);
                let ticks = self.hour_ticks() * 3;
                self.put_inside(i, t.base, Act::Heal, ticks);
                self.services.treated += 1;
            }
            Morgue if t.load > 0 => {
                // From the hospital the undertakers take over.
                let (road, door, now) = (self.buildings[base].access, self.buildings[base].door, self.tick);
                if let Some(b) = self.services.bodies.get_mut(&t.target) {
                    (b.road, b.at, b.violent, b.tick) = (road, door, false, now);
                }
            }
            Funeral if t.load > 0 => {
                self.services.bodies.remove(&t.target);
                self.services.buried += 1;
                let g = self.goal_of(t);
                *self.services.filled.entry(g).or_default() += 1;
                self.services.stale.insert(slot(g) as u32);
                // Empty hearse returns home.
                t.load = 0;
                t.road = self.buildings[slot(g)].access;
                self.drive_back(t);
                return true;
            }
            _ => {}
        }
        for w in std::mem::take(&mut t.crew) {
            if self.p(w.who).is_some_and(|c| matches!(c.state, State::Duty | State::Transit)) {
                self.put_inside(slot(w.who), t.base, Act::Work, 60);
            }
        }
        false
    }

    fn abandon(&mut self, t: &mut Trip) {
        for w in std::mem::take(&mut t.crew) {
            self.set_free(w.who);
        }
        if t.duty == Medic && t.load > 0 && self.p(t.target).is_some_and(|c| c.state == State::Transit) {
            (self.people[slot(t.target)].x, self.people[slot(t.target)].z) = (t.x, t.z);
            self.set_free(t.target);
        }
        if matches!(t.duty, Haul | Loader) && t.load > 0 {
            if let Some(w) = self.services.waste.get_mut(&t.target) {
                w.left = (w.left + t.load).min(w.total);
            }
        }
    }

    pub fn update_services(&mut self) {
        let mut fleet = std::mem::take(&mut self.services.fleet);
        let parked = |t: &&Trip| t.duty != Loader && (matches!(t.phase, Work | Board) || t.phase == Out && t.next as usize > t.way.len());
        self.services.bays = fleet.iter().filter(parked).map(|t| self.site(t.road, t.aim).at(3.9, BAYS[t.bay as usize])).collect();
        self.services.ready = fleet.iter().filter(|t| t.duty == Haul && t.phase == Work && t.bay == 0 && t.load < CAPACITY && t.timer > 5).map(|t| t.target).collect();
        fleet.retain_mut(|t| {
            let keep = self.advance_trip(t);
            for w in &t.crew {
                if let Some(c) = self.p_mut(w.who).filter(|c| c.state == State::Transit && t.phase != Work) {
                    (c.x, c.z) = (t.x, t.z);
                }
            }
            if t.load > 0 && t.duty == Medic {
                if let Some(c) = self.p_mut(t.target).filter(|c| c.state == State::Transit) {
                    (c.x, c.z) = (t.x, t.z);
                }
            }
            keep
        });
        self.services.poses.clear();
        for t in &fleet {
            for w in &t.crew {
                let p = match (t.duty, w.step) {
                    _ if w.carry != 0 => pose::CARRY,
                    (Fire | Repair, 9) => pose::HOSE,
                    (Haul, 1) | (Repair, 2) | (Medic | Morgue | Funeral, 5) => pose::WORK,
                    _ => pose::WALK,
                };
                self.services.poses.insert(slot(w.who) as u32, (p, t.duty as u8));
            }
            let held = t.crew.iter().any(|w| w.carry == STRETCHER);
            if held {
                let who = if t.duty == Fire { t.load } else { t.target };
                self.services.poses.insert(slot(who) as u32, (pose::CARRIED, 0));
            }
        }
        self.services.fleet = fleet;
        if self.tick % 80 == 0 {
            let stale = std::mem::take(&mut self.services.stale);
            self.changed.extend(stale);
        }
        if self.tick % 30 == 0 && !self.roads.dirty && !self.cities.is_empty() {
            let old = self.tick.saturating_sub(DAY);
            self.services.bodies.retain(|_, b| b.tick >= old);
            self.dispatch();
        }
    }

    // ---- export ----------------------------------------------------------------------------

    /// Twelve words each: vehicles, things in hands (kind 100+) and heaps (kind 200).
    pub fn write_fleet(&self, out: &mut Vec<u32>) {
        out.clear();
        let mut row = |v: [f32; 11], id: u32| {
            out.extend(v.iter().map(|n| n.to_bits()));
            out.push(id);
        };
        for t in &self.services.fleet {
            let hose = t.crew.iter().filter(|w| w.step == 9 && t.phase == Work).filter_map(|w| self.p(w.who)).next().map_or((0.0, 0.0), |c| (c.x, c.z));
            row([t.x, t.z, t.yaw, t.duty as u8 as f32, t.phase as u8 as f32, if t.duty == Fire { 0.0 } else { t.load as f32 }, t.timer as f32, hose.0, hose.1, t.aim.0, t.aim.1], t.id);
            for (k, w) in t.crew.iter().enumerate() {
                // A stretcher has two bearers but is one thing, firefighters carry in their arms.
                if w.carry == 0 || w.carry == STRETCHER && (k > 0 || t.duty == Fire) {
                    continue;
                }
                let Some(c) = self.p(w.who).filter(|c| c.state == State::Duty) else { continue };
                let (mut x, mut z, mut yaw) = (c.x + c.heading.sin() * 0.42, c.z + c.heading.cos() * 0.42, c.heading);
                if w.carry == STRETCHER {
                    if let Some(o) = t.crew.get(1).and_then(|w| self.p(w.who)) {
                        (x, z, yaw) = ((c.x + o.x) / 2.0, (c.z + o.z) / 2.0, (o.x - c.x).atan2(o.z - c.z));
                    }
                }
                row([x, z, yaw, 100.0 + w.carry as f32, t.duty as u8 as f32, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0], w.who);
            }
        }
        for (&h, w) in self.services.waste.iter().filter(|(_, w)| w.left > 0) {
            let s = self.site(w.road, w.door);
            let (x, z) = s.at(7.2, -6.6);
            row([x, z, angle(s.d), 200.0, 0.0, w.left as f32, w.total as f32, 0.0, 0.0, 0.0, 0.0], h);
        }
        // Pallets on a building site that are not used up yet.
        for (&h, &n) in &self.services.delivered {
            let Some(b) = self.b(h) else { continue };
            let left = n as f32 - b.progress * self.pallets(slot(h)) as f32;
            if left > 0.3 {
                let s = self.site(b.access, b.door);
                let (x, z) = s.at(7.3, 4.2);
                row([x, z, angle(s.d), 201.0, 0.0, left, 0.0, 0.0, 0.0, 0.0, 0.0], h);
            }
        }
    }
}

fn open_window(d: &Damage) -> bool {
    d.glass.iter().any(|&v| (0..4).any(|s| v >> (s * 2) & 3 == pane::BROKEN))
}
