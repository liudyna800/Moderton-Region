use crate::catalog::GOOD_COUNT;
use crate::destruction::shape;
use crate::map::{terrain, CHUNK};
use crate::names;
use crate::map::CELL;
use crate::types::*;
use crate::world::World;
use std::fmt::Write;

pub const HEADER: usize = 32;
pub const OCCUPANT_WORDS: usize = 9;

/// What the camera sees; people outside of it are still simulated, just not uploaded.
pub struct View {
    pub x: f32,
    pub z: f32,
    /// Horizontal view direction, zero to disable culling behind the camera.
    pub dx: f32,
    pub dz: f32,
    pub near: f32,
    pub far: f32,
    pub follow: Handle,
    pub limit: usize,
}

/// One conversation line every 3.6 simulation seconds. The lower handle
/// speaks first; the browser uses the same turn to choose the speech bubble.
pub const TALK_LINE_TICKS:u32=36;
pub fn conversation_speaker(a:Handle,b:Handle,start:u32,tick:u32)->bool {
    let first=(tick.saturating_sub(start)/TALK_LINE_TICKS)%2==0;
    (a<b)==first
}
fn bits(v: f32) -> u32 {
    v.to_bits()
}

impl World {
    /// A resting environmental display prop may outlive its old visible
    /// slab or terrain surface in a saved scene. Use only the current local
    /// room-grid display and the prop's generous visual envelope. This is
    /// presentation bookkeeping; the saved object and motion are untouched.
    fn resting_prop_visible(&self, d: &Debris) -> bool {
        if !d.rest { return true; }
        let [x, y, z] = d.pos;
        if !x.is_finite() || !y.is_finite() || !z.is_finite() { return false; }
        let extent = 0.8 * d.size.iter().map(|v|v.abs()).fold(0.0_f32, f32::max) + 0.35;
        // Be conservative with unusually large legacy display props, and
        // never permit a malformed record to turn into an unbounded scan.
        if !extent.is_finite() || extent > CELL { return true; }
        if self.map.at(x,z).is_some() && y <= self.map.ground(x,z)+extent {return true;}
        for ox in [-extent,0.0,extent] { for oz in [-extent,0.0,extent] {
            if (ox!=0.0 || oz!=0.0) && self.map.at(x+ox,z+oz).is_some() && y <= self.map.ground(x+ox,z+oz)+extent {
                return true;
            }
        }}
        let cx0=((x-extent)/CELL).floor() as i32;
        let cz0=((z-extent)/CELL).floor() as i32;
        let cx1=((x+extent)/CELL).floor() as i32;
        let cz1=((z+extent)/CELL).floor() as i32;
        let mut seen=[0u32;9];
        let mut count=0;
        for cz in cz0..=cz1 { for cx in cx0..=cx1 {
            let Some(cell)=self.map.idx(cx,cz) else {continue};
            let lot=self.map.building[cell];
            if lot==0 || seen[..count].contains(&lot) {continue;}
            // Extent <= one cell, so the display envelope touches at
            // most 3x3 cells. A building spanning cells is checked once.
            if count>=seen.len() {return true;}
            seen[count]=lot;count+=1;
            let i=lot as usize-1;
            let Some(b)=self.buildings.get(i).filter(|b|b.alive && b.floors>0 && b.w>0 && b.d>0) else {continue};
            let g=b.grid();
            let Some(def)=self.defs.get(b.kind as usize) else {return true};
            let visible=(b.floors as usize).saturating_sub(self.services.cuts.get(&self.bh(i)).copied().unwrap_or(0) as usize);
            if visible==0 {continue;}
            let gx0=((x-extent-g.x0)/g.sx).floor() as i32;
            let gz0=((z-extent-g.z0)/g.sz).floor() as i32;
            let gx1=((x+extent-g.x0)/g.sx).floor() as i32;
            let gz1=((z+extent-g.z0)/g.sz).floor() as i32;
            let low=((y-extent-b.y)/crate::destruction::FLOOR).ceil() as i32;
            let high=((y+extent-b.y)/crate::destruction::FLOOR).floor() as i32;
            let present=|gx:usize, level:usize, gz:usize| {
                level<visible && b.damage.as_ref().map_or_else(
                    ||shape(def.style,b.seed,g.nx,g.nz,g.floors,gx,level,gz),
                    |d|d.hp.get(g.index(gx,level,gz)).is_some_and(|&hp|hp>0),
                )
            };
            for f in low.max(0)..=high.min(visible as i32) {
                for gz in gz0.max(0)..=gz1.min(g.nz as i32-1) {
                    for gx in gx0.max(0)..=gx1.min(g.nx as i32-1) {
                        let (gx,f,gz)=(gx as usize,f as usize,gz as usize);
                        // The visible slab lies at a room boundary when
                        // there is a present module above OR below it.
                        if present(gx,f,gz) || f>0 && present(gx,f-1,gz) { return true; }
                    }
                }
            }
        }}
        false
    }

    /// Dynamic state for the renderer. Layout is mirrored in `web/src/snapshot.ts`.
    pub fn snapshot(&mut self, v: &View, out: &mut Vec<u32>) {
        out.clear();
        out.resize(HEADER, 0);
        self.frame += 1;
        let (frame, tick) = (self.frame, self.tick);
        let mut lists: [Vec<u32>; 4] = Default::default();
        let mut total = 0;
        for &i in &self.movers {
            let i = i as usize;
            let c = &self.people[i];
            let h = handle(i, c.gen);
            let (rx, rz) = (c.x - v.x, c.z - v.z);
            let d2 = rx * rx + rz * rz;
            let follow = h == v.follow;
            let behind = d2 > 900.0 && rx * v.dx + rz * v.dz < -0.1 * d2.sqrt();
            if !c.alive || c.ride == Ride::Car || matches!(c.state, State::Inside | State::Transit) || !follow && (d2 > v.far * v.far || behind) || total >= v.limit {
                continue;
            }
            total += 1;
            let age = self.age(c);
            let anim = match c.state {
                State::Corpse | State::Hurt => self.services.poses.get(&(i as u32)).map_or(4, |p| p.0 as u32),
                State::Duty => self.services.poses.get(&(i as u32)).map_or(8, |p| p.0 as u32),
                State::Army if c.firing => 3,
                State::Army => 6,
                State::Possessed => 0,
                _ if self.talks.get(&h).is_some_and(|&(b,_,until)|self.valid_talk(h,b,until)) => 13,
                _ if c.goal == 0 => 0,
                _ if c.act == Act::Shelter => 2,
                _ => 1,
            };
            // People on duty wear the clothes of their trade instead of a flag.
            let joy=(c.joy.clamp(0.0,1.0)*7.0).round() as u32;
            let energy=(c.energy.clamp(0.0,1.0)*7.0).round() as u32;
            let mut emotion=joy | energy<<3;
            if anim==13 {
                // Keep joy; reduce energy to two bits and mark the actual speaker.
                let speaking=self.talks.get(&h).is_some_and(|&(other,start,_)|conversation_speaker(h,other,start,tick));
                emotion=joy | (energy>>1)<<3 | (speaking as u32)<<5;
            }
            let country = match c.state {
                State::Duty => self.services.poses.get(&(i as u32)).map_or(0, |p| p.1 as u32),
                State::Moving | State::Possessed | State::Hurt | State::Corpse if c.ride==Ride::Foot => emotion,
                _ => self.country_of(c.city).unwrap_or(0) as u32 & 63,
            };
            let turn = (c.heading / std::f32::consts::TAU).rem_euclid(1.0);
            let packed = (turn * 256.0) as u32 & 255
                | anim << 8
                | (c.seed & 0xfff) << 12
                | country << 24
                | ((age < 14.0) as u32) << 30
                | (!c.male as u32) << 31;
            let list = match c.ride {
                Ride::Car => 2,
                Ride::Tank => 3,
                Ride::Foot if d2 < v.near * v.near => 0,
                Ride::Foot => 1,
            };
            let c = &mut self.people[i];
            let continuous = c.shown.2 + 1 == frame && (c.x-c.shown.0).hypot(c.z-c.shown.1) <= 1.4;
            let (px, pz) = if continuous { (c.shown.0, c.shown.1) } else { (c.x, c.z) };
            c.shown = (c.x, c.z, frame);
            lists[list].extend([bits(px), bits(pz), bits(c.x), bits(c.z), h, packed]);
        }
        // The same registration and paint follow the vehicle while parked or driving.
        let car_far = v.far.min(900.0);
        for (id, car) in self.traffic.vehicles.iter_mut().enumerate() {
            let (rx, rz) = (car.x - v.x, car.z - v.z);
            let d2 = rx * rx + rz * rz;
            if d2 > car_far * car_far || d2 > 900.0 && rx * v.dx + rz * v.dz < -0.1 * d2.sqrt() || total >= v.limit {
                continue;
            }
            total += 1;
            let (dx, dz) = (car.x - car.shown.0, car.z - car.shown.1);
            let (sin, cos) = car.heading.sin_cos();
            // Fast-forward snapshots can span a whole turn. Do not interpolate a shortcut across it.
            let same_segment = dx.hypot(dz) <= 6.0 && (dx * cos - dz * sin).abs() < 0.9;
            let (px, pz) = if car.shown.2 + 1 == frame && same_segment { (car.shown.0, car.shown.1) } else { (car.x, car.z) };
            car.shown = (car.x, car.z, frame);
            let tag = 0x8000_0000 | id as u32 + 1;
            let angle = (car.heading / std::f32::consts::TAU).rem_euclid(1.0);
            let moving = car.driving();
            let packed = (angle * 256.0) as u32 & 255 | u32::from(moving) << 8 | ((crate::rng::hash(id as u32) & 0xfff) << 12);
            lists[2].extend([bits(px), bits(pz), bits(car.x), bits(car.z), tag, packed]);
        }
        for (k, l) in lists.iter().enumerate() {
            out[4 + k] = l.len() as u32 / 6;
            out.extend(l);
        }
        for p in &mut self.projectiles {
            let prev = if p.shown.1 + 1 == frame { p.shown.0 } else { p.pos };
            p.shown = (p.pos, frame);
            out.extend(prev.iter().chain(&p.pos).map(|&v| bits(v)));
            out.extend([p.kind as u32, p.id]);
        }
        let mut visible_props=0;
        for i in 0..self.debris.len() {
            if !self.resting_prop_visible(&self.debris[i]) {continue;}
            let d=&mut self.debris[i];
            let prev = if d.shown.1 + 1 == frame { d.shown.0 } else { d.pos };
            d.shown = (d.pos, frame);
            out.extend(prev.iter().chain(&d.pos).map(|&v| bits(v)));
            out.extend([bits(d.yaw), bits(d.pitch), bits(d.size[0]), bits(d.size[1]), bits(d.size[2]), d.style as u32]);
            visible_props+=1;
        }
        for e in &self.events {
            out.extend(e.iter().map(|&v| bits(v)));
        }
        // Who is in the building the viewer stands in: id, activity, look.
        let looked = match self.p(v.follow) {
            Some(c) if c.state == State::Inside => slot(c.place) as u32 + 1,
            Some(c) => self.map.idx((c.x / CELL) as i32, (c.z / CELL) as i32).map_or(0, |i| self.map.building[i]),
            None => self.map.idx((v.x / CELL) as i32, (v.z / CELL) as i32).filter(|_| v.near > 0.0).map_or(0, |i| self.map.building[i]),
        };
        // All actual occupants of the focused building, plus moving occupants of nearby buildings.
        // This also works while standing outside a door, not only after the camera is inside.
        let place = self.buildings.get(looked.wrapping_sub(1) as usize).filter(|b|b.alive && b.floors>0).map(|b|handle(looked as usize-1,b.gen)).unwrap_or(0);
        let mut places=std::collections::BTreeSet::new();
        if place!=0 {places.insert(place);}
        if v.near>0.0 {
            // Real stationary occupants must also be present behind nearby windows, even
            // when the camera is outside and nobody happens to be entering at this moment.
            for (i,b) in self.buildings.iter().enumerate().filter(|(_,b)| b.alive && b.floors>0 && b.occupants>0) {
                let dx=(b.x as f32*CELL-v.x).max(v.x-(b.x as f32+b.w as f32)*CELL).max(0.0);
                let dz=(b.z as f32*CELL-v.z).max(v.z-(b.z as f32+b.d as f32)*CELL).max(0.0);
                if dx*dx+dz*dz<18.0*18.0 {places.insert(handle(i,b.gen));}
            }
            for (&h,_) in &self.indoor_journeys {
                if let Some(c)=self.p(h).filter(|c|c.state==State::Inside && (c.x-v.x).hypot(c.z-v.z)<=v.near+36.0) {if self.b(c.place).is_some_and(|b|b.floors>0) {places.insert(c.place);}}
            }
        }
        // Compact, camera-independent light roster (three words per awake person).
        // No bodies, routes or furniture are streamed for distant interiors.
        let light_start=out.len();
        let mut guests=Vec::new();
        for i in 0..self.people.len() {
            let c=&self.people[i];
            if !c.alive || c.state!=State::Inside {continue;}
            let h=handle(i,c.gen); let place=c.place; let act=c.act; let seed=c.seed;
            let shown=places.contains(&place);
            let journey=self.indoor_journeys.get(&h).copied();
            let walking=journey.is_some_and(|j|j.start<=tick && tick<j.end);
            let b=self.b(place);
            let lit=(act!=Act::Sleep || walking) && b.is_some_and(|b|b.floors>0 && b.powered);
            if !shown && !lit {continue;}
            let layout=b.map(|b|(b.floors,b.w as u16*b.d as u16));
            let own=if c.home==place {Some(i)} else if act==Act::Visit {self.hosts.get(&h).map(|&h|slot(h))} else {None};
            // flat() may assign a previously unseen household: evaluate it
            // exactly once, in authoritative resident order, then reuse the
            // untruncated result for both the light and the room floor.
            let full=own.map(|k|self.flat(k));
            let flat=full.map_or(0,|k|k as u32%4095+1);
            let floor=journey.map_or_else(||layout.map_or(0,|(f,p)|Self::floor_from_room(f,p,full,seed,place)),|j|j.floor);
            let (phase,start,end,from)=journey.map_or((0,0,0,1.0),|j|(j.phase as u32,j.start,j.end,j.from));
            // Only somebody actually travelling illuminates circulation on
            // other floors. A reserved future start or temporarily closed
            // route leaves the resident on their current floor.
            let light_phase=if start<end&&tick>=start&&tick<end{phase}else{0};
            if lit {out.extend([slot(place) as u32,h,flat | (floor as u32)<<12 | (act as u32)<<20 | light_phase<<26]);}
            if shown {
                let c=&self.people[i];
                let emotion = ((c.joy.clamp(0.0,1.0)*7.0).round() as u32) | ((c.energy.clamp(0.0,1.0)*7.0).round() as u32)<<3;
                let info=(c.seed&0xfff)<<12 | emotion<<24 | ((self.age(c)<14.0) as u32)<<30 | flat | (!c.male as u32)<<31;
                guests.extend([h,act as u32,info,slot(place) as u32+1,phase,start,end,bits(from),floor as u32]);
            }
        }
        out[29]=((out.len()-light_start)/3) as u32;
        let count=guests.len()/OCCUPANT_WORDS;
        out.extend(guests);
        out[25] = looked;
        out[26] = count as u32;
        out[0] = tick;
        out[1] = self.day() as u32;
        out[2] = bits(self.hour());
        out[3] = self.population;
        out[8] = self.projectiles.len() as u32;
        out[9] = visible_props;
        out[10] = self.events.len() as u32;
        out[11] = self.movers.len() as u32;
        out[12] = bits(self.winter());
        out[13] = self.births;
        out[14] = self.deaths;
        self.events.clear();
        if let Some(c) = self.p(v.follow) {
            out[15] = 1 + c.state as u32;
            out[16] = bits(c.x);
            out[17] = bits(c.z);
            out[18] = bits(c.heading);
            out[19] = c.ride as u32;
            out[20] = bits(c.health);
            if let Some(b) = self.b(c.place).filter(|_| c.state == State::Inside) {
                out[21] = slot(c.place) as u32 + 1;
                out[22] = c.seed % b.floors.max(1) as u32;
                out[23] = b.side as u32;
            }
        }
        out[24] = self.buildings.len() as u32;
        out[27] = self.traffic.vehicles.len() as u32;
        if let Some(id) = self.active_car(v.follow) {
            out[28] = 0x8000_0000 | id as u32 + 1;
        }
    }

    /// One byte per building slot: power, fire, wiring fault and locked doors.
    /// The room roster replaces the old approximate "busy building" nibble.
    pub fn building_flags(&self, out: &mut Vec<u8>) {
        out.clear();
        out.extend(self.buildings.iter().map(|b|
            (b.powered as u8) | ((b.fire > 0.0) as u8) << 1 | ((b.fault > self.tick) as u8) << 2 | (self.locked(b) as u8) << 3
        ));
    }

    /// Changed terrain chunks: id, CHUNK^2 packed cells, (CHUNK+1)^2 heights each.
    pub fn take_chunks(&mut self, limit: usize, out: &mut Vec<u32>) {
        out.clear();
        out.push(0);
        let per = self.map.n.div_ceil(CHUNK);
        while (out[0] as usize) < limit {
            let Some(id) = self.map.dirty.pop_first() else { break };
            out[0] += 1;
            out.push(id);
            let (x0, z0) = (id as usize % per * CHUNK, id as usize / per * CHUNK);
            for z in z0..z0 + CHUNK {
                for x in x0..x0 + CHUNK {
                    let i = z * self.map.n + x;
                    let road = self.map.road[i];
                    let country = self.country_of(self.map.city[i]).map_or(0, |c| c as u32 + 1);
                    let flags = if road { self.map.road_mask(i) as u32 | 16 } else { 0 }
                        | (self.map.powered[i] as u32) << 5
                        | ((self.map.building[i] != 0) as u32) << 6
                        // Shared vertices stay raised for neighbouring spans. Bit 7 with
                        // no road marks exposed water where the deck used to be.
                        | ((self.map.kind[i] <= terrain::SHALLOW && (road || self.map.cell_height(i) >= 0.7)) as u32) << 7;
                    let kind = self.map.kind[i].min(terrain::COUNT - 1) as u32;
                    out.push(kind | flags << 8 | (country & 255) << 16 | (self.map.radiation[i] as u32) << 24);
                }
            }
            let w = self.map.n + 1;
            for z in z0..=z0 + CHUNK {
                out.extend(self.map.height[z * w + x0..=z * w + x0 + CHUNK].iter().map(|&h| bits(h)));
            }
        }
    }

    /// Changed buildings with the state of every module.
    pub fn take_buildings(&mut self, limit: usize, out: &mut Vec<u32>) {
        out.clear();
        out.push(0);
        while (out[0] as usize) < limit {
            let Some(slot) = self.changed.pop_first() else { break };
            let Some(b) = self.buildings.get(slot as usize) else { continue };
            out[0] += 1;
            let style = self.def(b).style;
            out.extend([
                slot,
                b.alive as u32,
                b.kind as u32,
                style as u32,
                b.x as u32,
                b.z as u32,
                b.w as u32,
                b.d as u32,
                b.floors as u32,
                b.side as u32 | ((self.parking_entrance(self.bh(slot as usize)).unwrap_or_default() as i16 as u16 as u32) << 8),
                b.seed,
                bits(b.y),
                bits(b.progress),
                b.city as u32,
                self.bh(slot as usize),
                bits(b.integrity()),
                self.services.flags(self.bh(slot as usize), b) | (self.services.works.contains_key(&self.bh(slot as usize)) as u32) << 16,
            ]);
            if !b.alive {
                continue;
            }
            let g = b.grid();
            let openings = self.openings.get(&slot);
            let mut word = 0u32;
            let total = g.nx * g.nz * g.floors;
            for k in 0..total {
                let (x, y, z) = (k % g.nx, k / (g.nx * g.nz), k / g.nx % g.nz);
                let planned = shape(style, b.seed, g.nx, g.nz, g.floors, x, y, z);
                let byte = match &b.damage {
                    None => planned as u8,
                    Some(d) if d.hp[k] == 1 => 1 | (3 << 1) | (15 << 3),
                    Some(d) if d.hp[k] > 0 => 1 | (3 - d.hp[k] / 64) << 1 | openings.map_or(0, |sizes| sizes[k].min(14) << 3),
                    Some(_) => (planned as u8) << 7,
                };
                word |= (byte as u32) << (k % 4 * 8);
                if k % 4 == 3 || k + 1 == total {
                    out.push(word);
                    word = 0;
                }
            }
            for k in (0..total).step_by(4) {
                out.push(b.damage.as_ref().map_or(0, |d| (k..total.min(k + 4)).fold(0, |w, j| w | (d.glass[j] as u32) << ((j - k) * 8))));
            }
            let scar = self.scars.get(&slot);
            for k in (0..total).step_by(4) {
                out.push(scar.map_or(0, |s| (k..total.min(k + 4)).fold(0, |w, j| w | (s[j] as u32) << ((j - k) * 8))));
            }
            if let Some(works) = self.services.works.get(&self.bh(slot as usize)) {
                for k in (0..total).step_by(4) {
                    out.push((k..total.min(k + 4)).fold(0, |w, j| w | (works[j] as u32) << ((j - k) * 8)));
                }
            }
        }
    }

    // ---- queries for game UI -------------------------------------------------------------

    fn person_name(&self, h: Handle) -> String {
        self.p(h).map_or(String::new(), |c| names::person(c.seed, c.family, c.male))
    }

    /// JSON description: 0 world, 1 citizen, 2 building, 3 city, 4 country, 5 company, 6 terrain cell, 7 city ownership grid (one-based, zero for unclaimed land).
    pub fn describe(&self, what: u32, id: u32) -> String {
        let mut s = String::new();
        let k = id as usize;
        let _ = match what {
            0 => {
                let list = |n: usize, f: &dyn Fn(usize) -> bool| {
                    (0..n).filter(|&i| f(i)).map(|i| i.to_string()).collect::<Vec<_>>().join(",")
                };
                write!(
                    s,
                    r#"{{"frontier":{},"tick":{},"day":{},"hour":{:.2},"population":{},"births":{},"deaths":{},"buildings":{},"companies":{},"money":{:.2},"minted":{:.2},"cities":[{}],"countries":[{}],"vehicles":{},"towed":{},"vehicleLimit":{},"motorKinds":[{},{},{}],"housingKinds":[{}]}}"#,
                    self.frontier,
                    self.tick,
                    self.day(),
                    self.hour(),
                    self.population,
                    self.births,
                    self.deaths,
                    self.buildings.iter().filter(|b| b.alive).count(),
                    self.companies.iter().filter(|c| c.alive).count(),
                    self.total_money(),
                    self.minted,
                    list(self.cities.len(), &|i| self.cities[i].alive),
                    list(self.countries.len(), &|i| self.countries[i].alive),
                    self.traffic.vehicles.len(), self.traffic.rules.towed, crate::traffic::MAX_CARS,
                    self.motor_kind(27), self.motor_kind(28), self.motor_kind(29),
                    if crate::catalog::has_housing_catalog(&self.defs){(crate::catalog::kind::COTTAGE..=crate::catalog::kind::PANORAMA).map(|k|k.to_string()).collect::<Vec<_>>().join(",")}else{String::new()}
                )
            }
            // Conversations near a camera cell (id = cell+1), or global
            // when id=0 for older clients. Limit after filtering locally.
            10 => {
                let center=(id>0 && (id as usize)<=self.map.n*self.map.n).then(||self.map.center(id as usize-1));
                let valid=id==0||center.is_some();
                let list: Vec<String> = self.talks.iter().filter(|(&a, v)| valid&&a < v.0).filter_map(|(&a, v)| {
                    if !self.valid_talk(a,v.0,v.2) { return None; }
                    let (p, q) = (self.p(a)?, self.p(v.0)?);
                    if let Some((x,z))=center {
                        let r=2.0*CELL;
                        if (p.x-x).powi(2)+(p.z-z).powi(2)>r*r||(q.x-x).powi(2)+(q.z-z).powi(2)>r*r {return None;}
                    }
                    let place = if self.map.at(p.x, p.z).is_some_and(|c| self.map.building[c] != 0) { "park" } else if self.cities.get(p.city.wrapping_sub(1) as usize).is_some_and(|c| c.alarm + 1500 > self.tick && c.alarm > 0) { "danger" } else if !(6.0..22.0).contains(&self.hour()) { "night" } else { "" };
                    Some(format!("[{a},{},{},{:.2},{:.2},{:.2},{:.2},\"{place}\",{}]", v.0, v.1, p.x, p.z, q.x, q.z,v.2))
                }).take(200).collect();
                write!(s, "[{}]", list.join(","))
            }
            1 => match self.p(id) {
                Some(c) => write!(
                    s,
                    r#"{{"id":{id},"name":"{}","male":{},"age":{:.1},"state":"{:?}","act":"{:?}","rank":"{:?}","x":{:.2},"z":{:.2},"city":{},"home":{},"job":{},"place":{},"money":{:.2},"health":{:.3},"hunger":{:.3},"energy":{:.3},"hygiene":{:.3},"joy":{:.3},"skill":{:.3},"meals":{},"spouse":{},"mother":{},"father":{},"children":{},"car":{},"vehicle":{},"riding":{},"flat":{},"aim":"{}","shift":{},"friends":{:?},"host":{}}}"#,
                    self.person_name(id),
                    c.male,
                    self.age(c),
                    c.state,
                    c.act,
                    c.rank,
                    c.x,
                    c.z,
                    c.city.wrapping_sub(1) as i16,
                    c.home,
                    c.job,
                    c.place,
                    c.money,
                    c.health,
                    c.hunger,
                    c.energy,
                    self.hygiene(slot(id)),
                    c.joy,
                    c.skill,
                    c.meals,
                    c.spouse,
                    c.mother,
                    c.father,
                    c.children,
                    c.has_car,
                    self.traffic.owned.get(&id).map_or(0, |&k| k + 1),
                    self.active_car(id).map_or(0, |k| k + 1),
                    self.flats.get(&self.head(slot(id))).filter(|f| f.0 == c.home).map_or(0, |f| f.1 + 1),
                    self.aim(slot(id)),
                    c.shift,
                    self.friends(slot(id)),
                    self.hosts.get(&id).copied().unwrap_or(0)
                ),
                None => write!(s, "null"),
            },
            2 => match self.b(id) {
                Some(b) => {
                    let r = b.reactor.as_ref().map_or("null".to_string(), |r| {
                        format!(r#"{{"temp":{:.1},"coolant":{:.2},"scram":{},"melted":{}}}"#, r.temp, r.coolant, r.scram, r.melted)
                    });
                    let i = crate::types::slot(id);
                    let (who, funds) = self.owner(i);
                    let owner = match who {
                        crate::services::Owner::City => (0, String::new()),
                        crate::services::Owner::Company(k) => (1, names::company(self.companies[k].seed)),
                        crate::services::Owner::Residents => (2, String::new()),
                    };
                    let (choice, wait) = self.decision(i);
                    write!(
                        s,
                        r#"{{"id":{id},"condemned":{},"cleanup":{},"rubble":{},"cleared":{},"wiring":{},"repair":{},"days":{:.1},"slow":{:.2},"owner":"{}","ownerKind":{},"funds":{:.0},"cost":{:.0},"choice":{},"wait":{:.1},"crew":{},"kind":{},"role":"{:?}","city":{},"company":{},"floors":{},"progress":{:.3},"integrity":{:.3},"powered":{},"fire":{:.1},"residents":{},"workers":{},"occupants":{},"onDuty":{},"style":{},"parking":{},"cars":{},"locked":{},"nights":{},"reactor":{r}}}"#,
                        self.condemned(crate::types::slot(id)),self.municipal_cleanup_status(id),self.services.waste.get(&id).map_or(0, |w|w.left),
                        self.services.cleared(id),
                        b.fault==u32::MAX,
                        self.repair_state(crate::types::slot(id)),
                        self.repair_days(crate::types::slot(id)),
                        self.pace(crate::types::slot(id)),
                        owner.1, owner.0, funds, self.repair_cost(crate::types::slot(id)), choice, wait,
                        self.services.fleet.iter().any(|t| t.target == id && t.phase == crate::services::Phase::Work),
                        b.kind,
                        self.def(b).role,
                        b.city.wrapping_sub(1) as i16,
                        b.company.wrapping_sub(1) as i16,
                        b.floors,
                        b.progress,
                        b.integrity(),
                        b.powered,
                        b.fire,
                        b.residents,
                        b.workers,
                        b.occupants,
                        b.on_duty,
                        self.def(b).style,
                        if self.def(b).style == crate::traffic::PARKING { self.parking_count(id) } else { 0 },
                        if matches!(self.def(b).style, crate::traffic::FACTORY | crate::traffic::DEALER) { self.business_cars(id) } else { 0 },
                        self.locked(b),
                        self.runs_nights(b)
                    )
                }
                None => write!(s, "null"),
            },
            // District reports are computed from the current civilian city
            // layout on request, without storing additional save fields.
            11 => {
                if self.cities.get(k).is_some_and(|c| c.alive) {
                    return self.district_report(k);
                }
                write!(s, "null")
            }
            // Current queued civilian road works for the requested city.
            // No state mutation or additional per-frame packets.
            12 => {
                if self.cities.get(k).is_some_and(|c| c.alive) {
                    return self.roadwork_report(k);
                }
                write!(s, "null")
            }
            3 => match self.cities.get(k) {
                Some(c) => {
                    let t = &c.stats;
                    let list = |v: &[f32; GOOD_COUNT]| v.iter().map(|x| format!("{x:.2}")).collect::<Vec<_>>().join(",");
                    write!(
                        s,
                        r#"{{"id":{id},"blocks":{},"sites":{},"name":"{}","country":{},"x":{},"z":{},"mayor":{},"mayorName":"{}","people":{},"adults":{},"jobless":{},"homeless":{},"mood":{:.3},"housing":{},"jobs":{},"demand":{:.0},"supply":{:.0},"dark":{},"buildings":{},"cash":{:.2},"market":{:.2},"supplyLinks":{},"stock":[{}],"price":[{}],"alarm":{},"capture":{:.2}}}"#,
                        c.blocks.len(),
                        c.buildings.iter().filter(|&&j| self.buildings[j as usize].progress < 1.0).count(),
                        names::city(c.seed),
                        c.country,
                        c.cx * CELL as i32,
                        c.cz * CELL as i32,
                        c.mayor,
                        self.person_name(c.mayor),
                        t.people,
                        t.adults,
                        t.jobless,
                        t.homeless,
                        t.mood,
                        t.housing,
                        t.jobs,
                        t.demand,
                        t.supply,
                        t.dark,
                        c.buildings.len(),
                        c.cash,
                        c.market,
                        self.supply_links(k),
                        list(&c.stock),
                        list(&c.price),
                        c.alarm > self.tick,
                        c.capture
                    )
                }
                None => write!(s, "null"),
            },
            4 => match self.countries.get(k) {
                Some(c) => write!(
                    s,
                    r#"{{"id":{id},"alive":{},"name":"{}","foodShortages":{},"president":{},"presidentName":"{}","capital":{},"cash":{:.2},"tax":{:.3},"aggression":{:.2},"exhaustion":{:.2},"relations":[{}],"war":[{}]}}"#,
                    c.alive,
                    names::country(c.seed),
                    self.cities.iter().filter(|city| city.alive && city.country as usize == k
                        && city.stock[crate::catalog::FOOD] < city.stats.people as f32).count(),
                    c.president,
                    self.person_name(c.president),
                    c.capital as i32 - 1,
                    c.cash,
                    c.tax,
                    c.aggression,
                    c.exhaustion,
                    c.relations.iter().map(|r| format!("{r:.0}")).collect::<Vec<_>>().join(","),
                    (0..c.war.len()).filter(|&j| c.war[j]).map(|j| j.to_string()).collect::<Vec<_>>().join(",")
                ),
                None => write!(s, "null"),
            },
            5 => match self.companies.get(k).filter(|c| c.alive) {
                Some(c) => write!(
                    s,
                    r#"{{"id":{id},"name":"{}","kind":{},"city":{},"owner":{},"ownerName":"{}","cash":{:.2},"income":{:.2},"spent":{:.2},"buildings":[{}]}}"#,
                    names::company(c.seed),
                    c.kind,
                    c.city as i32 - 1,
                    c.owner,
                    self.person_name(c.owner),
                    c.cash,
                    c.income,
                    c.spent,
                    c.buildings.iter().map(|b| b.to_string()).collect::<Vec<_>>().join(",")
                ),
                None => write!(s, "null"),
            },
            8 => {
                let v = &self.services;
                let left: u32 = v.waste.values().map(|w| w.left).sum();
                write!(s, r#"{{"trips":{},"rubble":{left},"demolished":{},"dumped":{},"treated":{},"rescued":{},"buried":{},"shipments":{}}}"#, v.fleet.len(), v.demolished, v.dumped, v.treated, v.rescued, v.buried, v.shipments)
            }
            7 => write!(s, "{:?}", self.map.city),
            6 => match self.map.kind.get(k) {
                Some(kind) => write!(
                    s,
                    r#"{{"kind":{kind},"height":{:.2},"bridge":{},"road":{},"building":{},"city":{},"radiation":{}}}"#,
                    self.map.cell_height(k),
                    self.map.is_bridge(k),
                    self.map.road[k],
                    self.map.building[k].checked_sub(1).map_or(0, |b| self.bh(b as usize)),
                    self.map.city[k] as i32 - 1,
                    self.map.radiation[k]
                ),
                None => write!(s, "null"),
            },
            9 => match k.checked_sub(1).and_then(|i| self.traffic.vehicles.get(i)) {
                Some(car) => {
                    let (owner, kind) = match car.owner {
                        crate::traffic::Owner::Citizen(h) => (h, "citizen"),
                        crate::traffic::Owner::Business(h) => (h, "business"),
                        crate::traffic::Owner::City(city) => (city.saturating_sub(1) as u32, "city"),
                    };
                    let (driver, goal, passengers) = car.trip.as_ref().map_or((0, 0, String::new()), |t| {
                        (t.driver, t.goal, t.passengers.iter().filter(|&&h| self.p(h).is_some_and(|p| p.state == State::Transit)).map(ToString::to_string).collect::<Vec<_>>().join(","))
                    });
                    write!(s, r#"{{"id":{id},"x":{:.2},"z":{:.2},"owner":{owner},"ownerKind":"{kind}","driver":{driver},"goal":{goal},"passengers":[{passengers}],"parked":{},"stalled":{}}}"#, car.x, car.z, car.trip.is_none() && car.bay.is_some(), car.trip.is_none() && car.bay.is_none())
                }
                None => write!(s, "null"),
            },
            _ => write!(s, "null"),
        };
        s
    }
}
