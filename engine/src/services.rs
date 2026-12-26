//! Road-bound public works. Handles, not building slots, identify persistent jobs.
use crate::catalog::kind::*;
use crate::map::terrain;
use crate::types::*;
use crate::world::World;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Debug)]
#[repr(u8)]
pub enum Duty {
    Fire,
    Medic,
    Haul,
    Supply,
    Repair,
    Funeral,
    Police,
    Demolish,
}
use Duty::*;
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Debug)]
#[repr(u8)]
pub enum Phase {
    Out,
    Work,
    Back,
    Unload,
}
use Phase::*;

#[derive(Default, Serialize, Deserialize)]
pub struct Waste {
    pub left: u32,
    total: u32,
    city: u16,
    road: u32,
    lot: Vec<usize>,
}
#[derive(Serialize, Deserialize)]
pub struct Trip {
    pub duty: Duty,
    pub phase: Phase,
    pub base: Handle,
    pub target: Handle,
    dest: Handle,
    crew: Handle,
    road: u32,
    route: Vec<u32>,
    next: usize,
    x: f32,
    z: f32,
    yaw: f32,
    pub load: u32,
    pub timer: u32,
}
#[derive(Default, Serialize, Deserialize)]
pub struct Dispatch {
    pub fleet: Vec<Trip>,
    pub waste: BTreeMap<Handle, Waste>,
    delivered: BTreeMap<Handle, u32>,
    pub cuts: BTreeMap<Handle, u8>,
    pub demolished: u32,
    pub dumped: u32,
    pub buried: u32,
    pub rescued: u32,
    pub treated: u32,
    pub shipments: u32,
    deaths: BTreeMap<Handle, (u16, u32)>,
}
impl Dispatch {
    pub fn fire_crews(&self, h: Handle) -> usize {
        self.fleet
            .iter()
            .filter(|t| t.duty == Fire && t.target == h && t.phase == Work)
            .count()
    }
    pub fn cleared(&self, h: Handle) -> u32 {
        self.waste
            .get(&h)
            .map_or(0, |w| 255 - 255 * w.left / w.total.max(1))
    }
}
const CAPACITY: u32 = 6;
impl World {
    pub fn restore_sites(&mut self) {
        for i in 0..self.buildings.len() {
            let b = &self.buildings[i];
            if !b.alive {
                continue;
            }
            let lost = b.damage.as_ref().map_or(0, |d| {
                (d.whole / 255).saturating_sub(d.hp.iter().filter(|&&x| x > 1).count() as u32)
            });
            let torn = self
                .scars
                .get(&(i as u32))
                .map_or(0, |s| s.iter().filter(|&&a| a > 3).count() as u32);
            self.add_waste(i, lost * 3 + torn);
        }
    }
    pub fn add_waste(&mut self, i: usize, amount: u32) {
        if amount == 0 {
            return;
        }
        let h = self.bh(i);
        let b = &mut self.buildings[i];
        let w = self.services.waste.entry(h).or_default();
        w.city = b.city;
        w.road = b.access;
        let n = amount.min(4096u32.saturating_sub(w.left));
        w.total = (w.total + n).min(4096);
        w.left += n;
        if amount >= 3 && b.reactor.is_none() {
            b.fault = u32::MAX;
        }
        self.changed.insert(i as u32);
    }
    pub fn record_demolition(&mut self, i: usize, rubble: bool) {
        let h = self.bh(i);
        self.services.delivered.remove(&h);
        self.services.cuts.remove(&h);
        if !rubble || self.buildings[i].floors == 0 {
            self.services.waste.remove(&h);
            return;
        }
        self.add_waste(i, self.buildings[i].floors as u32 * 3);
        let b = &self.buildings[i];
        let w = self.services.waste.get_mut(&h).unwrap();
        for z in b.z..b.z + b.d as u16 {
            for x in b.x..b.x + b.w as u16 {
                w.lot.push(z as usize * self.map.n + x as usize);
            }
        }
    }
    fn road_near(&self, x: f32, z: f32) -> Option<u32> {
        let (a, b) = self.map.xz(self.map.at(x, z)?);
        for d in 0i32..=8 {
            for dx in -d..=d {
                for dz in [d - dx.abs(), dx.abs() - d] {
                    if let Some(j) = self.map.idx(a + dx, b + dz).filter(|&j| self.map.road[j]) {
                        return Some(j as u32);
                    }
                }
            }
        }
        None
    }
    fn pickup(&self, c: &Citizen) -> Option<u32> {
        self.b(c.place)
            .map(|b| b.access)
            .or_else(|| self.road_near(c.x, c.z))
    }
    pub fn report_death(&mut self, i: usize) {
        let c = &self.people[i];
        if let Some(r) = self.pickup(c).filter(|_| c.city != 0) {
            self.services.deaths.insert(self.ph(i), (c.city, r));
        }
    }
    fn loads_needed(&self, i: usize) -> u32 {
        let b = &self.buildings[i];
        (self.def(b).cost / 150.).ceil().clamp(1., 4.) as u32
    }
    pub fn finish_delivery(&mut self, i: usize) {
        self.services.delivered.remove(&self.bh(i));
    }
    pub fn supplied(&self, i: usize) -> bool {
        let b = &self.buildings[i];
        // The founding party brings the first depot kit.
        if b.kind == WAREHOUSE || b.city == 0 {
            return true;
        }
        let Some(c) = self.cities.get(b.city as usize - 1) else {
            return true;
        };
        if !c.buildings.iter().any(|&j| {
            self.buildings[j as usize].kind == WAREHOUSE
                && self.buildings[j as usize].progress >= 1.
        }) {
            return true;
        }
        self.services
            .delivered
            .get(&self.bh(i))
            .copied()
            .unwrap_or(0)
            >= self.loads_needed(i)
    }
    pub fn condemned(&self, i: usize) -> bool {
        let b = &self.buildings[i];
        if !b.alive || b.progress < 1. || b.floors == 0 || b.reactor.is_some() {
            return false;
        }
        let Some(d) = &b.damage else { return false };
        let g = b.grid();
        let base = &d.hp[..g.nx * g.nz];
        let n = base.iter().filter(|&&v| v > 0).count();
        b.integrity() < 0.24 || n == 0 || base.iter().filter(|&&v| v == 1).count() * 10 >= 7 * n
    }
    fn needs_repair(&self, i: usize) -> bool {
        let b = &self.buildings[i];
        if self.condemned(i)
            || b.fire > 0.
            || b.progress < 1.
            || self.unstable.contains(&(i as u32))
            || self
                .services
                .waste
                .get(&self.bh(i))
                .is_some_and(|w| w.left > 0)
        {
            return false;
        }
        if self
            .cities
            .get(b.city.wrapping_sub(1) as usize)
            .is_none_or(|c| c.stats.people == 0)
        {
            return false;
        }
        b.fault == u32::MAX
            || self.scars.contains_key(&(i as u32))
            || b.damage.as_ref().is_some_and(|d| {
                d.hp.iter().map(|&v| v as u32).sum::<u32>() < d.whole
                    || d.glass.iter().any(|&v| {
                        v != 0
                            && (self.tick >= d.glaze
                                || (0..4).any(|s| v >> (s * 2) & 3 == pane::BROKEN))
                    })
            })
    }
    // Each action is a separate visit to the work face. Glazing waits for the boards.
    fn fix_one(&mut self, h: Handle) {
        let Some(b) = self.b(h) else { return };
        let k = b.city.wrapping_sub(1) as usize;
        let i = slot(h);
        if k >= self.cities.len() || !self.needs_repair(i) {
            return;
        }
        if b.damage.as_ref().is_some_and(|d| {
            d.glass
                .iter()
                .any(|v| (0..4).any(|s| v >> (2 * s) & 3 == pane::BROKEN))
        }) {
            self.mend_glass(h);
        } else if b.fault == u32::MAX {
            if self.pay_construction(k, 1.) {
                self.buildings[i].fault = 0;
            }
        } else if self.scars.contains_key(&(i as u32))
            || b.damage
                .as_ref()
                .is_some_and(|d| d.hp.iter().map(|&v| v as u32).sum::<u32>() < d.whole)
        {
            self.repair(k, i);
        } else {
            self.mend_glass(h);
        }
        self.changed.insert(i as u32);
    }
    fn dispatch(&mut self) {
        // Index ready bases once per dispatch cycle.
        let mut bases: BTreeMap<(u16, u8), Vec<Handle>> = BTreeMap::new();
        let mut calls = Vec::new();
        for (i, b) in self.buildings.iter().enumerate() {
            if !b.alive || b.city == 0 {
                continue;
            }
            let h = self.bh(i);
            if b.fire > 0. {
                calls.push((Fire, b.city, h, b.access));
                calls.push((Police, b.city, h, b.access));
            } else if b.progress < 1. {
                if b.kind != WAREHOUSE
                    && self.services.delivered.get(&h).copied().unwrap_or(0) < self.loads_needed(i)
                {
                    calls.push((Supply, b.city, h, b.access));
                }
            } else if self.condemned(i) {
                if !self.unstable.contains(&(i as u32)) {
                    calls.push((Demolish, b.city, h, b.access));
                }
            } else {
                if matches!(
                    b.kind,
                    FIRE | HOSPITAL | DUMP | WAREHOUSE | BUILDERS | FUNERAL | CEMETERY | POLICE
                ) && b.integrity() > 0.35
                {
                    bases.entry((b.city, b.kind)).or_default().push(h);
                }
                if self.needs_repair(i) {
                    calls.push((Repair, b.city, h, b.access));
                }
            }
        }
        for (&h, w) in &self.services.waste {
            if w.left > 0
                && self
                    .b(h)
                    .is_none_or(|b| b.fire <= 0. && !self.condemned(slot(h)))
                && !self.unstable.contains(&(slot(h) as u32))
            {
                calls.push((Haul, w.city, h, w.road));
            }
        }
        for (&h, &(city, r)) in &self.services.deaths {
            calls.push((Funeral, city, h, r));
        }
        let mut staff: BTreeMap<Handle, Vec<Handle>> = BTreeMap::new();
        for (i, c) in self.people.iter().enumerate() {
            if c.alive
                && c.state == State::Inside
                && c.place == c.job
                && c.health >= 0.8
                && c.act == Act::Work
                && self.b(c.job).is_some_and(|b| {
                    matches!(
                        b.kind,
                        FIRE | POLICE | BUILDERS | HOSPITAL | DUMP | WAREHOUSE | FUNERAL
                    )
                })
            {
                staff.entry(c.job).or_default().push(self.ph(i));
            }
            if c.alive
                && c.health < 0.78
                && matches!(c.state, State::Moving | State::Inside)
                && self.b(c.place).is_none_or(|b| b.kind != HOSPITAL)
            {
                if let Some(r) = self.pickup(c) {
                    calls.push((Medic, c.city, self.ph(i), r));
                }
            }
        }
        // Use a reachable station; a nearer but disconnected one must not block another.
        calls.sort_by_key(|c| c.0 == Repair);
        for (duty, city, target, road) in calls {
            if self
                .cities
                .get(city.wrapping_sub(1) as usize)
                .is_none_or(|c| !c.alive || c.stats.people == 0)
            {
                continue;
            }
            let net = self.roads.net[road as usize];
            if net == 0 {
                continue;
            }
            let same_network =
                |h: Handle| self.roads.net[self.buildings[slot(h)].access as usize] == net;
            let (kind, limit) = match duty {
                Fire => (FIRE, 2),
                Medic => (HOSPITAL, 3),
                Police => (POLICE, 1),
                Haul => (DUMP, 2),
                Supply => (WAREHOUSE, 4),
                Repair | Demolish => (BUILDERS, 3),
                Funeral => (FUNERAL, 2),
            };
            let Some(options) = bases.get(&(city, kind)) else {
                continue;
            };
            if self
                .services
                .fleet
                .iter()
                .any(|t| t.duty == duty && t.target == target)
            {
                continue;
            }
            let Some(&base) = options
                .iter()
                .filter(|&&h| {
                    same_network(h)
                        && self.services.fleet.iter().filter(|t| t.base == h).count() < limit
                })
                .min_by_key(|&&h| {
                    let (x, z) = self.map.xz(self.buildings[slot(h)].access as usize);
                    let (a, b) = self.map.xz(road as usize);
                    (x - a).abs() + (z - b).abs()
                })
            else {
                continue;
            };
            let dest = if duty == Funeral {
                let Some(&h) = bases
                    .get(&(city, CEMETERY))
                    .and_then(|v| v.iter().find(|&&h| same_network(h)))
                else {
                    continue;
                };
                h
            } else {
                base
            };
            let start = self.buildings[slot(base)].access as usize;
            let Some(route) = self.roads.route(&self.map, start, road as usize) else {
                continue;
            };
            let (x, z) = self.map.center(start);
            // A duty employee rides along. Off shift the town uses a standby crew.
            let crew = staff.get_mut(&base).and_then(Vec::pop).unwrap_or(0);
            if crew != 0 {
                let i = slot(crew);
                self.leave(i);
                self.people[i].state = State::Transit;
                self.movers.push(i as u32);
            }
            self.services.fleet.push(Trip {
                crew,
                duty,
                phase: Out,
                base,
                target,
                dest,
                road,
                route,
                next: 0,
                x,
                z,
                yaw: 0.,
                load: if duty == Supply { CAPACITY } else { 0 },
                timer: 0,
            });
        }
    }
    fn board_patient(&mut self, h: Handle) -> bool {
        let Some(c) = self.p(h) else { return false };
        if !matches!(c.state, State::Inside | State::Moving) || c.health >= 0.9 {
            return false;
        }
        let i = slot(h);
        let inside = c.state == State::Inside;
        self.leave(i);
        self.release_lane(i);
        if inside {
            self.movers.push(i as u32);
        }
        let c = &mut self.people[i];
        c.state = State::Transit;
        c.goal = 0;
        c.path.clear();
        c.ride = Ride::Foot;
        c.health = (c.health + 0.2).min(1.);
        true
    }
    fn drop_patient(&mut self, t: &Trip) {
        if t.duty != Medic
            || t.load == 0
            || !self.p(t.target).is_some_and(|c| c.state == State::Transit)
        {
            return;
        }
        let i = slot(t.target);
        if self
            .b(t.dest)
            .is_some_and(|b| b.fire <= 0. && !self.condemned(slot(t.dest)))
        {
            self.people[i].health = (self.people[i].health + 0.25).min(1.);
            self.put_inside(i, t.dest, Act::Heal, self.hour_ticks() * 3);
            self.services.treated += 1;
        } else {
            self.people[i].state = State::Moving;
        }
    }
    fn work(&mut self, t: &mut Trip) -> bool {
        let h = t.target;
        match t.duty {
            Fire => {
                if !self.b(h).is_some_and(|b| b.fire > 0.) {
                    return true;
                }
                if t.timer % 20 == 1 {
                    if let Some(i) = self
                        .people
                        .iter()
                        .enumerate()
                        .filter(|(_, c)| c.alive && c.state == State::Inside && c.place == h)
                        .min_by(|(_, a), (_, b)| a.health.total_cmp(&b.health))
                        .map(|(i, _)| i)
                    {
                        let (x, z) = self.buildings[slot(h)].door;
                        self.leave(i);
                        let c = &mut self.people[i];
                        c.state = State::Moving;
                        c.x = x;
                        c.z = z;
                        c.goal = 0;
                        c.path.clear();
                        c.ride = Ride::Foot;
                        c.health = (c.health + 0.08).min(1.);
                        self.movers.push(i as u32);
                        self.services.rescued += 1;
                    }
                }
                false
            }
            Police => !self.b(h).is_some_and(|b| b.fire > 0.) && t.timer >= 90,
            Medic => {
                if t.timer < 30 {
                    return false;
                }
                if self
                    .p(h)
                    .is_some_and(|c| (c.x - t.x).hypot(c.z - t.z) < 30.)
                    && self.board_patient(h)
                {
                    t.load = 1;
                }
                true
            }
            Funeral => {
                if t.timer < 48 {
                    return false;
                }
                if self.services.deaths.contains_key(&h) {
                    t.load = 1;
                    let now = self.tick;
                    if let Some(p) = self.p_mut(h).filter(|c| c.state == State::Corpse) {
                        p.wake = now;
                    }
                }
                true
            }
            Demolish => {
                let i = slot(h);
                let Some(b) = self.b(h) else { return true };
                if b.fire > 0. || self.unstable.contains(&(i as u32)) || !self.condemned(i) {
                    return true;
                }
                let floors = b.floors;
                if t.timer == 1 || t.timer % 50 == 0 {
                    self.evict(i);
                }
                if t.timer >= 600 && t.timer % 50 == 0 {
                    let cut = self.services.cuts.entry(h).or_default();
                    *cut += 1;
                    if *cut >= floors {
                        self.remove_building(i, true);
                        self.services.demolished += 1;
                        return true;
                    }
                    self.changed.insert(i as u32);
                }
                false
            }
            Haul => {
                if self.b(h).is_some() && self.condemned(slot(h)) {
                    return true;
                }
                let Some(w) = self.services.waste.get_mut(&h) else {
                    return true;
                };
                if self
                    .buildings
                    .get(slot(h))
                    .is_some_and(|b| b.alive && b.fire > 0.)
                {
                    return true;
                }
                if t.timer % 40 == 0 && w.left > 0 {
                    t.load += 1;
                    w.left -= 1;
                    if self.b(h).is_some() {
                        self.changed.insert(slot(h) as u32);
                    }
                }
                t.load == CAPACITY || self.services.waste.get(&h).is_none_or(|w| w.left == 0)
            }
            Supply => {
                if t.timer % 15 == 0 {
                    t.load = t.load.saturating_sub(1);
                }
                if t.load != 0 {
                    return false;
                }
                if self.b(h).is_some_and(|b| b.progress < 1.) {
                    *self.services.delivered.entry(h).or_default() += 1;
                    self.services.shipments += 1;
                }
                true
            }
            Repair => {
                if self.b(h).is_none() || !self.needs_repair(slot(h)) {
                    return true;
                }
                if t.timer % 100 == 0 {
                    self.fix_one(h);
                }
                t.timer >= 600
            }
        }
    }
    fn advance_trip(&mut self, t: &mut Trip) -> bool {
        if t.phase == Out
            && matches!(t.duty, Supply | Fire | Repair | Police | Demolish)
            && self.b(t.target).is_none()
        {
            return false;
        }
        if self.b(t.dest).is_none() || self.b(t.base).is_none() {
            self.drop_patient(t);
            if t.duty == Haul && t.load > 0 {
                if let Some(w) = self.services.waste.get_mut(&t.target) {
                    w.left += t.load;
                    self.changed.insert(slot(t.target) as u32);
                }
            }
            return false;
        }
        t.timer += 1;
        match t.phase {
            Out | Back => {
                if let Some(&node) = t.route.get(t.next) {
                    let (x, z) = self.map.center(node as usize);
                    let (dx, dz) = (x - t.x, z - t.z);
                    let d = dx.hypot(dz);
                    let speed = if matches!(t.duty, Fire | Medic | Police) {
                        1.85
                    } else {
                        1.15
                    };
                    if d > 0.01 {
                        t.yaw = dx.atan2(dz);
                    }
                    if d <= speed {
                        t.x = x;
                        t.z = z;
                        t.next += 1;
                    } else {
                        t.x += dx * speed / d;
                        t.z += dz * speed / d;
                    }
                    if t.duty == Medic && t.load > 0 {
                        if let Some(c) = self.p_mut(t.target).filter(|c| c.state == State::Transit)
                        {
                            c.x = t.x;
                            c.z = t.z;
                        }
                    }
                } else {
                    t.phase = if t.phase == Out { Work } else { Unload };
                    t.timer = 0;
                }
            }
            Work => {
                if self.work(t) {
                    let end = self.buildings[slot(t.dest)].access;
                    let route = if t.dest == t.base {
                        t.route.iter().rev().copied().collect()
                    } else if let Some(path) =
                        self.roads.route(&self.map, t.road as usize, end as usize)
                    {
                        path
                    } else {
                        return false;
                    };
                    t.route = route;
                    t.next = 0;
                    t.phase = Back;
                    t.timer = 0;
                }
            }
            Unload => {
                if t.timer < 30 {
                    return true;
                }
                self.drop_patient(t);
                if t.duty == Haul {
                    self.services.dumped += t.load;
                    if self.b(t.target).is_none()
                        && self
                            .services
                            .waste
                            .get(&t.target)
                            .is_some_and(|w| w.left == 0)
                    {
                        let w = self.services.waste.remove(&t.target).unwrap();
                        for &i in &w.lot {
                            if self.map.kind[i] == terrain::RUBBLE && self.map.building[i] == 0 {
                                self.map.kind[i] = self.map.natural_kind(i);
                                self.map.touch(i);
                            }
                        }
                    }
                }
                if t.duty == Funeral && t.load > 0 {
                    self.services.deaths.remove(&t.target);
                    self.services.buried += 1;
                }
                return false;
            }
        }
        true
    }
    pub fn update_services(&mut self) {
        let mut fleet = std::mem::take(&mut self.services.fleet);
        fleet.retain_mut(|t| {
            let keep = self.advance_trip(t);
            if let Some(c) = self.p_mut(t.crew).filter(|c| c.state == State::Transit) {
                c.x = t.x;
                c.z = t.z;
                if !keep {
                    c.state = State::Moving;
                    c.goal = 0;
                    c.path.clear();
                    if self.b(t.base).is_some() {
                        self.put_inside(slot(t.crew), t.base, Act::Work, 60);
                    }
                }
            }
            keep
        });
        self.services.fleet = fleet;
        if self.tick % 30 == 0 && !self.roads.dirty && !self.cities.is_empty() {
            self.dispatch();
        }
    }
    pub fn write_fleet(&self, out: &mut Vec<u32>) {
        out.clear();
        for t in &self.services.fleet {
            let (mut x, mut z) = if matches!(t.duty, Medic | Funeral) {
                self.p(t.target)
                    .map(|p| (p.x, p.z))
                    .unwrap_or((t.x + 3., t.z))
            } else {
                self.b(t.target).map(|b| b.door).unwrap_or((t.x + 3., t.z))
            };
            if (x - t.x).hypot(z - t.z) > 20. {
                x = t.x + 3.;
                z = t.z;
            }
            for n in [
                t.x,
                t.z,
                t.yaw,
                t.duty as u8 as f32,
                t.phase as u8 as f32,
                t.load as f32,
                t.timer as f32,
                x,
                z,
                // Bit-preserving identifiers used to track a particular trip.
                f32::from_bits(t.base),
                f32::from_bits(t.target),
            ] {
                out.push(n.to_bits());
            }
        }
        // Trailing render-only records, separated from moving units on receipt.
        for w in self
            .services
            .waste
            .values()
            .filter(|w| !w.lot.is_empty() && w.left > 0)
        {
            let (x, z) = self.map.center(w.lot[0]);
            let (x2, z2) = self.map.center(*w.lot.last().unwrap());
            for n in [
                (x + x2) * 0.5,
                (z + z2) * 0.5,
                0.,
                8.,
                0.,
                w.left as f32,
                w.total as f32,
                (x2 - x) * 0.45 + 3.,
                (z2 - z) * 0.45 + 3.,
                0.,
                0.,
            ] {
                out.push(n.to_bits())
            }
        }
    }
}
