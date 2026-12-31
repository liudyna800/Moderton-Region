use crate::catalog::{self, Def, Role};
use crate::map::{terrain, Map, CELL, DIRS};
use crate::rng::Rng;
use crate::roads::Roads;
use crate::types::*;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

pub const WHEEL: usize = 1024;
pub const START_TICK: u32 = 14_400 / 24 * 7;

#[derive(Serialize, Deserialize)]
pub struct World {
    // The save header identifies the mode; keep the legacy postcard layout.
    #[serde(skip)]
    pub frontier: bool,
    #[serde(skip)]
    pub services: crate::services::Dispatch,
    // Active public street construction is a versioned save tail.
    #[serde(skip)]
    pub roadworks: crate::roadworks::RoadWorks,
    #[serde(skip)]
    pub traffic: crate::traffic::Traffic,
    /// Head of a household: their house and the flat in it.
    #[serde(skip)]
    pub flats: BTreeMap<Handle, (Handle, u16)>,
    /// Who a guest came to see.
    #[serde(skip)]
    pub hosts: BTreeMap<Handle, Handle>,
    /// People standing in conversation: the other one, first and last tick.
    #[serde(skip)]
    pub talks: BTreeMap<Handle, (Handle, u32, u32)>,
    #[serde(skip)]
    pub indoor_journeys: BTreeMap<Handle, crate::people::IndoorJourney>,
    #[serde(skip)]
    pub routines: Vec<crate::people::Routine>,
    #[serde(skip)]
    pub(crate) admissions: crate::people::Admissions,
    #[serde(skip)]
    pub(crate) pedestrian_watchdog: crate::pedestrian_watchdog::PedestrianWatchdog,
    #[serde(skip)]
    pub(crate) civilian_tick: crate::civilian_tick::CivilianTick,
    #[serde(skip)]
    pub(crate) pedestrian_cells: crate::traffic::PedestrianCells,
    #[serde(skip)]
    pub(crate) service_cells: BTreeMap<usize, Vec<usize>>,
    #[serde(skip)]
    pub(crate) pedestrian_obstacles: crate::traffic::PedestrianObstacles,
    pub cfg: Config,
    pub seed: u32,
    pub tick: u32,
    pub rng: Rng,
    pub map: Map,
    pub roads: Roads,
    pub defs: Vec<Def>,
    pub people: Vec<Citizen>,
    pub free_people: Vec<u32>,
    pub population: u32,
    /// Slots of everybody outdoors: only they are updated every tick.
    pub movers: Vec<u32>,
    /// Timing wheel of people indoors, keyed by wake-up tick.
    pub wheel: Vec<Vec<u32>>,
    pub buildings: Vec<Building>,
    pub free_buildings: Vec<u32>,
    pub companies: Vec<Company>,
    pub cities: Vec<City>,
    pub countries: Vec<Country>,
    pub projectiles: Vec<Projectile>,
    pub next_projectile: u32,
    pub debris: Vec<Debris>,
    pub fields: Fields,
    /// Buildings whose structure is still settling.
    pub unstable: BTreeSet<u32>,
    pub burning: BTreeSet<u32>,
    pub waves: Vec<Wave>,
    /// Buildings with damaged windows: slot -> tick until which a crew is on its way.
    pub glazing: BTreeMap<u32, u32>,
    /// Damaged streets waiting for repair: cell -> tick.
    pub road_repairs: BTreeMap<u32, u32>,
    pub lanes: Vec<u32>,
    /// All money ever issued by the states; the sum of every wallet equals it.
    pub minted: f64,
    pub births: u32,
    pub deaths: u32,
    #[serde(skip)]
    pub events: Vec<[f32; EVENT_FLOATS]>,
    #[serde(skip)]
    pub changed: BTreeSet<u32>,
    #[serde(skip)]
    pub frame: u32,
    /// Torn walls and wrecked rooms, a byte per module: bits 0-1 disorder, 2-5 outer walls N, E, S, W, 6 partitions, 7 floor.
    pub scars: BTreeMap<u32, Vec<u8>>,
    /// Largest opening per module, quantized to four bits for the renderer.
    pub openings: BTreeMap<u32, Vec<u8>>,
}

impl World {
    pub fn new(n: usize, seed: u32) -> World {
        let n = n.clamp(64, 1024).div_ceil(32) * 32;
        let map = Map::generate(n, seed);
        let mut roads = Roads::default();
        roads.rebuild(&map);
        World {
            frontier: false,
            services: Default::default(),
            roadworks: Default::default(),
            traffic: Default::default(),
            flats: BTreeMap::new(),
            hosts: BTreeMap::new(),
            talks: BTreeMap::new(),
            indoor_journeys: BTreeMap::new(),
            routines: Vec::new(),
            admissions: Default::default(),
            pedestrian_watchdog: Default::default(),
            civilian_tick: Default::default(),
            pedestrian_cells: Default::default(),
            service_cells: BTreeMap::new(),
            pedestrian_obstacles: Default::default(),
            cfg: Config::default(),
            seed,
            tick: START_TICK,
            rng: Rng::new(seed as u64),
            map,
            roads,
            defs: catalog::defaults(),
            people: vec![],
            free_people: vec![],
            population: 0,
            movers: vec![],
            wheel: vec![vec![]; WHEEL],
            buildings: vec![],
            free_buildings: vec![],
            companies: vec![],
            cities: vec![],
            countries: vec![],
            projectiles: vec![],
            next_projectile: 1,
            debris: vec![],
            fields: BTreeMap::new(),
            unstable: BTreeSet::new(),
            burning: BTreeSet::new(),
            road_repairs: BTreeMap::new(),
            waves: vec![],
            glazing: BTreeMap::new(),
            scars: BTreeMap::new(),
            openings: BTreeMap::new(),
            lanes: vec![0; n * n * 4],
            minted: 0.0,
            births: 0,
            deaths: 0,
            events: vec![],
            changed: BTreeSet::new(),
            frame: 0,
        }
    }

    pub fn day(&self) -> i32 {
        (self.tick / self.cfg.day_ticks) as i32
    }
    pub fn hour_ticks(&self) -> u32 {
        (self.cfg.day_ticks / 24).max(1)
    }
    pub fn hour(&self) -> f32 {
        (self.tick % self.cfg.day_ticks) as f32 * 24.0 / self.cfg.day_ticks as f32
    }
    pub fn age(&self, c: &Citizen) -> f32 {
        (self.day() - c.born) as f32 / self.cfg.year_days as f32
    }
    /// 0 in midsummer, 1 in midwinter.
    pub fn winter(&self) -> f32 {
        let y = (self.tick as f32 / self.cfg.day_ticks as f32 / self.cfg.year_days as f32).fract();
        0.5 + 0.5 * ((y - 0.75) * std::f32::consts::TAU).cos()
    }
    pub fn emit(&mut self, e: Event, x: f32, y: f32, z: f32, a: f32, b: f32, c: f32) {
        if self.events.len() < 4096 {
            self.events.push([e as u8 as f32, x, y, z, a, b, c]);
        }
    }

    pub fn step(&mut self) {
        self.tick += 1;
        if self.roads.dirty && self.tick % 10 == 0 {
            self.roads.rebuild(&self.map);
        }
        self.update_people();
        self.update_combat();
        self.update_projectiles();
        self.update_destruction();
        self.update_services();
        if self.tick % 10 == 0 {
            self.update_power();
        }
        self.update_cities();
        self.update_politics();
    }

    // ---- handles -------------------------------------------------------------------------

    pub fn b(&self, h: Handle) -> Option<&Building> {
        self.buildings.get(slot(h)).filter(|b| h != 0 && b.alive && b.gen as u32 == h >> SLOT_BITS)
    }
    pub fn b_mut(&mut self, h: Handle) -> Option<&mut Building> {
        self.buildings.get_mut(slot(h)).filter(|b| h != 0 && b.alive && b.gen as u32 == h >> SLOT_BITS)
    }
    pub fn bh(&self, i: usize) -> Handle {
        handle(i, self.buildings[i].gen)
    }
    pub fn p(&self, h: Handle) -> Option<&Citizen> {
        self.people.get(slot(h)).filter(|c| h != 0 && c.alive && c.gen as u32 == h >> SLOT_BITS)
    }
    pub fn p_mut(&mut self, h: Handle) -> Option<&mut Citizen> {
        self.people.get_mut(slot(h)).filter(|c| h != 0 && c.alive && c.gen as u32 == h >> SLOT_BITS)
    }
    pub fn ph(&self, i: usize) -> Handle {
        handle(i, self.people[i].gen)
    }
    pub fn def(&self, b: &Building) -> &Def {
        &self.defs[b.kind as usize]
    }
    pub fn role(&self, i: usize) -> Role {
        self.defs[self.buildings[i].kind as usize].role
    }
    pub fn center_of(&self, i: usize) -> (f32, f32) {
        let b = &self.buildings[i];
        ((b.x as f32 + b.w as f32 * 0.5) * CELL, (b.z as f32 + b.d as f32 * 0.5) * CELL)
    }

    // ---- roads and terrain ---------------------------------------------------------------

    pub fn set_road(&mut self, i: usize, on: bool) -> bool {
        self.road_repairs.remove(&(i as u32));
        if on && self.map.kind.get(i)==Some(&terrain::RUBBLE) {return false;}
        if self.map.road[i] == on || (on && self.map.building[i] != 0) {
            return false;
        }
        if on {
            let (x, z) = self.map.xz(i);
            let w = self.map.n + 1;
            // Bridges and embankments: a street never goes under water.
            for (vx, vz) in [(x, z), (x + 1, z), (x, z + 1), (x + 1, z + 1)] {
                let h = &mut self.map.height[vz as usize * w + vx as usize];
                *h = h.max(0.8);
            }
            if matches!(self.map.kind[i], terrain::RUBBLE | terrain::SCORCHED) || self.map.is_water(i) {
                self.map.kind[i] = terrain::SAND;
            }
        }
        self.map.road[i] = on;
        self.roads.dirty = true;
        self.map.touch(i);
        true
    }

    /// Straight street between two cells (first along x, then along z).
    pub fn draw_road(&mut self, x0: i32, z0: i32, x1: i32, z1: i32) -> u32 {
        let (mut x, mut z, mut n) = (x0, z0, 0);
        loop {
            if let Some(i) = self.map.idx(x, z) {
                n += self.set_road(i, true) as u32;
            }
            if x != x1 {
                x += (x1 - x).signum();
            } else if z != z1 {
                z += (z1 - z).signum();
            } else {
                return n;
            }
        }
    }

    /// Terrain brush: raises/lowers ground (`kind == 255`) or paints a surface kind.
    pub fn brush(&mut self, x: f32, z: f32, radius: f32, kind: u8, amount: f32) {
        let r = (radius / CELL).clamp(0.5, 64.0);
        let (cx, cz) = (x / CELL, z / CELL);
        let w = self.map.n + 1;
        let reach = r.ceil() as i32 + 1;
        let heaps = self.heaps();
        for dz in -reach..=reach {
            for dx in -reach..=reach {
                let (ix, iz) = (cx.floor() as i32 + dx, cz.floor() as i32 + dz);
                if kind == 255 {
                    let d = ((ix as f32 - cx).powi(2) + (iz as f32 - cz).powi(2)).sqrt() / r;
                    let locked = [(0, 0), (-1, 0), (0, -1), (-1, -1)].iter().any(|(a, b)| {
                        self.map.idx(ix + a, iz + b).is_some_and(|i| self.map.building[i] != 0 || self.map.road[i])
                    });
                    if d < 1.0 && ix >= 0 && iz >= 0 && (ix as usize) < w && (iz as usize) < w && !locked {
                        let h = &mut self.map.height[iz as usize * w + ix as usize];
                        *h = (*h + amount * (1.0 - d * d)).clamp(-20.0, 90.0);
                    }
                } else if let Some(i) = self.map.idx(ix, iz) {
                    let d = ((ix as f32 + 0.5 - cx).powi(2) + (iz as f32 + 0.5 - cz).powi(2)).sqrt() / r;
                    if d < 1.0 && kind < terrain::COUNT && !self.map.is_water(i) && self.map.building[i] == 0 && !heaps.contains(&(i as u32)) {
                        self.map.kind[i] = kind.max(terrain::SAND);
                        self.map.touch(i);
                    }
                }
            }
        }
        if kind == 255 {
            for dz in -reach..=reach {
                for dx in -reach..=reach {
                    if let Some(i) = self.map.idx(cx.floor() as i32 + dx, cz.floor() as i32 + dz) {
                        if self.map.building[i] == 0 && !heaps.contains(&(i as u32)) {
                            let k = self.map.natural_kind(i);
                            let keep = k == terrain::GRASS && self.map.kind[i] == terrain::FOREST;
                            if !keep {
                                self.map.kind[i] = k;
                            }
                        }
                        self.map.touch(i);
                    }
                }
            }
        }
    }

    // ---- buildings -----------------------------------------------------------------------

    /// Entrance side and street cell if the footprint fits here.
    pub fn fits(&self, x: i32, z: i32, w: i32, d: i32) -> Option<(u8, usize, (f32, f32))> {
        let (mut lo, mut hi) = (f32::MAX, f32::MIN);
        for cz in z..z + d {
            for cx in x..x + w {
                let i = self.map.idx(cx, cz)?;
                if !self.map.buildable(i) || self.roadworks_reserved(i) || self.car_on_cell(i) {
                    return None;
                }
                let h = self.map.cell_height(i);
                lo = lo.min(h);
                hi = hi.max(h);
            }
        }
        if hi - lo > 5.0 {
            return None;
        }
        for side in [2usize, 0, 1, 3] {
            let len = if side % 2 == 0 { w } else { d };
            for k in 0..len {
                let k = (len / 2 + k) % len;
                let (cx, cz) = match side {
                    0 => (x + k, z - 1),
                    1 => (x + w, z + k),
                    2 => (x + k, z + d),
                    _ => (x - 1, z + k),
                };
                if let Some(i) = self.map.idx(cx, cz) {
                    if self.map.road[i] {
                        let (rx, rz) = self.map.center(i);
                        let door = (rx - DIRS[side].0 as f32 * CELL * 0.5, rz - DIRS[side].1 as f32 * CELL * 0.5);
                        return Some((side as u8, i, door));
                    }
                }
            }
        }
        None
    }

    pub fn place(&mut self, kind: u8, x: i32, z: i32, city: u16, progress: f32) -> Option<Handle> {
        let def = self.defs.get(kind as usize)?.clone();
        let (w, d) = (def.w as i32, def.d as i32);
        let (side, access, door) = self.fits(x, z, w, d)?;
        let n = (w * d) as f32;
        let mut y = 0.0;
        for cz in z..z + d {
            for cx in x..x + w {
                y += self.map.cell_height(self.map.idx(cx, cz)?);
            }
        }
        let y = (y / n).max(0.6);
        self.map.flatten(x, z, w, d, y);
        let seed = if def.style == crate::traffic::PARKING {
            crate::rng::hash(self.seed ^ x as u32 ^ (z as u32).rotate_left(16))
        } else {
            self.rng.next()
        };
        let floors = match def.role {
            Role::Home | Role::Producer if def.floors > 1 && def.w == 2 && !catalog::home_variant(&self.defs,kind) => {
                (def.floors as i32 + (seed % (def.floors as u32 / 3 + 1)) as i32).clamp(1, 60) as u8
            }
            _ => def.floors,
        };
        let mut b = Building {
            alive: true,
            gen: 1,
            kind,
            x: x as u16,
            z: z as u16,
            w: def.w,
            d: def.d,
            floors,
            side,
            access: access as u32,
            door,
            y,
            seed,
            city,
            company: 0,
            progress,
            residents: 0,
            workers: 0,
            occupants: 0,
            powered: true,
            fire: 0.0,
            fault: 0,
            cooldown: 0,
            on_duty: 0,
            damage: None,
            reactor: (def.role == Role::NuclearPower)
                .then(|| Box::new(Reactor { temp: 300.0, coolant: 1.0, ..Default::default() })),
        };
        let i = match self.free_buildings.pop() {
            Some(i) => {
                let i = i as usize;
                b.gen = self.buildings[i].gen % 4000 + 1;
                self.buildings[i] = b;
                i
            }
            None => {
                self.buildings.push(b);
                self.buildings.len() - 1
            }
        };
        for cz in z..z + d {
            for cx in x..x + w {
                let c = self.map.idx(cx, cz)?;
                self.map.building[c] = i as u32 + 1;
                self.map.kind[c] = match def.role {
                    Role::Producer if def.output == 0 => terrain::FIELD,
                    _ => terrain::GRASS,
                };
                self.map.touch(c);
            }
        }
        if let Some(c) = self.cities.get_mut(city.wrapping_sub(1) as usize) {
            c.buildings.push(i as u32);
        }
        self.changed.insert(i as u32);
        Some(self.bh(i))
    }

    /// Removes a building; `rubble` leaves a ruin that the city clears later.
    pub fn remove_building(&mut self, i: usize, rubble: bool) {
        if !self.buildings[i].alive {
            return;
        }
        let h = self.bh(i);
        self.retire_parking(h);
        self.record_demolition(i, rubble);
        self.evict(i);
        let b = self.buildings[i].clone();
        let b_def = self.def(&b).clone();
        self.buildings[i].alive = false;
        self.buildings[i].damage = None;
        self.buildings[i].reactor = None;
        self.free_buildings.push(i as u32);
        self.unstable.remove(&(i as u32));
        self.glazing.remove(&(i as u32));
        self.scars.remove(&(i as u32));
        self.openings.remove(&(i as u32));
        self.burning.remove(&(i as u32));
        for cz in b.z as i32..b.z as i32 + b.d as i32 {
            for cx in b.x as i32..b.x as i32 + b.w as i32 {
                if let Some(c) = self.map.idx(cx, cz) {
                    self.map.building[c] = 0;
                    self.map.kind[c] = if rubble && b_def.floors > 0 { terrain::RUBBLE } else { terrain::GRASS };
                    self.map.touch(c);
                }
            }
        }
        if let Some(c) = self.cities.get_mut(b.city.wrapping_sub(1) as usize) {
            c.buildings.retain(|&k| k != i as u32);
        }
        if let Some(c) = self.companies.get_mut(b.company.wrapping_sub(1) as usize) {
            c.buildings.retain(|&k| k != h);
        }
        self.changed.insert(i as u32);
    }

    /// Emergency placement only when the complete building disappears.
    /// Intact or damaged buildings instead use timed civilian egress.
    pub fn evict(&mut self, i: usize) {
        let h = self.bh(i);
        let door = self.door_approach(&self.buildings[i]);
        let residents: Vec<_> = self.people.iter().enumerate()
            .filter(|(_,c)|c.alive && c.state==State::Inside && c.place==h)
            .map(|(k,_)|k).collect();
        if residents.is_empty() {return;}
        self.index_pedestrians();
        let mut spots = crate::civilian_tick::EvictionSpots::new(door);
        for &id in &self.movers {
            if let Some(p)=self.people.get(id as usize).filter(|p|p.alive && p.state!=State::Inside && p.ride==Ride::Foot) {
                if (p.x-door.0).abs()<152.0 && (p.z-door.1).abs()<152.0 {spots.reserve((p.x,p.z));}
            }
        }
        for k in residents {
            // Use real nearby ground/aprons, never a live neighbouring room,
            // vehicle or lane. The old interior has ceased to be usable.
            let mut selected=None;
            while let Some(p)=spots.next() {
                if !spots.clear(p) || self.pedestrian_roadway(p) || !self.pedestrian_surface(k,p,false)
                    || !self.pedestrian_clear(p,p) {continue;}
                selected=Some(p);break;
            }
            // Degenerate map or extremely overcrowded legacy save: retain
            // the old exterior threshold rather than placing someone in water.
            let point=selected.unwrap_or(door);
            self.leave(k);
            self.release_lane(k);
            let c = &mut self.people[k];
            (c.x,c.z)=point;
            c.goal=0;c.path.clear();c.leg=0;c.place=0;c.wake=0;
            c.ride=Ride::Foot;c.state=State::Moving;c.act=Act::Shelter;c.waited=0;
            self.movers.push(k as u32);
            self.register_foot_exit(k);
            self.collapse_person(k);
            spots.reserve((self.people[k].x,self.people[k].z));
        }
    }

    pub fn total_money(&self) -> f64 {
        self.people.iter().filter(|c| c.alive).map(|c| c.money).sum::<f64>()
            + self.companies.iter().map(|c| c.cash).sum::<f64>()
            + self.cities.iter().map(|c| c.cash + c.market).sum::<f64>()
            + self.countries.iter().map(|c| c.cash).sum::<f64>()
    }

    pub fn save(&self) -> Vec<u8> {
        let active_roadworks = !self.roadworks.is_empty() || self.services.fleet.iter()
            .any(|trip| trip.duty == crate::services::Duty::RoadBuild);
        let watch = self.watchdog_save();
        let mut out = if watch.is_some() { match (active_roadworks, self.frontier) {
            (true, true) => b"MDRE\x22", (true, false) => b"MDRE\x21",
            (false, true) => b"MDRE\x20", (false, false) => b"MDRE\x1f",
        }} else { match (active_roadworks, self.frontier) {
            (true, true) => b"MDRE\x1e", (true, false) => b"MDRE\x1d",
            (false, true) => b"MDRE\x1c", (false, false) => b"MDRE\x1b",
        }}.to_vec();
        // Keep precisely the same old tuple layout for an idle world. The
        // new variant appends its queue after the last existing save field.
        out.extend(postcard::to_allocvec(&(self, &self.services, &self.services.works, &self.services.plans, &self.traffic, &self.traffic.rules, self.motion(), &self.flats, &self.hosts, &self.talks, &self.indoor_journeys, &self.routines)).expect("world is serialisable"));
        if active_roadworks {
            out.extend(postcard::to_allocvec(&self.roadworks).expect("roadworks are serialisable"));
        }
        if let Some(watch) = watch {
            out.extend(postcard::to_allocvec(&watch).expect("watchdog is serialisable"));
        }
        out
    }
    /// Postcard checks the wire format, but parallel arrays and their
    /// indices must agree before a loaded world can replace the active one.
    fn validate_layout(&self) -> Result<(), &'static str> {
        let m = &self.map;
        if !(64..=1024).contains(&m.n) || m.n % crate::map::CHUNK != 0
            || self.cfg.day_ticks == 0 || self.cfg.year_days == 0 || self.cfg.term_years == 0 {
            return Err("invalid world dimensions or clock");
        }
        let cells = m.n * m.n;
        if m.height.len() != (m.n + 1).pow(2) || m.kind.len() != cells || m.road.len() != cells
            || m.building.len() != cells || m.city.len() != cells || m.radiation.len() != cells
            || m.powered.len() != cells || self.lanes.len() != 4 * cells
            || !self.roads.valid_indices(cells) || m.height.iter().any(|h| !h.is_finite())
            || m.building.iter().any(|&b| b as usize > self.buildings.len())
            || m.city.iter().any(|&c| c as usize > self.cities.len())
            || self.lanes.iter().any(|&p| p as usize > self.people.len())
        {
            return Err("invalid map or road data");
        }
        if self.wheel.len() != WHEEL || self.movers.iter().chain(self.wheel.iter().flatten())
            .chain(&self.free_people).any(|&i| i as usize >= self.people.len())
            || self.people.iter().any(|p| p.alive && (!p.x.is_finite() || !p.z.is_finite()
                || !p.heading.is_finite() || p.lane as usize > self.lanes.len()
                || p.path.iter().any(|&k| k as usize >= cells))) {
            return Err("invalid resident or route");
        }
        if self.free_buildings.iter().any(|&i| i as usize >= self.buildings.len())
            || self.buildings.iter().any(|b| {
                b.kind as usize >= self.defs.len() || b.alive && (b.w == 0 || b.d == 0
                    || b.side >= 4 || b.x as usize + b.w as usize > m.n
                    || b.z as usize + b.d as usize > m.n || b.access as usize >= cells)
            }) {
            return Err("invalid building layout");
        }
        Ok(())
    }

    pub fn load(bytes: &[u8]) -> Result<World, &'static str> {
        let old = bytes.strip_prefix(b"MDRE\x03").map(|b| [b, &[0, 0]].concat())
            .or_else(|| bytes.strip_prefix(b"MDRE\x04").map(|b| [b, &[0]].concat()));
        let frontier = bytes.strip_prefix(b"MDRE\x06");
        // 0.0.28 forgot how fast the trucks were going.
        let watch = bytes.starts_with(b"MDRE") && matches!(bytes.get(4), Some(0x1f..=0x22));
        let watch_roadworks = watch && matches!(bytes.get(4), Some(0x21|0x22));
        let roadworks = watch_roadworks || bytes.starts_with(b"MDRE\x1d") || bytes.starts_with(b"MDRE\x1e");
        let routines = watch || roadworks || bytes.starts_with(b"MDRE\x1b") || bytes.starts_with(b"MDRE\x1c");
        let indoors = routines || bytes.starts_with(b"MDRE\x19") || bytes.starts_with(b"MDRE\x1a");
        let talks = indoors || bytes.starts_with(b"MDRE\x17") || bytes.starts_with(b"MDRE\x18");
        let flats = talks || bytes.starts_with(b"MDRE\x15") || bytes.starts_with(b"MDRE\x16");
        let motion = flats || bytes.starts_with(b"MDRE\x13") || bytes.starts_with(b"MDRE\x14");
        let rules = (if watch { Some(&bytes[5..]) } else { None }).or_else(|| bytes.strip_prefix(b"MDRE\x1d")).or_else(|| bytes.strip_prefix(b"MDRE\x1e")).or_else(|| bytes.strip_prefix(b"MDRE\x1b")).or_else(|| bytes.strip_prefix(b"MDRE\x1c")).or_else(|| bytes.strip_prefix(b"MDRE\x19")).or_else(|| bytes.strip_prefix(b"MDRE\x1a")).or_else(|| bytes.strip_prefix(b"MDRE\x17")).or_else(|| bytes.strip_prefix(b"MDRE\x18")).or_else(|| bytes.strip_prefix(b"MDRE\x15")).or_else(|| bytes.strip_prefix(b"MDRE\x16")).or_else(|| bytes.strip_prefix(b"MDRE\x13")).or_else(|| bytes.strip_prefix(b"MDRE\x14")).or_else(|| bytes.strip_prefix(b"MDRE\x11")).or_else(|| bytes.strip_prefix(b"MDRE\x12"));
        let traffic = bytes.strip_prefix(b"MDRE\x0f").or_else(|| bytes.strip_prefix(b"MDRE\x10"));
        let modern = bytes.strip_prefix(b"MDRE\x0d").or_else(|| bytes.strip_prefix(b"MDRE\x0e"));
        // 0.0.18 rebuilt without a plan.
        let stages = bytes.strip_prefix(b"MDRE\x0b").or_else(|| bytes.strip_prefix(b"MDRE\x0c"));
        // 0.0.17 did not know repairs bay by bay.
        let crews = bytes.strip_prefix(b"MDRE\x09").or_else(|| bytes.strip_prefix(b"MDRE\x0a"));
        let body = rules.or(traffic).or(modern).or(stages).or(crews).or(frontier).or(old.as_deref()).or(bytes.strip_prefix(b"MDRE\x05")).ok_or("not a Moderton Region save or unsupported version")?;
        let mut w: World = if let Some(data) = rules {
            type Parts = (World, crate::services::Dispatch, std::collections::BTreeMap<Handle, Vec<u8>>, std::collections::BTreeMap<Handle, crate::services::Plan>, crate::traffic::Traffic, crate::traffic::TrafficRules);
            let ((mut world, services, works, plans, garage, traffic_rules), rest): (Parts, &[u8]) = postcard::take_from_bytes(data).map_err(|_| "damaged save")?;
            world.services = services;
            world.services.works = works;
            world.services.plans = plans;
            world.traffic = garage;
            world.traffic.rules = traffic_rules;
            if motion {
                let (speeds, rest): (Vec<(f32, u16)>, &[u8]) = postcard::take_from_bytes(rest).map_err(|_| "damaged save")?;
                if flats {
                    let ((homes, hosts), rest): ((BTreeMap<Handle, (Handle, u16)>, BTreeMap<Handle, Handle>), &[u8]) = postcard::take_from_bytes(rest).map_err(|_| "damaged save")?;
                    (world.flats, world.hosts) = (homes, hosts);
                    if talks {
                        if roadworks {
                            let ((talks, journeys, diary, queue), trailing) = postcard::take_from_bytes(rest).map_err(|_| "damaged save")?;
                            if watch { world.watchdog_load(trailing)?; }
                            else if !trailing.is_empty() { return Err("damaged roadworks save"); }
                            world.talks=talks; world.indoor_journeys=journeys; world.routines=diary; world.roadworks=queue;
                        } else if routines {
                            let ((talks, journeys, diary), trailing) = postcard::take_from_bytes(rest).map_err(|_| "damaged save")?;
                            if watch { world.watchdog_load(trailing)?; }
                            world.talks=talks; world.indoor_journeys=journeys; world.routines=diary;
                        } else if indoors {
                            let (talks, journeys) = postcard::from_bytes(rest).map_err(|_| "damaged save")?;
                            world.talks=talks; world.indoor_journeys=journeys;
                        } else {world.talks = postcard::from_bytes(rest).map_err(|_| "damaged save")?;}
                    }
                }
                world.restore_motion(&speeds);
            }
            world
        } else if let Some(data) = traffic {
            let (mut world, services, works, plans, garage): (World, crate::services::Dispatch, _, _, _) = postcard::from_bytes(data).map_err(|_| "damaged save")?;
            world.services = services;
            world.services.works = works;
            world.services.plans = plans;
            world.traffic = garage;
            world
        } else if let Some(data) = modern {
            let (mut world, services, works, plans): (World, crate::services::Dispatch, _, _) = postcard::from_bytes(data).map_err(|_| "damaged save")?;
            world.services = services;
            world.services.works = works;
            world.services.plans = plans;
            world
        } else if let Some(data) = stages {
            let (mut world, services, works): (World, crate::services::Dispatch, _) = postcard::from_bytes(data).map_err(|_| "damaged save")?;
            world.services = services;
            world.services.works = works;
            world
        } else if let Some(data) = crews {
            let (mut world, services): (World, crate::services::Dispatch) = postcard::from_bytes(data).map_err(|_| "damaged save")?;
            world.services = services;
            world
        } else {
            let mut world: World = postcard::from_bytes(body).map_err(|_| "damaged save")?;
            if world.defs.len() == 23 { world.defs.extend(catalog::defaults().into_iter().skip(23).take(7)); }
            world
        };
        w.validate_layout()?;
        if !roadworks && w.services.fleet.iter().any(|trip| trip.duty == crate::services::Duty::RoadBuild) {
            return Err("missing roadworks save tail");
        }
        w.validate_roadworks()?;
        if roadworks {
            w.validate_roadwork_trips()?;
            w.reconcile_roadworks();
        }
        if rules.is_none() && traffic.is_none() && modern.is_none() && stages.is_none() && crews.is_none() {
            w.restore_sites();
        }
        w.frontier = (watch && matches!(bytes.get(4), Some(0x20|0x22))) || frontier.is_some() || bytes.starts_with(b"MDRE\x0a") || bytes.starts_with(b"MDRE\x0c") || bytes.starts_with(b"MDRE\x0e") || bytes.starts_with(b"MDRE\x10") || bytes.starts_with(b"MDRE\x12") || bytes.starts_with(b"MDRE\x14") || bytes.starts_with(b"MDRE\x16") || bytes.starts_with(b"MDRE\x18") || bytes.starts_with(b"MDRE\x1a") || bytes.starts_with(b"MDRE\x1c") || bytes.starts_with(b"MDRE\x1e");
        w.routines.resize(w.people.len(), Default::default());
        if traffic.is_some() {
            w.repair_legacy_traffic();
        } else if rules.is_none() {
            for def in catalog::defaults().into_iter().skip(27).take(3) {
                if !w.defs.iter().any(|d| d.style == def.style) && w.defs.len() < 256 { w.defs.push(def); }
            }
            if !w.frontier {
                for k in 0..w.cities.len() {
                    if w.cities[k].alive { w.seed_parking(k, w.cities[k].stats.people); }
                }
            }
            w.import_cars(0);
            w.lanes.fill(0);
            for c in &mut w.people {
                c.lane = 0;
                if c.ride == Ride::Car {
                    c.ride = Ride::Foot;
                    c.path.clear();
                    c.leg = 0;
                }
            }
        }
        catalog::append_housing_catalog(&mut w.defs);
        for i in 0..w.people.len() {
            w.people[i].has_car = w.traffic.owned.contains_key(&w.ph(i));
        }
        // The player does not come back into a body with the save.
        for c in w.people.iter_mut().filter(|c| c.state == State::Possessed) {
            (c.state, c.ride, c.goal) = (State::Moving, Ride::Foot, 0);
            c.path.clear();
        }
        // Rubble painted over in 0.0.28 and before.
        for i in w.heaps() {
            let i = i as usize;
            if w.map.building[i] == 0 && !w.map.road[i] {
                w.map.kind[i] = terrain::RUBBLE;
            }
        }
        if !indoors {
            for i in 0..w.people.len() {
                let c=&w.people[i];
                if c.alive && c.state==State::Inside && c.goal!=0 && c.wake>w.tick {
                    let (h,end)=(w.ph(i),c.wake); let floor=w.indoor_floor(i,c.place);
                    w.indoor_journeys.insert(h,crate::people::IndoorJourney{phase:2,start:w.tick,end,from:1.0,floor});
                }
            }
        }
        // Paused housing queries can precede the first simulation tick.
        // Restore this transient index from the actual pending exits.
        w.refresh_evacuation_index();
        w.prune_talks();
        w.restore_crews();
        w.map.touch_all();
        w.changed = (0..w.buildings.len() as u32).collect();
        // The settling queue is part of every saved World. A local pane or
        // room maintenance state does not itself mean the building is moving.
        // Preserve the actual pending work instead of recreating it from the
        // mere presence of damage (or dropping it because a plan is old).
        let buildings = &w.buildings;
        w.unstable.retain(|&i| buildings.get(i as usize)
            .is_some_and(|b| b.alive && b.floors > 0 && b.damage.is_some()));
        // A save made with an older visual-grid rule can contain a
        // disconnected group whose old settling queue was already cleared.
        // Queue only groups that fail the current shared pure grid query;
        // ordinary pane, surface and small local room defects stay stable.
        let missed = (0..w.buildings.len())
            .filter(|&i| !w.unstable.contains(&(i as u32)) && w.has_disconnected_modules(i))
            .map(|i| i as u32)
            .collect::<Vec<_>>();
        w.unstable.extend(missed);
        Ok(w)
    }

    /// Fingerprint of the simulation state, used to check determinism.
    pub fn checksum(&self) -> u32 {
        let mut h = 0x811c_9dc5u32;
        for b in self.save() {
            h = (h ^ b as u32).wrapping_mul(0x0100_0193);
        }
        h
    }
}
