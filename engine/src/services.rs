//! City crews. Residents ride out from their workplace, do the job on foot and ride back.
use crate::catalog::{kind::*, MATERIALS, Role};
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
    /// Municipal street construction. Append-only save/protocol ordinal.
    RoadBuild,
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
/// Medical Work step, scoped to a pair already holding its patient.
const CROWD_CARRY:u8=4;

const DAY: u32 = 14_400;
/// Portions of rubble or pallets on one truck.
pub const CAPACITY: u32 = 10;
/// Bays along the kerb, metres from the entrance.
const BAYS: [f32; 13] = [0.0, -14.0, 14.0, -28.0, 28.0, -42.0, 42.0, -56.0, 56.0, -70.0, 70.0, -84.0, 84.0];
/// Middle of a parked vehicle and of the lane, metres from the centre of the street.
const KERB: f32 = 4.2;
// Keep the complete chassis inside its own half of a straight road *and*
// outside a parallel kerb vehicle. Widths reach 1.25m on each side:
// 4.2 - 1.8 was only 2.4m and made two ordinary vans physically collide.
const LANE: f32 = 1.5;
/// On the apron a loader is shorter than a truck; keep its rear and bucket
/// clear of the actual building envelope when pointing toward the road.
const LOADER_APRON: f32 = 6.45;
/// Metres per tick gained and lost by a vehicle in one tick.
const PULL: f32 = 0.025;
const BRAKE: f32 = 0.04;
/// Bits next to the progress of a bay: furniture is back, rubbish is swept up.
pub const TIDY: u8 = 0x40;
pub const SWEPT: u8 = 0x80;
/// A bulb on a wire until the ceiling is repaired.
pub const BULB: u8 = 0x08;
/// Worker indoors: on the way to a bay, busy there, on the way out.
const CLIMB: u8 = 20;
const BUSY: u8 = 21;
const LEAVE: u8 = 22;
const OUTSIDE: u16 = u16::MAX;
/// Everything a crew of builders gets done in a shift is spread over this many ticks.
const SHIFT: u32 = 3000;
/// Ticks in a jam before a vehicle may crawl past the others.
const SQUEEZE: u16 = 200;
/// Initial crew disembark stage. Uses the existing saved step byte.
const ROADWORK_MAX_ROUNDS: u8 = 8;
const ROADWORK_MAX_WALK: f32 = 84.0;
const EXITING_CAB:u8=u8::MAX;
const ABANDON_CAB:u8=u8::MAX-1;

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

// Small, optional, transient path hints. Normal road or building crews do
// not allocate this record; it does not change any serialized Hand fields.
#[derive(Clone,Default)]
struct MedicalNavigation {
    approach:Option<((f32,f32),Option<(f32,f32)>,u32)>,
    blocked:Option<(Vec<(f32,f32)>,u32)>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Hand {
    pub who: Handle,
    step: u8,
    t: u16,
    carry: u8,
    // A transient next waypoint for a stalled medical worker. A loaded
    // crew simply reevaluates the current pavement, never a stale route.
    #[serde(skip)]
    medical:Option<Box<MedicalNavigation>>,
    /// Bay the worker is at or going to, the one before, ticks of the way and the job there.
    #[serde(skip)]
    bay: u16,
    #[serde(skip)]
    from: u16,
    #[serde(skip)]
    go: u16,
    #[serde(skip)]
    job: u8,
}

/// Who answers for a building.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Owner {
    City,
    Company(usize),
    Residents,
}

/// How long the recovery of a building takes, by the severity of the damage.
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Plan {
    pub since: u32,
    /// Days to clear the rubble and board up the windows, then to rebuild.
    pub first: f32,
    pub days: f32,
    pub total: u32,
    pub left: u32,
    /// Next shift of the builders.
    pub due: u32,
}

/// A vehicle on the street as an obstacle for others.
#[derive(Clone, Copy)]
pub struct Car {
    pub x: f32,
    pub z: f32,
    sin: f32,
    cos: f32,
    half: f32,
    width: f32,
    body_half: f32,
    /// Trip id, 0 for private cars.
    pub id: u32,
}

// Signed separating distance for two oriented ground footprints. A negative
// value is penetration. The rounded four-point road test misses side corners,
// especially when a small loader or ambulance turns beside a lorry.
fn rectangle_gap(a: &Car, b: &Car) -> f32 {
    let delta = (b.x-a.x,b.z-a.z);
    let f=(a.sin,a.cos); let r=(a.cos,-a.sin);
    let g=(b.sin,b.cos); let q=(b.cos,-b.sin);
    let dot=|u:(f32,f32),v:(f32,f32)| u.0*v.0+u.1*v.1;
    [f,r,g,q].into_iter().map(|axis| dot(delta,axis).abs()
        - a.body_half*dot(f,axis).abs()-a.width*dot(r,axis).abs()
        - b.body_half*dot(g,axis).abs()-b.width*dot(q,axis).abs())
        .fold(f32::NEG_INFINITY,f32::max)
}

#[derive(Serialize, Deserialize)]
pub struct Trip {
    pub id: u32,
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
    pub yaw: f32,
    bay: u8,
    pub load: u32,
    timer: u32,
    step: u8,
    rounds: u8,
    #[serde(skip)]
    v: f32,
    #[serde(skip)]
    pub wait: u16,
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
    /// Heaps with a truck that can take more, and where it stands.
    #[serde(skip)]
    ready: BTreeMap<Handle, f32>,
    /// Buildings with a shift of builders at work.
    #[serde(skip)]
    shifts: BTreeSet<Handle>,
    /// Saved next to this struct.
    #[serde(skip)]
    pub plans: BTreeMap<Handle, Plan>,
    /// Bays somebody already works in.
    #[serde(skip)]
    claims: BTreeSet<(Handle, u16)>,
    #[serde(skip)]
    pub cars: Vec<Car>,
    #[serde(skip)]
    walking_fleet:bool,
    /// Crossings taken by a service vehicle: road cell -> trip.
    #[serde(skip)]
    crossings: BTreeMap<usize, u32>,
}

impl Dispatch {
    pub fn hoses(&self, h: Handle) -> usize {
        self.fleet
            .iter()
            .filter(|t| t.duty == Fire && t.target == h && t.phase == Work)
            .map(|t| t.crew.iter().filter(|c| c.step == 9 || c.step == BUSY && c.job == 1).count())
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
        self.plan(h);
    }

    pub fn record_demolition(&mut self, i: usize, rubble: bool) {
        let h = self.bh(i);
        self.services.delivered.remove(&h);
        self.services.cuts.remove(&h);
        self.services.tidy.remove(&h);
        self.services.works.remove(&h);
        self.services.plans.remove(&h);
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

    /// Speeds and waiting times of the trucks, stored beside the fleet.
    pub fn motion(&self) -> Vec<(f32, u16)> {
        self.services.fleet.iter().map(|t| (t.v, t.wait)).collect()
    }
    pub fn restore_motion(&mut self, motion: &[(f32, u16)]) {
        for (t, &(v, wait)) in self.services.fleet.iter_mut().zip(motion) {
            (t.v, t.wait) = (v, wait);
        }
    }
    /// Cells still under the rubble of demolished buildings.
    pub fn heaps(&self) -> BTreeSet<u32> {
        self.services.waste.values().filter(|w| w.left > 0).flat_map(|w| w.lot.iter().copied()).collect()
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
            self.services.plans.remove(&h);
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

    /// Nothing burns, falls or waits for the excavator, so people may work inside.
    pub(crate) fn safe(&self, i: usize) -> bool {
        let b = &self.buildings[i];
        b.alive && !self.condemned(i) && b.fire <= 0.0 && b.progress >= 1.0 && b.floors > 0 && !self.unstable.contains(&(i as u32))
    }
    fn needs_repair(&self, i: usize) -> bool {
        self.safe(i) && self.repair_state(i) > 1
    }

    /// 0 whole, 1 rubble, 2 rooms, 3 wiring, 4 boards, then `Stage`. Boards come first, they are cheap.
    pub fn repair_state(&self, i: usize) -> u8 {
        let b = &self.buildings[i];
        let scar = self.scars.get(&(i as u32));
        if b.damage.is_none() && scar.is_none() && b.fault != u32::MAX && !self.services.waste.contains_key(&self.bh(i)) {
            return 0;
        }
        let h = self.bh(i);
        let works = self.services.works.get(&h);
        if b.damage.as_ref().is_some_and(|d| d.glass.iter().enumerate().any(|(j, &v)| open_window(v, scar.map_or(0, |s| s[j])))) {
            4
        } else if self.services.waste.get(&h).is_some_and(|w| w.left > 0) {
            1
        } else if scar.is_some_and(|s| s.iter().enumerate().any(|(j, &v)| v & 3 != 0 && works.is_none_or(|w| w[j] & TIDY == 0))) {
            2
        } else if b.fault == u32::MAX || scar.is_some_and(|s| (0..s.len()).any(|j| self.dark(i, j))) {
            3
        } else if b.damage.is_none() && scar.is_none() {
            0
        } else {
            self.repair_stage(i) as u8
        }
    }

    /// A standing bay whose ceiling lamp is gone.
    fn dark(&self, i: usize, j: usize) -> bool {
        let v = self.scars.get(&(i as u32)).map_or(0, |s| s[j]);
        (v & 3 > 1 || v & 252 != 0)
            && self.buildings[i].damage.as_ref().is_none_or(|d| d.hp[j] > 0)
            && self.services.works.get(&self.bh(i)).is_none_or(|w| w[j] & BULB == 0)
    }

    /// Jobs left in a bay for a state, or in all states together.
    fn jobs(&self, i: usize, j: usize) -> [u32; 9] {
        let b = &self.buildings[i];
        let g = b.grid();
        let v = self.scars.get(&(i as u32)).map_or(0, |s| s[j]);
        let w = self.services.works.get(&self.bh(i)).map_or(0, |w| w[j]);
        let (hp, glass) = b.damage.as_ref().map_or((255, 0), |d| (d.hp[j], d.glass[j]));
        let gone = hp == 0;
        let weak = hp < 255 && crate::destruction::shape(self.def(b).style, b.seed, g.nx, g.nz, g.floors, j % g.nx, j / (g.nx * g.nz), j / g.nx % g.nz);
        let gone = gone && weak;
        [
            (v & 3 != 0 && w & TIDY == 0) as u32,
            self.dark(i, j) as u32,
            open_window(glass, v) as u32,
            (v & 3 == 3 && w & 7 == 0) as u32,
            weak as u32,
            if gone { 4 } else if v & 60 != 0 { (crate::destruction::BRICKED + 1).saturating_sub((w & 7).max(1)) as u32 } else { 0 },
            (gone || v & 192 != 0) as u32,
            (gone || v != 0) as u32,
            (glass != 0 && (0..4).any(|s| glass >> (s * 2) & 3 != pane::WHOLE)) as u32,
        ]
    }

    /// Estimates how long the recovery takes; called again after every new hit.
    fn plan(&mut self, h: Handle) {
        let tick = self.tick;
        let heap = self.services.waste.get(&h).map_or(0, |w| w.total);
        let mut p = self.services.plans.remove(&h).unwrap_or(Plan { since: tick, ..Default::default() });
        let mut severity = 0.0;
        if self.b(h).is_some() {
            let i = slot(h);
            let g = self.buildings[i].grid();
            let n = g.nx * g.nz * g.floors;
            p.left = (0..n).map(|j| self.jobs(i, j).iter().enumerate().map(|(k, &v)| if k == 1 || k == 2 { 0 } else { v }).sum::<u32>()).sum::<u32>();
            let torn = self.scars.get(&(i as u32)).map_or(0, |s| s.iter().filter(|&&v| v > 3).count()) as f32 / n as f32;
            severity = ((1.0 - self.buildings[i].integrity()) * 1.4 + torn * 0.6).clamp(0.0, 1.0);
            // At most three years of twelve days for the houses of today, longer for giants.
            let size = (n as f32 / 400.0).sqrt().max(1.0);
            p.days = if torn == 0.0 && severity < 0.01 { 2.0 } else { (2.5 + 9.5 * severity) * size };
            p.total = p.left.max(1);
        }
        let first = (1.0 + 4.0 * severity).max(1.0 + heap as f32 / 30.0).min(5.0);
        if first > p.first {
            p.first = first;
            p.since = tick;
        }
        self.services.plans.insert(h, p);
    }

    /// Rubble leaves evenly over the days of the plan.
    fn heap_due(&self, h: Handle) -> bool {
        let Some(w) = self.services.waste.get(&h).filter(|w| w.left > 0) else { return false };
        let Some(p) = self.services.plans.get(&h) else { return true };
        let gone = (self.tick - p.since) as f32 / (p.first * 0.8 * self.cfg.day_ticks as f32);
        w.left as f32 >= w.total as f32 * (1.0 - gone)
    }

    /// Goods and wages for one job. Boards cost next to nothing, a new frame is the dearest.
    fn job_price(state: u8) -> (f32, f64) {
        match state {
            4 => (0.02, 0.2),
            2 | 5 => (0.0, 6.0),
            3 => (0.0, 2.0),
            6 => (2.0, 150.0),
            7 => (0.3, 25.0),
            10 => (0.5, 60.0),
            _ => (0.4, 35.0),
        }
    }
    /// What the rest of the repair costs.
    pub fn repair_cost(&self, i: usize) -> f64 {
        let g = self.buildings[i].grid();
        let price = self.cities.get(self.buildings[i].city.wrapping_sub(1) as usize).map_or(1.0, |c| c.price[MATERIALS]) as f64;
        (0..g.nx * g.nz * g.floors).flat_map(|j| self.jobs(i, j).into_iter().enumerate()).filter(|&(_, n)| n > 0).map(|(k, n)| {
            let (goods, wages) = Self::job_price(k as u8 + 2);
            n as f64 * (goods as f64 * price + wages)
        }).sum()
    }
    /// Who pays for the building and how much they have.
    pub fn owner(&self, i: usize) -> (Owner, f64) {
        let b = &self.buildings[i];
        if let Some(c) = (b.company as usize).checked_sub(1).and_then(|k| self.companies.get(k)).filter(|c| c.alive) {
            return (Owner::Company(b.company as usize - 1), c.cash.max(0.0));
        }
        let h = self.bh(i);
        if self.def(b).housing > 0 {
            let (mut n, mut sum) = (0, 0.0);
            for p in self.people.iter().filter(|p| p.alive && p.home == h && p.state != State::Corpse) {
                n += 1;
                sum += p.money.max(0.0);
            }
            if n > 0 {
                return (Owner::Residents, sum);
            }
        }
        (Owner::City, self.cities.get(b.city.wrapping_sub(1) as usize).map_or(0.0, |c| c.cash.max(0.0)))
    }
    /// The owner decides about the costly part: 1 at once, 2 bit by bit, 3 put off, with the days left to wait.
    /// Rubble, boards, order and wiring are never put off. Whoever cannot pay in time is helped by the city.
    pub fn decision(&self, i: usize) -> (u8, f32) {
        let Some(p) = self.services.plans.get(&self.bh(i)) else { return (1, 0.0) };
        let (owner, funds) = self.owner(i);
        let cost = self.repair_cost(i);
        let mood = (self.bh(i).wrapping_mul(2_654_435_761) ^ p.since.wrapping_mul(40_503)).rotate_left(11) % 100;
        let wait = p.first + p.days * (0.15 + mood as f32 * 0.002) - (self.tick - p.since) as f32 / self.cfg.day_ticks as f32;
        if owner != Owner::City && p.left >= p.total && wait > 0.0 && (funds < cost * 0.25 || mood < 20) {
            (3, wait)
        } else {
            (if funds >= cost { 1 } else { 2 }, 0.0)
        }
    }
    /// How much slower the owner's purse makes the work.
    pub fn pace(&self, i: usize) -> f32 {
        let (owner, funds) = self.owner(i);
        match owner {
            Owner::City => self.cities.get(self.buildings[i].city.wrapping_sub(1) as usize).map_or(1.0, |_| self.strain(self.buildings[i].city as usize - 1)),
            _ => (2.0 - 1.2 * funds / self.repair_cost(i).max(1.0)).clamp(0.8, 2.0) as f32,
        }
    }
    /// Takes the money from the owner; the city covers what is missing.
    fn owner_pays(&mut self, i: usize, amount: f64) {
        let (owner, funds) = self.owner(i);
        let paid = if owner == Owner::City { 0.0 } else { amount.min(funds) };
        match owner {
            Owner::Company(k) => {
                self.companies[k].cash -= paid;
                self.companies[k].spent += paid;
            }
            Owner::Residents if paid > 0.0 => {
                let (h, share) = (self.bh(i), paid / funds);
                for p in self.people.iter_mut().filter(|p| p.alive && p.home == h && p.state != State::Corpse && p.money > 0.0) {
                    p.money -= p.money * share;
                }
            }
            _ => {}
        }
        if amount > paid {
            self.city_pays(self.buildings[i].city, amount - paid);
        }
    }

    /// Poor cities rebuild slower: 0.8 with a full purse, up to 2 with an empty one.
    pub fn strain(&self, k: usize) -> f32 {
        let c = &self.cities[k];
        let purse = c.cash as f32 / (c.stats.people.max(50) as f32 * 60.0);
        (2.0 - 1.2 * purse).clamp(0.8, 2.0)
    }
    /// Days until the building is whole again.
    pub fn repair_days(&self, i: usize) -> f32 {
        let state = self.repair_state(i);
        let Some(p) = self.services.plans.get(&self.bh(i)).filter(|_| state != 0) else { return 0.0 };
        let gone = (self.tick - p.since) as f32 / self.cfg.day_ticks as f32;
        let first = if matches!(state, 1 | 4) { (p.first - gone).max(0.5) } else { 0.0 };
        first.max(self.decision(i).1) + p.days * p.left as f32 / p.total.max(1) as f32 * self.pace(i)
    }

    /// Temporary weatherproofing protects residents and essential civilian
    /// public services first. This never authorizes work in an unsafe site.
    fn urgent_boarding(&self, i: usize) -> bool {
        matches!(self.def(&self.buildings[i]).role, Role::Home | Role::Hospital | Role::School
            | Role::Fire | Role::ThermalPower | Role::NuclearPower)
    }

    fn board_materials(&self, i: usize) -> bool {
        self.cities.get(self.buildings[i].city.wrapping_sub(1) as usize)
            .is_some_and(|c| c.stock[MATERIALS] >= Self::job_price(4).0)
    }

    /// Jobs for the next shift and the pause after it.
    fn shift(&self, h: Handle) -> (u32, u32) {
        let i = slot(h);
        let day = self.cfg.day_ticks as f32;
        let Some(p) = self.services.plans.get(&h) else { return (6, day as u32) };
        if self.repair_state(i) == 4 {
            let g = self.buildings[i].grid();
            let open = (0..g.nx * g.nz * g.floors).filter(|&j| self.jobs(i, j)[2] > 0).count() as f32;
            let days = (p.first - (self.tick - p.since) as f32 / day).max(0.4);
            if self.urgent_boarding(i) {
                // A crew focuses its shift on closing the remaining openings,
                // but each bay still needs a worker, a walk and real materials.
                return (open.ceil().clamp(6.0, 48.0) as u32, (day * 0.05) as u32);
            }
            return ((open / (days * 2.0)).ceil().clamp(6.0, 24.0) as u32, (day * 0.3) as u32);
        }
        let days = p.days * self.pace(i);
        let quota = (p.total as f32 / days).ceil().max(4.0);
        // Furniture is quickly put in order, and a bulb is hung in minutes.
        let state = self.repair_state(i);
        if state == 3 {
            return (30, (day * 0.3) as u32);
        }
        let more = if state == 2 { 4.0 } else { 1.0 };
        ((quota * more) as u32, (days * quota / p.total as f32 * day) as u32)
    }

    /// The nearest bay with work, from the bottom up, and what to do there.
    fn next_job(&self, h: Handle, near: u16) -> Option<(u16, u8)> {
        let i = slot(h);
        self.b(h)?;
        if !self.needs_repair(i) {
            return None;
        }
        let state = self.repair_state(i);
        if state == 4 && !self.board_materials(i) { return None; }
        if state == 3 && self.buildings[i].fault == u32::MAX {
            let e = self.entry(i);
            return (!self.services.claims.contains(&(h, e))).then_some((e, 3));
        }
        let g = self.buildings[i].grid();
        let layer = g.nx * g.nz;
        let at = if near == OUTSIDE { self.entry(i) } else { near } as usize;
        (0..layer * g.floors)
            .filter(|&j| self.jobs(i, j)[state as usize - 2] > 0 && !self.services.claims.contains(&(h, j as u16)))
            .min_by_key(|&j| (j / layer, (j % g.nx).abs_diff(at % g.nx) + (j / g.nx % g.nz).abs_diff(at / g.nx % g.nz)))
            .map(|j| (j as u16, state))
    }
    /// The nearest littered bay.
    fn next_mess(&self, h: Handle) -> Option<u16> {
        let i = slot(h);
        self.b(h).filter(|_| self.safe(i))?;
        let works = self.services.works.get(&h);
        let s = self.scars.get(&(i as u32))?;
        let hp = self.buildings[i].damage.as_ref().map(|d| &d.hp);
        (0..s.len()).find(|&j| (s[j] & 3 > 1 || hp.is_some_and(|hp| hp[j] == 0) && s[j] != 0) && works.is_none_or(|w| w[j] & SWEPT == 0) && !self.services.claims.contains(&(h, j as u16))).map(|j| j as u16)
    }
    fn mark(&mut self, h: Handle, j: u16, bits: u8) {
        let n = self.buildings[slot(h)].grid();
        let n = n.nx * n.nz * n.floors;
        self.services.works.entry(h).or_insert_with(|| vec![0; n])[j as usize] |= bits;
        self.services.stale.insert(slot(h) as u32);
    }

    /// Ground floor bay next to the entrance.
    fn entry(&self, i: usize) -> u16 {
        let b = &self.buildings[i];
        let g = b.grid();
        let x = (((b.door.0 - g.x0) / g.sx).max(0.0) as usize).min(g.nx - 1);
        let z = (((b.door.1 - g.z0) / g.sz).max(0.0) as usize).min(g.nz - 1);
        (z * g.nx + x) as u16
    }
    /// Sends a worker through the building to a bay, or out of it.
    fn climb(&mut self, w: &mut Hand, h: Handle, to: u16) {
        let i = slot(h);
        let g = self.buildings[i].grid();
        let place = |j: u16| {
            let j = if j == OUTSIDE { self.entry(i) } else { j } as usize;
            ((j % g.nx) as f32 * g.sx, (j / (g.nx * g.nz)) as f32, (j / g.nx % g.nz) as f32 * g.sz)
        };
        let (a, b) = (place(w.bay), place(to));
        let door = if w.bay == OUTSIDE || to == OUTSIDE { 6.0 } else { 0.0 };
        // Stairs are never next to the bay itself.
        let way = door + (a.0 - b.0).abs() + (a.2 - b.2).abs() + (a.1 - b.1).abs() * 13.0 + if a.1 != b.1 { 8.0 } else { 0.0 };
        w.from = w.bay;
        w.bay = to;
        w.go = (way / (WALK * 0.85)).clamp(8.0, 700.0) as u16;
        w.step = if to == OUTSIDE { LEAVE } else { CLIMB };
        w.t = 0;
        self.hide(w.who, true);
        if to != OUTSIDE {
            self.services.claims.insert((h, to));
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
        self.buildings[i].floors >= 3 && matches!(self.repair_state(i), 6 | 7) && self.buildings[i].integrity() < 0.985
    }

    /// One finished job of a builder in one bay. False when the city could not supply it.
    fn fix(&mut self, h: Handle, j: u16, state: u8) -> bool {
        let i = slot(h);
        let k = self.buildings[i].city.wrapping_sub(1) as usize;
        if self.b(h).is_none() || k >= self.cities.len() {
            return false;
        }
        let (goods, wages) = if state == 3 && self.buildings[i].fault == u32::MAX { (1.0, 60.0) } else { Self::job_price(state) };
        if goods > 0.0 && self.cities[k].stock[MATERIALS] < goods {
            return false;
        }
        let goods = goods.min(self.cities[k].stock[MATERIALS]);
        let bill = wages + (goods * self.cities[k].price[MATERIALS]) as f64;
        self.owner_pays(i, bill);
        self.cities[k].stock[MATERIALS] -= goods;
        self.cities[k].market += bill;
        match state {
            2 => self.mark(h, j, TIDY | SWEPT),
            3 if self.buildings[i].fault == u32::MAX => self.buildings[i].fault = 0,
            3 => self.mark(h, j, BULB),
            _ => self.repair_bay(i, j as usize, state),
        }
        let left = if state == 3 || state == 4 { 0 } else { 1 };
        if let Some(p) = self.services.plans.get_mut(&h) {
            p.left = p.left.saturating_sub(left);
        }
        if self.repair_state(i) == 0 {
            self.services.plans.remove(&h);
            self.services.waste.remove(&h);
            self.services.works.remove(&h);
        }
        self.services.stale.insert(i as u32);
        true
    }

    /// Crews indoors when the game was saved start again from the door.
    pub fn restore_crews(&mut self) {
        let mut fleet = std::mem::take(&mut self.services.fleet);
        for t in &mut fleet {
            if t.phase==Work && matches!(t.duty,Medic|Morgue|Funeral) && t.step==CROWD_CARRY {
                // Only a short local carry path belongs in this stage.
                // Drop a stale cursor/invalid path rather than stranding a
                // real patient or interpreting these points as a car route.
                let valid=t.way.len()<=625
                    && (t.way.is_empty() && t.next==0 || (t.next as usize)<t.way.len())
                    && t.way.iter().all(|&(x,z)|x.is_finite()&&z.is_finite()&&self.map.at(x,z).is_some());
                if !valid {t.way.clear();t.next=0;t.timer=29;}
            }

            for w in t.crew.iter_mut().filter(|_| t.phase == Work && !matches!(t.step,EXITING_CAB|ABANDON_CAB)) {
                if w.step >= CLIMB || t.duty == Repair {
                    (w.step, w.carry) = (0, 0);
                    self.hide(w.who, false);
                    if let Some(c) = self.p_mut(w.who) {
                        (c.x, c.z) = t.aim;
                    }
                }
            }
        }
        self.services.fleet = fleet;
    }

    // ---- casualties ------------------------------------------------------------------------

    fn served(&self, city: u16, kinds: &[u8]) -> bool {
        self.cities.get(city.wrapping_sub(1) as usize).is_some_and(|c| {
            c.buildings.iter().any(|&j| kinds.contains(&self.buildings[j as usize].kind) && self.buildings[j as usize].progress >= 1.0)
        })
    }

    /// Queue-entry eligibility must match the neighbouring-hospital rule
    /// in dispatch. A visiting or outlying resident does not lose access
    /// to emergency treatment just because their home city has no hospital.
    fn reachable_hospital(&self, city: u16, at: (f32, f32), preferred: Option<u32>) -> bool {
        let Some(country) = self.countries_of_city(city) else { return false; };
        let nets: BTreeSet<_> = self.buildings.iter()
            .filter(|b| b.alive && b.kind == HOSPITAL && b.progress >= 1.0 && b.integrity() > 0.35
                && self.countries_of_city(b.city) == Some(country))
            .filter_map(|b| self.roads.net.get(b.access as usize).copied().filter(|&n| n != 0).map(|n| (country,n)))
            .collect();
        !nets.is_empty() && self.medical_road(city, at, preferred, &nets)
            .is_some_and(|r| nets.contains(&(country,self.roads.net[r as usize])))
    }

    /// Real, stationary people need their own ground space. This small
    /// local placement search is used only at a health-state transition
    /// (or for an overlapping legacy save), never for normal walking.
    fn prone_person(&self, i: usize) -> bool {
        let c = &self.people[i];
        c.alive && c.ride == Ride::Foot && matches!(c.state, State::Hurt | State::Corpse)
    }

    fn held_prone_person(&self, i: usize) -> bool {
        self.services.poses.get(&(i as u32)).is_some_and(|p| p.0 == pose::CARRIED)
            || self.services.fleet.iter().any(|t| {
                ((matches!(t.duty, Medic | Morgue | Funeral) && t.target == self.ph(i))
                    || (t.duty == Fire && t.load == self.ph(i)))
                    && t.crew.iter().any(|w| w.carry == STRETCHER)
            })
    }

    pub(crate) fn has_pending_body(&self, i: usize) -> bool {
        self.held_prone_person(i) || self.services.bodies.get(&self.ph(i)).is_some_and(|b|
            self.tick.saturating_sub(b.tick) < DAY*2
            && (b.violent || self.served(self.people[i].city, &[FUNERAL, HOSPITAL])))
    }

    /// Entrance passage and adjacent wall need room for the entire lying
    /// shape, not only its centre. The body rig is approximately 1.8m long.
    fn prone_doorways(&self, at: (f32, f32)) -> Vec<(f32, f32)> {
        let Some(cell) = self.map.at(at.0, at.1) else {return vec![];};
        let (cx, cz) = self.map.xz(cell);
        let mut lots = BTreeSet::new();
        for dz in -1..=1 {
            for dx in -1..=1 {
                if let Some(k) = self.map.idx(cx + dx, cz + dz) {
                    let lot = self.map.building[k];
                    if lot != 0 { lots.insert(lot as usize - 1); }
                }
            }
        }
        lots.into_iter().filter_map(|i| self.buildings.get(i))
            .filter(|b| b.alive && b.floors > 0)
            .map(|b| self.door_approach(b))
            .filter(|q| (q.0 - at.0).hypot(q.1 - at.1) < 8.0)
            .collect()
    }

    fn prone_samples(at: (f32,f32), heading: f32) -> [(f32,f32); 3] {
        let (s,c) = heading.sin_cos();
        [(at.0-s*0.9,at.1-c*0.9), at, (at.0+s*0.9,at.1+c*0.9)]
    }

    fn prone_blocks_door(at: (f32,f32), heading: f32, doors: &[(f32,f32)]) -> bool {
        Self::prone_samples(at, heading).iter().any(|p|
            doors.iter().any(|q| (p.0-q.0).hypot(p.1-q.1) < 1.1))
    }

    fn prone_overlap(a: (f32,f32), ah:f32, b:(f32,f32), bh:f32) -> bool {
        Self::prone_samples(a,ah).iter().any(|p| Self::prone_samples(b,bh).iter()
            .any(|q| (p.0-q.0).hypot(p.1-q.1) < 0.65))
    }

    /// Keep a casualty's physical position, body dispatch record and
    /// render heading in agreement. Do not move somebody being carried.
    pub(crate) fn settle_prone_person(&mut self, i: usize) {
        if !self.prone_person(i) || self.held_prone_person(i) { return; }
        let c = &self.people[i];
        let at = (c.x,c.z);
        let heading = c.heading;
        let doors = self.prone_doorways(at);
        // Rare transition. Cache neighbours only once; subsequent local
        // candidates need no city-wide scan or allocation.
        let nearby: Vec<_> = self.people.iter().enumerate().filter(|&(j,p)| {
            j != i && p.alive && p.ride == Ride::Foot &&
            matches!(p.state, State::Moving | State::Possessed | State::Duty | State::Hurt | State::Corpse) &&
            (p.x-at.0).abs() < 7.0 && (p.z-at.1).abs() < 7.0
        }).map(|(j,p)| ((p.x,p.z),p.heading,self.prone_person(j))).collect();
        let overlap = nearby.iter().any(|&(p,h,prone)| prone && Self::prone_overlap(at,heading,p,h));
        if !overlap && !Self::prone_blocks_door(at,heading,&doors) { return; }
        let clear = |point:(f32,f32), angle:f32| {
            if Self::prone_blocks_door(point,angle,&doors) { return false; }
            let samples = Self::prone_samples(point,angle);
            if samples.iter().any(|&p| !self.pedestrian_surface(i,p,false)
                || !self.pedestrian_clear(p,p) || self.pedestrian_roadway(p)) { return false; }
            // Reject candidates on the far side of a solid wall or across water.
            let mid=((at.0+point.0)*0.5,(at.1+point.1)*0.5);
            if !self.pedestrian_surface(i,mid,false) || !self.pedestrian_clear(mid,mid) {return false;}
            nearby.iter().all(|&(p,h,prone)| if prone { !Self::prone_overlap(point,angle,p,h) }
                else {samples.iter().all(|q| (p.0-q.0).hypot(p.1-q.1)>=0.65)})
        };
        let mut chosen = None;
        // Small, deterministic displacements; first prefer the original
        // direction, then a quarter turn on a narrow sidewalk.
        'rings: for radius in [0.0,0.75,1.2,1.65,2.1,2.6,3.2,4.0] {
            for k in 0..16 {
                let angle = heading + k as f32 * std::f32::consts::TAU / 16.0;
                let p=(at.0+radius*angle.sin(),at.1+radius*angle.cos());
                for h in [heading,heading+std::f32::consts::FRAC_PI_2] {
                    if clear(p,h) { chosen=Some((p,h)); break 'rings; }
                }
            }
        }
        if let Some((p,h))=chosen {
            let who=self.ph(i);
            let road=self.nearest_road(p.0,p.1).map(|r|r as u32);
            let c=&mut self.people[i];(c.x,c.z)=p;c.heading=h;
            if let Some(b)=self.services.bodies.get_mut(&who) {
                b.at=p;
                if let Some(road)=road { b.road=road; }
            }
            // Any next doorway user sees the adjusted position this tick.
            let old=self.map.at(at.0,at.1); if old!=self.map.at(p.0,p.1){ if let Some(k)=old { self.pedestrian_cells.cell_mut(k).retain(|&j| j as usize!=i); } }
            self.register_foot_exit(i);
        }
    }

    /// Repair stationary duplicates already present in a saved city. The
    /// candidate set is built once per 30 ticks; normal movement is untouched.
    pub(crate) fn settle_legacy_prone_people(&mut self) {
        let mut cells: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
        let mut prone:Vec<_>=self.movers.iter().map(|&i|i as usize)
            .filter(|&i| self.prone_person(i) && !self.held_prone_person(i)).collect();
        prone.sort_unstable();
        prone.dedup();
        for i in prone {
            let p=&self.people[i];let at=(p.x,p.z);let heading=p.heading;
            let Some(cell)=self.map.at(at.0,at.1) else {continue;};
            let (cx,cz)=self.map.xz(cell);
            let mut overlap=false;
            for dz in -1..=1 { for dx in -1..=1 {
                if let Some(ids)=self.map.idx(cx+dx,cz+dz).and_then(|k|cells.get(&k)){
                    overlap|=ids.iter().any(|&j| {
                        let q=&self.people[j];
                        Self::prone_overlap(at,heading,(q.x,q.z),q.heading)
                    });
                }
            }}
            if overlap || Self::prone_blocks_door(at,heading,&self.prone_doorways(at)) {
                self.settle_prone_person(i);
            }
            let p=&self.people[i];
            if let Some(k)=self.map.at(p.x,p.z) {cells.entry(k).or_default().push(i);}
        }
    }

    /// Too weak to walk: lies on the ground until help comes.
    pub fn collapse_person(&mut self, i: usize) {
        let c = &self.people[i];
        if !c.alive || c.health >= 0.45 || c.state != State::Moving
            || !(self.served(c.city, &[HOSPITAL]) || self.reachable_hospital(c.city,(c.x,c.z),None)) {
            return;
        }
        if !self.cancel_drive(i) { return; }
        self.part(i);
        self.release_lane(i);
        let wake = self.tick + 4000;
        let c = &mut self.people[i];
        c.state = State::Hurt;
        c.goal = 0;
        c.path.clear();
        c.ride = Ride::Foot;
        c.wake = wake;
        self.settle_prone_person(i);
    }

    pub fn report_death(&mut self, i: usize) {
        let c = &self.people[i];
        if self.services.bodies.len() >= 300 { return; }
        let place = self.b(c.place).filter(|_| c.state == State::Inside);
        let to_hospital = place.is_none_or(|b| b.damage.is_some());
        let at = place.map_or((c.x, c.z), |b| b.door);
        let Some(road) = place.map(|b| b.access).or_else(|| self.nearest_road(c.x, c.z).map(|r| r as u32)) else { return };
        if !(self.served(c.city, &[FUNERAL, HOSPITAL])
            || to_hospital && self.reachable_hospital(c.city,at,Some(road))) { return; }
        let violent=to_hospital;
        self.services.bodies.insert(self.ph(i), Body { city: c.city, at, road, violent, tick: self.tick });
    }

    fn set_free(&mut self, h: Handle) {
        if let Some(c) = self.p_mut(h).filter(|c| matches!(c.state, State::Duty | State::Transit | State::Hurt)) {
            c.state = State::Moving;
            c.goal = 0;
            c.path.clear();
        }
    }

    // ---- dispatch --------------------------------------------------------------------------

    /// An active load/scene has exclusive ownership. Empty failed trips
    /// no longer serve the patient, even if the crew cannot exit a blocked
    /// cab to complete abandonment. Their vehicles still count as traffic.
    fn claims_patient(t:&Trip)->bool {
        t.load>0||t.phase==Out||t.phase==Work&&t.step!=ABANDON_CAB
    }

    fn countries_of_city(&self,city:u16)->Option<u16>{
        self.cities.get(city.wrapping_sub(1) as usize).filter(|c|c.alive).map(|c|c.country)
    }

    /// Prefer local help at the actual incident site, not the visitor's
    /// registered home city. Keep the existing same-country service boundary.
    fn medical_city(&self,home:u16,site:u16)->u16{
        if self.countries_of_city(home).is_some_and(|c|self.countries_of_city(site)==Some(c)){site}else{home}
    }

    /// If the nearest street is a disconnected side road, choose another
    /// connected kerb within a short pedestrian approach of the same patient.
    /// Never dispatch along an invalid road cell or a foreign network.
    fn medical_road(&self,city:u16,at:(f32,f32),preferred:Option<u32>,nets:&BTreeSet<(u16,u16)>)->Option<u32>{
        let usable=|r:u32| self.roads.net.get(r as usize).is_some_and(|&n|n!=0);
        let cell=self.map.at(at.0,at.1)?;
        // Road connectivity guarantees that the van reaches the kerb, not
        // that its crew reaches the patient. A nearby road can be across an
        // unbridged river or a solid block. Keep the normal preferred kerb
        // whenever it is physically reachable on foot.
        let walkable=|r:u32|cell==r as usize||self.map.detour(cell,r as usize,1,2).is_some();
        let closest=preferred.filter(|&r|usable(r)).or_else(||self.nearest_road(at.0,at.1).map(|r|r as u32).filter(|&r|usable(r)));
        let nearest=closest.filter(|&r|walkable(r));
        let Some(country)=self.countries_of_city(city)else{return nearest;};
        if nearest.is_some_and(|r|nets.contains(&(country,self.roads.net[r as usize])))
            || nets.range((country,0)..=(country,u16::MAX)).next().is_none() {return nearest;}
        // Only retry nearby streets. Check candidates in distance order and
        // stop as soon as one has both an ambulance route and a walkable
        // approach; ordinary calls do not do this extra search.
        let (x,z)=self.map.xz(cell);
        let mut alternatives=Vec::<(f32,u32)>::new();
        for dz in -4..=4{for dx in -4..=4{
            let Some(r)=self.map.idx(x+dx,z+dz)else{continue;};
            if Some(r as u32)==closest||!nets.contains(&(country,self.roads.net[r])) {continue;}
            let q=self.map.center(r);
            let d=(q.0-at.0).hypot(q.1-at.1);
            if d<=48.0{alternatives.push((d,r as u32));}
        }}
        alternatives.sort_by(|a,b|a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        alternatives.into_iter().find_map(|(_,r)|walkable(r).then_some(r)).or(nearest)
    }

    /// One temporary result per actual building/floor, shared by all
    /// residents on that floor during a single service scan.
    fn needs_indoor_rescue_cached(&self,i:usize,cache:&mut BTreeMap<(Handle,u8),bool>)->bool {
        let Some(c)=self.people.get(i).filter(|p|self.indoor_rescue_candidate(i,p)) else {return false;};
        let Some(b)=self.b(c.place).filter(|b|b.damage.is_some()) else {return false;};
        let floor=self.assigned_indoor_floor(i,c.place);
        *cache.entry((c.place,floor)).or_insert_with(||!self.indoor_exit_open(b,floor))
    }

    /// Read-only city card status: 0 no active assignment, 1 en route,
    /// 2 crew at the site. Returning, boarding to depart and abandoned
    /// vehicles are not presented as crews currently working.
    pub(crate) fn municipal_cleanup_status(&self, id: Handle) -> u8 {
        self.services.fleet.iter().filter(|t| t.duty==Demolish && t.target==id)
            .map(|t| match t.phase {
                Out => 1,
                Work if t.step!=ABANDON_CAB => 2,
                _ => 0,
            }).max().unwrap_or(0)
    }

    fn dispatch(&mut self) {
        let day = (7.0..18.0).contains(&self.hour());
        let mut calls: Vec<(Duty, u16, Handle, u32, (f32, f32))> = vec![];
        let mut bases: BTreeMap<(u16, u8), Vec<Handle>> = BTreeMap::new();
        let mut later = vec![];
        self.reconcile_roadworks();
        // Dispatch compares component IDs across all its calls. Refresh
        // first so a later route query cannot renumber that snapshot.
        self.roads.ensure_current(&self.map);
        let road_calls = if day { self.roadwork_dispatch_calls() } else { Vec::new() };
        let road_cities:BTreeSet<_> = road_calls.iter().map(|c|c.0).collect();
        for (city,target,road,aim) in road_calls {
            calls.push((RoadBuild,city,target,road,aim));
        }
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
                if (matches!(b.kind, FIRE | HOSPITAL | DUMP | WAREHOUSE | BUILDERS | FUNERAL | CEMETERY | POLICE) || b.kind==CITY_HALL && road_cities.contains(&b.city)) && b.integrity() > 0.35 {
                    bases.entry((b.city, b.kind)).or_default().push(h);
                }
                let state = self.repair_state(i);
                let urgent = state == 4 && self.urgent_boarding(i);
                let materials = if state == 4 { self.board_materials(i) }
                    else { self.cities[b.city as usize - 1].stock[MATERIALS] >= 3.0 || matches!(state, 2 | 5) };
                if state > 1 && self.safe(i) && materials {
                    let here = self.services.fleet.iter().any(|t| t.duty == Repair && t.target == h && matches!(t.phase, Out | Work));
                    // A new broken window at a priority site does not wait for
                    // a slower general renovation's next scheduled shift.
                    if day && !here && (urgent || self.services.plans.get(&h).is_none_or(|p| self.tick >= p.due)) {
                        if state >= 5 && self.decision(i).0 == 3 {
                            later.push(h);
                        } else {
                            calls.push((Repair, b.city, h, b.access, b.door));
                        }
                    }
                    if here && self.needs_crane(i) {
                        calls.push((Crane, b.city, h, b.access, b.door));
                    }
                }
            }
        }
        // The owner thinks it over again in a few hours.
        for h in later {
            if let Some(p) = self.services.plans.get_mut(&h) {
                p.due = self.tick + self.cfg.day_ticks / 8;
            }
        }
        for (&h, w) in &self.services.waste {
            if day && self.heap_due(h) && self.b(h).is_none_or(|b| b.fire <= 0.0 && !self.condemned(slot(h)) && !self.unstable.contains(&(slot(h) as u32))) {
                calls.push((Haul, w.city, h, w.road, w.door));
                if w.left >= 8 && self.services.fleet.iter().any(|t| t.duty == Haul && t.target == h) {
                    calls.push((Loader, w.city, h, w.road, w.door));
                }
            }
        }
        // A road cell may serve several doors. A trip claims its own
        // patient, not every person near that road. Empty vehicles on the
        // way home must not keep their failed call reserved.
        let mut body_claims: BTreeSet<Handle> = self.services.fleet.iter()
            .filter(|t| matches!(t.duty, Morgue | Funeral) && Self::claims_patient(t))
            .map(|t| t.target).collect();
        // Emergency medical crews may help a neighbouring city on the same
        // road network within the same country.
        let mut hospitals = Vec::<(u16, Handle, u16, u16)>::new();
        for (&(city,kind),hs) in &bases {
            if kind!=HOSPITAL {continue;}
            let Some(country)=self.countries_of_city(city) else{continue;};
            for &h in hs {
                if let Some(net)=self.roads.net.get(self.buildings[slot(h)].access as usize).copied().filter(|&n|n!=0){
                    hospitals.push((city,h,country,net));
                }
            }
        }
        let medical_nets: BTreeSet<(u16,u16)> = hospitals.iter().map(|&(_,_,country,net)|(country,net)).collect();
        for (&h, b) in &self.services.bodies {
            if body_claims.contains(&h) { continue; }
            let at = self.p(h).filter(|p|p.state==State::Corpse).map_or(b.at,|p|(p.x,p.z));
            let road = if b.violent {
                self.medical_road(b.city,at,Some(b.road),&medical_nets)
            }else{
                Some(b.road).filter(|&r|self.roads.net.get(r as usize).is_some_and(|&n|n!=0))
                    .or_else(||self.nearest_road(at.0,at.1).map(|r|r as u32))
            };
            let hospital = self.countries_of_city(b.city).zip(road)
                .is_some_and(|(country,r)|medical_nets.contains(&(country,self.roads.net[r as usize])));
            if b.violent && hospital {
                if let Some(road)=road {
                    calls.push((Morgue,b.city,h,road,at));
                }
                // Hospital transport is preferred, but when no medical
                // pair can dispatch, a staffed local funeral service may
                // collect a still-visible body. The shared body claim set
                // prevents the later fallback from sending a second crew.
                if self.p(h).is_some_and(|p|p.state==State::Corpse) {
                    let local_road=Some(b.road).filter(|&r|self.roads.net.get(r as usize).is_some_and(|&n|n!=0))
                        .or_else(||self.nearest_road(at.0,at.1).map(|r|r as u32));
                    if let Some(road)=local_road {
                        calls.push((Funeral,b.city,h,road,at));
                    }
                }
            } else if let Some(road)=road {
                calls.push((Funeral,b.city,h,road,at));
            }
        }
        // A rescue request belongs to a physical building, not each
        // resident separately. Visitors can be in a different city.
        let mut assistance=BTreeSet::<Handle>::new();
        let mut called_fire:BTreeSet<Handle>=calls.iter().filter(|c|c.0==Fire).map(|c|c.2).collect();
        let mut staff: BTreeMap<Handle, Vec<Handle>> = BTreeMap::new();
        let mut route_cache=BTreeMap::new();
        for (i, c) in self.people.iter().enumerate() {
            if !c.alive {
                continue;
            }
            let trapped=c.state==State::Inside&&self.needs_indoor_rescue_cached(i,&mut route_cache);
            // Service crews are real workers at the base, not employees
            // still walking in or leaving / waiting for an unavailable exit.
            if c.state == State::Inside && c.place == c.job && c.act == Act::Work && c.health >= 0.6
                && !trapped && !self.indoor_journeys.contains_key(&self.ph(i)) {
                if let Some(b) = self.b(c.job) {
                    if matches!(b.kind, FIRE | HOSPITAL | DUMP | WAREHOUSE | BUILDERS | FUNERAL | POLICE) || b.kind==CITY_HALL && road_cities.contains(&b.city) {
                        staff.entry(c.job).or_default().push(self.ph(i));
                    }
                }
            }
            if c.state == State::Hurt && self.medic_needed(self.ph(i)) {
                let site=self.map.at(c.x,c.z).map_or(0,|r|self.map.city[r]);
                let city=self.medical_city(c.city,site);
                if let Some(r) = self.medical_road(city,(c.x,c.z),None,&medical_nets) {
                    calls.push((Medic, city, self.ph(i), r, (c.x, c.z)));
                }
            } else if trapped {
                if let Some(b)=self.b(c.place).filter(|b|b.city!=0) {
                    assistance.insert(c.place);
                    if called_fire.insert(c.place) {
                        calls.push((Fire,b.city,c.place,b.access,b.door));
                    }
                }
            } else if c.state == State::Inside && c.health < 0.45 {
                if let Some(b) = self.b(c.place).filter(|b| b.kind != HOSPITAL) {
                    // Firefighters bring people out of ruins, the ambulance waits outside.
                    let trapped = b.damage.is_some() && b.integrity() < 0.97;
                    let (duty, target) = if trapped { (Fire, c.place) } else { (Medic, self.ph(i)) };
                    if trapped {
                        called_fire.insert(target);
                        calls.push((duty,c.city,target,b.access,b.door));
                    } else {
                        let city=self.medical_city(c.city,b.city);
                        if let Some(road)=self.medical_road(city,b.door,Some(b.access),&medical_nets) {
                            calls.push((duty,city,target,road,b.door));
                        }
                    }
                }
            }
        }
        // Live patients take priority over transport of bodies. Within the
        // medical queue select by severity, then waiting age, not person slot.
        // Keep essential-building weatherproofing priority and other duties.
        calls.sort_by_cached_key(|c| {
            let (priority,age)=match c.0 {
                Medic => self.p(c.2).map_or((100, u32::MAX),|p|((p.health.clamp(0.0,1.0)*100.0) as u32,p.wake)),
                Morgue | Funeral => (0,self.services.bodies.get(&c.2).map_or(u32::MAX,|b|b.tick)),
                Repair if self.repair_state(slot(c.2))==4&&self.urgent_boarding(slot(c.2)) => (0,0),
                _ => (1,0),
            };
            (c.0,priority,age)
        });
        let mut running: BTreeMap<(Duty, Handle), usize> = BTreeMap::new();
        let mut streets: BTreeMap<(Duty, u16), usize> = BTreeMap::new();
        for t in &self.services.fleet {
            let retryable=matches!(t.duty,Medic|Morgue|Funeral)
                || t.duty==Fire && assistance.contains(&t.target);
            // A municipal cleanup vehicle on its way back, unloading, or
            // stopped while its crew exits a blocked cab no longer works on
            // the site. Retrying that outstanding job must not depend on the
            // eventual success of the blocked cab exit. All those vehicles
            // still count toward street capacity and gate occupancy.
            let inactive_cleanup=t.duty==Demolish && (matches!(t.phase,Back|Unload) || t.phase==Work&&t.step==ABANDON_CAB);
            if (!retryable || Self::claims_patient(t)) && !inactive_cleanup {
                *running.entry((t.duty, t.target)).or_default() += 1;
            }
            *streets.entry((t.duty, self.b(t.base).map_or(0, |b| b.city))).or_default() += 1;
        }
        let mut sent = 0;
        // One vehicle at a time through every gate.
        let mut gates: BTreeSet<Handle> = BTreeSet::new();
        for t in &self.services.fleet {
            let door = self.b(t.base).map_or((0.0, 0.0), |b| b.door);
            if (t.x - door.0).hypot(t.z - door.1) < 16.0 {
                gates.insert(t.base);
            }
        }
        for (duty, city, target, road, aim) in calls {
            if sent >= 8 {
                break;
            }
            if duty==RoadBuild && self.services.fleet.iter().any(|t|t.duty==RoadBuild
                && matches!(t.phase,Out|Work) && t.step!=ABANDON_CAB
                && self.b(t.base).is_some_and(|b|b.city==city)) { continue; }
            let most = match duty {
                Fire if assistance.contains(&target) && self.b(target).is_some_and(|b|b.fire<=0.0) => 1,
                Fire => 2,
                Haul => self.services.waste.get(&target).map_or(0, |w| w.left.div_ceil(CAPACITY).min(2) as usize),
                _ => 1,
            };
            let now = running.entry((duty, target)).or_default();
            if *now >= most {
                continue;
            }
            let Some(net) = self.roads.net.get(road as usize).copied().filter(|&n| n!=0) else{continue;};
            if matches!(duty,Morgue|Funeral) && body_claims.contains(&target) || duty == Funeral && !bases.contains_key(&(city, CEMETERY)) {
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
                RoadBuild => (&[BUILDERS, CITY_HALL], 2),
            };
            let (rx, rz) = self.map.xz(road as usize);
            // More vehicles than this only jam the streets. Account to the
            // city that actually sends the crew, including mutual aid.
            let limit = |city| match duty {
                Fire | Haul | Repair => 5,
                Medic | Supply => 4,
                Loader => 3,
                Funeral | RoadBuild => 1,
                _ => 2,
            } * kinds.iter().filter_map(|&k| bases.get(&(city,k))).map(Vec::len).max().unwrap_or(1);
            let eligible = |h:Handle| {
                let b=&self.buildings[slot(h)];
                // Person and building handles live in separate arenas. Their
                // numbers can match without the patient being the hospital.
                (matches!(duty,Medic|Morgue|Funeral|RoadBuild)||h!=target)
                    && !gates.contains(&h) && staff.get(&h).is_some_and(|s| {
                        let minimum = if matches!(duty,Medic|Morgue|Funeral|RoadBuild) { 2 } else { 1 };
                        s.len() >= minimum
                    })
                    && streets.get(&(duty,b.city)).copied().unwrap_or(0)<limit(b.city)
            };
            let available = |h:Handle| eligible(h) && self.roads.net.get(self.buildings[slot(h)].access as usize)==Some(&net);
            let distance = |h:Handle| {
                let (x,z)=self.map.xz(self.buildings[slot(h)].access as usize);
                (x-rx).abs()+(z-rz).abs()
            };
            let base = if matches!(duty,Medic|Morgue) {
                let country=self.countries_of_city(city);
                hospitals.iter().copied()
                    .filter(|&(_,h,c,n)|Some(c)==country&&n==net&&available(h))
                    .min_by_key(|&(bc,h,_,_)|(bc!=city,distance(h)))
                    .map(|(_,h,_,_)|h)
            }else{
                kinds.iter().find_map(|&kind|bases.get(&(city,kind))?.iter().copied()
                    .filter(|&h|available(h)).min_by_key(|&h|distance(h)))
            };
            // The initial medical kerb was chosen from all completed
            // clinics, before the actual shift and gate capacity were known.
            // A clinic on that network may have no available pair while a
            // team on another nearby, walkable street is free. Re-evaluate
            // only an unassigned medical call, using the same eligibility
            // rules after previous calls in this scan have reserved crews.
            let (base,road) = if base.is_none() && matches!(duty,Medic|Morgue) {
                let country=self.countries_of_city(city);
                let staffed_nets:BTreeSet<_>=hospitals.iter().copied()
                    .filter(|&(_,h,c,_)|Some(c)==country&&eligible(h))
                    .map(|(_,_,c,n)|(c,n)).collect();
                if staffed_nets.is_empty() {continue;}
                let Some(alt)=self.medical_road(city,aim,Some(road),&staffed_nets) else{continue;};
                let Some(alt_net)=self.roads.net.get(alt as usize).copied().filter(|&n|n!=0&&n!=net) else{continue;};
                let (ax,az)=self.map.xz(alt as usize);
                let fallback=hospitals.iter().copied()
                    .filter(|&(_,h,c,n)|Some(c)==country&&n==alt_net&&eligible(h))
                    .min_by_key(|&(bc,h,_,_)|{
                        let (x,z)=self.map.xz(self.buildings[slot(h)].access as usize);
                        (bc!=city,(x-ax).abs()+(z-az).abs())
                    }).map(|(_,h,_,_)|h);
                (fallback,alt)
            } else {(base,road)};
            let Some(base)=base else{continue;};
            let out=streets.entry((duty,self.buildings[slot(base)].city)).or_default();
            *out += 1;
            *now += 1;
            if matches!(duty,Morgue|Funeral){body_claims.insert(target);}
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
            let start = self.site(self.buildings[slot(base)].access, self.buildings[slot(base)].door);
            let (door, out) = (start.at(9.5, 0.0), angle((-start.n.0, -start.n.1)));
            // Never dispatch a full truck for the last two pallets. Once
            // the site opens its entrance can become inaccessible to a
            // crew still trying to deliver surplus material.
            let mut load = if duty == Supply {
                let delivered = self.services.delivered.get(&target).copied().unwrap_or(0);
                self.pallets(slot(target)).saturating_sub(delivered).min(CAPACITY)
            } else { 0 };
            if duty == Repair {
                let now = self.tick;
                if self.services.plans.get(&target).is_none() {
                    self.plan(target);
                }
                let (jobs, pause) = self.shift(target);
                load = jobs;
                if let Some(p) = self.services.plans.get_mut(&target) {
                    p.due = now + pause;
                }
            }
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
                yaw: out,
                bay: 0,
                load,
                timer: 0,
                step: 0,
                rounds: 0,
                v: 0.0,
                wait: 0,
            };
            if duty==RoadBuild {t.road=self.roadwork_parking_access(road,aim);}
            self.drive_out(&mut t);
            self.services.fleet.push(t);
            sent += 1;
        }
    }

    /// Corners of the right-hand lane along a route, without its first cell.
    fn corners(&self, path: &[u32]) -> Vec<(f32, f32)> {
        (1..path.len()).map(|leg| self.corner(path, leg, LANE)).collect()
    }
    fn heading(&self, path: &[u32]) -> Option<(f32, f32)> {
        let (a, b) = (self.map.xz(*path.first()? as usize), self.map.xz(*path.get(1)? as usize));
        Some(((b.0 - a.0).signum() as f32, (b.1 - a.1).signum() as f32))
    }
    /// A van parked facing the wrong way must cross back through the
    /// outside lane during its U-turn. Move the bend along the *same*
    /// straight street if another occupied kerb bay intersects that swing.
    /// Every actual step still uses the ordinary vehicle/pedestrian sweeps.
    fn kerb_turn_offset(&self,t:&Trip,s:&Site,along:f32,nominal:f32)->f32{
        let from=(t.x,t.z);
        let mask=if s.d.0!=0.{0b1010}else{0b0101};
        let straight=|d:f32|{
            let p=s.at(0.,along+d);
            self.map.at(p.0,p.1).is_some_and(|k|self.map.road[k]&&self.map.road_mask(k)==mask)
        };
        // Include reserved arrivals: a second crew may still be pulling
        // in when the first one starts out. These bays are surveyed every
        // tick; no extrapolation of moving vehicles or save fields needed.
        let reach=Self::half(t.duty)+4.2+0.6; // longest parked chassis
        let occupied=|d:f32|self.services.bays.iter().any(|&(x,z)|{
            let (dx,dz)=(x-from.0,z-from.1);
            if dx.abs()<0.03 && dz.abs()<0.03{return false;}
            let forward=dx*s.d.0+dz*s.d.1;
            let lateral=(x-s.r.0)*s.n.0+(z-s.r.1)*s.n.1;
            (forward-d).abs()<=reach && lateral.abs()<=KERB+1.0
        });
        if !occupied(nominal){return nominal;}
        // Never extend the manoeuvre across a zebra, a corner, or a
        // dead end. Include both chassis ends, not only the turn centre.
        if !(0..=(nominal+Self::half(t.duty)).ceil() as usize).all(|k|straight(k as f32)){return nominal;}
        for i in 1..=8 {
            let d=nominal+i as f32*6.;
            if ![d-3.+Self::half(t.duty),d+Self::half(t.duty)].into_iter().all(straight){break;}
            if !occupied(d){return d;}
        }
        nominal
    }

    /// From the kerb into the lane and on; turns round only where the block cannot be circled.
    fn pull_out(&mut self, t: &Trip, from:u32, to: u32) -> Option<Vec<(f32, f32)>> {
        let f = { let (s, c) = t.yaw.sin_cos(); if s.abs() > c.abs() { (s.signum(), 0.0) } else { (0.0, c.signum()) } };
        let n = (-f.1, f.0);
        let s = Site { r: self.map.center(from as usize), n, d: f };
        let (out, along) = ((t.x - s.r.0) * n.0 + (t.z - s.r.1) * n.1, (t.x - s.r.0) * f.0 + (t.z - s.r.1) * f.1);
        let mut path = self.roads.route(&self.map, from as usize, to as usize)?;
        let length = |w: &World, p: &[u32]| p.windows(2).map(|q| { let (a, b) = (w.map.xz(q[0] as usize), w.map.xz(q[1] as usize)); (a.0 - b.0).abs() + (a.1 - b.1).abs() }).sum::<i32>();
        let back = |d: (f32, f32)| d.0 * f.0 + d.1 * f.1 < -0.5;
        let mut points = vec![(t.x, t.z), s.at(out, along + 2.0)];
        if path.len() > 1 && self.heading(&path).is_some_and(back) {
            let dir = crate::map::DIRS.iter().position(|d| (d.0 as f32, d.1 as f32) == f).unwrap_or(0);
            let mut c = from as usize;
            for _ in 0..30 {
                match self.map.step(c, dir).filter(|&j| self.map.road[j]) {
                    Some(j) => c = j,
                    None => break,
                }
                if self.map.road_mask(c).count_ones() > 2 {
                    break;
                }
            }
            let round = if c == from as usize { vec![] } else { self.roads.route(&self.map, c, to as usize).unwrap_or_default() };
            let fits = round.len() > 1 && !self.heading(&round).is_some_and(back) && length(self, &round) < length(self, &path) + 40;
            if fits {
                let straight = self.heading(&round) == Some(f);
                path = std::iter::once(from).chain(round.into_iter().skip(straight as usize)).collect();
            } else {
                let far=if out<1.0 {self.kerb_turn_offset(t,&s,along,12.)}else{6.};
                if out < 1.0 {
                    points.extend([s.at(LANE + 0.6, along + 8.0), s.at(LANE + 0.6, along + far)]);
                }
                points.extend([s.at(-LANE - 0.4, along + far), s.at(-LANE, along + far - 7.0)]);
                points.extend(self.corners(&path));
                return Some(points);
            }
        }
        let corners = self.corners(&path);
        if self.heading(&path) == Some(f) {
            let ahead = corners.first().map_or(20.0, |c| (c.0 - t.x) * f.0 + (c.1 - t.z) * f.1);
            if ahead > 5.0 {
                points.push(s.at(LANE, along + (ahead - 4.0).min(9.0)));
            }
        } else if path.len() > 1 {
            // The street bends right here.
            points = vec![(t.x, t.z), self.corner(&path, 0, LANE)];
        }
        points.extend(corners);
        Some(points)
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
    /// The roadwork queue tail is validated before a saved active road
    /// van is used by the ordinary service scheduler. Older duties keep
    /// their existing save handling and ordinals.
    pub fn validate_roadwork_trips(&self)->Result<(), &'static str>{
        let cells=self.map.road.len();
        let bound=self.map.n as f32*crate::map::CELL;
        let point=|(x,z):(f32,f32)|x.is_finite()&&z.is_finite()
            && x>=-2.0*crate::map::CELL && z>=-2.0*crate::map::CELL
            && x<=bound+2.0*crate::map::CELL && z<=bound+2.0*crate::map::CELL;
        for t in self.services.fleet.iter().filter(|t|t.duty==RoadBuild){
            if t.road as usize>=cells || t.target==0 || t.target as usize>cells
                || t.bay as usize>=BAYS.len() || !point((t.x,t.z)) || !point(t.aim)
                || !t.yaw.is_finite() || t.way.len()>u16::MAX as usize
                || t.next as usize>t.way.len() || t.way.iter().any(|&p|!point(p))
                || t.base==0 || slot(t.base)>=self.buildings.len() || t.crew.len()>2
                || t.crew.iter().any(|w|w.who==0||slot(w.who)>=self.people.len()||w.step>1||w.carry!=0)
                || t.rounds>ROADWORK_MAX_ROUNDS || t.load!=0 {
                return Err("invalid street construction crew");
            }
        }
        Ok(())
    }
    /// A street extension typically starts at a dead end. Face the van
    /// parallel to that existing road, not across its unbuilt continuation.
    fn roadwork_parking_access(&self, road:u32, aim:(f32,f32))->u32 {
        let k=road as usize;
        let (x,z)=self.map.xz(k);
        let net=self.roads.net.get(k).copied().unwrap_or(0);
        let mut best:Option<(f32,u32)>=None;
        for dz in -2..=2 {for dx in -2..=2 {
            let Some(i)=self.map.idx(x+dx,z+dz)else{continue;};
            if !self.map.road[i] || self.roads.net.get(i)!=Some(&net) {continue;}
            let mask=self.map.road_mask(i);
            if mask==0 || mask&0b1010!=0 && mask&0b0101!=0 {continue;}
            let (a,b)=self.map.center(i);
            let score=(a-aim.0).hypot(b-aim.1);
            if best.is_none_or(|v|score<v.0){best=Some((score,i as u32));}
        }}
        best.map_or(road,|v|v.1)
    }
    fn trip_site(&self, t:&Trip) -> Site {
        if t.duty!=RoadBuild { return self.site(t.road,t.aim); }
        let r=self.map.center(t.road as usize);
        let mask=self.map.road_mask(t.road as usize);
        let along_x=mask&0b1010!=0;
        let along_z=mask&0b0101!=0;
        if along_x==along_z {return self.site(t.road,t.aim);}
        let n=if along_x {(0.0,if t.aim.1<r.1 {-1.0}else{1.0})}
              else {(if t.aim.0<r.0 {-1.0}else{1.0},0.0)};
        Site{r,n,d:(n.1,-n.0)}
    }
    fn drive_out(&mut self, t: &mut Trip) {
        let b = &self.buildings[slot(t.base)];
        let (from, door) = (b.access, b.door);
        let s = self.site(from, door);
        let path = self.roads.route(&self.map, from as usize, t.road as usize).unwrap_or_default();
        let mut points = vec![(t.x, t.z)];
        if (t.x - door.0).hypot(t.z - door.1) > 8.0 {
            // From the tipping place through the gate.
            points.push(s.at(9.5, 0.0));
        }
        if let Some(a) = self.heading(&path) {
            let sign = a.0 * s.d.0 + a.1 * s.d.1;
            if sign.abs() > 0.5 {
                points.extend([s.at(LANE * sign, 0.0), s.at(LANE * sign, sign * 4.5)]);
            } else {
                points.push((s.r.0 - a.1 * LANE, s.r.1 + a.0 * LANE));
            }
        } else {
            points.push(s.at(LANE, 0.0));
        }
        let mut corners = self.corners(&path);
        // The last stretch depends on the place at the kerb.
        corners.pop();
        points.extend(corners);
        t.way = smooth(&points);
        (t.phase, t.next, t.timer, t.step, t.v, t.wait) = (Out, 1, 0, 0, 0.0, 0);
        for h in &mut t.crew {
            (h.step, h.t, h.carry) = (0, 0, 0);
        }
    }

    /// Check the full footprint of a parking bay, not just its centre.
    /// Buildings have a 2.5m setback; an entrance canopy can project a
    /// further 1.2m. Do not use road junctions or make a bay over water.
    fn incident_bay_clear(&self, t: &Trip, s: &Site, p: (f32,f32), loader: bool) -> bool {
        let half = if loader { 2.1 } else { Self::half(t.duty).max(3.0) + 0.15 };
        let width = if loader { 1.15 } else { 1.45 };
        let tangent = if s.d.0.abs()>0.5 { 0b1010 } else { 0b0101 };
        for a in [-half,0.0,half] {
            for b in [-width,0.0,width] {
                let q=(p.0+s.d.0*a+s.n.0*b,p.1+s.d.1*a+s.n.1*b);
                let Some(cell)=self.map.at(q.0,q.1) else {return false;};
                if self.map.is_water(cell)&&!self.map.road[cell] {return false;}
                if self.map.road[cell] {
                    let mask=self.map.road_mask(cell);
                    // A car is parallel to the road; no parking across an
                    // intersecting road or its pedestrian crossing.
                    if mask&tangent==0 || mask&!tangent!=0 {return false;}
                } else if !loader {
                    return false;
                }
                if let Some(i)=self.map.building[cell].checked_sub(1) {
                    let b=&self.buildings[i as usize];
                    if b.alive&&b.floors>0 {
                        let x0=b.x as f32*crate::map::CELL+2.5;
                        let x1=(b.x as f32+b.w as f32)*crate::map::CELL-2.5;
                        let z0=b.z as f32*crate::map::CELL+2.5;
                        let z1=(b.z as f32+b.d as f32)*crate::map::CELL-2.5;
                        if q.0>=x0&&q.0<=x1&&q.1>=z0&&q.1<=z1 {return false;}
                        if (q.0-b.door.0).hypot(q.1-b.door.1)<2.7 {return false;}
                    }
                }
            }
        }
        let Some(cell)=self.map.at(p.0,p.1) else {return false;};
        let (x,z)=self.map.xz(cell);
        for dz in -1..=1{for dx in -1..=1{
            for &i in self.map.idx(x+dx,z+dz).and_then(|k|self.pedestrian_cells.get(&k)).into_iter().flatten(){
                let c=&self.people[i as usize];
                if c.alive&&c.ride==Ride::Foot&&matches!(c.state,State::Moving|State::Possessed|State::Duty){
                    let (x,z)=(c.x-p.0,c.z-p.1);
                    if (x*s.d.0+z*s.d.1).abs()<half+0.32&&(x*s.n.0+z*s.n.1).abs()<width+0.32{return false;}
                }
            }
        }}
        true
    }

    /// A free stopping point can still have a blocked approach: the cab
    /// slews sideways before it reaches the stopping bay. Test the ordinary
    /// entry curve against an already parked service body on this same kerb.
    fn medical_bay_approach_clear(&self,t:&Trip,s:&Site,along:f32,fwd:f32)->bool{
        if t.duty!=Medic || self.services.bays.is_empty(){return true;}
        let goal=s.at(KERB,along);
        let stationary:Vec<_>=self.services.cars.iter().filter(|c|c.id!=0&&c.id!=t.id
            &&(c.x-goal.0).hypot(c.z-goal.1)<23.
            && self.services.bays.iter().any(|&(x,z)|(c.x-x).abs()<0.03&&(c.z-z).abs()<0.03)).collect();
        if stationary.is_empty(){return true;}
        // Sample only the straight-lane portion entering this kerb; no
        // change to the live driving or admission checks for pedestrians.
        let entry=if fwd>0.{9.}else{12.};
        let path=smooth(&[s.at(LANE*fwd,along-fwd*(entry+8.)),s.at(LANE*fwd,along-fwd*entry),
            s.at(KERB,along-fwd*4.5),goal]);
        for w in path.windows(2){let(a,b)=(w[0],w[1]);let (dx,dz)=(b.0-a.0,b.1-a.1);
            let count=(dx.hypot(dz)/0.5).ceil().max(1.) as u32;
            if (0..=count).any(|k|{let f=k as f32/count as f32;
                let body=Self::service_body(t,(a.0+dx*f,a.1+dz*f),angle((dx,dz)));
                stationary.iter().any(|c|rectangle_gap(&body,c)<0.05)
            }){return false;}
        }
        true
    }

    /// Picks a free place at the kerb and draws the way into it.
    fn park(&mut self, t: &mut Trip, s: &Site) -> bool {
        let e = t.way.last().copied().unwrap_or((t.x, t.z));
        let run = (s.r.0 - e.0) * s.d.0 + (s.r.1 - e.1) * s.d.1;
        let fwd = if run < -6.0 { -1.0 } else { 1.0 };
        let along = |p: (f32, f32)| ((p.0 - e.0) * s.d.0 + (p.1 - e.1) * s.d.1) * fwd;
        let order: &[usize] = match (t.duty, fwd > 0.0) {
            (Medic | Morgue | Funeral | Police | Crane, true) => &[2, 1, 4, 3, 6, 5, 8, 7, 10, 9, 12, 11, 0],
            (Medic | Morgue | Funeral | Police | Crane, false) => &[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 0],
            // The entrance is the evacuation and access corridor; prefer
            // a nearby free bay on either side, then the central bay only
            // if it remains usable.
            (_, true) => &[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 0],
            (_, false) => &[2, 1, 4, 3, 6, 5, 8, 7, 10, 9, 12, 11, 0],
        };
        // Nobody blocks the gate of another crew.
        let city = self.buildings[slot(t.base)].city as usize - 1;
        let yards: Vec<(f32, f32)> = self.cities[city].buildings.iter().map(|&j| &self.buildings[j as usize])
            .filter(|b| matches!(b.kind, FIRE | HOSPITAL | DUMP | WAREHOUSE | BUILDERS | FUNERAL | CEMETERY | POLICE) && b.door != t.aim).map(|b| b.door).collect();
        let need = if t.wait > 150 { 3.0 } else { 9.0 };
        let loader=t.duty==Loader;
        let place_of=|b:usize| if loader {s.at(LOADER_APRON,-5.2)} else {s.at(KERB,BAYS[b])};
        let fits = |&&b: &&usize| {
            let p=place_of(b);
            !yards.iter().any(|y| (y.0-p.0).hypot(y.1-p.1)<9.0)
                && self.kerb_free(p) && along(p)>=need && self.incident_bay_clear(t,s,p,loader)
                && self.medical_bay_approach_clear(t,s,BAYS[b],fwd)
        };
        let Some(&bay) = (if loader { &[0usize][..] } else { order }).iter().find(fits) else { return false };
        t.bay = bay as u8;
        let b = if loader {-5.2} else {BAYS[bay]};
        let place = place_of(bay);
        let mut points = vec![(t.x, t.z)];
        points.extend(t.way.iter().skip(t.next as usize));
        let lane = s.at(LANE * fwd, b - fwd * if fwd > 0.0 { 9.0 } else { 12.0 });
        if along(lane) > 2.0 {
            points.push(lane);
        } else if points.len() > 1 && run.abs() > 6.0 {
            points.pop();
        }
        // All bodies, including the loader, reach the apron already
        // parallel; it must not rotate across a narrow sidewalk to work.
        points.push(s.at(if loader {LOADER_APRON}else{KERB},b-fwd*4.5));
        self.services.bays.push(place);
        points.push(place);
        t.way = smooth(&points);
        (t.next, t.step) = (1, 1);
        true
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
        // A remote bay may lie several road cells beyond the scene. Route
        // from the vehicle's real kerb cell, not the original call address.
        // Keep that address intact for services which have multiple rounds.
        let from=self.map.at(t.x,t.z).filter(|&r|self.map.road[r])
            .map(|r|r as u32).unwrap_or(t.road);
        let mut route=self.pull_out(t,from,to);
        // A manual road edit is normally rebuilt on the next 10th tick.
        // Retry once against the current graph before giving up this trip.
        if route.is_none() && self.roads.dirty {
            self.roads.rebuild(&self.map);
            route=self.pull_out(t,from,to);
        }
        let Some(mut points)=route else {
            // Without a real route, don't crash or invent a straight drive
            // home. Preserve any actual patient in the occupied cab until
            // everyone has a free physical exit, using the existing saved
            // interrupted-trip state.
            t.phase=Work;t.step=ABANDON_CAB;t.timer=0;t.v=0.0;t.wait=0;
            t.way.clear();t.next=0;
            return;
        };
        let s = self.site(to, door);
        if points.len() > 2 {
            points.pop();
        }
        let e = *points.last().expect("starts somewhere");
        let run = (s.r.0 - e.0) * s.d.0 + (s.r.1 - e.1) * s.d.1;
        if run.abs() > 7.0 {
            points.push(s.at(LANE * run.signum(), -run.signum() * 4.5));
        }
        points.extend([s.at(LANE * if run < 0.0 { -1.0 } else { 1.0 }, 0.0), s.at(9.5, 0.0)]);
        if open {
            // Straight onto the open ground.
            let (deep, side) = if kind == DUMP { (18.0 + (t.id / 2 % 2) as f32 * 9.0, (t.id % 2) as f32 * 3.4 - 1.7) } else { (16.0, 0.0) };
            points.push(s.at(deep, side));
        }
        t.way = smooth(&points);
        (t.phase, t.next, t.timer, t.v, t.wait) = (Back, 1, 0, 0.0, 0);
    }

    /// Half the length of a vehicle.
    pub fn half(duty: Duty) -> f32 {
        match duty {
            Fire | Haul | Supply | Crane => 4.2,
            Loader => 1.9,
            Demolish => 2.2,
            _ => 2.7,
        }
    }

    /// Physical chassis extents match the rendered models (not the longer
    /// braking margin). Transport models fit inside these dimensions;
    /// raised/loading animation stays separate from chassis collision.
    fn service_body(t: &Trip, at:(f32,f32), yaw:f32) -> Car {
        let (width,body_half)=match t.duty {
            Fire => (1.24,3.85),
            Medic | Morgue | Repair | RoadBuild => (1.21,2.73),
            Police => (0.97,2.35),
            Funeral => (0.97,2.8),
            Haul | Supply => (1.24,3.49),
            Crane => (1.25,4.18),
            Loader => (0.89,1.95),
            Demolish => (1.21,2.03),
        };
        let (sin,cos)=yaw.sin_cos();
        Car{x:at.0,z:at.1,sin,cos,half:Self::half(t.duty),width,body_half,id:t.id}
    }

    /// Check all of a movement or rotation, including the mid-pose.
    /// An old intersecting save may move only if it clears the overlap.
    fn service_body_blocked(&self,t:&Trip,from:(f32,f32),yaw:f32,to:(f32,f32),after:f32)->bool {
        let a=Self::service_body(t,from,yaw);
        let b=Self::service_body(t,to,after);
        let delta=(after-yaw+std::f32::consts::PI).rem_euclid(std::f32::consts::TAU)-std::f32::consts::PI;
        let m=Self::service_body(t,((from.0+to.0)*0.5,(from.1+to.1)*0.5),yaw+delta*0.5);
        let hits=|c:&Car|{
            let old=rectangle_gap(&a,c);
            let end=rectangle_gap(&b,c);
            let mid=rectangle_gap(&m,c);
            let minimum=old.min(0.);
            end<minimum-0.0001||mid<minimum-0.0001
        };
        if self.services.cars.iter().filter(|c|c.id!=t.id&&(c.x-from.0).abs()<12.0&&(c.z-from.1).abs()<12.0).any(hits){return true;}
        // The live road survey follows drivers. A parked or stranded
        // private car still has a chassis but may have no driver at all.
        // Look up only the cells intersecting the swept bounding box;
        // keep the same extents as a private car in survey().
        let r=a.body_half.hypot(a.width)+2.40;
        let cell=|x:f32|(x/crate::map::CELL).floor() as i32;
        for z in cell(from.1.min(to.1)-r)..=cell(from.1.max(to.1)+r) {
            for x in cell(from.0.min(to.0)-r)..=cell(from.0.max(to.0)+r) {
                if let Some(k)=self.map.idx(x,z) {
                    if self.traffic.stationary_at(k).any(|v|{
                        if v.x<from.0.min(to.0)-r || v.x>from.0.max(to.0)+r
                            || v.z<from.1.min(to.1)-r || v.z>from.1.max(to.1)+r{return false;}
                        let (sin,cos)=v.heading.sin_cos();
                        hits(&Car{x:v.x,z:v.z,sin,cos,half:2.2,width:0.94,body_half:2.2,id:0})
                    }){return true;}
                }
            }
        }
        false
    }

    fn site_turn(&self,t:&mut Trip,wanted:f32,speed:f32)->bool {
        let at=(t.x,t.z);
        let old=t.yaw; let mut after=old;
        turn(&mut after,wanted,speed);
        if self.service_body_blocked(t,at,old,at,after)||self.service_pedestrian_ahead(at,old,at,after,Self::half(t.duty)) {return false;}
        t.yaw=after;true
    }

    /// Older saves can already have a stopped trip with an explicit 1.8m
    /// lane waypoint. Rebuilding new routes alone won't move that vehicle.
    /// On a straight it can make a small, checked manoeuvre wholly inside
    /// its own lane around a *parked*, parallel service body. No changes to
    /// the destination, crew, kerb reservation, or save on loading.
    fn recover_kerb_lane(&self,t:&mut Trip)->bool{
        if t.wait<12 || t.v>0.06 || self.services.bays.is_empty(){return false;}
        let Some(&goal)=t.way.get(t.next as usize)else{return false;};
        let from=(t.x,t.z);
        let Some(cell)=self.map.at(t.x,t.z)else{return false;};
        let center=self.map.center(cell);
        let (ss,cc)=t.yaw.sin_cos();
        let f=if ss.abs()>0.995 {(ss.signum(),0.)}else if cc.abs()>0.995{(0.,cc.signum())}else{return false;};
        let right=(-f.1,f.0);
        let a=|p:(f32,f32)|(p.0-t.x)*f.0+(p.1-t.z)*f.1;
        let side=|p:(f32,f32)|(p.0-center.0)*right.0+(p.1-center.1)*right.1;
        // Don't reinterpret a parking turn, a cross-street, or a current
        // route that already gives the kerb its full required width.
        let old_lane=side(from);
        if (old_lane-1.8).abs()>0.06 || (side(goal)-old_lane).abs()>0.06{return false;}
        let mask=if f.0!=0. {0b1010} else {0b0101};
        let road=|p:(f32,f32)|self.map.at(p.0,p.1).is_some_and(|k|self.map.road[k]&&self.map.road_mask(k)==mask);
        if !road(from){return false;}
        let body=Self::service_body(t,from,t.yaw);
        let mut gap=f32::MAX;let mut past=0.0f32;
        // Multiple service engines can occupy adjacent bays. Pass the line
        // of parked bodies before easing back onto the saved continuation.
        for c in &self.services.cars{
            if c.id==0||c.id==t.id{continue;}
            let pos=(c.x,c.z);let along=a(pos);
            if along<=0.0||along>a(goal){continue;}
            if !self.services.bays.iter().any(|&q|(q.0-c.x).abs()<0.03&&(q.1-c.z).abs()<0.03){continue;}
            let parallel=(c.sin*f.0+c.cos*f.1).abs();
            if parallel<0.995{continue;}
            let turn=(c.sin*right.0+c.cos*right.1).abs();
            let width=c.width*parallel+c.body_half*turn;
            let margin=side(pos)-width-body.width;
            if margin<=LANE+0.07 || margin>=old_lane+0.06{continue;}
            let length=c.body_half*parallel+c.width*turn;
            gap=gap.min(along-length-body.body_half);
            past=past.max(along+length+body.body_half+1.0);
        }
        // A long chassis needs a gentler taper to keep even its rear
        // corners on its side of the centre line while changing offset.
        let taper=body.body_half.max(2.5);
        if gap>2.0 || gap< -0.25 || a(goal)<past+taper{return false;}
        let point=|d:f32,lane:f32|(from.0+f.0*d+right.0*(lane-old_lane),
                                      from.1+f.1*d+right.1*(lane-old_lane));
        // A crew never backs onto a crossing or clips the vehicle/people
        // behind it. If the rear isn't free the original jam limits stand.
        for k in 0..=((past+taper+2.0*body.body_half)/4.0).ceil() as usize{
            if !road(point(-body.body_half-1.2+k as f32*4.0,LANE)){return false;}
        }
        if gap<0.85{
            let held=t.wait;
            self.shift_to(t,point(-0.16,old_lane),0.16);
            t.v=0.;t.wait=t.wait.max(held);
            return true;
        }
        if t.way.len()>u16::MAX as usize-3{return false;}
        t.way.splice(t.next as usize..t.next as usize,[point(taper,LANE),point(past,LANE),point(past+taper,old_lane)]);
        t.wait=0;
        false
    }

    // A loaded older route can already be across the street, nose to the
    // occupied kerb halfway through its U-turn. Back along a short checked
    // arc, then ease onto the *original* return lane after the parked van.
    // No new state or relocation on load: the cab, passenger and both crew
    // move together, one ordinary collision-checked update at a time.
    fn recover_kerb_turn(&self,t:&mut Trip)->bool {
        if t.phase!=Back || t.duty!=Medic || t.load==0 || t.wait<24 || t.v>0.02 {return false;}
        let at=(t.x,t.z);
        let Some(cell)=self.map.at(t.x,t.z)else{return false;};
        let mask=self.map.road_mask(cell);
        let horiz=if mask==0b1010{true}else if mask==0b0101{false}else{return false;};
        let center=self.map.center(cell);
        let lng=|p:(f32,f32)|if horiz{p.0}else{p.1};
        let lat=|p:(f32,f32)|if horiz{p.1}else{p.0};
        let point=|a:f32,b:f32|if horiz{(a,b)}else{(b,a)};
        let dot=|p:(f32,f32),q:(f32,f32)|p.0*q.0+p.1*q.1;
        let facing=t.yaw.sin_cos();
        // Find the kerb in front of the cab. A moving vehicle or a van
        // stopped across a junction is not permission to alter the route.
        let Some(obs)=self.services.cars.iter().find(|c|{
            c.id!=0 && c.id!=t.id && lng((c.sin,c.cos)).abs()>0.995
                && (lng((c.x,c.z))-lng(at)).abs()<c.body_half+0.8
                && ((lat((c.x,c.z))-lat(center)).abs()-KERB).abs()<0.1
                && self.services.bays.iter().any(|&b|(c.x-b.0).abs()<0.03&&(c.z-b.1).abs()<0.03)
        })else{return false;};
        let n=(lat((obs.x,obs.z))-lat(center)).signum();
        let normal=point(0.,n);
        if dot(facing,normal)<0.60 || !(-3.3..=1.0).contains(&((lat(at)-lat(center))*n)){return false;}
        let start=t.next as usize;
        let Some((&first,rest))=t.way.get(start..).and_then(|w|w.split_first())else{return false;};
        if (lng(first)-lng(at)).abs()>2.5 || (lat(first)-lat(center))*n< -0.7{return false;}
        // Require the saved turn to feed a straight segment on this exact
        // right-hand lane. Retain that segment's endpoint and everything
        // after it; no reconstruction of a route through an intersection.
        let lane=lat(center)+n*LANE;
        let mut previous=first;let mut join=None;
        for (j,&p) in rest.iter().take(24).enumerate(){
            let delta=lng(p)-lng(previous);
            if delta.abs()>6. && (lat(previous)-lane).abs()<0.22 && (lat(p)-lane).abs()<0.22
                && (lng(p)-lng(at))*delta.signum()>14. {
                join=Some((start+j+1,delta.signum()));break;
            }
            if (lng(p)-lng(at)).abs()>15.{break;}
            previous=p;
        }
        let Some((end,dir))=join else{return false;};
        let forward=point(dir,0.);
        let road=|p:(f32,f32)|self.map.at(p.0,p.1).is_some_and(|k|self.map.road[k]&&self.map.road_mask(k)==mask);
        if !(-5..=16).all(|m|road(point(lng(at)+dir*m as f32,lat(center)))){return false;}
        if dot(facing,forward)<0.65{
            // Low-speed reverse steering. 3.2m minimum radius and 16cm
            // per tick; a pedestrian or occupied lane behind us still wins.
            let mut yaw=t.yaw;turn(&mut yaw,angle(forward),0.05);
            let change=(yaw-t.yaw+std::f32::consts::PI).rem_euclid(std::f32::consts::TAU)-std::f32::consts::PI;
            let (s,c)=(t.yaw+0.5*change).sin_cos();
            let to=(at.0-0.16*s,at.1-0.16*c);
            let b=Self::service_body(t,to,yaw);
            let span=b.body_half*lat((b.sin,b.cos)).abs()+b.width*lng((b.sin,b.cos)).abs();
            if (lat(to)-lat(center)).abs()+span>crate::map::CELL*0.5 || !road(to)
                || ![-1.5_f32,0.,1.5].into_iter().all(|k|self.private_curb_clear(to.0+b.sin*k,to.1+b.cos*k))
                || self.service_body_blocked(t,at,t.yaw,to,yaw)
                || self.service_pedestrian_ahead(at,t.yaw,to,yaw,Self::half(t.duty)) {
                t.wait=t.wait.saturating_add(1);return true;
            }
            (t.x,t.z,t.yaw,t.v)=(to.0,to.1,yaw,0.);
            return true;
        }
        let ease=point(lng(at)+dir*3.,lat(at)+n*1.15);
        let pass=point(lng(at)+dir*7.,lat(center)-n*0.3);
        let merge=point(lng(at)+dir*12.,lane);
        if t.way.len()>u16::MAX as usize-3{return false;}
        t.way.splice(start..end,[ease,pass,merge]);t.wait=0;false
    }

    /// Before crossing the near lane from a kerb, let an oncoming vehicle
    /// already travelling in that lane pass. A loaded trip from an older save
    /// may already have nosed out: ease back towards its recorded kerb on a
    /// short checked arc, never past it or through someone behind the cab.
    fn yield_kerb_departure(&self,t:&mut Trip)->bool {
        if t.phase!=Back || t.duty!=Medic || t.load==0 || t.next==0 || t.next>20 || t.way.len()<3{return false;}
        let (start,first)=(t.way[0],t.way[1]);
        let at=(t.x,t.z); if (at.0-start.0).hypot(at.1-start.1)>6.5{return false;}
        let Some(k)=self.map.at(start.0,start.1)else{return false;};
        let mask=self.map.road_mask(k);if !self.map.road[k]{return false;}
        let (a,b)=(first.0-start.0,first.1-start.1);
        let f=match mask{
            0b1010 if a.abs()>0.2 && b.abs()<0.015=>(a.signum(),0.),
            0b0101 if b.abs()>0.2 && a.abs()<0.015=>(0.,b.signum()),
            _=>return false,
        };
        let n=(-f.1,f.0);
        let center=self.map.center(k);
        let across=|p:(f32,f32)|(p.0-center.0)*n.0+(p.1-center.1)*n.1;
        // Distinguish the existing opposite-kerb manoeuvre from a
        // shorter near-kerb turn; a straight pull-out is not a conflict.
        let far_kerb=(across(start)+KERB).abs()<=0.12 && across(at)<=-0.8
            && t.way.iter().take(24).any(|&p|across(p)>0.5);
        // From the other kerb a U-turn must also merge into the oncoming
        // lane. Give actual through traffic priority while still at the
        // kerb, before a slow transverse turn can strand both cabs.
        let own_kerb=(across(start)-KERB).abs()<=0.12
            && (across(at)-KERB).abs()<0.15
            && (at.0-start.0).hypot(at.1-start.1)<=2.05
            && t.way.iter().take(24).any(|&p|across(p)< -0.5);
        if !far_kerb && !own_kerb {return false;}
        let street=|p:(f32,f32)|self.map.at(p.0,p.1).is_some_and(|c|self.map.road[c]&&self.map.road_mask(c)==mask);
        if !street(at){return false;}
        let conflict=self.services.cars.iter().any(|c|{
            if c.id==t.id || c.sin*f.0+c.cos*f.1> -0.98 || (across((c.x,c.z))+LANE).abs()>0.35{return false;}
            let along=(c.x-start.0)*f.0+(c.z-start.1)*f.1;
            // The road follower can cover ~40m while the slower cab merges;
            // release when the passing vehicle's rear has cleared the kerb.
            (-c.body_half-Self::half(t.duty)-1.0..=45.).contains(&along)
                && (0..=(along.abs()/4.).ceil() as u32).all(|j|street((start.0+f.0*along.signum()*j as f32*4., start.1+f.1*along.signum()*j as f32*4.)))
        });
        if !conflict{return false;}
        if own_kerb {t.v=0.;t.wait=t.wait.saturating_add(1);return true;}
        // A loaded older trip can already be partly in the lane. Follow
        // the short reverse arc tangent to the original kerb, not a lateral
        // jump or an in-place rotation. In kerb coordinates a circle
        // through (0,0) and (u,v) has radius (u²+v²)/(2v).
        let u=(at.0-start.0)*f.0+(at.1-start.1)*f.1;
        let v=(at.0-start.0)*n.0+(at.1-start.1)*n.1;
        let chord=u.hypot(v);
        if chord<0.001 {t.v=0.;t.next=1;t.wait=t.wait.saturating_add(1);return true;}
        if u<0. || v< -0.005 || v>u {return false;}
        let step=chord.min(0.16);
        let (lateral,longitudinal,tangent)=if v>0.001{
            let r=(u*u+v*v)/(2.*v);
            if r<2.8{return false;}
            let angle=2.*v.atan2(u);
            let next_angle=(angle-0.16/r).max(0.);
            // Use sin²(a/2) instead of 1-cos(a) on nearly straight arcs.
            // Look ahead along the reverse arc for the cab's heading, so
            // the outer chassis corner can clear the edge of the street.
            (2.*r*(0.5*next_angle).sin().powi(2),r*next_angle.sin(),(next_angle-0.85/r).max(0.))
        }else{(0.,(u-step).max(0.),0.)};
        t.v=0.; // Only stop the existing drive after accepting the manoeuvre.
        let next=(start.0+f.0*longitudinal+n.0*lateral,start.1+f.1*longitudinal+n.1*lateral);
        let (sn,cs)=tangent.sin_cos();
        let mut yaw=t.yaw;
        turn(&mut yaw,angle((f.0*cs+n.0*sn,f.1*cs+n.1*sn)),(0.4*step).min(0.055));
        // An old departure may already overhang the kerb. Permit a
        // corrective reverse only if its whole chassis moves back inwards.
        let edge=|p:(f32,f32),h:f32|{
            let body=Self::service_body(t,p,h);
            across(p).abs()+body.body_half*(body.sin*n.0+body.cos*n.1).abs()+body.width*(body.sin*f.0+body.cos*f.1).abs()
        };
        let limit=edge(at,t.yaw).max(crate::map::CELL*0.5);
        let mid=((at.0+next.0)*0.5,(at.1+next.1)*0.5);
        let dyaw=(yaw-t.yaw).sin().atan2((yaw-t.yaw).cos());
        if street(next) && edge(next,yaw)<=limit && edge(mid,t.yaw+0.5*dyaw)<=limit
            && !self.service_body_blocked(t,at,t.yaw,next,yaw)
            && !self.service_pedestrian_ahead(at,t.yaw,next,yaw,Self::half(t.duty)){
            (t.x,t.z,t.yaw)=(next.0,next.1,yaw);
            // Roll back only the already-travelled part of the first
            // departure; forward travel resumes through the same path.
            while t.next>1 {
                let prev=t.way[t.next as usize-1];
                if (prev.0-start.0)*f.0+(prev.1-start.1)*f.1<longitudinal{break;}
                t.next-=1;
            }
        }
        t.wait=t.wait.saturating_add(1);true
    }

    /// An older ambulance can already be partway into a parking curve
    /// obstructed by another stationary crew. Keep the cab exactly where it
    /// is and exchange only the remaining waypoints and the receiving bay.
    fn rebook_stalled_medical_bay(&mut self,t:&mut Trip) {
        if t.duty!=Medic || t.phase!=Out || t.step!=1 || t.load!=0 || t.wait<60 || t.wait%10!=0 || t.v>0.02 {return;}
        let s=self.trip_site(t);
        let at=(t.x,t.z);
        let Some(&old)=t.way.last() else{return;};
        let Some(&old_b)=BAYS.get(t.bay as usize) else{return;};
        let reserved=s.at(KERB,old_b);
        if (old.0-reserved.0).hypot(old.1-reserved.1)>0.05{return;}
        let (sin,cos)=t.yaw.sin_cos();
        let facing=sin*s.d.0+cos*s.d.1;
        if facing.abs()<0.96{return;}
        let fwd=facing.signum();
        let ahead=|p:(f32,f32)|((p.0-at.0)*s.d.0+(p.1-at.1)*s.d.1)*fwd;
        let lateral=(at.0-s.r.0)*s.n.0+(at.1-s.r.1)*s.n.1;
        if (lateral-LANE*fwd).abs()>0.8 || !(3.0..=18.).contains(&ahead(old)){return;}
        let parked=self.services.cars.iter().filter(|c|c.id!=0 && c.id!=t.id &&
            (c.sin*s.d.0+c.cos*s.d.1).abs()>0.99 && (c.x-at.0).hypot(c.z-at.1)<8. &&
            self.services.bays.iter().any(|&(x,z)|(x-c.x).abs()<0.03&&(z-c.z).abs()<0.03));
        // A pedestrian, a red light or an ordinary traffic queue is not a
        // reason to abandon the reservation. The existing parking curve
        // must actually lead into a stationary, parallel service body.
        if !parked.into_iter().any(|c|{
            let mut prev=at;
            for &p in t.way.iter().skip(t.next as usize) {
                let (dx,dz)=(p.0-prev.0,p.1-prev.1);
                let blocked=dx.hypot(dz)>0.001 &&
                   rectangle_gap(&Self::service_body(t,p,angle((dx,dz))),c)<0.;
                if blocked{return true;} prev=p;
            }
            false
        }){return;}
        let mask=if s.d.0!=0.{0b1010}else{0b0101};
        let road=|p:(f32,f32)|self.map.at(p.0,p.1).is_some_and(|k|self.map.road[k]&&self.map.road_mask(k)==mask);
        let here=(at.0-s.r.0)*s.d.0+(at.1-s.r.1)*s.d.1;
        let Some(base)=self.b(t.base)else{return;};
        let yards=&self.cities[base.city as usize-1].buildings;
        let candidate=BAYS.iter().enumerate().filter_map(|(bay,&b)|{
            let p=s.at(KERB,b);let d=ahead(p);
            if !(22.0..=54.).contains(&d) || !self.kerb_free(p) || !self.incident_bay_clear(t,&s,p,false)
                || yards.iter().map(|&j|&self.buildings[j as usize]).any(|b|
                    matches!(b.kind,FIRE|HOSPITAL|DUMP|WAREHOUSE|BUILDERS|FUNERAL|CEMETERY|POLICE)
                    && b.door!=t.aim && (b.door.0-p.0).hypot(b.door.1-p.1)<9.)
                || !self.medical_bay_approach_clear(t,&s,b,fwd)
                || !(0..=(d+3.).ceil() as i32).all(|k|road(s.at(0.,here+fwd*k as f32))){ return None; }
            Some((bay,b,d))
        }).min_by(|a,b|a.2.total_cmp(&b.2));
        if let Some((bay,b,_))=candidate {
            let dest=s.at(KERB,b);
            let lane=LANE*fwd;
            let way=smooth(&[at,s.at(lane,here+fwd*4.),s.at(lane,b-fwd*(if fwd>0.{9.}else{12.})),s.at(KERB,b-fwd*4.5),dest]);
            if let Some(i)=self.services.bays.iter().position(|&(x,z)|(x-old.0).abs()<0.03&&(z-old.1).abs()<0.03) {self.services.bays[i]=dest;}else{self.services.bays.push(dest);}
            t.bay=bay as u8;t.way=way;t.next=1;
        }
    }

    /// Drives along the way with inertia: slower into bends, never into anything. True at its end.
    fn steer(&mut self, t: &mut Trip, most: f32) -> bool {
        self.rebook_stalled_medical_bay(t);
        if self.yield_kerb_departure(t)||self.recover_kerb_lane(t)||self.recover_kerb_turn(t){return false;}
        let half = Self::half(t.duty);
        let reach = half + t.v * t.v / (2.0 * BRAKE) + 5.0;
        // What lies ahead: bends, the end of the way and other vehicles.
        let near: Vec<Car> = self.services.cars.iter().filter(|c| c.id != t.id && (c.x - t.x).abs() < reach + 8.0 && (c.z - t.z).abs() < reach + 8.0).copied().collect();
        let tight = t.wait > 60;
        // Locked in from all sides: crawls past instead of standing for hours.
        let squeeze = t.wait >= SQUEEZE;
        let mut top = most;
        let (mut at, mut s, mut last) = ((t.x, t.z), 0.0f32, None::<f32>);
        let mut free = f32::MAX;
        let emergency=matches!(t.duty,Fire|Medic|Police);
        let mut waiting_signal=false;
        let mut probe = 1.0f32;
        let here = self.map.at(t.x, t.z);
        // A long truck can have crossed the stop line several ticks
        // before its centre does. Finish that crossing on a phase change.
        let front = self.map.at(t.x + t.yaw.sin() * (half - 0.01), t.z + t.yaw.cos() * (half - 0.01));
        const PROBE_STEP: f32 = 1.2;
        for k in t.next as usize..t.way.len() {
            let p = t.way[k];
            let (dx, dz) = (p.0 - at.0, p.1 - at.1);
            let l = dx.hypot(dz);
            if l < 1e-3 {
                continue;
            }
            let to = dx.atan2(dz);
            if let Some(from) = last {
                let bend = ((to - from + std::f32::consts::PI).rem_euclid(std::f32::consts::TAU) - std::f32::consts::PI).abs();
                if bend > 0.02 {
                    // Sideways 3 m/s2 at most.
                    let v = (0.03 * l.max(0.5) / bend).sqrt().max(0.22);
                    top = top.min((v * v + 2.0 * BRAKE * s).sqrt());
                }
            }
            last = Some(to);
            while probe < s + l && free == f32::MAX && probe < reach {
                let q = (at.0 + dx / l * (probe - s), at.1 + dz / l * (probe - s));
                let hit = near.iter().any(|c| {
                    let ends = [c.half - 1.1, 0.0, 1.1 - c.half];
                    ends.iter().any(|e| (c.x + c.sin * e - q.0).hypot(c.z + c.cos * e - q.1) < if tight { 2.0 } else { 2.2 })
                });
                let cell = self.map.at(q.0, q.1).filter(|&c| probe >= half && Some(c) != here && self.map.road[c] && self.map.road_mask(c).count_ones() > 2);
                if let Some(c) = cell {
                    // Civilian construction, delivery and maintenance trucks
                    // obey the same signals. Emergency responders may proceed
                    // but still yield to other vehicles and pedestrians.
                    if !emergency && Some(c) != front && !self.approach_signal_open(c, (t.x, t.z)) {
                        // The previous sample, not the first one inside the
                        // junction, is the known-clear limit for the bumper.
                        free = (probe - half - PROBE_STEP).max(0.0);
                        waiting_signal=true;
                    }else if t.wait<200{
                        // One at a time over a crossing.
                        match self.services.crossings.get(&c) {
                            Some(&id) if id != t.id => free = (probe - half - 1.6).max(0.0),
                            None if probe < half + 3.0 + t.v * t.v / (2.0 * BRAKE) => {
                                self.services.crossings.insert(c, t.id);
                            }
                            _ => {}
                        }
                    }
                }
                if hit && free == f32::MAX && !(probe < half - 0.5 && tight) {
                    free = (probe - half - if tight { 0.0 } else { 0.4 }).max(0.0);
                }
                probe += PROBE_STEP;
            }
            s += l;
            at = p;
            if s > reach {
                break;
            }
        }
        if s <= reach {
            top = top.min((2.0 * BRAKE * s).sqrt().max(0.06));
        }
        // The final body clearance still applies when a long queue starts moving again.
        if waiting_signal{
            top=top.min((2.0*BRAKE*free).sqrt());
            if free<0.05{top=0.0;}
        }else if squeeze {
            top = top.min(0.4);
            free = free.min(1e6);
        } else if free < f32::MAX {
            top = top.min((2.0 * BRAKE * free).sqrt());
            if free < 0.05 {
                top = 0.0;
            }
        }
        let held = t.wait;
        t.wait = if waiting_signal||free == f32::MAX { t.wait.saturating_sub(4) } else if top < 0.05 { t.wait.saturating_add(1) } else { t.wait };
        t.v = if top > t.v { (t.v + PULL).min(top) } else { top.max(t.v - 2.0 * BRAKE) };
        if waiting_signal{t.v=t.v.min(free);}
        let mut left = t.v;
        let old = (t.x, t.z);
        let (next, yaw) = (t.next, t.yaw);
        while left > 0.0 {
            let Some(&p) = t.way.get(t.next as usize) else { break };
            let d = (p.0 - t.x).hypot(p.1 - t.z);
            if d <= left {
                (t.x, t.z) = p;
                left -= d;
                t.next += 1;
            } else {
                t.x += (p.0 - t.x) / d * left;
                t.z += (p.1 - t.z) / d * left;
                left = 0.0;
            }
        }
        // The rear axle follows the front one.
        let axle = half * 0.5;
        let mut look = axle;
        let mut front = (t.x, t.z);
        for &p in &t.way[(t.next as usize).min(t.way.len())..] {
            let d = (p.0 - front.0).hypot(p.1 - front.1);
            if d >= look {
                front = (front.0 + (p.0 - front.0) / d * look, front.1 + (p.1 - front.1) / d * look);
                break;
            }
            look -= d;
            front = p;
        }
        let rear = (old.0 - t.yaw.sin() * axle, old.1 - t.yaw.cos() * axle);
        let d = (front.0 - rear.0, front.1 - rear.1);
        if d.0.hypot(d.1) > axle {
            let most = ((t.x - old.0).hypot(t.z - old.1) * 0.4).min(0.12);
            turn(&mut t.yaw, angle(d), most);
        }
        // Nobody ever drives into anybody; only those who already touch may come apart.
        let body = |x: f32, z: f32, yaw: f32, half: f32| [-1.0, -0.33, 0.33, 1.0].map(|k| (x + yaw.sin() * k * (half - 1.1), z + yaw.cos() * k * (half - 1.1)));
        let gap = |a: [(f32, f32); 4], c: &Car| a.iter().flat_map(|p| [-1.0, -0.33, 0.33, 1.0].map(|k| (c.x + c.sin * k * (c.half - 1.1) - p.0).hypot(c.z + c.cos * k * (c.half - 1.1) - p.1))).fold(f32::MAX, f32::min);
        let (was, now) = (body(old.0, old.1, yaw, half), body(t.x, t.z, t.yaw, half));
        if self.service_pedestrian_ahead(old,yaw,(t.x,t.z),t.yaw,half) {
            (t.x,t.z,t.next,t.yaw,t.v)=(old.0,old.1,next,yaw,0.0);t.wait=held.saturating_add(1);return false;
        }
        // The frontier's low-speed crawl may use a smaller *extra* buffer
        // than the normal road follower. It must still stop for the exact
        // swept chassis, just as it stops for pedestrians above. Keep the
        // real wait growing while physically blocked so a saved trip can
        // eventually use its normal safe interruption instead of clipping.
        let frontier_crawl=self.frontier && squeeze && !waiting_signal;
        if self.service_body_blocked(t,old,yaw,(t.x,t.z),t.yaw) || !frontier_crawl && near.iter().any(|c| {
            let next = gap(now, c);
            next < 1.9 && next + 0.001 < gap(was, c)
        }) {
            (t.x, t.z, t.next, t.yaw, t.v) = (old.0, old.1, next, yaw, 0.0);
            t.wait = held.saturating_add(1);
            return false;
        }
        if squeeze&&!waiting_signal {
            if (t.x-old.0).hypot(t.z-old.1)>0.01 && near.iter().all(|c|gap(now,c)>=2.0){t.wait=0;}
            else if frontier_crawl{t.wait=SQUEEZE;}
            else{t.wait=held.saturating_add(1);}
        }
        t.next as usize >= t.way.len()
    }

    /// Slow site machinery moves only when its entire body and the
    /// pedestrians beside it have a clear swept path.
    fn shift_to(&self,t: &mut Trip, to: (f32, f32), speed: f32) -> bool {
        let from=(t.x,t.z);
        let (dx, dz) = (to.0 - t.x, to.1 - t.z);
        let d = dx.hypot(dz);
        if d<0.0001{return true;}
        let scale=speed.min(d)/d;
        let next=(t.x+dx*scale,t.z+dz*scale);
        if self.service_body_blocked(t,from,t.yaw,next,t.yaw)||self.service_pedestrian_ahead(from,t.yaw,next,t.yaw,Self::half(t.duty)) {
            t.wait=t.wait.saturating_add(1);return false;
        }
        (t.x,t.z)=next;t.wait=0;
        d<=speed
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

    /// A service vehicle right in front of a private car.
    pub(crate) fn blocked(&self, x: f32, z: f32, heading: (f32, f32)) -> bool {
        let l = heading.0.hypot(heading.1).max(1e-3);
        let (s, c) = (heading.0 / l, heading.1 / l);
        self.services.cars.iter().take_while(|o| o.id != 0).any(|o| {
            if (o.x - x).abs() > 12.0 || (o.z - z).abs() > 12.0 {
                return false;
            }
            let ends = [o.half - 1.0, 0.0, 1.0 - o.half];
            // Whoever is already touching drives on.
            !ends.iter().any(|e| (o.x + o.sin * e - x).hypot(o.z + o.cos * e - z) < 2.6) && ends.iter().any(|e| {
                let (dx, dz) = (o.x + o.sin * e - x, o.z + o.cos * e - z);
                let ahead = dx * s + dz * c;
                ahead > 0.5 && ahead < 6.5 && (dx * c - dz * s).abs() < 1.9
            })
        })
    }
    pub(crate) fn service_at_car(&self, x: f32, z: f32, heading: f32) -> bool {
        let (s, c) = heading.sin_cos();
        self.services.cars.iter().take_while(|o| o.id != 0)
            .filter(|o| (o.x - x).abs() < 9.0 && (o.z - z).abs() < 9.0)
            .any(|o| [-1.1, -0.363, 0.363, 1.1].iter().any(|k| {
                [-1.0, -0.33, 0.33, 1.0].iter().any(|e| {
                    let j = e * (o.half - 1.1);
                    (o.x + o.sin * j - x - s * k).hypot(o.z + o.cos * j - z - c * k) < 2.0
                })
            }))
    }

    /// Whether a private car would drive into a service vehicle with this step.
    pub(crate) fn collides(&self, from: (f32, f32), heading: f32, to: (f32, f32), yaw: f32) -> bool {
        self.services.cars.iter().take_while(|o| o.id != 0).any(|o| {
            if (o.x - to.0).abs() > 9.0 || (o.z - to.1).abs() > 9.0 {
                return false;
            }
            let gap = |p: (f32, f32), angle: f32| {
                let (s, c) = angle.sin_cos();
                [-1.1, -0.363, 0.363, 1.1].iter().flat_map(|k| {
                    [-1.0, -0.33, 0.33, 1.0].map(|e: f32| (o.x + o.sin * e * (o.half - 1.1) - p.0 - s * k).hypot(o.z + o.cos * e * (o.half - 1.1) - p.1 - c * k))
                }).fold(f32::MAX, f32::min)
            };
            let next = gap(to, yaw);
            next < 1.95 && next + 0.001 < gap(from, heading)
        })
    }
    /// update_services temporarily owns the fleet. The same live car survey
    /// must remain solid to crew who walk during that update (including their
    /// own truck), otherwise the empty fleet lets them walk through the cab.
    pub(crate) fn service_snapshot_clear(&self,from:(f32,f32),to:(f32,f32))->bool{
        if !self.services.walking_fleet{return true;}
        self.services.cars.iter().take_while(|c|c.id!=0).all(|c|{
            if (c.x-to.0).abs()>6.5||(c.z-to.1).abs()>6.5{return true;}
            let local=|p:(f32,f32)| {
                let(x,z)=(p.0-c.x,p.1-c.z);
                (x*c.cos-z*c.sin,x*c.sin+z*c.cos)
            };
            let half=c.half+0.32;
            let gap=|p:(f32,f32)|(p.0.abs()-1.55).max(p.1.abs()-half);
            let a=local(from);let b=local(to);let start=gap(a);let end=gap(b);
            !(end<0.0&&(start>=0.0||end<=start+0.00001)||start>=0.0&&end>=0.0&&crate::traffic::enters_car_rectangle(a,b,1.55,half))
        })
    }

    /// While the fleet is borrowed for an update, workers must use the
    /// same live snapshot as collision checks, not the temporarily empty
    /// World fleet. There are only a few service vehicles near a worker.
    pub(crate) fn service_walk_snapshot(&self,from:(f32,f32))->Vec<((f32,f32),f32,f32,f32)> {
        if !self.services.walking_fleet {return vec![];}
        self.services.cars.iter().take_while(|c|c.id!=0)
            .filter(|c|(c.x-from.0).abs()<10.0&&(c.z-from.1).abs()<10.0)
            .map(|c|((c.x,c.z),c.sin,c.cos,c.half+0.32)).collect()
    }

    /// The collision snapshot is transient. A loaded car must see the
    /// same trucks on its first step as it would in uninterrupted play.
    pub(crate) fn index_service_bodies(&mut self) {
        self.services.cars.clear();
        self.services.cars.extend(self.services.fleet.iter()
            .filter(|t| t.phase != Unload)
            .map(|t| Self::service_body(t, (t.x, t.z), t.yaw)));
    }

    /// Everything on wheels, service vehicles first.
    fn survey(&mut self, fleet: &[Trip]) {
        let mut cars = std::mem::take(&mut self.services.cars);
        cars.clear();
        for t in fleet.iter().filter(|t| t.phase != Unload) {
            cars.push(Self::service_body(t,(t.x,t.z),t.yaw));
        }
        if !cars.is_empty() {
            for &i in &self.movers {
                let c = &self.people[i as usize];
                if c.alive && c.state == State::Moving && c.ride != Ride::Foot {
                    let (sin, cos) = c.heading.sin_cos();
                    cars.push(Car { x: c.x, z: c.z, sin, cos, half: 2.2, width:0.94, body_half:2.2, id: 0 });
                }
            }
        }
        self.services.cars = cars;
        self.services.crossings.clear();
        for t in fleet.iter().filter(|t| matches!(t.phase, Out | Back)) {
            let l = Self::half(t.duty);
            for k in [0.0, l, -l] {
                if let Some(c) = self.map.at(t.x + t.yaw.sin() * k, t.z + t.yaw.cos() * k).filter(|&c| self.map.road[c] && self.map.road_mask(c).count_ones() > 2) {
                    self.services.crossings.entry(c).or_insert(t.id);
                }
            }
        }
    }
    fn kerb_free(&self, p: (f32, f32)) -> bool {
        self.services.bays.iter().all(|b| (b.0 - p.0).hypot(b.1 - p.1) > 11.0)
            && self.private_curb_clear(p.0, p.1)
    }

    /// Walks a worker; true on arrival.
    fn walk(&mut self, who: Handle, to: (f32, f32)) -> bool {
        let Some(c)=self.p(who) else{return true};let i=slot(who);let from=(c.x,c.z);
        // The service fleet is being updated while taken out of World. Private cars still have real clearance.
        let target=if (to.0-from.0).hypot(to.1-from.1)<6.0 {self.clear_walk_target(i,to,true)}else{to};
        let detour=self.service_walk_detour(i,target,true);
        let to=detour.unwrap_or(target);
        let(dx,dz)=(to.0-from.0,to.1-from.1);let d=dx.hypot(dz);
        if d<0.001 {
            if detour.is_none(){self.people[i].waited=0;return true;}
            return false;
        }
        let desired=(from.0+dx/d*WALK.min(d),from.1+dz/d*WALK.min(d));
        let signal_wait=!self.pedestrian_signal_open(from,desired);
        let next=self.pedestrian_step(i,desired,true).unwrap_or(from);
        let arrived=detour.is_none()&&(next.0-target.0).hypot(next.1-target.1)<0.04;
        let c=&mut self.people[i];
        if next!=from {c.heading=(next.0-from.0).atan2(next.1-from.1);(c.x,c.z)=next;}
        // A worker needs the same progress clock as other pedestrians.
        // Without it, a stationary civilian/parked car can keep the worker
        // alternating for hours and the stopped-car detour never activates.
        // A chosen detour remains eligible until the original path opens.
        if arrived{c.waited=0;}
        else if !signal_wait {
            if (next.0-to.0).hypot(next.1-to.1)<d-0.04 {
                if detour.is_none(){c.waited=c.waited.saturating_sub(1);}
            } else {
                c.waited=c.waited.saturating_add(1);
            }
        }
        arrived
    }
    fn cab_door(&self,t:&Trip,who:Handle,exit:bool)->Option<(f32,f32)>{
        let p=self.p(who)?;let i=slot(who);let(s,c)=t.yaw.sin_cos();
        let mut best=None::<(f32,(f32,f32))>;
        for along in [1.4f32,0.7,0.0,-0.7,-1.4]{
            for side in [-1.73f32,1.73] {
                let q=(t.x+s*along+c*side,t.z+c*along-s*side);
                // Boarding needs a free physical point just as leaving the cab does.
                if !self.foot_exit_clear(i,q){continue;}
                let score=if exit{(q.0-t.aim.0).hypot(q.1-t.aim.1)+along.abs()*0.15}else{(q.0-p.x).hypot(q.1-p.z)};
                if best.is_none_or(|old|score<old.0){best=Some((score,q));}
            }
        }
        best.map(|(_,q)|q)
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
        // Vehicles may stand facing either way.
        let fwd = if t.yaw.sin() * s.d.0 + t.yaw.cos() * s.d.1 < 0.0 { -1.0 } else { 1.0 };
        if !matches!(t.duty, Loader | Demolish) {
            self.site_turn(t,angle((s.d.0 * fwd, s.d.1 * fwd)),0.02);
        }
        let rear = s.at(KERB, bay - (Self::half(t.duty) + 0.6) * fwd);
        let gate = s.at(6.2, 0.0);
        let h = t.target;
        let mut crew = std::mem::take(&mut t.crew);
        let crew_size = crew.len();
        let done = match t.duty {
            RoadBuild => self.build_street(t,&mut crew),
            Haul => {
                t.load = (t.load + self.services.scoop.remove(&h).unwrap_or(0)).min(CAPACITY + 2);
                let mut held: u32 = crew.iter().filter(|w| w.carry != 0 || w.step >= CLIMB).map(|w| w.job.max(1) as u32).sum();
                for (k, w) in crew.iter_mut().enumerate() {
                    let side = k as f32 - 1.0;
                    w.t = w.t.saturating_add(1);
                    if w.step >= CLIMB && self.b(h).is_none() {
                        self.hide(w.who, false);
                        (w.step, w.carry) = (0, 0);
                    }
                    match w.step {
                        0 => {
                            let left = self.services.waste.get(&h).map_or(0, |x| x.left);
                            if left == 0 || t.load + held >= CAPACITY || t.timer>2400 {
                                continue;
                            }
                            // Most of the crew clears the storeys, one loads what fell outside.
                            if (k > 0 || crew_size == 1) && self.next_mess(h).is_some() {
                                if self.walk(w.who, gate) {
                                    let j = self.next_mess(h).expect("checked");
                                    w.bay = OUTSIDE;
                                    w.job = 2.min(CAPACITY - t.load - held) as u8;
                                    held += w.job as u32;
                                    self.climb(w, h, j);
                                }
                            } else if self.walk(w.who, s.at(6.3, -5.4 + side * 1.1)) {
                                self.face(w.who, s.at(8.0, -5.4 + side * 1.1));
                                (w.step, w.t) = (1, 0);
                            }
                        }
                        1 if w.t >= 30 => {
                            w.job = self.take_waste(h, 1) as u8;
                            w.carry = if w.job > 0 { RUBBLE } else { 0 };
                            held += w.job as u32;
                            w.step = if w.carry != 0 { 2 } else { 0 };
                            w.t=0;
                        }
                        CLIMB if w.t >= w.go => (w.step, w.t) = (BUSY, 0),
                        BUSY if w.t >= 90 => {
                            self.mark(h, w.bay, SWEPT);
                            w.job = self.take_waste(h, w.job as u32) as u8;
                            w.carry = if w.job > 0 { RUBBLE } else { 0 };
                            self.climb(w, h, OUTSIDE);
                        }
                        LEAVE if w.t >= w.go => {
                            self.hide(w.who, false);
                            if let Some(c) = self.p_mut(w.who) {
                                (c.x, c.z) = gate;
                            }
                            w.step = if w.carry != 0 { 2 } else { 0 };
                            w.t=0;
                        }
                        2 if w.t>650 => {
                            // If both loading approaches remain blocked, the
                            // worker puts the material back into the site's
                            // pending cleanup, never into a sealed truck.
                            if let Some(waste)=self.services.waste.get_mut(&h){waste.left=(waste.left+w.job as u32).min(waste.total);}
                            held=held.saturating_sub(w.job as u32);
                            (w.step,w.t,w.carry,w.job)=(0,0,0,0);
                        }
                        2 => {
                            // Use the side first. If a loader or crowd fills
                            // that apron, walk around the rear of the truck.
                            let target=if w.t>160 {s.at(KERB+side*0.35,bay-(Self::half(t.duty)+0.8)*fwd)}
                                else {s.at(KERB + 1.75, bay + side * 1.3)};
                            if self.walk(w.who, target) {
                                self.face(w.who, s.at(KERB, bay + side * 1.3));
                                (w.step, w.t) = (3, 0);
                            }
                        }
                        3 if w.t >= 7 => {
                            t.load += w.job as u32;
                            held = held.saturating_sub(w.job as u32);
                            (w.step, w.carry, w.job) = (0, 0, 0);
                        }
                        _ => {}
                    }
                }
                let busy = held > 0 || crew.iter().any(|w| w.step >= CLIMB);
                let left = self.services.waste.get(&h).map_or(0, |w| w.left) + self.services.scoop.get(&h).copied().unwrap_or(0);
                !busy && (t.load >= CAPACITY || t.timer>2400 || left == 0 && (t.load > 0 || t.timer > 20))
            }
            Loader => {
                // The loader works end-on at the corner of a truck, not
                // by rotating its entire chassis through the truck's side.
                // Keep its heading parallel to the street. It can reverse
                // along this apron between the heap and the loading point.
                let truck = self.services.ready.get(&h).copied();
                let face=(s.d.0*fwd,s.d.1*fwd);
                let to=if t.step==0 {s.at(LOADER_APRON,-5.2)}
                    else {s.at(LOADER_APRON,truck.unwrap_or(-4.0)-fwd*5.8)};
                let off = (angle(face) - t.yaw + std::f32::consts::PI).rem_euclid(std::f32::consts::TAU) - std::f32::consts::PI;
                if !self.shift_to(t, to, 0.14) {
                    t.timer = 0;
                } else if off.abs() > 0.02 {
                    if self.site_turn(t,angle(face),0.06){t.wait=0;}else{t.wait=t.wait.saturating_add(1);}
                    t.timer = 0;
                } else if truck.is_some() && t.timer > 20 {
                    if t.step == 0 {
                        // Leaves the storeys to those who clear them by hand.
                        let inside = self.next_mess(h).is_some();
                        let left = self.services.waste.get(&h).map_or(0, |w| w.left);
                        let n = if inside && left < 12 { 0 } else { self.take_waste(h, 2) };
                        if n > 0 {
                            (t.load, t.step, t.timer) = (n, 1, 0);
                        }
                    } else {
                        *self.services.scoop.entry(h).or_default() += t.load;
                        (t.load, t.step, t.timer) = (0, 0, 0);
                    }
                }
                // The operator stays in the cab.
                for w in &crew {
                    self.hide(w.who, true);
                }
                if t.wait>500 {
                    if let Some(w)=self.services.waste.get_mut(&h){w.left=(w.left+t.load).min(w.total);}
                    t.load=0;true
                }else{
                    t.load == 0 && (self.services.waste.get(&h).is_none_or(|w| w.left == 0) || t.timer > 700) || t.timer > 2500
                }
            }
            Supply => {
                let site = self.b(h).is_some_and(|b| b.progress < 1.0);
                // A finished or removed site (including an older save with
                // surplus cargo), or an unreachable unloading point, must
                // release the crew. Only pallets actually set down count.
                if !site || t.timer > SHIFT {
                    for hand in &mut crew {
                        if hand.carry == PLANKS { t.load += 1; }
                        (hand.step, hand.carry) = (0, 0);
                    }
                    t.crew = crew;
                    return true;
                }
                let mut busy = false;
                for (k, w) in crew.iter_mut().enumerate() {
                    let side = k as f32 - 1.0;
                    w.t += 1;
                    match w.step {
                        0 if t.load > 0 => {
                            if self.walk(w.who, (rear.0 + s.n.0 * side * 0.6, rear.1 + s.n.1 * side * 0.6)) && w.t > 8 {
                                t.load -= 1;
                                (w.step, w.t, w.carry) = (1, 0, PLANKS);
                            }
                        }
                        1 if self.walk(w.who, s.at(7.3, 3.2 + side * 0.8)) => {
                            *self.services.delivered.entry(h).or_default() += 1;
                            (w.step, w.carry, w.t) = (0, 0, 0);
                        }
                        _ => {}
                    }
                    busy |= w.step != 0;
                }
                let done = !busy && t.load == 0;
                self.services.shipments += done as u32;
                done
            }
            Repair => {
                // What is done in a shift is limited, so every job takes its time.
                let over = t.timer > SHIFT + 1500 || self.hour() > 20.0;
                let boards = self.b(h).is_some() && self.repair_state(slot(h)) == 4;
                let board_time: u16 = if self.b(h).is_some() && self.urgent_boarding(slot(h)) { 60 } else { 90 };
                let long = if boards { 90 } else { (SHIFT * crew_size as u32 / self.shift(h).0.max(1)).clamp(120, 900) as u16 };
                let mut busy = false;
                for (k, w) in crew.iter_mut().enumerate() {
                    let side = k as f32 - 1.5;
                    w.t = w.t.saturating_add(1);
                    if w.step >= CLIMB && (self.b(h).is_none() || !self.safe(slot(h))) {
                        self.hide(w.who, false);
                        (w.step, w.carry) = (0, 0);
                    }
                    match w.step {
                        0 if !over && t.load > 0 && self.next_job(h, OUTSIDE).is_some() => {
                            if self.walk(w.who, (rear.0 + s.n.0 * side * 0.6, rear.1 + s.n.1 * side * 0.6)) && w.t > 12 {
                                (w.step, w.t, w.carry) = (1, 0, PLANKS);
                            }
                        }
                        1 if w.t>500 => {
                            // Materials are not consumed until the worker
                            // actually arrives. Retry from the existing
                            // street position, or end the shift if it is late.
                            (w.step,w.t,w.carry)=(0,0,0);
                        }
                        1 if self.walk(w.who, gate) => {
                            w.bay = OUTSIDE;
                            match self.next_job(h, OUTSIDE).filter(|_| t.load > 0) {
                                Some((j, job)) => {
                                    t.load -= 1;
                                    w.job = job;
                                    self.climb(w, h, j);
                                }
                                None => (w.step, w.carry) = (0, 0),
                            }
                        }
                        CLIMB if w.t >= w.go => (w.step, w.t, w.carry) = (BUSY, 0, 0),
                        BUSY if w.t >= if w.job == 4 { board_time } else { long } => {
                            self.fix(h, w.bay, w.job);
                            self.services.claims.remove(&(h, w.bay));
                            // On to the next bay without going down for it.
                            match self.next_job(h, w.bay).filter(|_| t.load > 0 && !over) {
                                Some((j, job)) => {
                                    t.load -= 1;
                                    w.job = job;
                                    if j == w.bay {
                                        w.t = 0;
                                        self.services.claims.insert((h, j));
                                    } else {
                                        self.climb(w, h, j);
                                    }
                                }
                                None if self.b(h).is_some() => self.climb(w, h, OUTSIDE),
                                None => {}
                            }
                        }
                        LEAVE if w.t >= w.go => {
                            self.hide(w.who, false);
                            if let Some(c) = self.p_mut(w.who) {
                                (c.x, c.z) = gate;
                            }
                            (w.step, w.t) = (0, 0);
                        }
                        _ => {}
                    }
                    busy |= w.step != 0;
                }
                !busy && (t.load == 0 || over || t.timer > 20 && self.next_job(h, OUTSIDE).is_none())
            }
            Fire => {
                let burning = self.b(h).is_some_and(|b| b.fire > 0.0);
                let mut trapped=Vec::new();
                if t.timer%5==0 {
                    let mut search=false;
                    let mut route_cache=BTreeMap::new();
                    if self.b(h).is_some_and(|b| b.occupants>0) {
                        for (i,c) in self.people.iter().enumerate() {
                            if !c.alive || c.state!=State::Inside || c.place!=h {continue;}
                            if self.needs_indoor_rescue_cached(i,&mut route_cache) {
                                trapped.push(i);
                            } else if burning || c.health<0.45 {
                                search=true;
                            }
                        }
                    }
                    // Preserve the two scene flags between scans and across
                    // save/load. Bit 0 is the legacy interior search flag;
                    // bit 1 is exterior assistance for an inaccessible path.
                    t.step=(search as u8)|(((!trapped.is_empty()) as u8)<<1);
                }
                let waiting=t.step&1!=0;
                let assisting=t.step&2!=0;
                let mut staged=false;
                let mut busy = false;
                let alone = crew.len() == 1;
                for (k, w) in crew.iter_mut().enumerate() {
                    w.t = w.t.saturating_add(1);
                    let post = s.at(6.1, bay + (1.6 - k as f32 * 2.4) * fwd);
                    match w.step {
                        // If the ordinary route is unavailable, stay at a
                        // real exterior post. Do not send a worker through a
                        // missing floor or fabricate a path for a resident.
                        0 | 9 if assisting && !burning && !waiting => {
                            if self.walk(w.who,post) {
                                w.step=0;
                                staged=true;
                                self.face(w.who,s.at(12.0,0.0));
                            }
                        }
                        // Somebody always holds the hose; a single person takes turns at the hose and inside.
                        0 | 9 => {
                            let turn = k > 0 || alone && (!burning || w.step == 9 && w.t > 240);
                            if waiting && turn || burning && k == 1 {
                                (w.step, w.t) = (1, 0);
                            } else if self.walk(w.who, post) {
                                if burning && w.step == 0 {
                                    w.t = 0;
                                }
                                w.step = if burning { 9 } else { 0 };
                                self.face(w.who, s.at(12.0, 0.0));
                            }
                        }
                        1 => {
                            if self.b(h).is_none() {
                                w.step = 0;
                            } else if self.walk(w.who, gate) {
                                // One goes in with a hose, the others search the storeys.
                                let i = slot(h);
                                let g = self.buildings[i].grid();
                                let n = g.nx * g.nz * g.floors;
                                w.job = (burning && k == 1) as u8;
                                w.bay = OUTSIDE;
                                let j = if w.job == 1 { self.seat_of_fire(i) } else { self.rng.below(n) as u16 };
                                self.climb(w, h, j);
                            }
                        }
                        CLIMB | BUSY | LEAVE if self.b(h).is_none() => {
                            self.hide(w.who, false);
                            w.step = 0;
                        }
                        CLIMB if w.t >= w.go => (w.step, w.t) = (BUSY, 0),
                        BUSY if w.job == 1 && burning => {}
                        BUSY if w.t >= 30 => self.climb(w, h, OUTSIDE),
                        LEAVE if w.t >= w.go && t.timer % 5 == 0 => {
                            self.hide(w.who, false);
                            if let Some(c) = self.p_mut(w.who) {
                                (c.x, c.z) = gate;
                            }
                            w.step = 0;
                            // The occupants already have ordered routes through the building.
                            // Never spawn them directly on the kerb when the crew reaches the door.
                            self.evacuate_building(slot(h));
                        }
                        3 => {
                            let to = s.at(5.6, bay + (6.5 + k as f32 * 1.4) * fwd);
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
                    busy |= matches!(w.step, 1..=3) || w.step >= CLIMB;
                }
                // Request the actual resident's normal ordered evacuation,
                // once contact is possible at the exterior scene. The
                // resident route checker preserves an inaccessible journey
                // until the declared route is reopened.
                if assisting && staged && t.timer%5==0 {
                    for i in trapped {
                        if !self.indoor_journeys.get(&self.ph(i)).is_some_and(|j|j.phase==3) {
                            self.start_exit(i,0,Act::Shelter,true,0);
                        }
                    }
                }
                !burning && !busy && !waiting && !assisting && t.timer > 30
            }
            Medic | Morgue | Funeral => self.bearers(t, &mut crew, s, rear),
            Police => {
                for w in &crew {
                    if self.walk(w.who, s.at(KERB - 1.4, bay + 3.4 * fwd)) {
                        self.face(w.who, s.at(KERB - 1.4, bay + 20.0 * fwd));
                    }
                }
                t.timer > 200 && self.b(h).is_none_or(|b| b.fire <= 0.0)
            }
            Crane => {
                for (k, w) in crew.iter().enumerate() {
                    if k == 0 {
                        self.hide(w.who, true);
                    } else if self.walk(w.who, s.at(6.6, bay - 3.0)) {
                        self.face(w.who, s.at(9.0, 0.0));
                    }
                }
                let i = slot(h);
                let shift = self.services.shifts.contains(&h);
                let busy = self.b(h).is_some() && self.needs_crane(i) && (shift || t.timer < 60);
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
                    self.site_turn(t,angle(s.n),0.03);
                    for (k, w) in crew.iter().enumerate() {
                        if k == 0 {
                            self.hide(w.who, true);
                        } else if self.walk(w.who, s.at(3.2, 5.0)) {
                            self.face(w.who, s.at(9.0, 0.0));
                        }
                    }
                    // A scheduled civic demolition must not remove a floor
                    // underneath people waiting at a real door or stairwell.
                    if self.buildings[i].occupants>0 {
                        if t.timer % 50 == 10 {self.evacuate_building(i);}
                        false
                    } else {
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
            }
        };
        t.crew = crew;
        done
    }

    /// Two ordinary employees must actually approach and work beside the
    /// next reserved street cell. A blocked or interrupted job retries
    /// later; neither a missing van nor elapsed time creates roads.
    fn build_street(&mut self,t:&mut Trip,crew:&mut [Hand])->bool{
        let Some(city)=self.b(t.base).map(|b|b.city)else{return true;};
        if crew.len()<2 || t.timer>1250 || !self.roadwork_target_valid(city,t.target) {return true;}
        let Some(cell)=t.target.checked_sub(1).map(|v|v as usize)else{return true;};
        let at=self.map.center(cell);
        // Stand on opposite future pavements (outside the traffic lanes).
        let previous=(0..4).filter_map(|d|self.map.step(cell,d)).filter(|&r|self.map.road[r])
            .min_by(|&a,&b| {
                let distance=|r|{let q=self.map.center(r);(q.0-t.x).hypot(q.1-t.z)};
                distance(a).total_cmp(&distance(b)).then(a.cmp(&b))
            }).unwrap_or(t.road as usize);
        let origin=self.map.center(previous);
        let (dx,dz)=(at.0-origin.0,at.1-origin.1);
        let across=if dx.abs()>=dz.abs(){(0.0,4.5)}else{(4.5,0.0)};
        for (k,w) in crew.iter_mut().enumerate(){
            let side=if k%2==0{-1.0}else{1.0};
            let q=(at.0+across.0*side,at.1+across.1*side);
            if !self.p(w.who).is_some_and(|p|p.state==State::Duty&&p.health>=0.6){return true;}
            // Road builders must use physically clear outdoor paths,
            // never the indoor-lot shortcut used by some other jobs.
            self.walk_bearer(w.who,q);
            if self.p(w.who).is_some_and(|p|(p.x-q.0).hypot(p.z-q.1)<0.65){
                w.step=1;w.t=w.t.saturating_add(1);self.face(w.who,at);
            }else{w.step=0;w.t=0;}
        }
        if !crew.iter().all(|w|w.step==1&&w.t>=75){return false;}
        if !self.complete_roadwork(city,t.target){return true;}
        t.rounds=t.rounds.saturating_add(1);
        // Use the same parked road van for a compact street segment, rather
        // than consuming a long drive home after every few cells. Keep
        // the individual physical work timer, range and crew cap intact.
        if t.rounds>=ROADWORK_MAX_ROUNDS{return true;}
        let Some((_,next,_,_))=self.nearby_roadwork_call(city,(t.x,t.z),ROADWORK_MAX_WALK)else{return true;};
        t.target=next;t.timer=0;
        for w in crew{w.step=0;w.t=0;}
        false
    }
    fn roadwork_target_valid(&self,city:u16,target:u32)->bool{
        let Some(cell)=target.checked_sub(1).map(|n|n as usize)else{return false;};
        self.roadwork_contains(city,target) && self.map.city.get(cell)==Some(&city)
            && self.map.buildable(cell) && (0..4).filter_map(|d|self.map.step(cell,d)).any(|r|self.map.road[r])
    }

    /// A patient who is still weak is not a cancelled call just because
    /// they are leaving a building or have briefly stood up.
    fn medic_needed(&self, h: Handle) -> bool {
        self.p(h).is_some_and(|p| p.health > 0.0 && p.health < 0.55
            && matches!(p.state, State::Hurt | State::Inside | State::Moving)
            && !(p.state == State::Inside && self.b(p.place).is_some_and(|b| b.kind == HOSPITAL)))
    }

    /// Select two real, adjacent spaces around the casualty. Door stairs,
    /// building walls and parked cars can obstruct one of the sides. Do
    /// not count a distant replacement sidewalk waypoint as patient contact.
    fn bearer_points(&self, crew: &[Hand], at: (f32, f32), yaw: f32) -> Option<Vec<(f32, f32)>> {
        if crew.is_empty() { return None; }
        for r in [0.78_f32, 1.02, 1.24, 1.50, 1.60] {
            for k in [0.0_f32, 1.0, -1.0, 2.0, -2.0, 3.0, -3.0, 4.0] {
                let a = yaw + k * std::f32::consts::FRAC_PI_4;
                let (sin, cos) = a.sin_cos();
                let positions: Vec<_> = crew.iter().enumerate().map(|(j, _)| {
                    let sign = if j == 0 { 1.0 } else { -1.0 };
                    (at.0 + cos * r * sign, at.1 - sin * r * sign)
                }).collect();
                if crew.iter().zip(&positions).all(|(w, &q)| self.people.get(slot(w.who)).is_some()
                    && self.pedestrian_surface(slot(w.who), q, false)
                    // A clear pavement point can still be occupied by a
                    // civilian waiting at the entrance. Pick another real
                    // treatment position so the crew can reach contact.
                    && self.foot_exit_clear(slot(w.who), q)) {
                    return Some(positions);
                }
            }
        }
        None
    }

    /// Exact contact is required for fetching or loading. The ordinary
    /// worker walker can legitimately stop at a replacement waypoint.
    /// Live foot positions around a stretcher: never use partial endpoint
    /// checks to decide whether its centre can cross a stationary queue.
    fn medical_feet(&self,at:(f32,f32),radius:f32,ignore:&[Handle])->Vec<(f32,f32)>{
        let Some(k)=self.map.at(at.0,at.1)else{return vec![];};
        let (cx,cz)=self.map.xz(k);
        let n=((radius+1.5)/crate::map::CELL).ceil() as i32;
        let mut out=Vec::new();
        for z in cz-n..=cz+n {for x in cx-n..=cx+n {
            if let Some(ids)=self.map.idx(x,z).and_then(|k|self.pedestrian_cells.get(&k)) {
                for &id in ids{let i=id as usize;let c=&self.people[i];
                    if !ignore.contains(&self.ph(i)) && c.alive && c.ride==Ride::Foot
                        && matches!(c.state,State::Moving|State::Possessed|State::Duty|State::Hurt|State::Corpse)
                        && (c.x-at.0).hypot(c.z-at.1)<radius {out.push((c.x,c.z));}
                }
            }
        }}out
    }

    fn transfer_segment(&self,i:usize,a:(f32,f32),b:(f32,f32),obstacles:&[(f32,f32)])->bool{
        let (dx,dz)=(b.0-a.0,b.1-a.1);let len=dx*dx+dz*dz;
        if obstacles.iter().any(|q|{
            let (x,z)=(q.0-a.0,q.1-a.1);
            let k=((x*dx+z*dz)/len.max(1.0e-7)).clamp(0.,1.);
            // A loaded legacy scene may begin in contact. Do not deepen
            // it; otherwise require a real half-metre clearance throughout.
            (x-k*dx).powi(2)+(z-k*dz).powi(2)<0.505f32.powi(2).min(x*x+z*z)-1e-6
        }){return false;}
        let n=(len.sqrt()/0.4).ceil().max(1.) as u32;let mut prev=a;
        for k in 1..=n {let t=k as f32/n as f32;let p=(a.0+dx*t,a.1+dz*t);
            if !self.pedestrian_surface(i,p,false)||!self.pedestrian_clear(prev,p)||!self.pedestrian_signal_open(prev,p){return false;}
            prev=p;
        }true
    }

    /// A small local grid gives enough corners to go around the *end* of
    /// a line, not just left and right of the first person in it. Long
    /// unblocked stretches still use their ordinary direct segment.
    fn transfer_path(from:(f32,f32),ends:&[(f32,f32)],clear:impl Fn((f32,f32),(f32,f32))->bool)->Option<Vec<(f32,f32)>>{
        Self::transfer_grid::<25>(from,ends,clear)
    }
    fn transfer_grid<const N:usize>(from:(f32,f32),ends:&[(f32,f32)],clear:impl Fn((f32,f32),(f32,f32))->bool)->Option<Vec<(f32,f32)>>{
        Self::transfer_grid_search::<N>(from,ends,clear,0.55,None)
    }
    fn transfer_grid_search<const N:usize>(from:(f32,f32),ends:&[(f32,f32)],clear:impl Fn((f32,f32),(f32,f32))->bool,step:f32,progress:Option<(f32,f32)>)->Option<Vec<(f32,f32)>> {
        #[cfg(test)] medical_transfer0112_tests::PATHS.with(|n|n.set(n.get()+1));
        if let Some(&end)=ends.iter().find(|&&end|clear(from,end)){return Some(vec![end]);}
        let half=(N/2)as i32;let mut best=None::<(f32,usize)>;
        let mut parent=[[u16::MAX;N];N];let mut queue=std::collections::VecDeque::new();
        let k0=N*(N/2)+N/2;parent[k0/N][k0%N]=k0 as u16;queue.push_back(k0);
        let point=|k:usize|(from.0+((k%N) as i32-half) as f32*step,
                              from.1+((k/N) as i32-half) as f32*step);
        let path_to=|mut k:usize,end:Option<(f32,f32)>,parent:&[[u16;N];N]| {
            let mut path=Vec::new();
            if let Some(p)=end{path.push(p);}
            while k!=k0{path.push(point(k));k=parent[k/N][k%N] as usize;}
            path.reverse();
            // Skip intermediate corners only on a collision-free chord.
            let mut path2=vec![];let mut a=from;let mut start=0;
            while start<path.len(){
                let j=(start..path.len()).rev().find(|&j|clear(a,path[j])).unwrap_or(start);
                a=path[j];path2.push(a);start=j+1;
            }
            path2
        };
        while let Some(k)=queue.pop_front(){
            let pos=point(k);
            if let Some(target)=progress {
                let len=(target.0-pos.0).hypot(target.1-pos.1);
                if len+0.5<(target.0-from.0).hypot(target.1-from.1) && best.is_none_or(|r|len<r.0){best=Some((len,k));}
            }
            if let Some(&end)=ends.iter().find(|&&end|k!=k0&&clear(pos,end)){
                return Some(path_to(k,Some(end),&parent));
            }
            for (dx,dz) in [(1,0),(-1,0),(0,1),(0,-1),(1,1),(1,-1),(-1,1),(-1,-1)]{
                let (x,z)=((k%N) as i32+dx,(k/N) as i32+dz);
                if x<0||x>=N as i32||z<0||z>=N as i32{continue;}
                let j=z as usize*N+x as usize;
                if parent[j/N][j%N]==u16::MAX && clear(pos,point(j)){parent[j/N][j%N]=k as u16;queue.push_back(j);}
            }
        }
        best.map(|(_,k)|path_to(k,None,&parent))
    }

    fn medic_crowd_waypoint(&self,who:Handle,from:(f32,f32),to:(f32,f32))->Option<(f32,f32)>{
        let dist=(from.0-to.0).hypot(from.1-to.1);
        if !(0.45..=18.).contains(&dist){return None;}
        let feet=self.medical_feet(from,dist+8.,&[who]);
        if feet.len()<3{return None;}
        let clear=|a,b|self.transfer_segment(slot(who),a,b,&feet);
        if clear(from,to){return None;}
        Self::transfer_path(from,&[to],clear).and_then(|p|p.first().copied())
    }

    /// Dense-pavement carry: both bearers and the patient keep their actual
    /// pickup offsets. Routing the two people independently can put them on
    /// opposite sides of a row and pull the patient straight through it.
    /// Saved Work step 4 reuses this trip's existing waypoint vector.
    fn carry_as_pair(&mut self,t:&mut Trip,crew:&mut [Hand],rear:(f32,f32))->bool{
        if t.way.is_empty() && t.timer%30!=0 {return false;}
        let Some(patient)=self.p(t.target)else{return false;};
        let a=(patient.x,patient.z);let mut offs=[(0.,0.);3];
        let mut ids=[slot(t.target);3];
        for (k,w) in crew.iter().take(2).enumerate(){let p=&self.people[slot(w.who)];offs[k+1]=(p.x-a.0,p.z-a.1);ids[k+1]=slot(w.who);}
        let dist=(a.0-rear.0).hypot(a.1-rear.1);
        let radius=if t.way.is_empty(){(dist+10.).min(25.)}else{4.};
        let near=self.medical_feet(a,radius,&[t.target,crew[0].who,crew[1].who]);
        let clear=|from:(f32,f32),to:(f32,f32)|offs.iter().zip(ids).all(|(off,i)|{
            self.transfer_segment(i,(from.0+off.0,from.1+off.1),(to.0+off.0,to.1+off.1),&near)
        });
        if t.way.is_empty() {
            let (sin,cos)=t.yaw.sin_cos();
            let mut ends=Vec::with_capacity(5);
            if dist>12. {
                let via=(a.0+(rear.0-a.0)*8./dist,a.1+(rear.1-a.1)*8./dist);
                // A long pickup can approach the van from the front. Its
                // straight intermediate waypoint may then be inside the
                // chassis. No amount of detouring will reach a solid point.
                // If the real loading positions are in the searched area,
                // plan to them instead. Never relax the three body sweeps.
                if dist+3.>radius || clear(via,via){ends.push(via);}
            }
            if ends.is_empty(){
                for (across,back) in [(0.,0.),(0.,0.6),(0.7,0.85),(-0.7,0.85),(0.,1.1)]{
                    ends.push((rear.0+cos*across-sin*back,rear.1-sin*across-cos*back));
                }
            }
            let memo=crew[0].medical.get_or_insert_with(Default::default);
            let direct=ends.iter().copied().find(|&end|clear(a,end));
            if let Some(end)=direct {t.way=vec![end];t.next=0;memo.blocked=None;}
            else {
                // Unmoving people may seal the whole lane. Avoid an expensive
                // identical search each retry. A changed crowd or newly clear
                // straight corridor is noticed at the next 30-tick retry; a
                // changed wall or car arrangement can force a fresh detour
                // after at most another 120 ticks.
                if memo.blocked.as_ref().is_some_and(|(feet,until)|*until>self.tick && *feet==near){return false;}
                let path=Self::transfer_path(a,&ends,clear).or_else(||{
                    // The conflicting intermediate already fell back to real
                    // loading points. The small grid can end before the
                    // far corners of the van, leaving every final chord
                    // blocked. Widen only this failed local carry search;
                    // the same three full sweeps and retry cache still apply.
                    if ends.len()>1 && dist>12. && dist+3.<=radius {
                        Self::transfer_grid::<49>(a,&ends,clear)
                    }else{None}
                });
                let path=path.or_else(||{
                    if dist>12. && ends.len()==1 && near.len()>=8 {Self::transfer_grid_search::<41>(a,&ends,clear,0.14,Some(rear))}else{None}
                });
                if let Some(path)=path{t.way=path;t.next=0;memo.blocked=None;}
                else {memo.blocked=Some((near.clone(),self.tick.saturating_add(120)));}
            }
        }
        let Some(&b)=t.way.get(t.next as usize)else{return false;};
        let d=(b.0-a.0).hypot(b.1-a.1);let f=(WALK/d.max(1e-7)).min(1.);
        let q=(a.0+(b.0-a.0)*f,a.1+(b.1-a.1)*f);
        if !clear(a,q){t.way.clear();t.next=0;t.timer=0;return false;}
        let now=self.tick;
        for (j,&idx) in ids.iter().enumerate(){
            let c=&mut self.people[idx];
            if j!=0 {c.heading=(q.0-a.0).atan2(q.1-a.1);c.waited=0;}else{c.wake=now+4000;}
            (c.x,c.z)=(q.0+offs[j].0,q.1+offs[j].1);
        }
        if let Some(body)=self.services.bodies.get_mut(&t.target){body.at=q;}
        if d<=WALK {t.next+=1;}
        if t.next as usize==t.way.len(){
            t.way.clear();t.next=0;t.timer=29;
            return (q.0-rear.0).hypot(q.1-rear.1)<=1.12;
        }
        false
    }

    fn walk_bearer(&mut self, who: Handle, to: (f32, f32)) -> bool {
        self.walk_bearer_impl(who,to,None)
    }

    fn walk_to_patient(&mut self,hand:&mut Hand,to:(f32,f32))->bool {
        let Some(p)=self.p(hand.who)else{return false;};
        let at=(p.x,p.z);
        let mut hint=None;
        if p.waited>=8 {
            let memo=hand.medical.get_or_insert_with(Default::default);
            let cached=memo.approach.and_then(|(end,via,until)|{
                (until>self.tick && (end.0-to.0).hypot(end.1-to.1)<0.14
                    && via.is_none_or(|q|(q.0-at.0).hypot(q.1-at.1)>0.18)).then_some(via)
            });
            hint=cached.unwrap_or_else(||{
                let via=self.medic_crowd_waypoint(hand.who,at,to);
                memo.approach=Some((to,via,self.tick.saturating_add(if via.is_some(){24}else{36})));
                via
            });
        }
        self.walk_bearer_impl(hand.who,to,hint)
    }

    fn walk_bearer_impl(&mut self, who: Handle, to:(f32,f32), hint:Option<(f32,f32)>) -> bool {
        let Some(p) = self.p(who) else { return false; };
        let i = slot(who);
        let from = (p.x, p.z);
        let remaining = (to.0 - from.0).hypot(to.1 - from.1);
        if remaining < 0.16 { self.people[i].waited=0; return true; }
        let detour=self.service_walk_detour(i,to,false).or(hint);
        let aim=detour.unwrap_or(to);
        let (dx, dz) = (aim.0 - from.0, aim.1 - from.1);
        let d = dx.hypot(dz);
        if d < 0.001 { return false; }
        let desired = (from.0 + dx / d * WALK.min(d), from.1 + dz / d * WALK.min(d));
        let signal_wait = !self.pedestrian_signal_open(from,desired);
        let next=self.pedestrian_step(i,desired,false).unwrap_or(from);
        let p=&mut self.people[i];
        if next!=from{
            p.heading=(next.0-from.0).atan2(next.1-from.1);
            (p.x,p.z)=next;
        }
        let left=(p.x-to.0).hypot(p.z-to.1);
        if left<0.16 {p.waited=0;return true;}
        if !signal_wait && detour.is_none() {
            // A lateral evasive step is not progress toward real contact.
            if remaining-left>0.04 {p.waited=p.waited.saturating_sub(1);}else{p.waited=p.waited.saturating_add(1);}
        }
        false
    }

    /// Stationary outdoor residents who cannot step out of the stretcher's
    /// path. Exclude the patient and their own bearers.
    fn stretcher_obstacles(&self, t: &Trip, crew: &[Hand], at:(f32,f32), radius:f32) -> Vec<(f32,f32)> {
        let Some(cell)=self.map.at(at.0,at.1) else{return Vec::new()};
        let (cx,cz)=self.map.xz(cell);
        let mut obstacles = Vec::new();
        for z in cz-1..=cz+1 { for x in cx-1..=cx+1 {
            if let Some(ids) = self.map.idx(x,z).and_then(|cell| self.pedestrian_cells.get(&cell)) {
                for &i in ids {
                    let i=i as usize;
                    let p=&self.people[i];
                    if self.ph(i)!=t.target && !crew.iter().any(|w|w.who==self.ph(i)) && p.alive && p.ride==Ride::Foot
                        && (matches!(p.state, State::Hurt|State::Corpse|State::Possessed|State::Duty)
                            || p.state==State::Moving && self.talks.contains_key(&self.ph(i)))
                        && (p.x-at.0).hypot(p.z-at.1)<radius {
                        obstacles.push((p.x,p.z));
                    }
                }
            }
        }}
        obstacles
    }

    /// Keep loading at the same real bumper, but do not put the stretcher
    /// midpoint on a civilian standing behind the van. The two bearers'
    /// individual clearances are insufficient to detect this obstruction.
    fn stretcher_rear(&self,t:&Trip,crew:&[Hand],rear:(f32,f32))->Option<(f32,f32)>{
        let obstacles=self.stretcher_obstacles(t,crew,rear,4.0);
        let clear=|q:(f32,f32)| obstacles.iter().all(|p|(p.0-q.0).hypot(p.1-q.1)>=1.10);
        if clear(rear){return Some(rear);}
        let (sin,cos)=t.yaw.sin_cos();
        for back in [1.10_f32,0.55,0.0] {
            for across in [0.0_f32,0.9,-0.9,1.45,-1.45] {
                let q=(rear.0-sin*back+cos*across,rear.1-cos*back-sin*across);
                if clear(q) && self.pedestrian_surface(slot(crew[0].who),q,false)
                    && self.pedestrian_clear(q,q) && self.bearer_points(crew,q,t.yaw).is_some() {
                    return Some(q);
                }
            }
        }
        None
    }

    /// Two workers can avoid a stationary person on opposite sides yet
    /// sweep the stretcher between them directly over that person. Plan
    /// the shared midpoint around nearby outdoor bodies before either bearer
    /// approaches them. Save the chosen detour in the trip's existing
    /// way vector during Work, so neither bearer oscillates after reload.
    fn stretcher_detour(&self, t: &Trip, crew: &[Hand], rear: (f32, f32)) -> Option<(f32, f32)> {
        let from = self.p(t.target).map(|p| (p.x,p.z))
            .or_else(||self.services.bodies.get(&t.target).map(|b|b.at))?;
        let (dx,dz) = (rear.0-from.0,rear.1-from.1);
        let length = dx.hypot(dz);
        if length < 0.5 { return None; }
        let dir = (dx/length,dz/length);
        let tangent = (-dir.1,dir.0);
        let obstacles=self.stretcher_obstacles(t,crew,from,5.0);
        let blocked = |q:(f32,f32)| {
            let (a,b)=(q.0-from.0,q.1-from.1);
            let ahead=a*dir.0+b*dir.1;
            ahead>0.1 && ahead<length && (a*tangent.0+b*tangent.1).abs()<1.05
        };
        let near=obstacles.iter().copied().filter(|&p|blocked(p))
            .min_by(|a,b| (a.0-from.0).hypot(a.1-from.1).total_cmp(&(b.0-from.0).hypot(b.1-from.1)))?;
        let dsegment=|obstacle:(f32,f32),to:(f32,f32)| {
            let (u,v)=(to.0-from.0,to.1-from.1);
            let along=(((obstacle.0-from.0)*u+(obstacle.1-from.1)*v)/(u*u+v*v).max(0.001)).clamp(0.0,1.0);
            (obstacle.0-from.0-u*along).hypot(obstacle.1-from.1-v*along)
        };
        let mut best=None::<(f32,(f32,f32))>;
        for along in [-0.5_f32,0.5,1.25] {
            for width in [1.65_f32,2.1] {
                for sign in [1.0_f32,-1.0] {
                    let q=(near.0+dir.0*along+tangent.0*width*sign,
                           near.1+dir.1*along+tangent.1*width*sign);
                    if obstacles.iter().any(|&o|dsegment(o,q)<0.82_f32.min((o.0-from.0).hypot(o.1-from.1)*0.97))
                        || self.bearer_points(crew,q,t.yaw).is_none() {continue;}
                    let score=(q.0-from.0).hypot(q.1-from.1)+(rear.0-q.0).hypot(rear.1-q.1);
                    if best.is_none_or(|b|score<b.0){best=Some((score,q));}
                }
            }
        }
        best.map(|(_,q)|q)
    }

    /// Two people fetch a casualty or a body on a stretcher.
    fn bearers(&mut self, t: &mut Trip, crew: &mut [Hand], _s: &Site, _rear: (f32, f32)) -> bool {
        let h = t.target;
        let medic = t.duty == Medic;
        if medic && t.step == 2 { return true; }
        // A stretcher needs two distinct bearers. Old saves or a crew
        // member leaving duty may contain a single bearer already at the
        // patient midpoint. Do not continue that self-blocking carry:
        // let the remaining worker board normally and release the call
        // without moving the patient or inventing a replacement worker.
        if crew.len() < 2 {
            for w in crew { (w.step,w.carry)=(0,0); }
            return true;
        }
        if medic && !self.medic_needed(h) { return true; }
        if !medic && !self.services.bodies.contains_key(&h) { return true; }
        // Crew clocks count scene search even when the treatment clock is
        // reset while walking. A genuinely inaccessible pickup is retried,
        // rather than tying up the only ambulance indefinitely.
        for w in crew.iter_mut() { w.t = w.t.saturating_add(1); }
        if crew.iter().all(|w| w.t > 3000) && t.step == 0 { return true; }

        let (sin, cos) = t.yaw.sin_cos();
        // Use the *actual* parked vehicle and the space behind its bumper.
        // Former longitudinal offsets put one bearer inside the solid van.
        let distance = Self::half(t.duty) + 1.25;
        let rear = (t.x - sin * distance, t.z - cos * distance);
        let indoor = medic && self.p(h).is_some_and(|c| c.state == State::Inside);
        if t.step == 0 {
            let to = if indoor {
                let i = slot(h);
                let Some(b) = self.b(self.people[i].place) else {return true;};
                self.door_approach(b)
            } else if medic {
                let c = self.p(h).expect("eligible patient");
                (c.x, c.z)
            } else {
                self.p(h).filter(|c| c.state == State::Corpse).map(|c| (c.x, c.z))
                    .unwrap_or(self.services.bodies[&h].at)
            };
            let Some(points) = self.bearer_points(crew, to, t.yaw) else {
                t.timer = 0;
                return false;
            };
            let mut there = true;
            for (w, q) in crew.iter_mut().zip(points) {
                let arrived = self.walk_to_patient(w,q);
                if !arrived { w.step = 0; }
                there &= arrived;
            }
            if !there { t.timer = 0; return false; }
            for w in crew.iter_mut() { self.face(w.who, to); w.step = 5; }
            if indoor {
                // start_exit is idempotent once this resident is exiting.
                // Keep waiting at the real door until they are outdoors,
                // then reacquire their actual location.
                self.start_exit(slot(h), 0, Act::Shelter, true, 0);
                t.timer = 0;
                // A tall building may take a while; this is real progress.
                for w in crew.iter_mut() { w.t = 0; }
                return false;
            }
            if t.timer < 30 { return false; }
            if medic {
                let c = &mut self.people[slot(h)];
                c.health = (c.health + 0.2).min(1.0);
                if c.health >= 0.55 {
                    self.services.treated += 1;
                    self.set_free(h);
                    return true;
                }
                // A weak patient could have briefly stood when their
                // original wake expired. Keep them still while carried.
                c.state = State::Hurt;
                c.ride = Ride::Foot;
                c.wake = self.tick.saturating_add(4000);
            }
            for w in crew.iter_mut() { (w.step, w.carry, w.t) = (6, STRETCHER, 0); }
            t.step = 1;
            let crowd=if !indoor && self.p(h).is_some(){
                let (dx,dz)=(rear.0-to.0,rear.1-to.1);let len2=dx*dx+dz*dz;
                self.medical_feet(to,12.,&[h,crew[0].who,crew[1].who]).into_iter().filter(|q|{
                    let k=(((q.0-to.0)*dx+(q.1-to.1)*dz)/len2.max(0.001)).clamp(0.,1.);
                    (q.0-to.0-k*dx).hypot(q.1-to.1-k*dz)<2.4
                }).take(3).count()==3
            }else{false};
            // Actual contact is reached within a tolerance on either side
            // of the patient. Centre the first lift with one legal short
            // motion before independent walking; otherwise snapping to the
            // bearers' new midpoint would add that initial offset to WALK.
            let mut shared=crowd;
            if !shared && !indoor && crew.len()==2 {
                if let Some(p)=self.p(h) {
                    let from=(p.x,p.z);
                    let left=&self.people[slot(crew[0].who)];let right=&self.people[slot(crew[1].who)];
                    let mid=((left.x+right.x)*0.5,(left.z+right.z)*0.5);
                    if mid!=from {
                        let near=self.medical_feet(from,2.,&[h,crew[0].who,crew[1].who]);
                        if (mid.0-from.0).hypot(mid.1-from.1)<=WALK && self.transfer_segment(slot(h),from,mid,&near) {
                            let p=&mut self.people[slot(h)];(p.x,p.z)=mid;
                            if let Some(b)=self.services.bodies.get_mut(&h){b.at=mid;}
                        }else {shared=true;}
                    }
                }
            }
            if shared {
                t.step=CROWD_CARRY;t.way.clear();t.next=0;t.timer=29;
            }
            return false;
        }

        if t.step==CROWD_CARRY {
            if self.carry_as_pair(t,crew,rear){
                t.way.clear();t.next=0;t.load=1;
                for w in crew.iter_mut(){(w.step,w.carry)=(0,0);}
                if medic{if let Some(c)=self.p_mut(h){c.state=State::Transit;}t.step=2;}
                else{self.collected_body(h);}
                return true;
            }
            // Keep the same patient and claim if all clear paths vanished
            // during transfer. Retry the shared physical path after the
            // queue moves, without reapplying treatment or moving the body.
            let wake=self.tick.saturating_add(4000);
            if let Some(c)=self.p_mut(t.target){c.wake=wake;}
            return false;
        }

        // Both bearers approach the rear across the van's width, never
        // through the solid vehicle. A clear alternate side next to the
        // same bumper is allowed when an adjacent vehicle blocks it.
        let Some(rear)=self.stretcher_rear(t,crew,rear) else {
            if crew.iter().all(|w|w.t>3000) {
                for w in crew { (w.step,w.carry)=(0,0); }
                return true;
            }
            return false;
        };
        if t.step == 1 {
            if let Some(via) = self.stretcher_detour(t,crew,rear) {
                t.way = vec![via];
                t.step = 3;
            }
        }
        let centre = if t.step == 3 { t.way.first().copied().unwrap_or(rear) } else { rear };
        let Some(points) = self.bearer_points(crew, centre, t.yaw) else {
            if crew.iter().all(|w| w.t > 3000) {
                for w in crew { (w.step, w.carry) = (0, 0); }
                return true;
            }
            return false;
        };
        let mut there = true;
        for (w, q) in crew.iter_mut().zip(points) { there &= self.walk_bearer(w.who,q); }
        let n = crew.len().max(1) as f32;
        let mid = crew.iter().filter_map(|w| self.p(w.who)).fold((0.0, 0.0), |a, c| (a.0 + c.x / n, a.1 + c.z / n));
        let now = self.tick;
        if let Some(c) = self.p_mut(h).filter(|c| matches!(c.state, State::Hurt | State::Corpse)) {
            (c.x, c.z) = mid;
            c.wake = now.saturating_add(4000);
        }
        if !medic {
            if let Some(b) = self.services.bodies.get_mut(&h) { b.at = mid; }
        }
        if !there {
            if crew.iter().all(|w| w.t > 3000) {
                for w in crew { (w.step, w.carry) = (0, 0); }
                return true;
            }
            return false;
        }
        if t.step == 3 {
            t.step = 1;
            t.way.clear();
            return false;
        }
        t.load = 1;
        for w in crew.iter_mut() { (w.step, w.carry) = (0, 0); }
        if medic {
            if let Some(c) = self.p_mut(h) { c.state = State::Transit; }
            t.step = 2;
        } else {
            self.collected_body(h);
        }
        true
    }

    // ---- trips -----------------------------------------------------------------------------

    /// False once the trip is over.
    fn advance_trip(&mut self, t: &mut Trip) -> bool {
        t.crew.retain(|w| self.p(w.who).is_some_and(|c| matches!(c.state, State::Duty | State::Transit)));
        if t.crew.is_empty() {
            if !self.release_medic_patient(t){t.phase=Work;t.step=ABANDON_CAB;return true;}
            self.abandon(t);return false;
        }
        if self.b(t.base).is_none()&&!(t.phase==Work&&t.step==ABANDON_CAB){
            t.phase=Work;t.step=ABANDON_CAB;t.timer=0;t.v=0.0;return true;
        }
        // The consecutive wait counter can be reset by intermittent short
        // movements. Use the saved phase clock as an additional route-length
        // budget so a locally jammed crew cannot spend an entire day driving.
        // Genuine long-distance roads retain time proportional to their length.
        if matches!(t.phase,Out|Back) {
            let exceeded=if t.timer>=5400{
                let length:f32=t.way.windows(2).map(|p|(p[0].0-p[1].0).hypot(p[0].1-p[1].1)).sum();
                t.timer as f32 >= (length/Self::speed(t.duty).max(0.6)*2.5+2400.0).max(5400.0)
            }else{false};
            if t.wait>=1400||exceeded{
                // A stopped van still has bodies in its cab. Unload via real
                // free doors before abandoning, not a stack at its centre.
                t.phase=Work;t.step=ABANDON_CAB;t.timer=0;t.v=0.0;
                return true;
            }
        }
        t.timer += 1;
        let fast = Self::speed(t.duty);
        let s = self.trip_site(t);
        match t.phase {
            Out => {
                let gone = match t.duty {
                    Fire | Supply | Repair | Police | Demolish | Crane => self.b(t.target).is_none(),
                    Haul | Loader => self.services.waste.get(&t.target).is_none_or(|w| w.left == 0),
                    Medic => !self.medic_needed(t.target),
                    Morgue | Funeral => !self.services.bodies.contains_key(&t.target),
                    RoadBuild => self.b(t.base).is_none_or(|b|!self.roadwork_target_valid(b.city,t.target)),
                };
                // A legacy one-person stretcher trip already on ordinary
                // road can be cancelled like any other unavailable call.
                // Do not interrupt a parking manoeuvre or turn in a junction.
                let solo_out = matches!(t.duty, Medic|Morgue|Funeral) && t.crew.len()<2
                    && t.step==0 && self.map.at(t.x,t.z).is_some_and(|k|self.map.road[k]
                        && !crate::signals::signalized(&self.map,k));
                if (gone || solo_out) && t.next > 0 {
                    // Called off on the way.
                    if let Some(r) = self.nearest_road(t.x, t.z) {
                        t.road = r as u32;
                        self.drive_back(t);
                    }
                    return true;
                }
                if t.step == 0 {
                    // The place at the kerb is chosen on the last stretch.
                    let rest: f32 = t.way.iter().skip(t.next as usize).fold(((t.x, t.z), 0.0), |(a, l), &p| (p, l + (p.0 - a.0).hypot(p.1 - a.1))).1;
                    if rest < 45.0 && !self.park(t, &s) {
                        if self.steer(t, fast) {
                            t.v = 0.0;
                            // The phase clock must remain monotonic even while
                            // searching for a kerb. The local wait is separate.
                            t.wait=t.wait.max(1).saturating_add(5);
                            if t.wait>400 {
                                // No room in the whole street: home, and another try later.
                                if let Some(r) = self.nearest_road(t.x, t.z) {
                                    t.road = r as u32;
                                    self.drive_back(t);
                                }
                            }
                        }
                        return true;
                    }
                }
                if self.steer(t, fast) && t.step == 1 {
                    (t.phase,t.timer,t.step,t.v)=(Work,0,EXITING_CAB,0.0);
                }
            }
            Work => {
                if matches!(t.step,EXITING_CAB|ABANDON_CAB){
                    let abort=t.step==ABANDON_CAB;
                    // Leave one at a time via a free door, never through
                    // another citizen or into a blocking vehicle.
                    let mut aboard=false;
                    for w in &t.crew{
                        if !self.p(w.who).is_some_and(|p|p.state==State::Transit){continue;}
                        aboard=true;
                        if let Some(q)=self.cab_door(t,w.who,true){
                            let p=&mut self.people[slot(w.who)];
                            (p.x,p.z)=q;p.state=State::Duty;p.ride=Ride::Foot;p.waited=0;
                            self.register_foot_exit(slot(w.who));
                            break;
                        }
                    }
                    if !aboard{
                        if abort{
                            if !self.release_medic_patient(t){return true;}
                            self.abandon(t);return false;
                        }
                        t.step=0;t.timer=0;
                    }else if !abort&&t.timer>600{t.phase=Board;t.timer=0;t.step=0;}
                    return true;
                }
                if self.work(t, &s) {
                    if t.duty==RoadBuild {for w in &mut t.crew {w.step=0;w.t=0;}}
                    (t.phase, t.timer) = (Board, 0);
                }
            }
            Board => {
                let mut all = true;
                for k in 0..t.crew.len() {
                    let who = t.crew[k].who;
                    if self.p(who).is_some_and(|c| c.state == State::Duty) {
                        if let Some(door)=self.cab_door(t,who,false){
                            let arrived=if t.duty==RoadBuild{self.walk_bearer(who,door)}else{self.walk(who,door)};
                            if arrived{self.hide(who,true);}else{all=false;}
                        }else{all=false;}
                    }
                }
                let boarding_limit=if t.duty==RoadBuild {900}else{600};
                if all || t.timer>boarding_limit {
                    // Timed-out crew stay at their actual real position and
                    // resume their own routine. They are never teleported
                    // through a traffic jam into a departing truck.
                    t.crew.retain(|w|{
                        if self.p(w.who).is_some_and(|p|p.state==State::Transit){true}
                        else{self.set_free(w.who);false}
                    });
                    if t.crew.is_empty(){
                        if !self.release_medic_patient(t){t.phase=Work;t.step=ABANDON_CAB;return true;}
                        self.abandon(t);return false;
                    }
                    for w in &mut t.crew{(w.step,w.carry)=(0,0);}
                    self.drive_back(t);
                }
            }
            Back => {
                if self.steer(t, fast) {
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

    /// A stretcher carries the actual target only. Other bodies on the
    /// same road must have their own physical pickup.
    fn aboard(&self, t: &Trip) -> Vec<Handle> {
        (t.load > 0 && self.services.bodies.contains_key(&t.target)).then_some(t.target).into_iter().collect()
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
                if t.rounds < 8 && self.heap_due(t.target) && self.hour() < 18.0 {
                    self.drive_out(t);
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
                for h in self.aboard(t) {
                    if let Some(b) = self.services.bodies.get_mut(&h) {
                        (b.road, b.at, b.violent, b.tick) = (road, door, false, now);
                    }
                }
            }
            Funeral if t.load > 0 => {
                let all = self.aboard(t);
                for h in &all {
                    self.services.bodies.remove(h);
                }
                self.services.buried += all.len() as u32;
                let g = self.goal_of(t);
                *self.services.filled.entry(g).or_default() += all.len() as u32;
                self.services.stale.insert(slot(g) as u32);
                // Empty hearse returns home.
                t.load = 0;
                t.road = self.buildings[slot(g)].access;
                self.leave_yard(t, g);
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

    /// From the open ground of one place home to the base.
    fn leave_yard(&mut self, t: &mut Trip, yard: Handle) {
        let (base, load) = (t.base, std::mem::take(&mut t.load));
        if yard == base {
            return self.drive_back(t);
        }
        let (door, access) = (self.buildings[slot(yard)].door, self.buildings[slot(yard)].access);
        let s = self.site(access, door);
        // Turns round on the open ground and joins the traffic at the gate.
        let start = (t.x, t.z, t.yaw);
        let gate = s.at(LANE, 0.0);
        (t.x, t.z, t.yaw) = (gate.0, gate.1, angle(s.d));
        self.drive_back(t);
        if t.phase!=Back {
            (t.x,t.z,t.yaw)=start;
            t.load=load;
            return;
        }
        let mut points = vec![(start.0, start.1), s.at(9.5, 0.0), gate];
        points.extend(t.way.iter().skip(2));
        (t.x, t.z, t.yaw) = (start.0, start.1, angle((-s.n.0, -s.n.1)));
        t.way = smooth(&points);
        t.load = load;
    }

    /// An interrupted ambulance trip must leave the actual patient at a
    /// free physical doorway. They remain available for another ambulance.
    fn release_medic_patient(&mut self,t:&mut Trip)->bool{
        if t.duty!=Medic||t.load==0||!self.p(t.target).is_some_and(|p|p.state==State::Transit){return true;}
        let Some(q)=self.cab_door(t,t.target,true)else{return false;};
        let i=slot(t.target);let p=&mut self.people[i];
        (p.x,p.z)=q;p.ride=Ride::Foot;p.goal=0;p.path.clear();p.leg=0;p.wake=self.tick.saturating_add(4000);
        p.state=if p.health>=0.55{State::Moving}else{State::Hurt};
        self.register_foot_exit(i);
        t.load=0;true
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
        let parked = |t: &&Trip| matches!(t.phase, Work | Board) || t.phase == Out && t.step == 1;
        self.services.bays = fleet.iter().filter(parked).map(|t| {
            if t.phase!=Out {(t.x,t.z)}
            else if t.duty==Loader {self.site(t.road,t.aim).at(LOADER_APRON,-5.2)}
            else{self.trip_site(t).at(KERB,BAYS[t.bay as usize])}
        }).collect();
        self.services.ready = fleet.iter().filter(|t| t.duty == Haul && t.phase == Work && t.load < CAPACITY && t.timer > 5).map(|t| (t.target, BAYS[t.bay as usize])).collect();
        self.services.shifts = fleet.iter().filter(|t| t.duty == Repair && matches!(t.phase, Out | Work)).map(|t| t.target).collect();
        self.services.claims = fleet.iter().filter(|t| matches!(t.duty, Repair | Haul)).flat_map(|t| t.crew.iter().filter(|w| matches!(w.step, CLIMB | BUSY)).map(|w| (t.target, w.bay))).collect();
        self.survey(&fleet);
        let positions: BTreeMap<_, _> = self.services.cars.iter().enumerate().take_while(|(_, c)| c.id != 0)
            .map(|(i, c)| (c.id, i)).collect();
        self.services.walking_fleet=true;
        fleet.retain_mut(|t| {
            let keep = self.advance_trip(t);
            if let Some(&i) = positions.get(&t.id) {
                let car = &mut self.services.cars[i];
                (car.x, car.z) = (t.x, t.z);
                (car.sin, car.cos) = t.yaw.sin_cos();
            }
            for w in &t.crew {
                if let Some(c) = self.p_mut(w.who).filter(|c| c.state == State::Transit && (t.phase != Work || w.step < CLIMB)) {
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
        self.services.walking_fleet=false;
        self.services.poses.clear();
        for t in &fleet {
            for w in &t.crew {
                let p = match (t.duty, w.step) {
                    _ if w.carry != 0 => pose::CARRY,
                    (Fire | Repair, 9) => pose::HOSE,
                    (Haul | RoadBuild, 1) | (Repair, 2) | (Medic | Morgue | Funeral, 5) => pose::WORK,
                    _ => pose::WALK,
                };
                self.services.poses.insert(slot(w.who) as u32, (p, t.duty as u8));
            }
            let held = t.crew.iter().any(|w| w.carry == STRETCHER);
            if held {
                let who = if t.duty == Fire { t.load } else { t.target };
                if self.p(who).is_some_and(|c| matches!(c.state,State::Hurt | State::Corpse)) {
                    self.services.poses.insert(slot(who) as u32, (pose::CARRIED, 0));
                }
            }
        }
        self.services.fleet = fleet;
        if self.tick % 80 == 0 {
            let stale = std::mem::take(&mut self.services.stale);
            self.changed.extend(stale);
        }
        if self.tick % 30 == 0 && !self.roads.dirty && !self.cities.is_empty() {
            let old = self.tick.saturating_sub(DAY);
            // Never expire a body that remains physically visible or is in
            // the custody of a crew; otherwise the active scene can vanish
            // before pickup completes. Stale invisible records still age out.
            let keep: BTreeSet<Handle> = self.services.bodies.iter()
                .filter(|(_,b)|b.tick<old)
                .filter(|(h,_)|self.p(**h).is_some_and(|p|p.state==State::Corpse))
                .map(|(&h,_)|h)
                .chain(self.services.fleet.iter().filter(|t|matches!(t.duty,Morgue|Funeral)&&Self::claims_patient(t)).map(|t|t.target))
                .collect();
            self.services.bodies.retain(|h,b|b.tick>=old||keep.contains(h));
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
            let hose = t.crew.iter().filter(|w| w.step == 9 && t.phase == Work && t.duty != Fire).filter_map(|w| self.p(w.who)).next().map_or((0.0, 0.0), |c| (c.x, c.z));
            // Road cones follow the currently worked segment. The parked
            // van retains the original aim for its stable kerb orientation.
            let aim=if t.duty==RoadBuild {t.target.checked_sub(1)
                .filter(|&cell|(cell as usize)<self.map.road.len())
                .map_or(t.aim,|cell|self.map.center(cell as usize))}
                else{t.aim};
            row([t.x, t.z, t.yaw, t.duty as u8 as f32, t.phase as u8 as f32, if t.duty == Fire { slot(t.target) as f32 + 1.0 } else { t.load as f32 }, t.timer as f32, hose.0, hose.1, aim.0, aim.1], t.id);
            for w in t.crew.iter().filter(|_| t.phase == Work) {
                if w.step >= CLIMB {
                    // The renderer knows the rooms and stairs between two bays.
                    let end = |j: u16| if j == OUTSIDE { -1.0 } else { j as f32 };
                    let look = self.p(w.who).map_or(0, |c| c.seed & 0xfff | (!c.male as u32) << 12);
                    let (now, go) = if w.step == BUSY { (w.go, w.go) } else { (w.t.min(w.go), w.go) };
                    let mode = if w.step != BUSY { 0 } else if t.duty == Fire && w.job == 1 || w.job == 5 { 2 } else { 1 };
                    row([t.aim.0, t.aim.1, now as f32, 300.0, slot(t.target) as f32, end(w.from), end(w.bay), go as f32, (mode + t.duty as u32 * 4) as f32, w.carry as f32, look as f32], w.who);
                } else if t.duty == Fire && w.step == 9 {
                    if let Some(c) = self.p(w.who) {
                        row([c.x, c.z, c.heading, 301.0, slot(t.target) as f32, t.x, t.z, t.yaw, 0.0, 0.0, 0.0], w.who);
                    }
                }
            }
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

/// Rounds the corners of a way so that vehicles follow curves.
fn smooth(points: &[(f32, f32)]) -> Vec<(f32, f32)> {
    let mut p: Vec<(f32, f32)> = vec![];
    for &q in points {
        if p.last().is_none_or(|l| (l.0 - q.0).hypot(l.1 - q.1) > 0.3) {
            p.push(q);
        }
    }
    let mut out = vec![p[0]];
    for k in 1..p.len() {
        let b = p[k];
        let Some(&c) = p.get(k + 1) else {
            out.push(b);
            break;
        };
        let a = p[k - 1];
        let (u, v) = ((b.0 - a.0, b.1 - a.1), (c.0 - b.0, c.1 - b.1));
        let (lu, lv) = (u.0.hypot(u.1), v.0.hypot(v.1));
        let cos = (u.0 * v.0 + u.1 * v.1) / (lu * lv);
        if cos > 0.985 {
            out.push(b);
            continue;
        }
        let right = u.0 * v.1 - u.1 * v.0 > 0.0;
        let cut = if right { 4.2f32 } else { 6.5 }.min(lu * 0.48).min(lv * 0.48);
        let from = (b.0 - u.0 / lu * cut, b.1 - u.1 / lu * cut);
        let to = (b.0 + v.0 / lv * cut, b.1 + v.1 / lv * cut);
        for q in 0..=8 {
            let t = q as f32 / 8.0;
            let (e, f, g) = ((1.0 - t) * (1.0 - t), 2.0 * t * (1.0 - t), t * t);
            out.push((from.0 * e + b.0 * f + to.0 * g, from.1 * e + b.1 * f + to.1 * g));
        }
    }
    out
}

/// A broken pane in a wall that still stands; a torn wall has no window to board up.
pub fn open_window(glass: u8, scar: u8) -> bool {
    (0..4).any(|s| glass >> (s * 2) & 3 == pane::BROKEN && scar >> (2 + s) & 1 == 0)
}

#[cfg(test)]
mod sidewalk_tests {
    use super::*;
    fn parked_scene(duty:Duty,id:u32,road:u32,base:Handle,target:Handle,at:(f32,f32),yaw:f32)->Trip {
        Trip{id,duty,phase:Work,base,target,crew:vec![],road,aim:at,way:vec![],next:0,x:at.0,z:at.1,yaw,
            bay:0,load:0,timer:0,step:0,rounds:0,v:0.,wait:0}
    }

    #[test]
    fn returning_ambulance_turns_beyond_occupied_kerbs_and_finishes_after_reload(){
        for ((fx,fz),count) in [((-1.,0.),1),((1.,0.),2),((0.,-1.),2),((0.,1.),1)] {
            let mut w=World::new(128,42);
            w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
            w.cfg.auto_war=false;w.cfg.auto_growth=false;
            let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
            let (cx,cz)=(40,40);
            if fx==0.{w.draw_road(cx,10,cx,70);}else{w.draw_road(10,cz,70,cz);}
            w.roads.rebuild(&w.map);
            let clinic=w.place(HOSPITAL,cx-15*fx as i32+(fz!=0.)as i32,cz-15*fz as i32+(fx!=0.)as i32,1,1.).unwrap();
            let road=w.map.idx(cx,cz).unwrap()as u32;
            let (x,z)=w.map.center(road as usize);
            let s=Site{r:(x,z),d:(fx,fz),n:(-fz,fx)};
            let pos=|along:f32|s.at(-KERB,along);
            let mut van=parked_scene(Medic,17,road,clinic,0,pos(0.),angle(s.d));
            for k in 0..2{let i=w.spawn(1,25.,true,k+100).unwrap();
                w.people[i].state=State::Transit;w.people[i].job=clinic;
                van.crew.push(Hand{who:w.ph(i),..Default::default()});}
            let i=w.spawn(1,30.,true,88).unwrap();w.people[i].health=0.41;w.people[i].state=State::Transit;
            van.target=w.ph(i);van.load=1;
            let obstacles=(0..count).map(|k|parked_scene(Medic,30+k,road,clinic,0,pos(12.+k as f32*12.),angle(s.d))).collect::<Vec<_>>();
            let bays=obstacles.iter().map(|v|(v.x,v.z)).collect::<Vec<_>>();
            w.survey(&obstacles);w.services.bays=bays.clone();w.drive_back(&mut van);
            assert_eq!(van.phase,Back);
            let mut min_gap=f32::MAX;let mut travelled=0.;let mut arrived=false;
            for tick in 0..1100{
                w.tick+=1;w.survey(&obstacles);w.services.bays=bays.clone();
                let old=(van.x,van.z);let yaw=van.yaw;
                let active=w.advance_trip(&mut van);
                let step=(van.x-old.0).hypot(van.z-old.1);
                assert!(step<=World::speed(Medic)+0.001);travelled+=step;
                let dyaw=(van.yaw-yaw+std::f32::consts::PI).rem_euclid(std::f32::consts::TAU)-std::f32::consts::PI;
                for f in [0.,0.25,0.5,0.75,1.]{
                    let at=(old.0+(van.x-old.0)*f,old.1+(van.z-old.1)*f);
                    let body=World::service_body(&van,at,yaw+dyaw*f);
                    for c in &w.services.cars{let gap=rectangle_gap(&body,c);min_gap=min_gap.min(gap);assert!(gap>=-0.0002);}
                    if (at.0-x)*fx+(at.1-z)*fz>=0.{assert!(w.map.road[w.map.at(at.0,at.1).unwrap()]);}
                }
                if tick==33{
                    w.services.fleet.push(van);let save=w.save();w=World::load(&save).unwrap();
                    van=w.services.fleet.pop().unwrap();assert_eq!(van.load,1);assert_eq!(van.target,w.ph(i));
                }
                if !active{arrived=true;break;}
            }
            eprintln!("kerb {fx},{fz}: {count} parked, {travelled:.2}m, clearance {min_gap:.3}");
            assert!(arrived&&travelled>180.&&w.services.treated==1&&w.people[i].place==clinic,"cannot strand an occupied ambulance on a clear street");
        }
    }

    #[test]
    fn kerb_turn_stays_before_a_junction_or_dead_end(){
        for junction in [false,true]{
            let mut w=World::new(96,42);
            w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
            w.draw_road(if junction{8}else{39},40,68,40);
            if junction{w.draw_road(39,39,39,43);}
            w.roads.rebuild(&w.map);
            let road=w.map.idx(40,40).unwrap()as u32;let to=w.map.idx(60,40).unwrap()as u32;
            let s=Site{r:w.map.center(road as usize),d:(-1.,0.),n:(0.,-1.)};
            let t=parked_scene(Medic,17,road,0,0,s.at(-KERB,0.),angle(s.d));
            let nominal=w.pull_out(&t,road,to).unwrap();
            let obs=parked_scene(Medic,30,road,0,0,s.at(-KERB,12.),angle(s.d));
            w.services.bays=vec![(obs.x,obs.z)];w.survey(&[obs]);
            assert_eq!(w.pull_out(&t,road,to).unwrap(),nominal,"no longer U-turn across a crossing or the end of the road");
        }
    }

    #[test]
    fn saved_ambulance_mid_turn_waits_for_real_rear_clearance_and_completes(){
        for ((fx,fz),rear_car) in [((-1.,0.),false),((1.,0.),true),((0.,-1.),true),((0.,1.),false)]{
            let mut w=World::new(128,42);w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
            w.cfg.auto_war=false;w.cfg.auto_growth=false;
            let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
            let (cx,cz)=(40,40);if fx==0.{w.draw_road(cx,10,cx,70);}else{w.draw_road(10,cz,70,cz);}
            w.roads.rebuild(&w.map);
            let clinic=w.place(HOSPITAL,cx-15*fx as i32+(fz!=0.)as i32,cz-15*fz as i32+(fx!=0.)as i32,1,1.).unwrap();
            let road=w.map.idx(cx,cz).unwrap()as u32;
            let s=Site{r:w.map.center(road as usize),d:(fx,fz),n:(-fz,fx)};
            let mut van=parked_scene(Medic,17,road,clinic,0,s.at(-KERB,0.),angle(s.d));
            for k in 0..2{let i=w.spawn(1,24.,true,k+117).unwrap();w.people[i].job=clinic;
                w.people[i].state=State::Transit;van.crew.push(Hand{who:w.ph(i),..Default::default()});}
            let patient=w.spawn(1,34.,true,182).unwrap();w.people[patient].health=0.35;
            w.people[patient].state=State::Transit;van.target=w.ph(patient);van.load=1;
            // Plan an actual old-style turn first; a second van occupies
            // the bay after this departure, just like a loaded stale route.
            w.survey(&[]);w.services.bays.clear();w.drive_back(&mut van);
            let at=s.at(-KERB,12.);
            let obs=parked_scene(Medic,30,road,clinic,0,at,angle(s.d));
            for _ in 0..800{
                w.tick+=1;w.survey(std::slice::from_ref(&obs));w.services.bays=vec![at];
                assert!(w.advance_trip(&mut van));if van.wait>=24&&van.v==0.{break;}
            }
            assert!(van.wait>=24);assert_eq!(van.phase,Back);assert_eq!(van.load,1);
            w.services.fleet.push(van);let saved=w.save();w=World::load(&saved).unwrap();
            van=w.services.fleet.pop().unwrap();let stuck=(van.x,van.z,van.yaw);
            let(sin,cos)=van.yaw.sin_cos();
            let blocker=w.spawn(1,30.,true,77).unwrap();
            w.people[blocker].state=if rear_car{State::Inside}else{State::Possessed};
            w.people[blocker].ride=Ride::Foot;w.people[blocker].x=van.x-sin*3.10;w.people[blocker].z=van.z-cos*3.10;
            let stop=parked_scene(Police,31,road,clinic,0,(van.x-sin*5.15,van.z-cos*5.15),van.yaw);
            for _ in 0..60{
                w.tick+=1;w.index_pedestrians();w.survey(std::slice::from_ref(&obs));w.services.bays=vec![at];
                if rear_car{w.services.cars.push(World::service_body(&stop,(stop.x,stop.z),stop.yaw));}
                assert!(w.advance_trip(&mut van));assert_eq!((van.x,van.z,van.yaw),stuck,
                    "the reverse arc cannot move through a person or vehicle behind it");
                assert_eq!(w.people[patient].state,State::Transit);
            }
            w.people[blocker].state=State::Inside;
            let mut reversed=0.;let mut minimum=f32::MAX;let mut distance=0.;let mut finished=false;let mut mid=false;
            for _ in 0..900 {
                w.tick+=1;w.index_pedestrians();w.survey(std::slice::from_ref(&obs));w.services.bays=vec![at];
                let old=(van.x,van.z,van.yaw);let active=w.advance_trip(&mut van);
                let (dx,dz)=(van.x-old.0,van.z-old.1);let step=dx.hypot(dz);distance+=step;
                assert!(step<=World::speed(Medic)+0.001);
                let turn=(van.yaw-old.2+std::f32::consts::PI).rem_euclid(std::f32::consts::TAU)-std::f32::consts::PI;
                if dx*old.2.sin()+dz*old.2.cos()< -0.005{
                    assert!(step<=0.161 && turn.abs()<=0.051);reversed+=step;
                }
                for f in [0.,0.25,0.5,0.75,1.] {
                    let p=(old.0+f*dx,old.1+f*dz);let car=World::service_body(&van,p,old.2+f*turn);
                    let gap=rectangle_gap(&car,&w.services.cars[0]);assert!(gap>=-0.0002);
                    minimum=minimum.min(gap);
                }
                if !mid&&reversed>0.55{
                    w.services.fleet.push(van);w=World::load(&w.save()).unwrap();van=w.services.fleet.pop().unwrap();mid=true;
                }
                if !active{finished=true;break;}
            }
            eprintln!("saved turn {fx},{fz} rear car={rear_car}: reverse {reversed:.3}m, total {distance:.3}m gap {minimum:.4}");
            assert!(finished&&mid&&reversed<4. && distance>170. && w.services.treated==1);
            assert_eq!(w.people[patient].place,clinic);assert_eq!(w.people[patient].act,Act::Heal);
        }
    }

    #[test]
    fn occupied_lane_has_priority_over_a_medical_turn_from_the_kerb() {
        for (fx,fz) in [(-1.,0.),(0.,1.),(1.,0.),(0.,-1.)] {
            let mut w=World::new(128,42);w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
            let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
            if fx==0.{w.draw_road(40,10,40,70);}else{w.draw_road(10,40,70,40);}
            let k=w.map.idx(40,40).unwrap();
            let dest=w.map.idx(40-15*fx as i32,40-15*fz as i32).unwrap();
            let s=Site{r:w.map.center(k),d:(fx,fz),n:(-fz,fx)};
            let start=s.at(-KERB,0.);let mut van=parked_scene(Medic,17,k as u32,0,0,start,angle(s.d));
            van.way=smooth(&w.pull_out(&van,k as u32,dest as u32).unwrap());van.phase=Back;van.load=1;van.next=1;
            let mut other=parked_scene(Medic,18,k as u32,0,0,s.at(-LANE,24.),angle((-fx,-fz)));
            other.phase=Back;other.load=1;
            w.survey(std::slice::from_ref(&other));
            for _ in 0..25 {assert!(!w.steer(&mut van,1.7));assert_eq!((van.x,van.z,van.next),(start.0,start.1,1));}
            // This second setup mimics a saved manoeuvre which was already
            // slightly out of the bay when the traffic conflict appeared.
            w.survey(&[]);
            for _ in 0..100 {w.steer(&mut van,1.7);if (van.x-start.0).hypot(van.z-start.1)>2.3{break;}}
            assert!((van.x-start.0).hypot(van.z-start.1)>2.3);
            let held=(van.x,van.z,van.yaw);let (sn,cs)=van.yaw.sin_cos();
            let blocker=w.spawn(1,30.,true,77).unwrap();
            w.people[blocker].ride=Ride::Foot;w.people[blocker].state=State::Possessed;
            (w.people[blocker].x,w.people[blocker].z)=(held.0-sn*2.98,held.1-cs*2.98);
            w.index_pedestrians();w.survey(std::slice::from_ref(&other));
            for _ in 0..25 {assert!(!w.steer(&mut van,1.7));assert_eq!((van.x,van.z,van.yaw),held);}
            w.people[blocker].state=State::Inside;w.index_pedestrians();w.survey(std::slice::from_ref(&other));
            for _ in 0..80 {
                let at=(van.x,van.z,van.yaw);assert!(!w.steer(&mut van,1.7));
                let step=(van.x-at.0).hypot(van.z-at.1);
                let turn=(van.yaw-at.2).sin().atan2((van.yaw-at.2).cos()).abs();
                assert!(step<=0.161 && turn<=0.4*step+0.0001);
            }
            assert!((van.x-start.0).hypot(van.z-start.1)<0.002, "dir={fx},{fz} start={start:?} held={held:?} end=({},{},{}) next={} pts={:?}",van.x,van.z,van.yaw,van.next,&van.way[..12]);
            assert_eq!(van.next,1);
            // After the through vehicle has passed, the same trip leaves.
            (other.x,other.z)=s.at(-LANE,-14.);w.survey(std::slice::from_ref(&other));
            assert!(!w.steer(&mut van,1.7));assert_ne!((van.x,van.z),start);
            w.survey(&[]); // through traffic continues on its way
            let mut done=false;for _ in 0..1500{if w.steer(&mut van,1.7){done=true;break;}}
            assert!(done);assert!((van.x-start.0).hypot(van.z-start.1)>150.);
        }
    }

    #[test]
    fn near_kerb_departure_waits_for_through_traffic_in_its_receiving_lane() {
        for (fx,fz) in [(-1.,0.),(0.,1.),(1.,0.),(0.,-1.)] {
            let mut w=World::new(128,42);w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
            if fx==0.{w.draw_road(40,10,40,70);}else{w.draw_road(10,40,70,40);}
            w.roads.rebuild(&w.map);
            let k=w.map.idx(40,40).unwrap();
            let dest=w.map.idx(40-15*fx as i32,40-15*fz as i32).unwrap();
            let s=Site{r:w.map.center(k),d:(fx,fz),n:(-fz,fx)};
            let start=s.at(KERB,0.);
            let mut van=parked_scene(Medic,17,k as u32,0,0,start,angle(s.d));
            van.way=smooth(&w.pull_out(&van,k as u32,dest as u32).unwrap());van.phase=Back;van.load=1;van.next=1;
            let mut other=parked_scene(Medic,18,k as u32,0,0,s.at(-LANE,26.),angle((-fx,-fz)));
            other.phase=Back;other.load=1;
            w.survey(std::slice::from_ref(&other));
            for _ in 0..25{assert!(!w.steer(&mut van,1.7));assert_eq!((van.x,van.z),start);}
            (other.x,other.z)=s.at(-LANE,-15.);w.survey(std::slice::from_ref(&other));
            assert!(!w.steer(&mut van,1.7));assert_ne!((van.x,van.z),start);
        }
    }

    #[test]
    fn frontier_slow_crawl_still_passes_a_physically_clear_tight_lane(){
        let mut w=World::new(64,7);
        w.frontier=true;w.cfg.auto_war=false;
        w.draw_road(10,20,50,20);w.roads.rebuild(&w.map);
        let cell=w.map.idx(25,20).unwrap();
        let (x,z)=w.map.center(cell);
        let yaw=std::f32::consts::FRAC_PI_2;
        // Actual half-widths .89 + .97 = 1.86m: a narrow but physically
        // clear 1.88m separation. The normal rounded follow buffer is
        // 1.9m; frontier creep should keep working without ignoring bodies.
        let obstacle=parked_scene(Police,18,cell as u32,0,0,(x,z+LANE+1.88),yaw);
        let mut truck=parked_scene(Loader,19,cell as u32,0,0,(x-3.,z+LANE),yaw);
        truck.phase=Back;truck.wait=SQUEEZE;truck.way=vec![(x+12.,z+LANE)];truck.next=0;
        let mut minimum=f32::MAX;
        for _ in 0..300 {
            w.tick+=1;w.survey(std::slice::from_ref(&obstacle));
            let old=(truck.x,truck.z);let done=w.steer(&mut truck,World::speed(Loader));
            let step=(truck.x-old.0).hypot(truck.z-old.1);
            assert!(step<=World::speed(Loader)+0.001);
            let gap=rectangle_gap(&World::service_body(&truck,(truck.x,truck.z),truck.yaw),&w.services.cars[0]);
            minimum=minimum.min(gap);assert!(gap>=-0.0002);
            if done{break;}
        }
        assert_eq!((truck.x,truck.z),(x+12.,z+LANE));
        assert!((0.018..0.022).contains(&minimum),"tight but positive gap {minimum}");
    }

    fn frontier_blocked_return(duty:Duty,base_kind:u8){
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
        w.cfg.auto_war=false;w.cfg.auto_growth=false;w.frontier=true;
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.draw_road(10,20,60,20);w.draw_road(32,18,32,26);w.roads.rebuild(&w.map);
        let depot=w.place(base_kind,52,21,1,1.).unwrap();
        let road=w.map.idx(15,20).unwrap() as u32;let (sx,sz)=w.map.center(road as usize);
        let mut van=parked_scene(duty,17,road,depot,0,(sx,sz+KERB),std::f32::consts::FRAC_PI_2);
        for k in 0..2 {
            let i=w.spawn(1,25.,true,k+100).unwrap();w.people[i].state=State::Transit;
            w.people[i].job=depot;van.crew.push(Hand{who:w.ph(i),..Hand::default()});
        }
        let patient=if duty==Medic {
            let i=w.spawn(1,30.,true,88).unwrap();w.people[i].health=0.41;w.people[i].state=State::Transit;Some(i)
        }else{None};
        van.target=patient.map_or(depot,|i|w.ph(i));van.load=if duty==Medic{1}else{4};
        let (target,cargo)=(van.target,van.load);w.drive_back(&mut van);
        assert_eq!(van.phase,Back);
        let cell=w.map.idx(32,20).unwrap();let center=w.map.center(cell);
        // A municipal supply truck has stopped in a crossing ahead. Its side
        // sits across the route; unlike a parallel kerb van it cannot be passed.
        let truck=parked_scene(Supply,29,cell as u32,depot,0,center,0.);
        let mut reached_squeeze=false;let mut last_moved=0;let mut closest=f32::MAX;
        for t in 0..900 {
            w.tick+=1;w.survey(std::slice::from_ref(&truck));
            let old=(van.x,van.z);let old_yaw=van.yaw;
            assert!(w.advance_trip(&mut van),"cannot finish while crossing is obstructed");
            assert!((van.x-old.0).hypot(van.z-old.1)<=World::speed(duty)+0.001);
            for f in [0.25,0.5,0.75,1.0] {
                let pose=(old.0+(van.x-old.0)*f,old.1+(van.z-old.1)*f);
                let a=World::service_body(&van,pose,old_yaw+(van.yaw-old_yaw)*f);
                let gap=rectangle_gap(&a,&w.services.cars[0]);
                closest=closest.min(gap);
                assert!(gap>=-0.0002,"van drove into the occupied crossing at tick {t}, waited {}, gap {gap:.4}",van.wait);
            }
            if van.wait>=SQUEEZE {
                reached_squeeze=true;
            }
            if (van.x-old.0).hypot(van.z-old.1)>0.001{last_moved=t;}
            if t==500{
                w.services.fleet.push(van);let save=w.save();w=World::load(&save).unwrap();
                van=w.services.fleet.pop().unwrap();assert_eq!(van.target,target);assert_eq!(van.load,cargo);
            }
        }
        assert!(reached_squeeze && van.phase==Back);
        if let Some(i)=patient{assert_eq!(w.people[i].state,State::Transit);}
        assert!(last_moved<850 && van.v==0. && van.x<center.0 && closest<2.0, "stops physically short of the truck");
        assert_eq!(w.services.treated,0);
        let mut moved=0.;let mut arrived=false;
        for _ in 0..1400 {
            w.tick+=1;w.survey(&[]);
            let old=(van.x,van.z);let keep=w.advance_trip(&mut van);
            let step=(van.x-old.0).hypot(van.z-old.1);assert!(step<=World::speed(duty)+0.001);moved+=step;
            if !keep{arrived=true;break;}
        }
        assert!(arrived&&moved>200.);
        if let Some(i)=patient {
            assert_eq!(w.services.treated,1);assert_eq!(w.people[i].place,depot);assert_eq!(w.people[i].act,Act::Heal);
        }else{
            assert_eq!(w.services.dumped,cargo);assert_eq!(w.services.filled.get(&depot),Some(&cargo));
        }
        eprintln!("{duty:?} stayed at least {closest:.4}m clear; delivered its load, {moved:.2}m farther after the crossing reopened");
    }

    /// Closing both lots can leave the empty, still registered car on the
    /// road after its driver has physically dismounted. No actor in the
    /// mover list represents that car until a new trip is arranged.
    fn stranded_car_service_route(reload:bool) {
        use crate::traffic::{Owner,PARKING};
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
        w.cfg.auto_growth=false;w.cfg.auto_war=false;
        let city=w.add_country().unwrap();w.found_city(city,84,84,0).unwrap();
        w.draw_road(6,20,76,20);w.roads.rebuild(&w.map);
        let home=w.place(crate::catalog::kind::HOUSE,13,21,1,1.).unwrap();
        let pickup=w.place(crate::catalog::kind::SHOP,28,21,1,1.).unwrap();
        let job=w.place(crate::catalog::kind::OFFICE,55,21,1,1.).unwrap();
        let src=w.place(PARKING,13,18,1,1.).unwrap();
        let dst=w.place(PARKING,55,18,1,1.).unwrap();
        let depot=w.place(DUMP,69,21,1,1.).unwrap();
        let i=w.spawn(1,28.,true,73).unwrap();let h=w.ph(i);
        w.people[i].has_car=false;w.people[i].home=home;w.people[i].job=job;
        w.put_inside(i,home,Act::Home,10000);
        let id=w.add_vehicle(Owner::Citizen(h),src).unwrap();
        w.go(i,job,Act::Work);
        for _ in 0..1500{
            w.tick+=1;w.update_people();
            if w.is_road_trip(h) && w.traffic.vehicles[id].x>24.0*crate::map::CELL{break;}
        }
        assert!(w.is_road_trip(h));w.remove_building(slot(src),false);w.remove_building(slot(dst),false);
        for _ in 0..80{w.tick+=1;w.update_people();if w.traffic.vehicles[id].trip.is_none(){break;}}
        let car=&w.traffic.vehicles[id];assert!(car.trip.is_none()&&car.bay.is_none());
        let static_pos=(car.x,car.z,car.heading);
        assert!(w.map.road[w.map.at(car.x,car.z).unwrap()]);
        assert_eq!(w.traffic.rules.towed,0);
        // Let the former driver finish their normal walk away from the cab.
        w.go(i,pickup,Act::Shop);
        for _ in 0..3500{if w.people[i].state==State::Inside{break}w.tick+=1;w.update_people();}
        assert_eq!(w.people[i].place,pickup);
        let (sn,cs)=static_pos.2.sin_cos();
        let fixed=Car{x:static_pos.0,z:static_pos.1,sin:sn,cos:cs,width:0.94,body_half:2.2,half:2.2,id:0};
        let road=w.map.idx(8,20).unwrap() as u32;
        let (sx,sz)=w.map.center(road as usize);
        let mut van=parked_scene(Haul,17,road,depot,depot,(sx,sz+KERB),std::f32::consts::FRAC_PI_2);
        let worker=w.spawn(1,32.,true,182).unwrap();w.people[worker].state=State::Transit;
        w.people[worker].job=depot;van.crew.push(Hand{who:w.ph(worker),..Default::default()});van.load=4;
        w.drive_back(&mut van);assert_eq!(van.phase,Back);
        let mut min=f32::MAX;
        for t in 0..430{
            w.tick+=1;w.survey(&[]);let old=(van.x,van.z,van.yaw);
            assert!(w.advance_trip(&mut van));
            for k in 0..=8{
                let a=k as f32/8.;let p=(old.0+a*(van.x-old.0),old.1+a*(van.z-old.1));
                min=min.min(rectangle_gap(&World::service_body(&van,p,old.2+a*(van.yaw-old.2)),&fixed));
            }
            assert!(min>=-0.0002,"registered stationary car must remain solid (gap {min}m)");
            if reload&&t==350{w.services.fleet.push(van);w=World::load(&w.save()).unwrap();van=w.services.fleet.pop().unwrap();}
        }
        assert!(min<2. && van.v==0. && van.x<fixed.x);
        assert_eq!(w.services.dumped,0);
        // Make a lawful recovery space available to the empty car, then
        // use the existing legacy-traffic recovery, not a fabricated
        // opening in collision data. It must remain the same owned car.
        let reopened=w.place(PARKING,55,18,1,1.).unwrap();
        assert!(w.traffic.vehicles[id].trip.is_none());
        w.repair_legacy_traffic();
        assert_eq!(w.traffic.rules.towed,1);assert_eq!(w.parking_count(reopened),1);
        assert_eq!(w.traffic.vehicles[id].owner,Owner::Citizen(h));
        assert!(w.traffic.vehicles[id].bay.is_some());
        let mut prev=(van.x,van.z);let mut truck_m=0.;
        for _ in 0..2000 {
            w.tick+=1;w.survey(&[]);let keep=w.advance_trip(&mut van);
            let ds=(van.x-prev.0).hypot(van.z-prev.1);assert!(ds<=World::speed(Haul)+0.001);
            truck_m+=ds;prev=(van.x,van.z);if !keep{break;}
        }
        assert_eq!(w.services.dumped,4);assert_eq!(w.services.filled.get(&depot),Some(&4));
        assert!(truck_m>300.);
        eprintln!("stationary private car reload={reload}: min gap {min}, resumed truck {truck_m}m");

    }
    #[test] fn garbage_truck_waits_for_stranded_private_car(){stranded_car_service_route(false)}
    #[test] fn stranded_car_is_solid_to_returning_truck_after_reload(){stranded_car_service_route(true)}

    #[test]
    fn parked_private_stall_uses_oriented_corners_not_a_blocked_radius(){
        use crate::traffic::{Owner,PARKING};
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.draw_road(8,20,70,20);w.roads.rebuild(&w.map);
        let lot=w.place(PARKING,36,18,1,1.).unwrap();let id=w.add_vehicle(Owner::City(1),lot).unwrap();
        let car=&w.traffic.vehicles[id];let (x,z,yaw)=(car.x,car.z,car.heading);
        let (s,c)=yaw.sin_cos();let point=|side:f32,f:f32|(x+side*c+f*s,z-side*s+f*c);
        let road=w.b(lot).unwrap().access;
        let truck=parked_scene(Supply,17,road,lot,lot,point(2.21,-2.),yaw);
        w.survey(&[]);
        // Half widths 1.24 + .94 = 2.18. A legal 3cm gap is not a crash.
        assert!(!w.service_body_blocked(&truck,point(2.21,-2.),yaw,point(2.21,-1.),yaw));
        // An angled corner would enter the car even though its centre stays put.
        assert!(w.service_body_blocked(&truck,point(2.21,0.),yaw,point(2.21,0.),yaw+0.11));
        assert!(w.service_body_blocked(&truck,point(2.21,-2.),yaw,point(2.13,-1.9),yaw));
        // Legacy overlaps can decrease. Reversing deeper is not legal.
        assert!(!w.service_body_blocked(&truck,point(2.1,0.),yaw,point(2.15,0.),yaw));
        assert!(w.service_body_blocked(&truck,point(2.1,0.),yaw,point(2.05,0.),yaw));
    }
    #[test]
    fn frontier_ambulance_waits_for_a_blocking_van_then_finishes_its_real_trip(){
        frontier_blocked_return(Medic,HOSPITAL);
    }

    #[test]
    fn frontier_refuse_truck_never_pushes_through_a_crossing_vehicle(){
        frontier_blocked_return(Haul,DUMP);
    }

    #[test]
    fn returning_ambulance_drives_past_parked_engine_and_delivers_its_patient(){
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
        w.cfg.auto_war=false;w.cfg.auto_growth=false;
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
        let clinic=w.place(HOSPITAL,52,21,1,1.).unwrap();
        let home=w.place(crate::catalog::kind::HOUSE,31,21,1,1.).unwrap();
        let road=w.map.idx(15,20).unwrap() as u32;
        let (sx,sz)=w.map.center(road as usize);
        let mut van=parked_scene(Medic,17,road,clinic,0,(sx,sz+KERB),std::f32::consts::FRAC_PI_2);
        for k in 0..2{let i=w.spawn(1,25.,true,k+100).unwrap();w.people[i].state=State::Transit;
            w.people[i].job=clinic;van.crew.push(Hand{who:w.ph(i),..Default::default()});}
        let i=w.spawn(1,30.,true,88).unwrap();w.people[i].health=0.41;w.people[i].state=State::Transit;
        van.target=w.ph(i);van.load=1;w.drive_back(&mut van);
        assert_eq!(van.phase,Back);
        let mid=w.b(home).unwrap().access;
        let a=w.site(mid,w.b(home).unwrap().door).at(KERB,0.);
        let fire=parked_scene(Fire,29,mid,clinic,home,a,std::f32::consts::FRAC_PI_2);
        let mut min_gap=f32::MAX;let mut moved=0.;let mut arrived=false;
        for _ in 0..1300 {
            w.tick+=1;w.survey(std::slice::from_ref(&fire));
            w.services.bays=vec![a];
            let old=(van.x,van.z);let keep=w.advance_trip(&mut van);
            let step=(van.x-old.0).hypot(van.z-old.1);
            assert!(step<=World::speed(Medic)+0.001,"no teleport: {step}");
            moved+=step;
            let car=World::service_body(&van,(van.x,van.z),van.yaw);
            let gap=rectangle_gap(&car,&w.services.cars[0]);min_gap=min_gap.min(gap);
            assert!(gap>=-0.0002,"vehicle bodies overlap at {gap}");
            if !keep {arrived=true;break;}
        }
        eprintln!("ambulance stops at {:?} vs engine {a:?}, phase {:?}, waited {}, ticks {}, moved {moved}, minimum gap {min_gap}",(van.x,van.z),van.phase,van.wait,van.timer);
        assert!(arrived&&w.services.treated==1&&w.people[i].place==clinic&&w.people[i].act==Act::Heal,
            "one parked parallel engine must not obstruct an entire usable driving lane");
        assert!(moved>300.);
    }


    #[test]
    fn loaded_legacy_lane_unblocks_two_parked_bays_with_checked_reverse(){
        for duty in [Medic,Supply,Fire,Crane]{
        for (vertical,dir) in [(false,1.),(false,-1.),(true,1.),(true,-1.)]{
            let mut w=World::new(128,42);
            w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
            w.cfg.auto_war=false;w.cfg.auto_growth=false;
            let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
            let (cx,cz)=(32,32);
            if vertical{w.draw_road(cx,10,cx,55);}else{w.draw_road(10,cz,55,cz);}
            w.roads.rebuild(&w.map);
            let clinic=if vertical{w.place(HOSPITAL,cx+1,48,1,1.).unwrap()}else{w.place(HOSPITAL,48,cz+1,1,1.).unwrap()};
            let r=w.map.idx(cx,cz).unwrap();let ctr=w.map.center(r);
            let f=if vertical{(0.,dir)}else{(dir,0.)};
            let right=(-f.1,f.0);let yaw=angle(f);
            let at=|a:f32,n:f32|(ctr.0+a*f.0+n*right.0,ctr.1+a*f.1+n*right.1);
            let mut van=parked_scene(duty,11,r as u32,clinic,0,ctr,yaw);
            let length=World::service_body(&van,ctr,yaw).body_half;
            let start=-3.85-length-0.01; // bumpers separated by 1cm
            let p=at(start,1.8);(van.x,van.z)=p;
            van.phase=Back;van.wait=123;van.timer=900;
            van.way=vec![at(-29.0,1.8),at(55.,1.8)];van.next=1;
            let driver=w.spawn(1,27.,true,8).unwrap();w.people[driver].state=State::Transit;
            van.crew.push(Hand{who:w.ph(driver),..Default::default()});
            let patient=w.spawn(1,30.,true,51).unwrap();w.people[patient].state=State::Transit;
            van.target=w.ph(patient);van.load=1;
            let guard_at=at(start-length-3.49-1.1,-0.6);
            let parked=[parked_scene(Fire,12,r as u32,clinic,0,at(0.,4.2),angle((-f.0,-f.1))),
                        parked_scene(Fire,13,r as u32,clinic,0,at(14.,4.2),angle((-f.0,-f.1))),
                        parked_scene(Supply,14,r as u32,clinic,0,guard_at,yaw),
                        parked_scene(Morgue,15,r as u32,clinic,0,at(3.,-1.5),angle((-f.0,-f.1)))];
            w.services.fleet.push(van);
            let stored_way=w.services.fleet[0].way.clone();
            let save=w.save();w=World::load(&save).unwrap();
            assert_eq!(w.services.fleet[0].way,stored_way,"do not edit saved routes on load");
            let mut van=w.services.fleet.pop().unwrap();
            assert_eq!(van.wait,123);
            w.survey(&parked);
            // A moving unit in the next lane isn't a kerb-gap recovery signal.
            w.services.bays=vec![at(40.,4.2)];
            assert!(!w.recover_kerb_lane(&mut van));assert_eq!(van.way,stored_way);
            assert_eq!((van.x,van.z),p);
            // No backing onto a junction/crossing even with a parked engine.
            let junction=w.map.idx(cx+right.0 as i32,cz+right.1 as i32).unwrap();
            w.map.road[junction]=true;
            w.services.bays=vec![at(0.,4.2),at(14.,4.2)];
            assert!(!w.recover_kerb_lane(&mut van));assert_eq!(van.way,stored_way);
            assert_eq!((van.x,van.z),p);w.map.road[junction]=false;
            // The old ambulance's rear bumper must wait for a real pedestrian
            // in the reverse clearance. The sharp old jam is not an override.
            let walker=w.spawn(1,24.,true,61).unwrap();
            w.people[walker].state=State::Possessed;w.people[walker].ride=Ride::Foot;
            (w.people[walker].x,w.people[walker].z)=at(start-World::half(duty)-0.35,1.8);
            if !w.movers.contains(&(walker as u32)){w.movers.push(walker as u32);}
            w.index_pedestrians();w.survey(&parked);
            for _ in 0..40{
                assert!(!w.steer(&mut van,World::speed(duty)));
                assert_eq!((van.x,van.z),p,"no backing through pedestrian");
                assert_eq!(van.way,stored_way);
            }
            assert!(van.wait>123);
            for _ in 0..32{
                w.people[walker].x+=right.0*0.15;w.people[walker].z+=right.1*0.15;
            }
            w.index_pedestrians();
            let mut arrived=false;let mut backed_up=false;let mut gap=f32::MAX;
            let mut total=0.;
            for _ in 0..1000{
                w.tick+=1;w.survey(&parked);
                w.services.bays=vec![at(0.,4.2),at(14.,4.2)];
                let old=(van.x,van.z);
                let prev_yaw=van.yaw;
                let done=w.steer(&mut van,World::speed(duty));
                let step=(van.x-old.0).hypot(van.z-old.1);total+=step;
                if (van.x-old.0)*f.0+(van.z-old.1)*f.1 < -0.01{backed_up=true;assert!(step<=0.161);}
                assert!(step<=1.701);
                let lateral=(van.x-ctr.0)*right.0+(van.z-ctr.1)*right.1;
                assert!(lateral>=1.49&&lateral<=1.81,"still inside the original driving half of the street");
                for a in [0.25,0.5,0.75,1.]{
                    let pose=World::service_body(&van,(old.0+(van.x-old.0)*a,old.1+(van.z-old.1)*a),prev_yaw+(van.yaw-prev_yaw)*a);
                    let c=(pose.x-ctr.0)*right.0+(pose.z-ctr.1)*right.1;
                    let extent=pose.body_half*(pose.sin*right.0+pose.cos*right.1).abs()
                        +pose.width*(pose.cos*right.0-pose.sin*right.1).abs();
                    assert!(c-extent>=-0.001,"chassis left its own lane: {}",c-extent);
                    for obs in &w.services.cars{gap=gap.min(rectangle_gap(&pose,obs));}
                }
                assert!(gap>=-0.0002,"saved vehicle must move physically clear: {gap}");
                if done {arrived=true;break;}
            }
            eprintln!("legacy {duty:?} vertical {vertical} dir {dir} arrived {arrived}, pose {:?}, waited {}, length {total:.2}, gap {gap:.4}",(van.x,van.z),van.wait);
            assert!(arrived&&backed_up);
            assert_eq!((van.x,van.z),at(55.,1.8));assert_eq!(van.load,1);assert_eq!(van.target,w.ph(patient));
        }}
    }

    #[test]
    fn working_loader_stops_for_police_and_resumes_when_clear(){
        let mut w=World::new(64,7);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
        let cell=w.map.idx(25,27).unwrap();w.map.road[cell]=true;
        let (x,z)=w.map.center(cell);
        let mut loader=Trip{id:1,duty:Loader,phase:Work,base:0,target:0,crew:vec![],road:cell as u32,
            aim:(x,z),way:vec![],next:0,x,z:z-5.,yaw:0.,bay:0,load:0,timer:0,step:0,rounds:0,v:0.,wait:0};
        let police=Trip{id:2,duty:Police,phase:Work,base:0,target:0,crew:vec![],road:cell as u32,
            aim:(x,z),way:vec![],next:0,x,z,yaw:std::f32::consts::FRAC_PI_2,bay:0,load:0,timer:0,step:0,rounds:0,v:0.,wait:0};
        w.services.cars.push(World::service_body(&police,(x,z),police.yaw));
        let destination=(x,z+5.);
        for _ in 0..200{
            assert!(!w.shift_to(&mut loader,destination,0.14));
            let a=World::service_body(&loader,(loader.x,loader.z),loader.yaw);
            assert!(rectangle_gap(&a,&w.services.cars[0])>=-0.0001);
        }
        assert!(loader.wait>100);
        assert!(loader.z<z-2.9,"loader stopped before the side of the police car");
        w.services.cars.clear();
        assert!((0..100).any(|_|w.shift_to(&mut loader,destination,0.14)));
        assert!((loader.z-destination.1).abs()<0.001);
        assert_eq!(loader.wait,0);
    }

    #[test]
    fn parked_van_turn_does_not_sweep_into_adjacent_fire_engine(){
        let mut w=World::new(64,7);
        let cell=w.map.idx(25,27).unwrap();let (x,z)=w.map.center(cell);
        let mut van=Trip{id:1,duty:Medic,phase:Work,base:0,target:0,crew:vec![],road:cell as u32,
            aim:(x,z),way:vec![],next:0,x,z,yaw:0.,bay:0,load:0,timer:0,step:0,rounds:0,v:0.,wait:0};
        let fire=Trip{id:2,duty:Fire,phase:Work,base:0,target:0,crew:vec![],road:cell as u32,
            aim:(x,z),way:vec![],next:0,x:x+2.7,z,yaw:0.,bay:0,load:0,timer:0,step:0,rounds:0,v:0.,wait:0};
        w.services.cars.push(World::service_body(&fire,(fire.x,fire.z),fire.yaw));
        let wanted=std::f32::consts::FRAC_PI_2;
        let mut refused=false;
        for _ in 0..100 {
            refused|=!w.site_turn(&mut van,wanted,0.02);
            let a=World::service_body(&van,(van.x,van.z),van.yaw);
            assert!(rectangle_gap(&a,&w.services.cars[0])>=-0.0001);
        }
        assert!(refused&&van.yaw<wanted-0.2);
        w.services.cars.clear();
        for _ in 0..100{assert!(w.site_turn(&mut van,wanted,0.02));}
        assert!((van.yaw-wanted).abs()<0.001);
    }
    #[test]
    fn crew_still_sees_van_while_service_fleet_is_borrowed(){
        let mut w=World::new(64,7);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.0);
        let cell=w.map.idx(25,27).unwrap();
        let (x,z)=w.map.center(cell);
        w.services.fleet.push(Trip{id:99,duty:Repair,phase:Work,base:0,target:0,crew:vec![],road:cell as u32,
            aim:(x,z),way:vec![],next:0,x,z,yaw:0.,bay:0,load:0,timer:0,step:0,rounds:0,v:0.,wait:0});
        w.index_pedestrians();
        let fleet=std::mem::take(&mut w.services.fleet);
        w.survey(&fleet);
        w.services.walking_fleet=true;
        let from=(x+1.65,z);let to=(x+1.45,z);
        assert!(!w.pedestrian_clear(from,to),"crew cannot enter its own solid cab");
        assert!(w.pedestrian_clear(to,from),"a legacy overlap can escape");
        assert!(w.pedestrian_clear(from,from),"a legal door remains reachable");
    }
    #[test]
    fn jammed_ambulance_unloads_crew_and_actual_patient_safely_after_reload(){
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
        let base=w.place(HOSPITAL,39,21,1,1.).unwrap();
        let crew=w.spawn(1,25.,true,1).unwrap();let patient=w.spawn(1,25.,true,2).unwrap();
        let who=w.ph(crew);let target=w.ph(patient);
        let cell=w.map.idx(30,20).unwrap();let (x,z)=w.map.center(cell);
        for i in [crew,patient]{
            let p=&mut w.people[i];p.state=State::Transit;p.ride=Ride::Foot;(p.x,p.z)=(x,z);p.has_car=false;
        }
        w.people[patient].health=0.2;w.tick+=1;
        w.services.fleet.push(Trip{id:99,duty:Medic,phase:Out,base,target,crew:vec![Hand{who,..Hand::default()}],road:cell as u32,
            aim:(x,z+2.),way:vec![(x,z),(x,z+2.)],next:1,x,z,yaw:0.,bay:0,load:1,timer:5400,step:0,rounds:0,v:0.,wait:0});
        w.index_pedestrians();w.update_services();
        assert_eq!(w.services.fleet[0].step,ABANDON_CAB);
        assert_eq!(w.people[patient].state,State::Transit);
        // The saved abort phase is authoritative; restoring it cannot
        // teleport the remaining crew or invent another patient.
        let save=w.save();let mut w=World::load(&save).unwrap();
        assert_eq!(w.services.fleet[0].step,ABANDON_CAB);
        for _ in 0..5{w.tick+=1;w.index_pedestrians();w.update_services();}
        assert!(w.services.fleet.is_empty());
        assert_eq!(w.people[crew].state,State::Moving);
        assert_eq!(w.people[patient].state,State::Hurt);
        let p=&w.people[crew];let q=&w.people[patient];
        assert!((p.x-q.x).hypot(p.z-q.z)>=0.499);
        assert!((p.x-x).hypot(p.z-z)>1.65&&(q.x-x).hypot(q.z-z)>1.65);
        assert_eq!(w.population,2);
    }
    // A normal municipal road edit may disconnect the kerb after the
    // patient has been loaded. The occupied van must not panic, strand
    // the patient permanently, or "drive" directly across the missing road.
    #[test]
    fn medical_return_after_road_disconnect_releases_the_patient_at_real_door() {
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
        let base=w.place(HOSPITAL,39,21,1,1.).unwrap();
        let a=w.spawn(1,25.,true,1).unwrap();
        let b=w.spawn(1,25.,true,2).unwrap();
        let patient=w.spawn(1,25.,true,3).unwrap();
        let target=w.ph(patient);
        let cell=w.map.idx(30,20).unwrap();let (x,z)=w.map.center(cell);
        for i in [a,b,patient] {
            let p=&mut w.people[i];p.state=State::Transit;p.ride=Ride::Foot;(p.x,p.z)=(x,z+4.2);p.has_car=false;
        }
        w.people[patient].health=0.2;
        let missing=w.map.idx(34,20).unwrap();
        assert!(w.set_road(missing,false));w.roads.rebuild(&w.map);
        assert_ne!(w.roads.net[cell],w.roads.net[w.b(base).unwrap().access as usize]);
        w.services.fleet.push(Trip{id:99,duty:Medic,phase:Board,base,target,
            crew:vec![Hand{who:w.ph(a),..Hand::default()},Hand{who:w.ph(b),..Hand::default()}],road:cell as u32,
            aim:(x,z+6.0),way:vec![],next:0,x,z:z+4.2,yaw:std::f32::consts::FRAC_PI_2,
            bay:0,load:1,timer:0,step:2,rounds:0,v:0.,wait:0});
        w.tick+=1;w.index_pedestrians();w.update_services();
        assert_eq!(w.services.fleet[0].step,ABANDON_CAB);
        assert_eq!(w.people[patient].state,State::Transit);
        let save=w.save();let mut w=World::load(&save).unwrap();
        for _ in 0..20 {w.tick+=1;w.index_pedestrians();w.update_services();}
        assert!(w.services.fleet.is_empty());
        assert_eq!(w.people[patient].state,State::Hurt);
        assert_eq!(w.people[patient].health,0.2);
        assert_eq!(w.services.treated,0);
        assert_eq!(w.population,3);
        for i in [a,b,patient] {
            let p=&w.people[i];
            let d=(p.x-x).hypot(p.z-z-4.2);
            assert!(d>1.65&&d<3.0,"must exit via actual cab side, distance {d}");
        }
    }

    // A repair or closure at the call address need not disable travel
    // from the actual bay if the bay still belongs to a connected road.
    #[test]
    fn medical_return_routes_from_the_actual_kerb_even_if_scene_road_is_removed() {
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
        let base=w.place(HOSPITAL,39,21,1,1.).unwrap();
        let a=w.spawn(1,25.,true,1).unwrap();
        let b=w.spawn(1,25.,true,2).unwrap();
        let patient=w.spawn(1,25.,true,3).unwrap();
        let target=w.ph(patient);
        let scene=w.map.idx(30,20).unwrap();
        let cell=w.map.idx(32,20).unwrap();let (x,z)=w.map.center(cell);
        for i in [a,b,patient] {
            let p=&mut w.people[i];p.state=State::Transit;p.ride=Ride::Foot;(p.x,p.z)=(x,z+4.2);p.has_car=false;
        }
        w.people[patient].health=0.2;
        assert!(w.set_road(scene,false));w.roads.rebuild(&w.map);
        assert_eq!(w.roads.net[cell],w.roads.net[w.b(base).unwrap().access as usize]);
        w.services.fleet.push(Trip{id:99,duty:Medic,phase:Board,base,target,
            crew:vec![Hand{who:w.ph(a),..Hand::default()},Hand{who:w.ph(b),..Hand::default()}],road:scene as u32,
            aim:(x,z+6.0),way:vec![],next:0,x,z:z+4.2,yaw:std::f32::consts::FRAC_PI_2,
            bay:0,load:1,timer:0,step:2,rounds:0,v:0.,wait:0});
        for _ in 0..1000 {
            w.tick+=1;w.index_pedestrians();w.update_services();
            if w.services.treated>0 {break;}
        }
        assert_eq!(w.services.treated,1,"connected ambulance must complete the hospital delivery");
        assert_eq!(w.people[patient].state,State::Inside);
        assert_eq!(w.people[patient].place,base);
        assert_eq!(w.people[patient].act,Act::Heal);
        assert!((w.people[patient].health-0.35).abs()<0.0001);
    }

    #[test]
    fn worker_can_reach_clear_ground_near_a_waiting_pedestrian() {
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
        let cell=w.map.idx(30,20).unwrap();let (x,z)=w.map.center(cell);
        let i=w.spawn(1,27.,true,77).unwrap();let who=w.ph(i);
        let j=w.spawn(1,30.,true,88).unwrap();
        let mut fail=vec![];
        for r in [0.52f32,0.58,0.64,0.72,0.80,1.0,1.5,2.0] {
          for k in 0..16 {
              let (s,c)=(k as f32*std::f32::consts::TAU/16.).sin_cos();
              let start=(x-4.0,z+5.0);let target=(x,z+5.0);
              {let p=&mut w.people[i];(p.x,p.z)=start;p.state=State::Duty;p.ride=Ride::Foot;p.heading=std::f32::consts::FRAC_PI_2;p.waited=0;}
              {let p=&mut w.people[j];(p.x,p.z)=(target.0+s*r,target.1+c*r);p.state=State::Possessed;p.ride=Ride::Foot;}
              let mut arrived=false;
              for _ in 0..350 {
                w.tick+=1;w.index_pedestrians();
                let from=(w.people[i].x,w.people[i].z);
                let there=w.walk(who,target);
                let to=(w.people[i].x,w.people[i].z);
                let body=(w.people[j].x,w.people[j].z);
                assert!((to.0-from.0).hypot(to.1-from.1)<=WALK+0.0001);
                assert!((to.0-body.0).hypot(to.1-body.1)>=0.4999);
                assert!(w.pedestrian_clear(from,to),"worker clips stopped vehicle");
                if there {arrived=true;break;}
              }
              if !arrived{fail.push((r,k,w.people[i].x-x,w.people[i].z-z));}
          }
        }
        assert!(fail.is_empty(),"stalled service walkers: {fail:?}");
    }

    #[test]
    fn worker_detours_a_stopped_car_and_waiting_pedestrian() {
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
        let cell=w.map.idx(30,20).unwrap();let (x,z)=w.map.center(cell);
        let i=w.spawn(1,27.,true,77).unwrap();let who=w.ph(i);
        let j=w.spawn(1,30.,true,88).unwrap();
        let mut fail=vec![];
        for zoff in [4.0,4.5,5.0,5.5,6.0,7.0] {
          for width in [-1.5,-1.0,-0.5,0.,0.5,1.0,1.5] {
            for bx in [-3.,-2.,-1.,0.,1.,2.,3.] {
              let car=(x,z+zoff);
              w.traffic.vehicles.clear();
              w.traffic.vehicles.push(crate::traffic::Vehicle{owner:crate::traffic::Owner::City(1),x:car.0,z:car.1,heading:std::f32::consts::FRAC_PI_2,bay:None,trip:None,shown:(0.,0.,0)});
              let start=(x-5.0,car.1+width);let target=(x+5.,car.1+width);
              {let p=&mut w.people[i];(p.x,p.z)=start;p.state=State::Duty;p.ride=Ride::Foot;p.heading=std::f32::consts::FRAC_PI_2;p.waited=0;}
              {let p=&mut w.people[j];(p.x,p.z)=(x+bx,car.1+1.8);p.state=State::Possessed;p.ride=Ride::Foot;}
              let mut arrived=false;
              for _ in 0..500 {
                w.tick+=1;w.index_pedestrians();
                let from=(w.people[i].x,w.people[i].z);
                let there=w.walk(who,target);
                let to=(w.people[i].x,w.people[i].z);
                let body=(w.people[j].x,w.people[j].z);
                assert!((to.0-from.0).hypot(to.1-from.1)<=WALK+0.0001);
                assert!((to.0-body.0).hypot(to.1-body.1)>=0.4999);
                assert!(w.pedestrian_clear(from,to),"worker clips stopped vehicle");
                if there {arrived=true;break;}
              }
              if !arrived{fail.push((zoff,width,bx,w.people[i].x-x,w.people[i].z-z));}
            }
          }
        }
        assert!(fail.is_empty(),"stalled service walkers: {fail:?}");
    }

    #[test]
    fn returning_medic_boards_at_a_free_door_when_bystander_blocks_nearest() {
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
        let base=w.place(HOSPITAL,39,21,1,1.).unwrap();
        let cell=w.map.idx(30,20).unwrap();let (x,z)=w.map.center(cell);
        let i=w.spawn(1,27.,true,77).unwrap();let who=w.ph(i);
        let (vx,vz)=(x,z+4.0);
        {let p=&mut w.people[i];(p.x,p.z)=(x+2.0,z+6.5);p.state=State::Duty;p.ride=Ride::Foot;}
        let t=Trip{id:99,duty:Medic,phase:Board,base,target:0,
            crew:vec![Hand{who,..Default::default()}],road:cell as u32,aim:(x,z+7.),way:vec![],next:0,
            x:vx,z:vz,yaw:std::f32::consts::FRAC_PI_2,bay:2,load:0,timer:0,step:0,rounds:0,v:0.,wait:0};
        w.services.fleet.push(t);
        w.index_pedestrians();
        let block=w.cab_door(&w.services.fleet[0],who,false).unwrap();
        let j=w.spawn(1,30.,true,88).unwrap();
        {let p=&mut w.people[j];(p.x,p.z)=block;p.state=State::Possessed;p.ride=Ride::Foot;}
        w.tick+=1;w.index_pedestrians();
        let choice=w.cab_door(&w.services.fleet[0],who,false).unwrap();
        assert!((choice.0-block.0).hypot(choice.1-block.1)>=0.499,"the closest boarding point is occupied by a civilian");
        for _ in 0..400 {
            w.tick+=1;w.index_pedestrians();w.update_services();
            if w.people[i].state==State::Transit{
                assert_eq!((w.people[j].x,w.people[j].z),block);
                return;
            }
        }
        panic!("returning worker never boarded an alternate door");
    }

    #[test]
    fn medics_pick_up_weak_resident_at_door_and_load_behind_real_van(){
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
        let base=w.place(HOSPITAL,39,21,1,1.).unwrap();
        let home=w.place(HOUSE,30,21,1,1.).unwrap();
        let at=w.door_approach(w.b(home).unwrap());
        let road=w.b(home).unwrap().access;
        let s=w.site(road,at);
        let (x,z)=s.at(KERB,14.);
        let mut crew=Vec::new();
        for j in 0..2 {
            let i=w.spawn(1,25.,true,j+1).unwrap();
            let h=w.ph(i);
            let q=s.at(6.5,12.+j as f32);
            let p=&mut w.people[i];(p.x,p.z)=q;p.state=State::Duty;p.ride=Ride::Foot;
            crew.push(Hand{who:h,..Hand::default()});
        }
        let patient=w.spawn(1,25.,true,7).unwrap();let target=w.ph(patient);
        {let p=&mut w.people[patient];(p.x,p.z)=at;p.state=State::Hurt;p.health=0.2;p.ride=Ride::Foot;p.wake=w.tick+4000;}
        w.services.fleet.push(Trip{id:99,duty:Medic,phase:Work,base,target,crew,road,aim:at,way:vec![],next:0,x,z,yaw:angle(s.d),bay:2,load:0,timer:0,step:0,rounds:0,v:0.,wait:0});
        let mut lifted=false;
        for _ in 0..1000 {
            w.tick+=1;w.index_pedestrians();w.update_services();
            let t=w.services.fleet.iter().find(|t|t.id==99).unwrap();
            if t.step==1&&t.phase==Work {
                lifted=true;
                assert!(t.crew.iter().all(|h|h.carry==STRETCHER));
            }
            if t.load==1 {
                assert!(lifted);
                assert_eq!(w.people[patient].state,State::Transit);
                assert!(t.crew.iter().all(|h| w.p(h.who).is_some_and(|p| (p.x-x).hypot(p.z-z)>3.0)));
                return;
            }
        }
        let t=&w.services.fleet[0];
        panic!("not picked up: step={} phase={:?} timer={} crew={:?}",t.step,t.phase,t.timer,t.crew.iter().map(|h|w.p(h.who).map(|p|(p.x,p.z,h.step,h.t))).collect::<Vec<_>>());
    }

    #[test]
    fn medical_bearers_choose_free_contact_when_a_pedestrian_blocks_the_door(){
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
        let base=w.place(HOSPITAL,39,21,1,1.).unwrap();
        let home=w.place(HOUSE,30,21,1,1.).unwrap();
        let at=w.door_approach(w.b(home).unwrap());
        let road=w.b(home).unwrap().access;
        let s=w.site(road,at);
        let (x,z)=s.at(KERB,14.);
        let mut crew=Vec::new();
        for j in 0..2 {
            let i=w.spawn(1,25.,true,j+1).unwrap();
            let h=w.ph(i);
            let q=s.at(6.5,12.+j as f32);
            let p=&mut w.people[i];(p.x,p.z)=q;p.state=State::Duty;p.ride=Ride::Foot;
            crew.push(Hand{who:h,..Hand::default()});
        }
        let patient=w.spawn(1,25.,true,7).unwrap();let target=w.ph(patient);
        {let p=&mut w.people[patient];(p.x,p.z)=at;p.state=State::Hurt;p.health=0.2;p.ride=Ride::Foot;p.wake=w.tick+4000;}
        // A stationary civilian occupies the usual first contact position.
        // The medics must select a different valid pair rather than keep
        // trying to stand on top of that person.
        let initial=w.bearer_points(&crew,at,angle(s.d)).unwrap();
        let block=initial[0];
        let bystander=w.spawn(1,25.,true,9).unwrap();
        {let p=&mut w.people[bystander];(p.x,p.z)=block;p.state=State::Possessed;p.ride=Ride::Foot;}
        w.index_pedestrians();
        let alternatives=w.bearer_points(&crew,at,angle(s.d)).unwrap();
        assert!(alternatives.iter().all(|q| (q.0-block.0).hypot(q.1-block.1)>=0.499),
            "medical contact target is occupied by a civilian");
        w.services.fleet.push(Trip{id:99,duty:Medic,phase:Work,base,target,crew,road,aim:at,way:vec![],next:0,x,z,yaw:angle(s.d),bay:2,load:0,timer:0,step:0,rounds:0,v:0.,wait:0});
        let mut lifted=false;
        for _ in 0..1000 {
            w.tick+=1;w.index_pedestrians();w.update_services();
            let t=w.services.fleet.iter().find(|t|t.id==99).unwrap();
            if t.step==1&&t.phase==Work {
                lifted=true;
                assert!(t.crew.iter().all(|h|h.carry==STRETCHER));
            }
            if t.load==1 {
                assert!(lifted);
                assert_eq!(w.people[patient].state,State::Transit);
                assert!(t.crew.iter().all(|h| w.p(h.who).is_some_and(|p| (p.x-x).hypot(p.z-z)>3.0)));
                return;
            }
        }
        let t=&w.services.fleet[0];
        panic!("not picked up: step={} phase={:?} timer={} crew={:?}",t.step,t.phase,t.timer,t.crew.iter().map(|h|w.p(h.who).map(|p|(p.x,p.z,h.step,h.t))).collect::<Vec<_>>());
    }

    #[test]
    fn medical_stretcher_avoids_stationary_passerby_and_loads_at_clear_rear() {
        let mut failures=vec![];
        let mut checked=0;
        for offset in [-2.0_f32,-1.0,0.0,1.0,2.0,3.0,4.0,5.0,6.0,7.0,8.0,8.75,9.0,9.35,9.5,10.0,10.5,11.0] {
          for lateral in [3.8_f32,4.2,4.5,5.0,5.5,6.0,6.5,7.5,8.5] {
            let mut w=World::new(128,42);
            w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
            let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
            w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
            let base=w.place(HOSPITAL,39,21,1,1.).unwrap();
            let home=w.place(HOUSE,30,21,1,1.).unwrap();
            let at=w.door_approach(w.b(home).unwrap());
            let road=w.b(home).unwrap().access;
            let s=w.site(road,at);
            let (x,z)=s.at(KERB,14.);
            let mut crew=Vec::new();
            for j in 0..2 {
                let i=w.spawn(1,25.,true,j+1).unwrap();
                let h=w.ph(i);
                let q=s.at(6.5,12.+j as f32);
                let p=&mut w.people[i];(p.x,p.z)=q;p.state=State::Duty;p.ride=Ride::Foot;
                crew.push(Hand{who:h,..Hand::default()});
            }
            let patient=w.spawn(1,25.,true,7).unwrap();let target=w.ph(patient);
            {let p=&mut w.people[patient];(p.x,p.z)=at;p.state=State::Hurt;p.health=0.2;p.ride=Ride::Foot;p.wake=w.tick+4000;}
            let block=s.at(lateral,offset);
            let b=w.spawn(1,25.,true,9).unwrap();
            {let p=&mut w.people[b];(p.x,p.z)=block;p.state=State::Possessed;p.ride=Ride::Foot;}
            if !w.pedestrian_surface(b,block,false) || (at.0-block.0).hypot(at.1-block.1)<0.5 { continue; }
            checked+=1;
            w.services.fleet.push(Trip{id:99,duty:Medic,phase:Work,base,target,crew,road,aim:at,way:vec![],next:0,x,z,yaw:angle(s.d),bay:2,load:0,timer:0,step:0,rounds:0,v:0.,wait:0});
            let mut overlap=false; let mut gap=10.0_f32;
            for _ in 0..600 {
                w.tick+=1;w.index_pedestrians();w.update_services();
                if w.services.fleet.iter().any(|t|t.id==99&&matches!(t.step,1|3)&&t.phase==Work){
                    let p=&w.people[patient];gap=gap.min((p.x-block.0).hypot(p.z-block.1));overlap|=gap<0.499;
                }
                if w.services.fleet.iter().any(|t|t.id==99&&t.load==1){break;}
            }
            assert_eq!((w.people[b].x,w.people[b].z),block, "stretcher must not push the passerby");
            if overlap || !w.services.fleet.iter().any(|t|t.id==99&&t.load==1){
                println!("overlap {overlap}, gap {gap}");
                let t=&w.services.fleet[0];
                failures.push((offset,lateral,t.step,t.phase,w.people[patient].x,w.people[patient].z));
                println!("blocked {:?} at {:?}; vehicle {:?}, patient {:?}, workers {:?}, step {:?}",(offset,lateral),block,(x,z),at,t.crew.iter().map(|h|w.p(h.who).map(|p|(p.x,p.z,h.step,h.t))).collect::<Vec<_>>(),t.step);
            }
          }
        }
        assert!(checked>=100,"too few walkable fixtures: {}",checked);
        println!("checked {} walkable layouts",checked);
        assert!(failures.is_empty(),"{:?}",failures);
    }
    #[test]
    fn actual_pickup_load_does_not_claim_other_deceased_residents_on_the_same_road(){
        let mut w=World::new(64,7);
        for h in [1,2] {
            w.services.bodies.insert(h,Body{city:1,at:(1.,h as f32),road:1,violent:false,tick:0});
        }
        let mut t=Trip{id:1,duty:Funeral,phase:Work,base:0,target:1,crew:vec![],road:1,aim:(1.,1.),way:vec![],next:0,x:0.,z:0.,yaw:0.,bay:0,load:0,timer:0,step:0,rounds:0,v:0.,wait:0};
        assert!(w.aboard(&t).is_empty());
        t.load=1;
        assert_eq!(w.aboard(&t),vec![1]);
        assert!(w.services.bodies.contains_key(&2));
    }
    #[test]
    fn maintenance_truck_obeys_red_then_proceeds_without_abandoning_trip(){
        use crate::signals::{signal_phase,SIGNAL_CYCLE};
        let mut w=World::new(64,7);
        let cell=w.map.idx(25,27).unwrap();w.map.road[cell]=true;
        for d in 0..4{let a=w.map.step(cell,d).unwrap();w.map.road[a]=true;}
        let (x,z)=w.map.center(cell);let (cx,cz)=w.map.xz(cell);
        let offset=signal_phase(0,cx,cz);
        w.tick=(SIGNAL_CYCLE+210-offset)%SIGNAL_CYCLE;
        let mut t=Trip{id:99,duty:Supply,phase:Out,base:0,target:0,crew:vec![],road:cell as u32,aim:(x,z+12.0),way:vec![(x,z+12.0)],next:0,x,z:z-12.0,yaw:0.0,bay:0,load:0,timer:0,step:0,rounds:0,v:0.0,wait:0};
        for _ in 0..80{w.services.crossings.clear();assert!(!w.steer(&mut t,1.1));}
        assert!(t.z<=z-6.0-World::half(Supply)+0.01,"truck must not cover the crossing: {}",t.z-z);
        assert!(t.wait<10,"red does not count as a jam");
        w.tick=(SIGNAL_CYCLE+0-offset)%SIGNAL_CYCLE;
        let mut arrived=false;
        for _ in 0..160{w.services.crossings.clear();if w.steer(&mut t,1.1){arrived=true;break;}}
        assert!(arrived,"ordinary truck resumes its route on green");
    }
    #[test]
    fn supply_releases_a_crew_with_a_pallet_when_the_site_is_gone() {
        let mut w = World::new(64, 7);
        let road = w.map.idx(25, 27).unwrap() as u32;
        let (x, z) = w.map.center(road as usize);
        let site = w.site(road, (x, z + 6.));
        let hand = Hand { step: 1, carry: PLANKS, ..Default::default() };
        let mut t = Trip { id: 1, duty: Supply, phase: Work, base: 0, target: 0, crew: vec![hand],
            road, aim: (x, z + 6.), way: vec![], next: 0, x, z, yaw: 0., bay: 0, load: 0,
            timer: 15, step: 0, rounds: 0, v: 0., wait: 0 };
        assert!(w.work(&mut t, &site));
        assert_eq!((t.load, t.crew[0].carry, t.crew[0].step), (1, 0, 0));
        assert!(w.services.delivered.is_empty());
        assert_eq!(w.services.shipments, 0);
    }

    #[test]
    fn truck_clears_a_junction_after_its_front_enters_on_green() {
        use crate::signals::{signal_phase, NORTH_SOUTH_GREEN_END, SIGNAL_CYCLE};
        let mut w = World::new(64, 7);
        let cell = w.map.idx(25, 27).unwrap();
        w.map.road[cell] = true;
        for d in 0..4 {
            let a = w.map.step(cell, d).unwrap();
            w.map.road[a] = true;
        }
        let (x, z) = w.map.center(cell);
        let offset = signal_phase(0, 25, 27);
        w.tick = (SIGNAL_CYCLE + NORTH_SOUTH_GREEN_END - 1 - offset) % SIGNAL_CYCLE;
        let mut t = Trip { id: 99, duty: Supply, phase: Out, base: 0, target: 0, crew: vec![],
            road: cell as u32, aim: (x, z + 12.), way: vec![(x, z + 12.)], next: 0,
            x, z: z - 10.5, yaw: 0., bay: 0, load: 0, timer: 0, step: 0, rounds: 0, v: 1., wait: 0 };
        w.steer(&mut t, 1.1);
        assert!(t.z + World::half(Supply) > z - 6. && t.z < z - 6.);
        for _ in 0..30 {
            w.tick += 1;
            w.services.crossings.clear();
            w.steer(&mut t, 1.1);
            if t.z - World::half(Supply) > z + 6. { return; }
        }
        panic!("truck stranded on the zebra at {}", t.z - z);
    }

    #[test]
    fn sidewalk_crowd_bypasses_long_parked_truck_without_crossing_bodies(){
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
        let cell=w.map.idx(25,20).unwrap();let (cx,cz)=w.map.center(cell);
        let center=(cx,cz+4.2);let yaw=std::f32::consts::FRAC_PI_2;
        w.services.fleet.push(Trip{id:99,duty:Fire,phase:Work,base:0,target:0,crew:vec![],road:cell as u32,
            aim:(cx,cz+9.),way:vec![],next:0,x:center.0,z:center.1,yaw,bay:0,load:0,timer:0,step:0,rounds:0,v:0.,wait:0});
        let mut ids=Vec::new();
        for k in 0..8{
            let i=w.spawn(1,25.,true,k+1).unwrap();
            let p=&mut w.people[i];p.state=State::Moving;p.ride=Ride::Foot;
            p.x=cx-7.-k as f32*0.74;p.z=cz+4.2;
            ids.push(i);
        }
        let mut done=vec![false;ids.len()];let mut used=false;
        for tick in 0..600{
            w.tick=tick;w.index_pedestrians();
            for (k,&i) in ids.iter().enumerate(){
                if done[k]{continue;}
                let p=(w.people[i].x,w.people[i].z);let target=(cx+8.+k as f32*0.8,cz+4.2);
                let d=(p.0-target.0).hypot(p.1-target.1);if d<0.2{done[k]=true;continue;}
                let q=w.service_walk_detour(i,target,false);used|=q.is_some();let q=q.unwrap_or(target);
                let len=(p.0-q.0).hypot(p.1-q.1);let f=0.2f32.min(len)/len.max(0.0001);
                let next=(p.0+(q.0-p.0)*f,p.1+(q.1-p.1)*f);
                if let Some(q)=w.pedestrian_step(i,next,false){
                    assert!(w.pedestrian_clear(p,q));let c=&mut w.people[i];
                    if q!=p{c.heading=(q.0-p.0).atan2(q.1-p.1);}
                    (c.x,c.z)=q;
                }
            }
            for (a,&i) in ids.iter().enumerate(){for &j in &ids[a+1..]{
                let p=&w.people[i];let q=&w.people[j];assert!((p.x-q.x).hypot(p.z-q.z)>=0.499);
            }}
            if done.iter().all(|&b|b){break;}
        }
        assert!(used,"no geometric bypass was selected");
        assert!(done.iter().all(|&b|b),"crowd stalled: {:?}, positions {:?}",done,ids.iter().map(|&i|(w.people[i].x-cx,w.people[i].z-cz)).collect::<Vec<_>>());
    }
    #[test]
    fn approaching_ambulance_can_reach_its_kerb_without_cutting_a_parked_crew() {
        for (fx,fz) in [(-1.,0.),(1.,0.),(0.,-1.),(0.,1.)] {
            let mut w=World::new(128,42);
            w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
            let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
            let (cx,cz)=(40,40);
            if fx==0.{w.draw_road(cx,10,cx,70);}else{w.draw_road(10,cz,70,cz);}
            w.roads.rebuild(&w.map);
            let clinic=w.place(HOSPITAL,cx-15*fx as i32+(fz!=0.)as i32,cz-15*fz as i32+(fx!=0.)as i32,1,1.).unwrap();
            let road=w.map.idx(cx,cz).unwrap() as u32;
            let s=Site{r:w.map.center(road as usize),d:(fx,fz),n:(-fz,fx)};
            let (x,z)=s.at(LANE,-42.);
            let mut van=parked_scene(Medic,17,road,clinic,0,(x,z),angle(s.d));
            van.aim=s.at(KERB,0.);van.phase=Out;van.way=vec![(x,z),s.at(LANE,-24.)];van.next=1;
            let at=s.at(KERB,2.);
            let parked=parked_scene(Medic,18,road,clinic,0,at,angle(s.d));
            w.survey(std::slice::from_ref(&parked));w.services.bays=vec![at];
            assert!(w.park(&mut van,&s));
            let mut arrived=false;let mut dist=0.;let mut clearance=f32::MAX;
            for _ in 0..900{
                let old=(van.x,van.z,van.yaw);let done=w.steer(&mut van,1.7);
                let turn=(van.yaw-old.2).sin().atan2((van.yaw-old.2).cos());
                let step=(van.x-old.0).hypot(van.z-old.1);
                assert!(step<=1.701);dist+=step;
                for f in [0.,0.25,0.5,0.75,1.]{
                    let q=(old.0+f*(van.x-old.0),old.1+f*(van.z-old.1));
                    let body=World::service_body(&van,q,old.2+f*turn);
                    clearance=clearance.min(rectangle_gap(&body,&w.services.cars[0]));
                }
                if done {arrived=true;break;}
            }
            eprintln!("approach {fx},{fz} bay{} travelled {dist:.2}m min gap {clearance:.5}",van.bay);
            assert!(arrived&&dist>25.,"choose a physically reachable bay before entering the bend");
            assert!(clearance>=-0.0002);
            let dest=s.at(KERB,BAYS[van.bay as usize]);
            assert!((van.x-dest.0).hypot(van.z-dest.1)<0.02);
        }
    }

    #[test]
    fn stalled_old_ambulance_parking_curve_rebooks_only_along_open_street() {
        for (fx,fz) in [(-1.,0.),(1.,0.),(0.,-1.),(0.,1.)] {
            let mut w=World::new(128,42);
            w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
            let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
            let (cx,cz)=(40,40);
            if fx==0.{w.draw_road(cx,10,cx,70);}else{w.draw_road(10,cz,70,cz);}
            w.roads.rebuild(&w.map);
            let clinic=w.place(HOSPITAL,cx-15*fx as i32+(fz!=0.)as i32,cz-15*fz as i32+(fx!=0.)as i32,1,1.).unwrap();
            let road=w.map.idx(cx,cz).unwrap() as u32;
            let s=Site{r:w.map.center(road as usize),d:(fx,fz),n:(-fz,fx)};
            let (x,z)=s.at(LANE,-42.);
            let mut van=parked_scene(Medic,17,road,clinic,0,(x,z),angle(s.d));
            van.aim=s.at(KERB,0.);van.phase=Out;van.way=vec![(x,z),s.at(LANE,-24.)];van.next=1;
            let at=s.at(KERB,2.);
            let parked=parked_scene(Medic,18,road,clinic,0,at,angle(s.d));
            w.survey(&[]);w.services.bays.clear();assert!(w.park(&mut van,&s));
            assert_eq!(van.bay,2);
            w.survey(std::slice::from_ref(&parked));w.services.bays=vec![at,s.at(KERB,BAYS[2])];
            for _ in 0..900 {assert!(!w.steer(&mut van,1.7));if van.wait>=25&&van.v==0.{break;}}
            assert!(van.wait>=25&&van.wait<60);
            let stuck=(van.x,van.z,van.yaw);
            let beyond=s.at(0.,19.);let closed=w.map.at(beyond.0,beyond.1).unwrap();
            w.map.road[closed]=false;
            for _ in 0..101 {assert!(!w.steer(&mut van,1.7));assert_eq!((van.x,van.z,van.yaw),stuck);assert_eq!(van.bay,2);}
            w.map.road[closed]=true;
            let mut arrived=false;let mut dist=0.;let mut clearance=f32::MAX;
            for _ in 0..900{
                let old=(van.x,van.z,van.yaw);let done=w.steer(&mut van,1.7);
                let turn=(van.yaw-old.2).sin().atan2((van.yaw-old.2).cos());
                let step=(van.x-old.0).hypot(van.z-old.1);
                assert!(step<=1.701);assert!((van.x-old.0)*fx+(van.z-old.1)*fz>=-0.001);dist+=step;
                for f in [0.,0.25,0.5,0.75,1.]{
                    let q=(old.0+f*(van.x-old.0),old.1+f*(van.z-old.1));
                    let body=World::service_body(&van,q,old.2+f*turn);
                    clearance=clearance.min(rectangle_gap(&body,&w.services.cars[0]));
                }
                if done {arrived=true;break;}
            }
            eprintln!("approach {fx},{fz} bay{} travelled {dist:.2}m min gap {clearance:.5}",van.bay);
            assert!(arrived&&dist>15.,"choose a physically reachable bay before entering the bend");
            assert!(clearance>=-0.0002);
            let dest=s.at(KERB,BAYS[van.bay as usize]);
            assert!((van.x-dest.0).hypot(van.z-dest.1)<0.02);
        }
    }

    #[test]
    fn incident_parking_avoids_junctions_and_pedestrians_and_reserves_actual_loader(){
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.0);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.draw_road(10,20,60,20);w.draw_road(30,18,30,22);w.roads.rebuild(&w.map);
        let base=w.place(HOSPITAL,39,21,1,1.).unwrap();
        let cell=w.map.idx(30,20).unwrap();let (x,z)=w.map.center(cell);
        let site=w.site(cell as u32,(x,z+10.));
        let mut t=Trip{id:99,duty:Medic,phase:Out,base,target:0,crew:vec![],road:cell as u32,aim:(x,z+10.),
            way:vec![(x-30.,z+LANE),(x-18.,z+LANE)],next:1,x:x-30.,z:z+LANE,yaw:std::f32::consts::FRAC_PI_2,bay:0,load:0,timer:0,step:0,rounds:0,v:0.,wait:0};
        assert!(!w.incident_bay_clear(&t,&site,site.at(KERB,0.),false),"junction is not a parking bay");
        // One candidate contains a pedestrian; the whole vehicle footprint
        // must be empty even if the exact centre of the bay is clear.
        let candidate=site.at(KERB,14.);
        assert!(w.incident_bay_clear(&t,&site,candidate,false));
        let i=w.spawn(1,25.,true,3).unwrap();
        (w.people[i].x,w.people[i].z)=(candidate.0+2.,candidate.1);w.people[i].state=State::Moving;w.people[i].ride=Ride::Foot;
        w.index_pedestrians();
        assert!(!w.incident_bay_clear(&t,&site,candidate,false),"occupied end of bay is not clear");
        assert!(w.park(&mut t,&site));
        let end=*t.way.last().unwrap();
        assert_ne!(end,candidate);assert_ne!(end,site.at(KERB,0.));
        assert_eq!(end,site.at(KERB,BAYS[t.bay as usize]));
        let cell=w.map.idx(25,20).unwrap();let (x,z)=w.map.center(cell);let site=w.site(cell as u32,(x,z+10.));
        t.duty=Loader;t.road=cell as u32;t.aim=(x,z+10.);t.x=x-30.;t.z=z+LANE;t.way=vec![(x-30.,z+LANE),(x-18.,z+LANE)];t.next=1;t.step=0;w.services.bays.clear();
        let real=site.at(LOADER_APRON,-5.2);
        // The previous implementation checked a completely different bay.
        w.services.bays.push(real);
        assert!(!w.park(&mut t,&site));
        w.services.bays.clear();
        assert!(w.park(&mut t,&site));
        assert_eq!(w.services.bays,vec![real]);assert_eq!(*t.way.last().unwrap(),real);
    }
    #[test]
    fn loader_loads_without_perpendicular_turn_through_truck_or_facade(){
        let mut w=World::new(64,7);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.0);
        w.draw_road(10,20,44,20);w.roads.rebuild(&w.map);
        let cell=w.map.idx(25,20).unwrap();let (x,z)=w.map.center(cell);
        let site=w.site(cell as u32,(x,z+10.));
        for fwd in [-1.0f32,1.0] {
            let (x,z)=site.at(LOADER_APRON,-5.2);
            let yaw=angle((site.d.0*fwd,site.d.1*fwd));
            let mut loader=Trip{id:99,duty:Loader,phase:Work,base:0,target:0,crew:vec![],road:cell as u32,aim:(x,z),
                way:vec![],next:0,x,z,yaw,bay:0,load:2,timer:0,step:1,rounds:0,v:0.,wait:0};
            // The loader approaches its stopped truck along the apron,
            // from either direction, without sweeping into the facade.
            let truck_bay=14.;
            let at=site.at(KERB,truck_bay);
            let truck=Trip{id:100,duty:Haul,phase:Work,base:0,target:0,crew:vec![],road:cell as u32,aim:(x,z),way:vec![],next:0,
                x:at.0,z:at.1,yaw:angle(site.d),bay:2,load:0,timer:0,step:0,rounds:0,v:0.,wait:0};
            let body=World::service_body(&truck,at,truck.yaw);
            w.services.cars=vec![body];w.services.ready.insert(0,truck_bay);
            w.services.scoop.clear();
            // The old perpendicular loading pose overlaps the truck.
            let old=World::service_body(&loader,site.at(LOADER_APRON,truck_bay+1.),angle((-site.n.0,-site.n.1)));
            assert!(rectangle_gap(&old,&body)<0.0);
            for _ in 0..500 {
                loader.timer+=1;
                w.work(&mut loader,&site);
                let pose=World::service_body(&loader,(loader.x,loader.z),loader.yaw);
                assert!(rectangle_gap(&pose,&body)>=-0.0001);
                let extent=LOADER_APRON+pose.width*(pose.cos*site.n.0-pose.sin*site.n.1).abs()
                    +pose.body_half*(pose.sin*site.n.0+pose.cos*site.n.1).abs();
                assert!(extent<8.5,"loader clipped the building wall: {extent}");
                if loader.load==0{break;}
            }
            assert_eq!(loader.load,0);
            assert_eq!(w.services.scoop.get(&0),Some(&2));
        }
    }
    #[test]
    fn civilian_crossing_step_cannot_cut_service_van_corner() {
        let mut w=World::new(128,42);w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.0);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.draw_road(10,20,60,20);w.draw_road(30,10,30,30);w.roads.rebuild(&w.map);
        let cell=w.map.idx(30,20).unwrap();let(x,z)=w.map.center(cell);
        let half=World::half(Repair)+0.32;
        for yaw in [0.0f32,0.37,1.57,2.7] {
            let (sin,cos)=yaw.sin_cos();
            let at=|a:f32,b:f32|(x+cos*a+sin*b,z-sin*a+cos*b);
            w.services.fleet=vec![Trip{id:99,duty:Repair,phase:Work,base:0,target:0,crew:vec![],road:cell as u32,aim:(x,z),way:vec![],next:0,x,z,yaw,bay:0,load:0,timer:0,step:0,rounds:0,v:0.0,wait:0}];
            w.index_pedestrians();
            let from=at(1.52,half+0.07);let to=at(1.62,half-0.23);let safe=at(1.64,half+0.07);
            let mid=at(1.57,half-0.08);let quarter=at(1.545,half-0.005);
            assert!(w.pedestrian_clear(from,from)&&w.pedestrian_clear(to,to)&&w.pedestrian_clear(mid,mid));
            assert!(!w.pedestrian_clear(quarter,quarter));
            assert!(!w.pedestrian_clear(from,to),"live service vehicle corner clips at yaw={yaw}");
            assert!(w.pedestrian_clear(safe,to));
            let fleet=std::mem::take(&mut w.services.fleet);w.survey(&fleet);w.services.walking_fleet=true;
            assert!(!w.service_snapshot_clear(from,to),"borrowed service vehicle corner clips at yaw={yaw}");
            assert!(w.service_snapshot_clear(safe,to));w.services.walking_fleet=false;
        }
    }

    #[test]
    fn pedestrian_walks_around_a_service_van_at_the_kerb() {
        let mut w=World::new(192,7);w.populate(1,1,600);
        let b=w.buildings.iter().position(|b|b.alive&&b.w>=2&&b.floors>0&&w.map.road_mask(b.access as usize).count_ones()==2).unwrap();
        let h=w.bh(b);let site=w.site(w.buildings[b].access,w.buildings[b].door);
        let van=site.at(KERB,0.0);let yaw=angle(site.d);
        w.services.fleet.push(Trip{id:99,duty:Repair,phase:Work,base:h,target:h,crew:vec![],road:w.buildings[b].access,aim:w.buildings[b].door,way:vec![],next:0,x:van.0,z:van.1,yaw,bay:0,load:0,timer:0,step:0,rounds:0,v:0.0,wait:0});
        // Exactly the narrow corridor from the report: a private car alongside a service van.
        let car=site.at(LANE,0.0);w.traffic.vehicles.push(crate::traffic::Vehicle{owner:crate::traffic::Owner::City(1),x:car.0,z:car.1,heading:yaw,bay:None,trip:None,shown:(0.0,0.0,0)});
        let h=w.ph(5);assert!(w.possess(h));let i=slot(h);
        let start=site.at(KERB,-5.5);let end=site.at(KERB,5.5);w.drive(h,start.0,start.1,yaw,false);w.index_pedestrians();
        let mut arrived=false;
        for _ in 0..350{
            let p=(w.people[i].x,w.people[i].z);let d=(end.0-p.0).hypot(end.1-p.1);if d<0.35{arrived=true;break;}
            let next=(p.0+(end.0-p.0)/d*0.2,p.1+(end.1-p.1)/d*0.2);
            if let Some(q)=w.pedestrian_step(i,next,false){assert!(w.pedestrian_clear(p,q),"step crosses vehicle");w.people[i].heading=(q.0-p.0).atan2(q.1-p.1);(w.people[i].x,w.people[i].z)=q;}
        }
        assert!(arrived,"walker trapped at ({},{}) instead of {:?}",w.people[i].x,w.people[i].z,end);
        // A destination inside the parked van must be replaced by a safe reachable point.
        let target=w.clear_walk_target(i,van,false);assert_ne!(target,van);assert!(w.pedestrian_clear(target,target));
        // Service vehicles, unlike their own boarding crew, yield to pedestrians.
        let ahead=site.at(KERB,3.3);w.drive(h,ahead.0,ahead.1,yaw,false);w.index_pedestrians();
        assert!(w.service_pedestrian_ahead(van,yaw,site.at(KERB,0.5),yaw,World::half(Repair)));
    }
}

#[cfg(test)]
mod civilian_weatherproofing54_tests {
    use super::*;

    // Only an ordinary broken-window state. No event, impact, weapon or
    // damage-production mechanics are invoked in these tests.
    fn window_fixture(role: Role) -> (World, usize, usize, usize, usize) {
        let mut w = World::new(256, 7);
        assert_eq!(w.populate(1, 1, 620), 1);
        w.cfg.auto_war = false;
        w.cfg.auto_growth = false;
        w.tick = w.hour_ticks() * 9;
        let shop = w.buildings.iter().position(|b| b.alive && w.def(b).role == Role::Shop).unwrap();
        let base = w.buildings.iter().position(|b| b.alive && b.kind == BUILDERS).unwrap();
        w.roads.rebuild(&w.map);
        let priority = if role==Role::Home {
            // Add a real accessible new home after the existing commercial
            // building so a lower slot cannot accidentally win this test.
            let (bx,bz)=(w.buildings[base].x as i32,w.buildings[base].z as i32);
            let net=w.roads.net[w.buildings[base].access as usize];
            let (x,z)= (0..w.map.n as i32).flat_map(|x| (0..w.map.n as i32).map(move |z|(x,z)))
                // Keep a real trip between the depot and the repair site, even in a dense industrial block.
                .filter(|&(x,z)| w.fits(x,z,1,1).is_some_and(|(_,r,_)| w.roads.net[r]==net && (x-bx).abs()+(z-bz).abs()>=4))
                .min_by_key(|&(x,z)|(x-bx).abs()+(z-bz).abs()).unwrap();
            slot(w.place(HOUSE,x,z,1,1.0).unwrap())
        } else {
            w.buildings.iter().enumerate().filter(|(_, b)| b.alive && w.def(b).role == role)
                .map(|(i, _)| i).last().unwrap()
        };
        // Only one staffed vehicle is available; the queue must choose.
        for p in &mut w.people {
            if p.act == Act::Work { p.act = Act::Home; }
        }
        for seed in 0..4 {
            let i = w.spawn(1, 30.0, true, seed).unwrap();
            w.people[i].job = w.bh(base);
            w.put_inside(i, w.bh(base), Act::Work, 3000);
        }
        w.roads.rebuild(&w.map);
        let mut broken = |i: usize| {
            let b = &w.buildings[i];
            let g = b.grid();
            let style = w.def(b).style;
            let mut hp = Vec::new();
            for y in 0..g.floors { for z in 0..g.nz { for x in 0..g.nx {
                hp.push(if crate::destruction::shape(style, b.seed, g.nx, g.nz, g.floors, x, y, z) {255} else {0});
            }}}
            let layer = g.nx*g.nz;
            let j = (0..g.nx).find(|&j| hp[j] == 255 && j != w.entry(i) as usize)
                .or_else(|| (0..layer).find(|&j| hp[j] == 255)).unwrap();
            let whole = hp.iter().map(|&v| v as u32).sum();
            let mut glass=vec![0;hp.len()];
            glass[j]=pane::BROKEN;
            w.buildings[i].damage = Some(Box::new(Damage {whole,hp,glass,glaze:w.tick+w.cfg.day_ticks}));
            j
        };
        let sj = broken(shop);
        let pj = broken(priority);
        assert_eq!(w.repair_state(shop),4);
        assert_eq!(w.repair_state(priority),4);
        (w,shop,priority,sj,pj)
    }

    #[test]
    fn homes_outrank_commerce_even_when_queued_later_and_waiting_for_a_shift() {
        let (mut w,shop,home,_,pj)=window_fixture(Role::Home);
        assert!(shop<home,"priority must not depend on slot order");
        let target=w.bh(home);
        w.plan(target);
        w.services.plans.get_mut(&target).unwrap().due=w.tick+w.cfg.day_ticks;
        w.dispatch();
        let repair=w.services.fleet.iter().find(|t| t.duty==Repair).expect("staffed repair dispatched");
        assert_eq!(repair.target,target);
        assert_eq!(repair.crew.len(),4);
        assert_eq!(w.buildings[home].damage.as_ref().unwrap().glass[pj],pane::BROKEN,"dispatch does not instantly fix glass");
        assert_eq!(w.repair_state(shop),4);
        // Watch the real crew travel, work and install a board; only service
        // updates run, with no unrelated simulation systems or events.
        let stock=w.cities[0].stock[MATERIALS];
        for _ in 0..4200 {
            w.tick+=1;
            w.update_services();
            if w.buildings[home].damage.as_ref().is_some_and(|d| d.glass[pj]==pane::BOARDED) { break; }
        }
        assert_eq!(w.buildings[home].damage.as_ref().unwrap().glass[pj],pane::BOARDED);
        assert_eq!(w.repair_state(shop),4);
        assert!(w.cities[0].stock[MATERIALS]<stock,"real boards consume material");
    }

    #[test]
    fn hospital_and_school_priorities_and_no_weatherproofing_without_materials() {
        for role in [Role::Hospital,Role::School] {
            let (mut w,shop,site,_,pj)=window_fixture(role);
            let target=w.bh(site);
            assert!(w.urgent_boarding(site)&&!w.urgent_boarding(shop));
            w.cities[0].stock[MATERIALS]=0.0;
            w.dispatch();
            assert!(!w.services.fleet.iter().any(|t| t.duty==Repair));
            assert!(w.next_job(target,OUTSIDE).is_none());
            assert!(!w.fix(target,pj as u16,4));
            assert_eq!(w.buildings[site].damage.as_ref().unwrap().glass[pj],pane::BROKEN);
            w.cities[0].stock[MATERIALS]=5.0;
            w.dispatch();
            assert_eq!(w.services.fleet.iter().find(|t| t.duty==Repair).unwrap().target,target);
            let restored=World::load(&w.save()).unwrap();
            assert!(restored.urgent_boarding(site));
            assert_eq!(restored.repair_state(site),4);
        }
    }
}

#[cfg(test)]
mod prone_placement55_tests {
    use super::*;

    fn fixture() -> (World, Handle, (f32,f32)) {
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS); w.map.height.fill(4.);
        let country=w.add_country().unwrap(); w.found_city(country,84,84,0).unwrap();
        w.draw_road(10,20,60,20); w.roads.rebuild(&w.map);
        w.place(HOSPITAL,39,21,1,1.).unwrap();
        let home=w.place(HOUSE,27,21,1,1.).unwrap();
        let door=w.door_approach(w.b(home).unwrap());
        (w,home,door)
    }

    fn at(w:&mut World, door:(f32,f32), health:f32)->usize {
        let i=w.spawn(1,25.,true,1).unwrap();
        let p=&mut w.people[i];(p.x,p.z)=door;p.health=health;p.heading=0.;p.has_car=false;
        p.ride=Ride::Foot;i
    }

    fn assert_separate(w:&World, ids:&[usize], door:(f32,f32)) {
        for (n,&i) in ids.iter().enumerate() {
            let a=&w.people[i];let p=(a.x,a.z);
            assert!(!World::prone_blocks_door(p,a.heading,&[door]),"body {:?} blocks {:?}",p,door);
            for &j in &ids[..n] {
                let b=&w.people[j];
                assert!(!World::prone_overlap(p,a.heading,(b.x,b.z),b.heading),
                    "bodies {:?} and {:?} overlap",p,(b.x,b.z));
            }
        }
    }

    #[test]
    fn ordinary_downing_at_door_keeps_exit_open_and_body_targets_distinct() {
        let (mut w,_,door)=fixture();
        let a=at(&mut w,door,0.2); let b=at(&mut w,door,0.2);
        w.index_pedestrians();
        w.collapse_person(a); w.collapse_person(b);
        assert_eq!(w.people[a].state,State::Hurt);
        assert_eq!(w.people[b].state,State::Hurt);
        assert_separate(&w,&[a,b],door);
        w.kill(b);
        let body=w.services.bodies.get(&w.ph(b)).unwrap();
        assert_eq!(body.at,(w.people[b].x,w.people[b].z));
        assert_separate(&w,&[a,b],door);
        assert_eq!(w.population,1);
        w.collected_body(w.ph(b));
        assert_eq!(w.people[a].state,State::Hurt);
        assert!(!w.people[b].alive && !w.movers.contains(&(b as u32)));
    }

    #[test]
    fn restores_overlapping_legacy_saved_people_without_moving_healthy_resident() {
        let (mut w,_,door)=fixture();
        let a=at(&mut w,door,0.2); let b=at(&mut w,door,0.2);
        w.people[a].state=State::Hurt;w.people[b].state=State::Hurt;
        w.people[a].wake=w.tick+4000;w.people[b].wake=w.tick+4000;
        let c=at(&mut w,(door.0+15.,door.1),1.);
        let before=(w.people[c].x,w.people[c].z);
        let save=w.save();let mut w=World::load(&save).unwrap();
        w.index_pedestrians();w.settle_legacy_prone_people();
        assert_separate(&w,&[a,b],door);
        assert_eq!((w.people[c].x,w.people[c].z),before);
        let snapshot=[(w.people[a].x,w.people[a].z),(w.people[b].x,w.people[b].z)];
        w.settle_legacy_prone_people();
        assert_eq!(snapshot,[(w.people[a].x,w.people[a].z),(w.people[b].x,w.people[b].z)]);
    }

    #[test]
    fn hurt_does_not_walk_away_on_timeout_and_pending_body_expires_when_unserved() {
        let (mut w,_,door)=fixture();
        let patient=at(&mut w,door,0.2);w.collapse_person(patient);
        let corpse=at(&mut w,door,0.2);w.kill(corpse);
        w.people[patient].wake=w.tick;w.people[corpse].wake=w.tick;
        w.update_people();
        assert_eq!(w.people[patient].state,State::Hurt);
        assert!(w.people[corpse].alive);
        w.tick+=DAY*2;
        w.update_people();
        assert!(!w.people[corpse].alive);
    }
}

#[cfg(test)]
mod civilian_dispatch55_tests {
    use super::*;

    fn fixture(cities:usize) -> World {
        let mut w=World::new(256,7);
        w.cfg.auto_growth=false;
        // Build only a regular residential/service city fixture.
        w.populate(1,cities as u32,620);
        w.roads.rebuild(&w.map);
        w.tick=9*w.hour_ticks();
        for p in &mut w.people {
            if p.act==Act::Work {p.act=Act::Home;}
        }
        w
    }
    fn hospital(w:&World,city:u16)->Handle{
        w.buildings.iter().enumerate().find(|(_,b)|b.alive&&b.city==city&&b.kind==HOSPITAL).map(|(i,_)|w.bh(i)).unwrap()
    }
    fn staff(w:&mut World,base:Handle,count:u32){
        let city=w.b(base).unwrap().city;
        for k in 0..count {
            let i=w.spawn(city,32.,true,700+k).unwrap();
            w.people[i].job=base;
            w.put_inside(i,base,Act::Work,3000);
        }
    }
    fn patient(w:&mut World,i:usize,at:(f32,f32),health:f32)->Handle{
        w.leave(i);
        let c=&mut w.people[i];
        (c.x,c.z)=at;c.state=State::Hurt;c.ride=Ride::Foot;c.health=health;c.goal=0;c.wake=w.tick+4000;c.path.clear();
        w.ph(i)
    }
    fn move_from_gate(w:&mut World,trip:usize){
        let (x,z)=w.b(w.services.fleet[trip].base).unwrap().door;
        w.services.fleet[trip].x=x+30.;w.services.fleet[trip].z=z;
    }

    #[test]
    fn ambulance_prefers_hospital_in_the_patients_actual_city() {
        for inside in [true,false] {
        let mut w=fixture(2);
        let a=hospital(&w,1);
        let b=hospital(&w,2);
        staff(&mut w,a,2);
        staff(&mut w,b,2);
        let place=w.buildings.iter().enumerate().find(|(_,v)|v.alive&&v.city==2&&w.def(v).role==Role::Home).map(|(i,_)|w.bh(i)).unwrap();
        let i=w.spawn(1,30.,false,444).unwrap();
        let h=if inside {
            w.put_inside(i,place,Act::Home,4000);
            w.people[i].health=0.24;
            w.ph(i)
        }else{
            let at=w.map.center(w.b(place).unwrap().access as usize);
            assert_eq!(w.map.city[w.map.at(at.0,at.1).unwrap()],2);
            patient(&mut w,i,at,0.24)
        };
        assert_eq!(w.people[i].city,1);
        w.dispatch();
        let t=w.services.fleet.iter().find(|t|t.duty==Medic&&t.target==h).expect("visitor needs ambulance");
        assert_eq!(t.base,b,"patient in city 2 should use available local hospital, not home city");
        let saved=w.save();assert_eq!(World::load(&saved).unwrap().save(),saved);
        }
    }

    #[test]
    fn ambulance_requires_two_available_bearers_before_dispatch() {
        let mut w=fixture(1);
        let base=hospital(&w,1);
        let at=w.b(base).unwrap().door;
        staff(&mut w,base,1);
        let i=w.spawn(1,30.,false,444).unwrap();
        let target=patient(&mut w,i,at,0.24);
        w.dispatch();
        assert!(!w.services.fleet.iter().any(|t|t.duty==Medic&&t.target==target),
            "one bearer cannot carry a stretcher");
        staff(&mut w,base,1);
        w.dispatch();
        let trip=w.services.fleet.iter().find(|t|t.duty==Medic&&t.target==target).expect("available pair");
        assert_eq!(trip.crew.len(),2);
    }

    #[test]
    fn old_single_bearer_trip_releases_untreated_patient_immediately() {
        for step in [1,3] {
            let mut w=fixture(1);
            let base=hospital(&w,1);
            let door=w.b(base).unwrap().door;
            let home=w.buildings.iter().find(|b|b.alive && w.def(b).role==Role::Home
                && (b.door.0-door.0).hypot(b.door.1-door.1)>40.).unwrap();
            let road=home.access;
            let at=w.door_approach(home);
            let i=w.spawn(1,30.,false,444).unwrap();
            let target=patient(&mut w,i,at,0.24);
            let j=w.spawn(1,32.,true,555).unwrap();
            let who=w.ph(j);
            {let p=&mut w.people[j];(p.x,p.z)=at;p.state=State::Duty;p.ride=Ride::Foot;}
            w.movers.extend([i as u32,j as u32]);
            let s=w.site(road,at);let (x,z)=s.at(KERB,14.);
            w.services.fleet.push(Trip{id:99,duty:Medic,phase:Work,base,target,
                crew:vec![Hand{who,step:6,carry:STRETCHER,t:500,..Default::default()}],
                road,aim:at,way:vec![s.at(7.,10.)],next:0,x,z,yaw:angle(s.d),
                bay:2,load:0,timer:530,step,rounds:0,v:0.,wait:0});
            let mut w=World::load(&w.save()).unwrap();
            w.tick+=1;w.index_pedestrians();w.update_services();
            let t=w.services.fleet.iter().find(|t|t.id==99).unwrap();
            assert_eq!(t.phase,Board,"stuck solo stretcher crew must release call");
            assert!(!World::claims_patient(t));
            assert_eq!((t.load,t.crew[0].carry,t.crew[0].step),(0,0,0));
            let p=w.p(target).unwrap();
            assert_eq!(p.state,State::Hurt);
            assert_eq!((p.x,p.z),at);
            assert_eq!(p.health,0.24);
            staff(&mut w,base,2);
            w.dispatch();
            let replacement=w.services.fleet.iter().find(|t|t.id!=99&&t.duty==Medic&&t.target==target)
                .expect("available pair must immediately accept the released call");
            assert_eq!(replacement.crew.len(),2);
        }
    }

    #[test]
    fn old_single_bearer_already_on_road_releases_outbound_call() {
        let mut w=fixture(1);
        let base=hospital(&w,1);
        let door=w.b(base).unwrap().door;
        let home=w.buildings.iter().find(|b|b.alive && w.def(b).role==Role::Home
            && (b.door.0-door.0).hypot(b.door.1-door.1)>40.).unwrap();
        let road=home.access;let at=w.door_approach(home);
        let i=w.spawn(1,30.,false,444).unwrap();let target=patient(&mut w,i,at,0.24);
        let j=w.spawn(1,32.,true,555).unwrap();let who=w.ph(j);
        let s=w.site(road,at);let (x,z)=s.at(LANE,0.);
        {let p=&mut w.people[j];(p.x,p.z)=(x,z);p.state=State::Transit;}
        w.services.fleet.push(Trip{id:99,duty:Medic,phase:Out,base,target,
            crew:vec![Hand{who,..Default::default()}],road,aim:at,
            way:vec![(x,z),s.at(LANE,12.)],next:1,x,z,yaw:angle(s.d),
            bay:2,load:0,timer:530,step:0,rounds:0,v:0.,wait:0});
        let mut w=World::load(&w.save()).unwrap();
        w.tick+=1;w.index_pedestrians();w.update_services();
        let t=w.services.fleet.iter().find(|t|t.id==99).unwrap();
        assert_eq!(t.phase,Back);
        assert_eq!((t.x,t.z),(x,z));
        assert!(!World::claims_patient(t));
        let p=w.p(target).unwrap();assert_eq!((p.x,p.z),at);
        assert_eq!(p.state,State::Hurt);
        staff(&mut w,base,2);w.dispatch();
        assert!(w.services.fleet.iter().any(|t|t.id!=99&&t.duty==Medic&&t.target==target&&t.crew.len()==2));
    }

    #[test]
    fn recovered_resting_person_does_not_reserve_the_ambulance() {
        let mut w=fixture(1);
        let base=hospital(&w,1);
        let at=w.b(base).unwrap().door;
        staff(&mut w,base,2);
        // A resident can still be in the resting state until their wake tick.
        let i=w.spawn(1,30.,false,337).unwrap();
        let recovered=patient(&mut w,i,at,0.60);
        assert!(!w.medic_needed(recovered));
        assert!(w.people[i].wake>w.tick);
        w.dispatch();
        assert!(!w.services.fleet.iter().any(|t|t.duty==Medic),"recovered person must not occupy the hospital gate or crew");
        let weak=w.spawn(1,32.,true,338).unwrap();
        let target=patient(&mut w,weak,(at.0+2.,at.1),0.25);
        w.dispatch();
        assert!(w.services.fleet.iter().any(|t|t.duty==Medic&&t.target==target));
    }

    #[test]
    fn a_person_handle_equal_to_hospital_handle_does_not_block_dispatch(){
        let mut w=fixture(1);
        let base=hospital(&w,1);
        let at=w.b(base).unwrap().door;
        staff(&mut w,base,4);
        // The original filter compared handles belonging to separate arenas.
        let same=slot(base);
        assert_eq!(w.ph(same),base);
        let other=w.spawn(1,30.,false,330).unwrap();
        patient(&mut w,other,at,0.35);
        let target=patient(&mut w,same,(at.0+2.,at.1),0.12);
        w.dispatch();
        let trip=w.services.fleet.iter().find(|t|t.duty==Medic).expect("hospital should accept this citizen");
        assert_eq!(trip.target,target);
        assert_eq!(trip.base,base);
    }

    #[test]
    fn empty_returning_medic_does_not_reserve_untreated_patient(){
        let mut w=fixture(1);
        let base=hospital(&w,1);
        let at=w.b(base).unwrap().door;
        staff(&mut w,base,6);
        let i=w.spawn(1,30.,false,444).unwrap();
        let target=patient(&mut w,i,at,0.24);
        w.dispatch();
        let idx=w.services.fleet.iter().position(|t|t.duty==Medic).unwrap();
        assert_eq!(w.services.fleet[idx].target,target);
        move_from_gate(&mut w,idx);
        w.services.fleet[idx].phase=Back;
        w.services.fleet[idx].load=0;
        w.dispatch();
        let active:Vec<_>=w.services.fleet.iter().filter(|t|t.duty==Medic&&t.target==target&&World::claims_patient(t)).collect();
        assert_eq!(active.len(),1,"a failed trip cannot keep the request reserved indefinitely");
        assert_ne!(active[0].id,w.services.fleet[idx].id);
        let second=w.services.fleet.iter().position(|t|t.duty==Medic&&World::claims_patient(t)).unwrap();
        move_from_gate(&mut w,second);
        w.dispatch();
        assert_eq!(w.services.fleet.iter().filter(|t|t.duty==Medic&&t.target==target&&World::claims_patient(t)).count(),1);
    }

    #[test]
    fn unloaded_abandoned_cab_does_not_reserve_patient_or_body() {
        for duty in [Medic,Morgue] {
            let mut w=fixture(1);
            let base=hospital(&w,1);
            let (at,road)={let b=w.b(base).unwrap();(b.door,b.access)};
            staff(&mut w,base,6);
            let i=w.spawn(1,30.,false,444).unwrap();
            let target=patient(&mut w,i,at,0.24);
            if duty==Morgue {
                w.people[i].state=State::Corpse;
                w.people[i].health=0.;
                w.services.bodies.insert(target,Body{city:1,at,road,violent:true,tick:w.tick});
            }
            w.dispatch();
            let idx=w.services.fleet.iter().position(|t|t.duty==duty&&t.target==target).unwrap();
            let original=w.services.fleet[idx].id;
            move_from_gate(&mut w,idx);
            w.services.fleet[idx].phase=Work;
            w.services.fleet[idx].step=ABANDON_CAB;
            // A stuck cab already attempting to unload cannot pick this
            // patient up again. Loading a real patient is different.
            w.services.fleet[idx].load=1;
            w.dispatch();
            assert_eq!(w.services.fleet.iter().filter(|t|t.duty==duty&&t.target==target).count(),1);
            w.services.fleet[idx].load=0;
            let mut w=World::load(&w.save()).unwrap();
            w.dispatch();
            let replacement=w.services.fleet.iter().find(|t|t.duty==duty&&t.target==target&&t.id!=original);
            assert!(replacement.is_some(),"empty aborted {duty:?} cab must release its claim immediately");
            assert_eq!(replacement.unwrap().crew.len(),2);
            assert_eq!(w.services.fleet.iter().filter(|t|t.duty==duty&&t.target==target&&World::claims_patient(t)).count(),1);
            let p=w.p(target).unwrap();
            assert_eq!((p.x,p.z),at);
            assert_eq!(p.state,if duty==Medic {State::Hurt}else{State::Corpse});
        }
    }

    #[test]
    fn separate_body_calls_on_one_street_are_not_coalesced_or_claimed_twice(){
        let mut w=fixture(1);
        let base=hospital(&w,1);
        let (at,road)={let b=w.b(base).unwrap();(b.door,b.access)};
        staff(&mut w,base,6);
        let mut targets=Vec::new();
        for k in 0..2 {
            // Generic outdoor body records, with no cause-of-death event.
            let i=w.spawn(1,72.,true,900+k).unwrap();
            let p=(at.0+3.*k as f32,at.1);
            let h=patient(&mut w,i,p,0.);
            w.people[i].state=State::Corpse;
            w.services.bodies.insert(h,Body{city:1,at:p,road,violent:true,tick:w.tick-60*(2-k)});
            targets.push(h);
        }
        w.dispatch();
        let idx=w.services.fleet.iter().position(|t|t.duty==Morgue).unwrap();
        assert_eq!(w.services.fleet[idx].target,targets[0]);
        move_from_gate(&mut w,idx);
        w.dispatch();
        assert!(w.services.fleet.iter().any(|t|t.duty==Morgue&&t.target==targets[1]));
        assert_eq!(w.services.fleet.iter().filter(|t|t.duty==Morgue&&t.target==targets[0]).count(),1);
    }

    #[test]
    fn available_funeral_crew_can_collect_outdoor_body_when_morgue_is_unstaffed() {
        for hospital_staff in [0,2] {
            let mut w=World::new(128,64);
            w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
            let country=w.add_country().unwrap();
            w.found_city(country,84,84,0).unwrap();
            w.draw_road(10,20,100,20);w.roads.rebuild(&w.map);
            let base=w.place(HOSPITAL,20,21,1,1.).unwrap();
            let funeral=w.place(FUNERAL,40,21,1,1.).unwrap();
            w.place(CEMETERY,60,21,1,1.).unwrap();
            w.tick=w.hour_ticks()*9;
            staff(&mut w,base,hospital_staff);
            staff(&mut w,funeral,2);
            let i=w.spawn(1,70.,true,300).unwrap();
            let (at,road)={let b=w.b(funeral).unwrap();(b.door,b.access)};
            let target=patient(&mut w,i,at,0.);
            w.people[i].state=State::Corpse;
            w.services.bodies.insert(target,Body{city:1,at,road,violent:true,tick:w.tick});
            w.dispatch();
            let pickup:Vec<_>=w.services.fleet.iter().filter(|t|matches!(t.duty,Morgue|Funeral)&&t.target==target).collect();
            assert_eq!(pickup.len(),1,"one available crew must claim the body");
            assert_eq!(pickup[0].duty,if hospital_staff==0 {Funeral}else{Morgue});
            assert_eq!(pickup[0].base,if hospital_staff==0 {funeral}else{base});
        }
    }

    #[test]
    fn neighbouring_hospital_can_help_citizen_with_no_staffed_local_hospital(){
        let mut w=fixture(2);
        let base=hospital(&w,2);
        let at=w.b(base).unwrap().door;
        staff(&mut w,base,2);
        let i=w.spawn(1,32.,false,321).unwrap();
        // A visitor from city 1 is injured on the adjacent city's street.
        let target=patient(&mut w,i,at,0.2);
        w.dispatch();
        let trip=w.services.fleet.iter().find(|t|t.duty==Medic&&t.target==target).expect("neighbour's staffed hospital supplies mutual aid");
        assert_eq!(trip.base,base);
        assert_eq!(w.people[i].city,1);
        assert_eq!(w.cities[0].country,w.cities[1].country);
    }
}

#[cfg(test)]
mod civilian_assistance60_tests {
    use super::*;

    #[test]
    fn healthy_occupants_with_unavailable_exit_request_one_service_and_leave_only_when_open() {
        let mut w=World::new(128,60);
        w.map.kind.fill(terrain::GRASS);
        w.map.height.fill(4.0);
        let country=w.add_country().unwrap();
        assert_eq!(w.found_city(country,84,84,0),Some(1));
        w.draw_road(10,20,75,20);
        w.roads.rebuild(&w.map);
        let base=w.place(FIRE,20,21,1,1.0).unwrap();
        let home=w.place(POINT_TOWER,38,21,1,1.0).unwrap();
        w.tick=w.hour_ticks()*9;
        for seed in 0..6 {
            let i=w.spawn(1,30.,true,1000+seed).unwrap();
            w.people[i].job=base;
            w.put_inside(i,base,Act::Work,100000);
        }
        let mut occupants=Vec::new();
        for seed in 0..2 {
            let i=w.spawn(1,30.,false,2000+seed).unwrap();
            w.people[i].home=home;
            w.put_inside(i,home,Act::Home,100000);
            occupants.push((i,w.ph(i)));
        }
        // Only hand-authored neutral room availability metadata. The
        // declared entrance level is unavailable, so no ordinary exit yet.
        let g=w.b(home).unwrap().grid();
        let layer=g.nx*g.nz;
        let n=layer*g.floors;
        let mut hp=vec![255;n];
        hp[..layer].fill(0);
        w.b_mut(home).unwrap().damage=Some(Box::new(Damage{
            whole:n as u32*255,hp,glass:vec![0;n],glaze:0,
        }));
        assert!(occupants.iter().all(|&(i,_)|w.needs_indoor_rescue(i)&&w.people[i].health>=0.6));
        w.dispatch();
        let active=|w:&World|w.services.fleet.iter().filter(|t|t.duty==Fire&&t.target==home&&World::claims_patient(t)).count();
        assert_eq!(active(&w),1,"healthy occupants must request one real assistance crew");
        for _ in 0..5000 {
            w.tick+=1;
            w.update_people();
            w.update_services();
            assert!(active(&w)<=1,"more occupants must not spawn duplicate active crews");
            if occupants.iter().all(|&(_,h)| w.indoor_journeys.get(&h).is_some_and(|j|j.phase==3)) {
                break;
            }
        }
        assert_eq!(active(&w),1,"the exterior assistance remains active while access is unavailable");
        assert!(occupants.iter().all(|&(i,h)| w.people[i].state==State::Inside && w.ph(i)==h));
        assert_eq!(w.b(home).unwrap().occupants,2);
        assert_eq!(w.services.rescued,0,"no fabricated exit or treatment");
        assert!(occupants.iter().all(|&(_,h)| w.indoor_journeys.get(&h).is_some_and(|j|j.phase==3)));
        // The same resident and queued service survive reload, then the
        // restored room data permits ordinary scheduled door movement.
        w=World::load(&w.save()).unwrap();
        assert_eq!(active(&w),1);
        assert!(occupants.iter().all(|&(i,_)|w.people[i].state==State::Inside));
        w.b_mut(home).unwrap().damage=None;
        let mut left=BTreeSet::new();
        for _ in 0..5000 {
            w.tick+=1;
            w.update_people();
            w.update_services();
            for &(i,h) in &occupants {
                if w.people[i].state!=State::Inside||w.people[i].place!=home {left.insert(h);}
            }
            if left.len()==occupants.len() {break;}
        }
        assert!(occupants.iter().all(|&(i,h)|w.ph(i)==h&&w.people[i].alive));
        assert_eq!(left.len(),occupants.len(),"each original resident actually crosses the door, though a restored home can be visited again");
        assert_eq!(w.services.rescued,2);
    }
}

#[cfg(test)]
mod staff_readiness64_tests {
    use super::*;
    #[test]
    fn ambulance_calls_use_only_workers_with_completed_indoor_journeys_and_available_exits(){
        for trapped in [false,true] {
            let mut w=World::new(128,64);
            w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
            let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
            w.draw_road(10,20,80,20);w.roads.rebuild(&w.map);
            let near=w.place(HOSPITAL,20,21,1,1.).unwrap();
            let far=w.place(HOSPITAL,40,21,1,1.).unwrap();
            w.tick=w.hour_ticks()*9;
            let mut unavailable=Vec::new();
            for k in 0..2{
                let i=w.spawn(1,30.,true,100+k).unwrap();
                w.people[i].job=near;w.put_inside(i,near,Act::Work,10000);
                unavailable.push(i);
                if !trapped {
                    let id=w.ph(i);
                    let phase=if k==0 {1}else{2};
                    w.indoor_journeys.insert(id,crate::people::IndoorJourney{phase,start:w.tick,end:w.tick+100,from:if phase==1{0.0}else{1.0},floor:0});
                }
                let j=w.spawn(1,30.,true,200+k).unwrap();
                w.people[j].job=far;w.put_inside(j,far,Act::Work,10000);
            }
            if trapped {
                // Neutral unavailable entrance metadata; no incident is generated.
                let g=w.b(near).unwrap().grid();
                let n=g.nx*g.nz*g.floors;
                let mut hp=vec![255;n];
                hp[w.entry(slot(near)) as usize]=0;
                // Exclude every possible planned doorway in this hand-authored test.
                hp[..g.nx*g.nz].fill(0);
                w.b_mut(near).unwrap().damage=Some(Box::new(Damage{whole:n as u32*255,hp,glass:vec![0;n],glaze:0}));
                assert!(unavailable.iter().all(|&i|w.needs_indoor_rescue(i)));
            }
            let p=w.spawn(1,30.,false,300).unwrap();
            let (x,z)=w.b(near).unwrap().door;
            w.people[p].x=x;w.people[p].z=z;w.people[p].state=State::Hurt;w.people[p].health=0.2;
            let target=w.ph(p);
            w.dispatch();
            let medic=w.services.fleet.iter().find(|t|t.duty==Medic&&t.target==target).expect("available backup hospital");
            assert_eq!(medic.base,far);
            assert!(unavailable.iter().all(|&i|w.people[i].state==State::Inside&&w.people[i].place==near));
            assert_eq!(w.b(near).unwrap().occupants,2);
        }
    }
}

#[cfg(test)]
mod municipal_maintenance71_tests {
    use super::*;
    #[test]
    fn abandoned_cab_does_not_block_empty_municipal_site_retry() {
        let mut w=World::new(128,72);
        w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.0);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.draw_road(10,20,80,20);w.roads.rebuild(&w.map);
        let base=w.place(BUILDERS,20,21,1,1.0).unwrap();
        let hall=w.place(CITY_HALL,36,21,1,1.0).unwrap();
        w.tick=w.hour_ticks()*9;
        for k in 0..4 {
            let i=w.spawn(1,30.,true,100+k).unwrap();
            w.people[i].job=base;w.put_inside(i,base,Act::Work,10000);
        }
        // Authored unoccupied maintenance fixture, no incident simulation.
        let g=w.b(hall).unwrap().grid();let n=g.nx*g.nz*g.floors;
        w.b_mut(hall).unwrap().damage=Some(Box::new(Damage{whole:n as u32*255,hp:vec![60;n],glass:vec![0;n],glaze:0}));
        assert!(w.condemned(slot(hall)));assert_eq!(w.b(hall).unwrap().occupants,0);
        assert_eq!(w.municipal_cleanup_status(hall),0);
        w.dispatch();
        assert_eq!(w.municipal_cleanup_status(hall),1);
        let first=w.services.fleet.iter().position(|t|t.duty==Demolish&&t.target==hall).expect("initial municipal trip");
        let old_id=w.services.fleet[first].id;
        let gate=w.b(base).unwrap().door;
        let crew=w.services.fleet[first].crew.iter().map(|hand|hand.who).collect::<Vec<_>>();
        assert_eq!(crew.len(),2);
        w.services.fleet[first].phase=Work;
        w.services.fleet[first].step=ABANDON_CAB;
        assert_eq!(w.municipal_cleanup_status(hall),0);
        (w.services.fleet[first].x,w.services.fleet[first].z)=gate;
        w.dispatch();
        assert_eq!(w.services.fleet.iter().filter(|t|t.duty==Demolish&&t.target==hall).count(),1,"gate remains reserved until the stopped cab is clear");
        (w.services.fleet[first].x,w.services.fleet[first].z)=(gate.0+30.,gate.1);
        w.services.fleet[first].step=EXITING_CAB;
        assert_eq!(w.municipal_cleanup_status(hall),2);
        w.services.fleet[first].step=0;
        assert_eq!(w.municipal_cleanup_status(hall),2);
        w.dispatch();
        assert_eq!(w.services.fleet.iter().filter(|t|t.duty==Demolish&&t.target==hall).count(),1,"active municipal workers retain their claim");
        w.services.fleet[first].step=ABANDON_CAB;
        // Old saves can already have a cab waiting for a free exit.
        let mut w=World::load(&w.save()).unwrap();
        assert_eq!(w.municipal_cleanup_status(hall),0);
        w.dispatch();
        assert_eq!(w.municipal_cleanup_status(hall),1);
        assert!(w.services.fleet.iter().any(|t|t.duty==Demolish&&t.target==hall&&t.id!=old_id&&t.phase==Out),"a blocked abandoned cab must not permanently own the empty municipal site");
        assert_eq!(w.services.fleet.iter().filter(|t|t.duty==Demolish&&t.target==hall).count(),2);
        assert!(crew.iter().all(|&who|w.p(who).is_some_and(|p|p.state==State::Transit)));
        assert_eq!(w.b(hall).unwrap().occupants,0);
        w.dispatch();
        assert_eq!(w.services.fleet.iter().filter(|t|t.duty==Demolish&&t.target==hall).count(),2,"active retry owns the job and fleet cap remains unchanged");
    }
    #[test]
    fn returning_vehicle_does_not_block_civilian_municipal_cleanup_retry() {
        let mut w=World::new(128,71);
        w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.0);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.draw_road(10,20,80,20);w.roads.rebuild(&w.map);
        let base=w.place(BUILDERS,20,21,1,1.0).unwrap();
        let hall=w.place(CITY_HALL,36,21,1,1.0).unwrap();
        w.tick=w.hour_ticks()*9;
        for k in 0..4 {
            let i=w.spawn(1,30.,true,100+k).unwrap();
            w.people[i].job=base;w.put_inside(i,base,Act::Work,10000);
        }
        // Neutral pre-declared municipal maintenance state; no incident,
        // physics or damage-producing operation. No occupants in the hall.
        let g=w.b(hall).unwrap().grid();let n=g.nx*g.nz*g.floors;
        w.b_mut(hall).unwrap().damage=Some(Box::new(Damage{whole:n as u32*255,hp:vec![60;n],glass:vec![0;n],glaze:0}));
        assert!(w.condemned(slot(hall)));assert_eq!(w.b(hall).unwrap().occupants,0);
        w.dispatch();
        let first=w.services.fleet.iter().position(|t|t.duty==Demolish&&t.target==hall).expect("initial cleanup vehicle");
        let gate=w.b(base).unwrap().door;
        // An interrupted job is already returning, with no work in progress.
        let old_id=w.services.fleet[first].id;
        w.services.fleet[first].phase=Back;
        (w.services.fleet[first].x,w.services.fleet[first].z)=gate;
        w.dispatch();
        assert_eq!(w.services.fleet.iter().filter(|t|t.duty==Demolish&&t.target==hall).count(),1,"returning vehicle at the gate still blocks another departure");
        (w.services.fleet[first].x,w.services.fleet[first].z)=(gate.0+30.,gate.1);
        w.services.fleet[first].phase=Out;
        w.dispatch();
        assert_eq!(w.services.fleet.iter().filter(|t|t.duty==Demolish&&t.target==hall).count(),1,"outgoing vehicle still owns the job even if gate free");
        w.services.fleet[first].phase=Back;
        w.dispatch();
        assert!(w.services.fleet.iter().any(|t|t.duty==Demolish&&t.target==hall&&t.id!=old_id&&t.phase==Out),"returning crew must not reserve an unfinished municipal job");
        assert_eq!(w.services.fleet.iter().filter(|t|t.duty==Demolish&&t.target==hall).count(),2);
        w.dispatch();
        assert_eq!(w.services.fleet.iter().filter(|t|t.duty==Demolish&&t.target==hall).count(),2,"active job remains exclusive and fleet cap still applies");
    }
}

#[cfg(test)]
mod civilian_roadworks99_tests {
    use super::*;

    fn fixture(staffed:bool)->(World,Vec<usize>,Vec<Handle>){
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS);
        w.map.height.fill(4.0);
        let country=w.add_country().unwrap();
        w.found_city(country,84,84,0).unwrap();
        w.cfg.auto_growth=false;
        w.tick=w.hour_ticks()*9;
        w.draw_road(10,20,40,20);
        w.roads.rebuild(&w.map);
        let base=w.place(BUILDERS,24,21,1,1.0).unwrap();
        let cells:Vec<_>=(41..45).map(|x|w.map.idx(x,20).unwrap()).collect();
        for &cell in &cells{w.map.city[cell]=1;}
        assert!(w.queue_roadworks(1,cells.iter().map(|&i|i as u32).collect()));
        let mut workers=vec![];
        if staffed{
            for seed in 0..2 {
                let i=w.spawn(1,30.0,true,seed).unwrap();
                w.people[i].job=base;
                w.put_inside(i,base,Act::Work,3000);
                workers.push(w.ph(i));
            }
        }
        (w,cells,workers)
    }
    fn service_tick(w:&mut World){
        w.tick+=1;
        if w.roads.dirty && w.tick%10==0{w.roads.rebuild(&w.map);}
        w.index_pedestrians();w.update_services();
    }

    #[test]
    fn disconnected_first_roadwork_does_not_starve_reachable_branch() {
        let (mut w,cells,workers)=fixture(true);
        assert!(w.cancel_roadwork(cells[0]));
        w.draw_road(10,10,12,10);
        w.roads.rebuild(&w.map);
        let isolated=w.map.idx(13,10).unwrap();
        w.map.city[isolated]=1;
        let pending:Vec<_>=std::iter::once(isolated).chain(cells.iter().copied()).map(|i|i as u32).collect();
        assert!(w.queue_roadworks(1,pending));
        assert_eq!(w.roadwork_call(1).unwrap().1, isolated as u32+1);
        w.dispatch();
        let t=w.services.fleet.iter().find(|t|t.duty==RoadBuild).expect("connected staffed branch must dispatch despite an unreachable first plot");
        assert_eq!(t.target,cells[0] as u32+1);
        assert_eq!(t.crew.iter().map(|h|h.who).collect::<Vec<_>>(),workers);
        for _ in 0..5000 {
            service_tick(&mut w);
            if cells.iter().all(|&i|w.map.road[i]){break;}
        }
        assert!(cells.iter().all(|&i|w.map.road[i]));
        assert!(!w.map.road[isolated]);
        assert!(w.roadworks_reserved(isolated));
        assert!(World::load(&w.save()).is_ok());
    }

    #[test]
    fn street_project_requires_real_employees_and_cancels_unbuilt_cell(){
        let (mut w,cells,_)=fixture(false);
        for _ in 0..400{service_tick(&mut w);}
        assert!(cells.iter().all(|&i|!w.map.road[i]));
        assert!(w.services.fleet.iter().all(|t|t.duty!=RoadBuild));
        // Cancel a queued cell before anyone is dispatched.
        assert!(w.cancel_roadwork(cells[0]));
        assert!(!w.roadworks_reserved(cells[0]));
        assert!(!w.map.road[cells[0]]);
    }
    #[test]
    fn street_van_arrives_then_two_people_build_connected_cells_one_at_a_time(){
        let (mut w,cells,workers)=fixture(true);
        if let Ok(path)=std::env::var("ROAD99_FIXTURE"){
            std::fs::write(path,w.save()).unwrap();
            eprintln!("fixture cells={:?} workers={:?} tick={}",cells,workers,w.tick);
        }
        w.dispatch();
        let t=w.services.fleet.iter().find(|t|t.duty==RoadBuild).expect("real crew dispatched");
        assert_eq!(t.crew.iter().map(|h|h.who).collect::<Vec<_>>(),workers);
        assert_eq!(t.phase,Out);
        assert!(w.save().starts_with(b"MDRE\x1d"));
        assert!(cells.iter().all(|&i|!w.map.road[i]));
        let mut old=0;let mut times=vec![];let mut worked=false;let mut reloaded=false;
        for _ in 0..4200{
            service_tick(&mut w);
            let count=cells.iter().filter(|&&i|w.map.road[i]).count();
            assert!(count<=old+1,"never constructs a whole street instantly");
            assert!(cells.iter().take(count).all(|&i|w.map.road[i]),"only connected cells are built");
            if count>old {
                assert!(worked,"real workers reached site before completing road");
                times.push(w.tick);old=count;
            }
            worked|=w.services.fleet.iter().any(|t|t.duty==RoadBuild&&t.phase==Work&&t.crew.iter().all(|h|h.step==1&&w.p(h.who).is_some_and(|p|p.state==State::Duty)));
            if worked&&!reloaded{
                let saved=w.save();
                assert!(saved.starts_with(b"MDRE\x1d"));
                let staff_before=w.services.fleet.iter().find(|t|t.duty==RoadBuild).unwrap().crew.iter().map(|h|h.who).collect::<Vec<_>>();
                w=World::load(&saved).unwrap();
                assert_eq!(w.services.fleet.iter().find(|t|t.duty==RoadBuild).unwrap().crew.iter().map(|h|h.who).collect::<Vec<_>>(),staff_before);
                reloaded=true;
            }
            if count==cells.len(){break;}
        }
        if old<cells.len(){eprintln!("roads={old} times={times:?} trips={:?}",w.services.fleet.iter().map(|t|(t.duty,t.phase,t.x,t.z,t.timer,t.step,t.target,t.wait,t.crew.iter().map(|h|(h.who,h.step,h.t,w.p(h.who).map(|p|(p.x,p.z,p.state)))).collect::<Vec<_>>())).collect::<Vec<_>>());}
        assert_eq!(old,cells.len(),"real crew completes the ordinary street");
        assert!(reloaded);
        assert!(times.windows(2).all(|p|p[1]-p[0]>=75),"{times:?}");
        assert!(!w.roadworks_pending(1));
        assert!(workers.iter().all(|&h|w.p(h).is_some()));
        // A returning road van is still serialized with the new version
        // even though the construction queue itself has disappeared.
        assert!(w.services.fleet.iter().any(|t|t.duty==RoadBuild));
        let returning=w.save();assert!(returning.starts_with(b"MDRE\x1d"));
        w=World::load(&returning).unwrap();
        assert!(w.services.fleet.iter().any(|t|t.duty==RoadBuild));
        for _ in 0..1500{service_tick(&mut w);if w.services.fleet.iter().all(|t|t.duty!=RoadBuild){break;}}
        assert!(w.services.fleet.iter().all(|t|t.duty!=RoadBuild));
        assert!(w.save().starts_with(b"MDRE\x1b"));
    }
    #[test]
    fn street_crew_returns_when_its_reserved_cell_is_cancelled_in_flight(){
        let (mut w,cells,_)=fixture(true);
        w.dispatch();assert!(w.services.fleet.iter().any(|t|t.duty==RoadBuild));
        assert!(w.cancel_roadwork(cells[0]));
        for _ in 0..2000{service_tick(&mut w);if w.services.fleet.iter().all(|t|t.duty!=RoadBuild){break;}}
        assert!(cells.iter().all(|&i|!w.map.road[i]));
        assert!(w.services.fleet.iter().all(|t|t.duty!=RoadBuild));
    }
    #[test]
    fn city_hall_staff_can_pave_when_builder_yard_is_unstaffed(){
        let (mut w,cells,_)=fixture(false);
        let base=w.place(CITY_HALL,20,21,1,1.0).unwrap();
        for seed in 0..2{
            let i=w.spawn(1,30.0,true,seed).unwrap();
            w.people[i].job=base;
            w.put_inside(i,base,Act::Work,3000);
        }
        w.dispatch();
        assert_eq!(w.services.fleet.iter().find(|t|t.duty==RoadBuild).unwrap().base,base);
        for _ in 0..4000{service_tick(&mut w);if w.map.road[cells[0]]{break;}}
        assert!(w.map.road[cells[0]]);
    }
    #[test]
    fn street_trip_validation_and_export_follow_current_target(){
        let (mut w,cells,_)=fixture(true);
        w.dispatch();w.validate_roadwork_trips().unwrap();
        let idx=w.services.fleet.iter().position(|t|t.duty==RoadBuild).unwrap();
        w.services.fleet[idx].target=cells[1] as u32+1;
        let aim=w.map.center(cells[1]);
        let mut words=vec![];w.write_fleet(&mut words);
        let row=words.chunks_exact(12).find(|r|f32::from_bits(r[3])==RoadBuild as u8 as f32).unwrap();
        assert_eq!((f32::from_bits(row[9]),f32::from_bits(row[10])),aim);
        w.services.fleet[idx].road=u32::MAX;
        assert!(w.validate_roadwork_trips().is_err());
    }

    #[test]
    fn road_crew_ignores_nearby_branch_across_unbridged_water(){
        let (mut w,cells,_)=fixture(true);
        assert!(w.cancel_roadwork(cells[0]));
        // An ordinary river separates a nearby northern street from the
        // staffed southern network. Both branches are valid city projects,
        // but the parked southern crew cannot walk to the northern one.
        for x in 0..w.map.n as i32 {
            let k=w.map.idx(x,18).unwrap();
            w.map.kind[k]=crate::map::terrain::DEEP;
        }
        w.draw_road(34,16,38,16);
        w.roads.rebuild(&w.map);
        let island=w.map.idx(39,16).unwrap();
        w.map.city[island]=1;
        let pending=std::iter::once(island).chain(cells.iter().copied()).map(|i|i as u32).collect();
        assert!(w.queue_roadworks(1,pending));
        assert_eq!(w.roadwork_call(1).unwrap().1,island as u32+1);
        w.dispatch();
        let first=w.services.fleet.iter().find(|t|t.duty==RoadBuild).unwrap();
        let id=first.id;
        assert_eq!(first.target,cells[0] as u32+1);
        let mut done=0;
        for _ in 0..5000 {
            service_tick(&mut w);
            let Some(t)=w.services.fleet.iter().find(|t|t.id==id) else {break;};
            assert_ne!(t.target,island as u32+1,"parked crew is sent across the unbridged river");
            done=cells.iter().filter(|&&c|w.map.road[c]).count();
            if done==cells.len(){break;}
        }
        assert_eq!(done,cells.len(),"reachable cells must be built on the first outing");
        assert!(w.roadworks_reserved(island)&&!w.map.road[island]);
        let saved=w.save();
        assert!(World::load(&saved).unwrap().save()==saved);
    }

    #[test]
    fn a_single_road_crew_builds_a_long_bent_segment_without_repeated_return_trips(){
        let (mut w,old,workers)=fixture(true);
        assert!(w.cancel_roadwork(old[0]));
        let cells:Vec<_>=(41..45).map(|x|w.map.idx(x,20).unwrap())
            .chain((21..25).map(|z|w.map.idx(44,z).unwrap())).collect();
        for &cell in &cells{w.map.city[cell]=1;}
        assert!(w.queue_roadworks(1,cells.iter().map(|&i|i as u32).collect()));
        w.dispatch();let id=w.services.fleet.iter().find(|t|t.duty==RoadBuild).unwrap().id;
        let mut last=0;let mut first_rounds=0;let mut ticks=vec![];let mut reloaded=false;
        for _ in 0..6500{
            service_tick(&mut w);
            let done=cells.iter().filter(|&&c|w.map.road[c]).count();
            assert!(done<=last+1);
            if done>last{ticks.push(w.tick);last=done;}
            if let Some(t)=w.services.fleet.iter().find(|t|t.id==id){first_rounds=first_rounds.max(t.rounds);}
            if let (Some(a),Some(b))=(w.p(workers[0]),w.p(workers[1])){
                if a.state==State::Duty&&b.state==State::Duty{
                    assert!((a.x-b.x).hypot(a.z-b.z)>0.47,"workers must remain separate while walking");
                }
            }
            if last>=5&&!reloaded{
                w=World::load(&w.save()).unwrap();reloaded=true;
            }
            if done==cells.len(){break;}
        }
        eprintln!("first road outing built {first_rounds}; completed {last}; times={ticks:?}");
        assert_eq!(last,8);
        assert!(first_rounds>4,"long street must reuse the first actual crew");
        assert!(reloaded);
        assert!(ticks.windows(2).all(|pair|pair[1]-pair[0]>=75));
        for _ in 0..2000{service_tick(&mut w);if w.services.fleet.iter().all(|t|t.duty!=RoadBuild){break;}}
        assert!(w.services.fleet.iter().all(|t|t.duty!=RoadBuild));
    }

}

#[cfg(test)]
mod medical_transfer0112_tests {
    use super::*;
    thread_local!{pub(super) static PATHS:std::cell::Cell<u32>=const{std::cell::Cell::new(0)};}
    // Neutral manually staged pavement. The other hurt resident and the
    // waiting group may not be shifted or removed to make room.
    fn medical_scene(offset:f32,count:usize,swapped:bool)->(World,Handle,usize,usize,Vec<usize>){
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS);w.map.height.fill(4.);
        let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
        w.draw_road(10,20,60,20);w.roads.rebuild(&w.map);
        let base=w.place(HOSPITAL,39,21,1,1.).unwrap();
        let home=w.place(HOUSE,30,21,1,1.).unwrap();
        let at=w.door_approach(w.b(home).unwrap());let road=w.b(home).unwrap().access;let s=w.site(road,at);
        let(x,z)=s.at(KERB,14.);
        let mut crew=Vec::new();
        for j in 0..2{
            let i=w.spawn(1,25.,true,j+1).unwrap();let who=w.ph(i);
            let q=s.at(6.5,12.+if swapped {1-j}else{j} as f32);
            {let p=&mut w.people[i];(p.x,p.z)=q;p.state=State::Duty;p.ride=Ride::Foot;p.job=base;}
            crew.push(Hand{who,..Hand::default()});
        }
        let patient=w.spawn(1,25.,true,4).unwrap();let target=w.ph(patient);
        // The visually occupied entrance is the actual exit launch point.
        {let p=&mut w.people[patient];(p.x,p.z)=at;p.state=State::Hurt;p.health=0.15;p.ride=Ride::Foot;p.wake=w.tick+10000;}
        let mut blockers=vec![];
        for j in 0..count{
            let i=w.spawn(1,24.,true,20+j as u32).unwrap();let q=s.at(4.55+j as f32*0.61,offset);
            assert!((q.0-at.0).hypot(q.1-at.1)>=0.5);
            let p=&mut w.people[i];(p.x,p.z)=q;p.ride=Ride::Foot;
            if j==0{p.state=State::Hurt;p.health=0.24;p.wake=w.tick+10000;}
            else{p.state=State::Duty;}
            blockers.push(i);
        }
        w.services.fleet.push(Trip{id:99,duty:Medic,phase:Work,base,target,crew,road,aim:at,way:vec![],next:0,x,z,yaw:angle(s.d),bay:2,load:0,timer:0,step:0,rounds:0,v:0.,wait:0});
        (w,base,patient,blockers[0],blockers)
    }

    #[test]
    fn real_bearers_extract_threshold_patient_around_occupied_pavement_and_return_to_clinic(){
        // At 2m the old first-contact approach stalled. At 4 and 6m it
        // lifted successfully but tried forever to straddle the queue.
        for (along,count,swap) in [(2.,5,false),(4.,5,false),(6.,5,false),(6.,7,true)] {
            let (mut w,base,i,second,blockers)=medical_scene(along,count,swap);
            let target=w.ph(i);let h2=w.ph(second);
            let original:Vec<_>=blockers.iter().map(|&j|(w.people[j].x,w.people[j].z)).collect();
            let crew:Vec<_>=w.services.fleet[0].crew.iter().map(|h|slot(h.who)).collect();
            let mut prev=(w.people[i].x,w.people[i].z);
            let mut min_gap=f32::INFINITY;
            let mut reloaded=false;let mut loaded=false;let mut load_tick=0;
            PATHS.with(|n|n.set(0));
            for t in 0..1800 {
                w.tick+=1;w.index_pedestrians();w.update_services();
                if !loaded{
                    let trip=w.services.fleet.iter().find(|v|v.id==99).expect("no abandoned pickup");
                    assert_eq!(trip.target,target);
                    let p=&w.people[i];let now=(p.x,p.z);
                    if trip.load==0 {
                        assert!((now.0-prev.0).hypot(now.1-prev.1)<=WALK+0.003,"no remote lift");
                    } else {
                        // Transit residents follow the centre of the cab
                        // only after the stretcher has reached its bumper.
                        let (sin,cos)=trip.yaw.sin_cos();let r=World::half(Medic)+1.25;
                        assert!((prev.0-trip.x+sin*r).hypot(prev.1-trip.z+cos*r)<=1.12+WALK+0.003);
                        assert_eq!(now,(trip.x,trip.z));
                    }
                    prev=now;
                    for (&j,&q) in blockers.iter().zip(&original) {
                        let other=&w.people[j];assert_eq!((other.x,other.z),q);
                        for idx in [i,crew[0],crew[1]] {
                            let c=&w.people[idx];min_gap=min_gap.min((c.x-q.0).hypot(c.z-q.1));
                        }
                    }
                    assert!(min_gap>=0.498,"patient and each bearer must remain physically clear: {min_gap}");
                    loaded=trip.load==1;
                    if loaded {load_tick=t;assert_eq!(p.state,State::Transit);}
                    if !reloaded && trip.step==CROWD_CARRY && !trip.way.is_empty() {
                        let way=trip.way.clone();let next=trip.next;
                        let bytes=w.save();w=World::load(&bytes).unwrap();
                        let recovered=w.services.fleet.iter().find(|t|t.id==99).unwrap();
                        assert_eq!((recovered.step,recovered.next),(CROWD_CARRY,next));
                        assert_eq!(recovered.way,way);
                        assert_eq!((w.people[i].x,w.people[i].z),now);
                        reloaded=true;
                    }
                }
                if loaded && w.people[i].state==State::Inside && w.people[i].place==base && w.people[i].act==Act::Heal {break;}
            }
            assert!(loaded,"same patient physically loaded, along={along}");
            assert!(reloaded);
            assert_eq!(w.people[i].place,base);assert_eq!(w.people[i].act,Act::Heal);
            assert_eq!(w.services.treated,1,"exactly one delivered patient");
            assert_eq!(w.p(h2).unwrap().state,State::Hurt,"no substitute patient");
            let plans=PATHS.with(|n|n.get());
            eprintln!("row {along}/{count} swap={swap} loaded tick {load_tick}, min clearance {min_gap:.3}m, plans={plans}");
            assert!(plans<30,"do not solve the bypass every tick");
        }
    }

    #[test]
    fn sealed_transfer_waits_with_one_claim_then_physically_loads_when_lane_reopens(){
        let (mut w,base,i,_,_)=medical_scene(4.,5,false);
        let h=w.ph(i);
        for _ in 0..500{
            w.tick+=1;w.index_pedestrians();w.update_services();
            if w.services.fleet.iter().any(|t|t.id==99 && t.step==4){break;}
        }
        assert!(w.services.fleet.iter().any(|t|t.id==99&&t.step==4));
        // A stationary line crosses the entire local route to the bumper.
        // No actor may move through it or abandon an already lifted patient.
        let mut cordon=vec![];
        for n in 0..61{
            let j=w.spawn(1,25.,true,2000+n).unwrap();
            let p=&mut w.people[j];p.state=State::Duty;p.ride=Ride::Foot;
            (p.x,p.z)=(372.5,234.+n as f32*0.6);
            cordon.push(j);
        }
        let health=w.people[i].health;
        PATHS.with(|n|n.set(0));
        for k in 0..3100 {
            w.tick+=1;w.index_pedestrians();w.update_services();
            let t=w.services.fleet.iter().find(|t|t.id==99).expect("keep the occupied stretcher");
            assert_eq!((t.target,t.phase,t.step,t.load),(h,Work,4,0));
            assert_eq!(w.people[i].health,health);
            assert_eq!(w.services.treated,0);
            for &j in &cordon{
                let person=&w.people[j];let c=&w.people[i];
                assert!((person.x-c.x).hypot(person.z-c.z)>=0.499);
            }
            if k==1500{w=World::load(&w.save()).unwrap();}
        }
        let searches=PATHS.with(|n|n.get());
        assert!(searches<=30,"stable sealed lane repeated too many searches: {searches}");
        // Clear the walking lane. Opening it must release the same held
        // stretcher, not require a new call or put the crew in the van.
        for j in cordon {w.put_inside(j,base,Act::Work,10000);}
        let mut loaded=false;
        for _ in 0..1800{
            w.tick+=1;w.index_pedestrians();w.update_services();
            loaded|=w.services.fleet.iter().any(|t|t.id==99&&t.target==h&&t.load==1);
            if loaded&&w.people[i].state==State::Inside && w.people[i].act==Act::Heal{break;}
        }
        assert!(loaded);assert_eq!(w.people[i].place,base);
        assert_eq!(w.services.treated,1);
        eprintln!("3100 blocked ticks: {searches} planning attempts, recovered and delivered");
    }

    #[test]
    fn stale_carry_cursor_on_reload_replans_from_actual_bearers(){
        let (mut w,_,i,_,_)=medical_scene(2.,5,false);
        let h=w.ph(i);
        for _ in 0..500 {w.tick+=1;w.index_pedestrians();w.update_services();
            if w.services.fleet.iter().any(|t|t.id==99&&t.step==CROWD_CARRY&&!t.way.is_empty()){break;}
        }
        let t=w.services.fleet.iter_mut().find(|t|t.id==99).unwrap();
        assert_eq!(t.step,CROWD_CARRY);t.next=t.way.len() as u16;
        let from=(w.people[i].x,w.people[i].z);
        let mut w=World::load(&w.save()).unwrap();
        let t=w.services.fleet.iter().find(|t|t.id==99).unwrap();
        assert_eq!(t.step,CROWD_CARRY);assert_eq!(t.next,0);assert!(t.way.is_empty());
        assert_eq!(from,(w.people[i].x,w.people[i].z));
        for _ in 0..600{w.tick+=1;w.index_pedestrians();w.update_services();
            if w.services.fleet.iter().any(|t|t.id==99&&t.target==h&&t.load==1){return;}
        }
        panic!("same real pickup must continue after a stale waypoint cursor");
    }

}
