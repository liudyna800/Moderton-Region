use crate::catalog::*;
use crate::map::{terrain, CELL};
use crate::rng::hash;
use crate::services::{open_window, BULB, SWEPT, TIDY};
use crate::types::*;
use crate::world::World;
use std::collections::BTreeSet;

/// Gap between the wall and the edge of the lot, metres.
pub const INSET: f32 = 2.5;
pub const FLOOR: f32 = 3.0;
// Repairs never happen on a timer: crews drive to the address, see `services`.
pub const AUTO_REPAIR: bool = false;

/// Last state of a wall that is being laid: 1 cleaned, 2-5 courses of brick.
pub const BRICKED: u8 = 5;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[repr(u8)]
pub enum Stage {
    Clean = 5,
    Frame,
    Walls,
    Partitions,
    Ceilings,
    Glass,
}
const MAX_DEBRIS: usize = 900;

/// Whether the building has a module here by design. Yards, cooling towers and courtyards
/// are the gaps. The renderer receives the result, so both sides always agree.
pub fn shape(style: u8, seed: u32, nx: usize, nz: usize, floors: usize, x: usize, y: usize, z: usize) -> bool {
    match style {
        1 if hash(seed) % 3 == 0 && floors > 2 => !(x >= nx / 2 && z >= nz / 2),
        5 => {
            let cut = if y * 3 >= floors * 2 { 1 } else { 0 };
            x >= cut && x < nx - cut
        }
        7 => x < 2 && z < 3,
        8 => x < nx / 2 + 1 && z < nz / 2,
        9 => z >= nz / 2 && (y < 2 || x < nx / 2),
        10 => z >= nz * 5 / 8 && y < 3,
        11 => (x / 2 != 1 || z >= nz / 2) || y == 0,
        12 => z < nz / 2 || !(2..nx - 2).contains(&x),
        16 => y < 2 || (1..nx - 1).contains(&x),
        18 => x == 0 && z == 0,
        19 => z < nz / 2,
        _ => true,
    }
}

pub struct Grid {
    pub nx: usize,
    pub nz: usize,
    pub floors: usize,
    pub sx: f32,
    pub sz: f32,
    pub x0: f32,
    pub z0: f32,
}

impl Building {
    pub fn grid(&self) -> Grid {
        let (nx, nz) = (self.w as usize * 2, self.d as usize * 2);
        Grid {
            nx,
            nz,
            floors: self.floors as usize,
            sx: (self.w as f32 * CELL - 2.0 * INSET) / nx as f32,
            sz: (self.d as f32 * CELL - 2.0 * INSET) / nz as f32,
            x0: self.x as f32 * CELL + INSET,
            z0: self.z as f32 * CELL + INSET,
        }
    }
}
impl Grid {
    pub fn index(&self, x: usize, y: usize, z: usize) -> usize {
        (y * self.nz + z) * self.nx + x
    }
    pub fn center(&self, x: usize, y: usize, z: usize, base: f32) -> [f32; 3] {
        [self.x0 + (x as f32 + 0.5) * self.sx, base + (y as f32 + 0.5) * FLOOR, self.z0 + (z as f32 + 0.5) * self.sz]
    }
}

/// Resolve visual adjacency in the fictional grid, independently of any
/// cause of a module's current condition.
fn standing_visual_tiles(hp: &[u8], g: &Grid) -> Vec<bool> {
    let layer = g.nx * g.nz;
    // Purely cosmetic bookkeeping for the fictional grid: a directly
    // aligned column can show immediate neighbor tiles, but displayed
    // neighbors never become new direct columns on later levels. Keep a
    // single small opening distinct from broad, repeated absent regions.
    // A broad decorative cap is displayed once, not as an upper stack.
    #[derive(Clone, Copy)]
    enum OpeningDisplay { None, Local, CapAvailable, CapDrawn }
    let mut held = vec![false; hp.len()];
    let mut column = vec![true; layer];
    let mut opening = vec![OpeningDisplay::None; layer];
    let mut direct = Vec::with_capacity(layer);
    let mut cap = vec![false; layer];
    let neighbors = |k: usize| {
        let x = k % g.nx;
        let z = k / g.nx % g.nz;
        [
            (x > 0).then(|| k - 1),
            (x + 1 < g.nx).then(|| k + 1),
            (z > 0).then(|| k - g.nx),
            (z + 1 < g.nz).then(|| k + g.nx),
        ]
    };
    for y in 0..g.floors {
        let start = y * layer;
        let end = start + layer;
        direct.clear();
        cap.fill(false);
        for k in start..end {
            let connected = &mut column[k - start];
            *connected &= hp[k] > 0;
            if *connected {
                held[k] = true;
                direct.push(k);
            }
        }
        // Classify a lone opening using only direct neighbor flags, which
        // remain unchanged when displayed neighbors are later cleared.
        // This keeps repeated cleanup deterministic and idempotent.
        for k in start..end {
            if hp[k] != 0 { continue; }
            let status = &mut opening[k - start];
            *status = match *status {
                OpeningDisplay::None => {
                    let isolated = neighbors(k).into_iter().flatten().all(|q| column[q - start]);
                    if isolated { OpeningDisplay::Local } else { OpeningDisplay::CapAvailable }
                }
                OpeningDisplay::Local => OpeningDisplay::CapAvailable,
                other => other,
            };
        }
        for &k in &direct {
            for next in neighbors(k).into_iter().flatten() {
                if hp[next] == 0 || held[next] { continue; }
                let status = &mut opening[next - start];
                match *status {
                    OpeningDisplay::Local => held[next] = true,
                    OpeningDisplay::CapAvailable => {
                        cap[next - start] = true;
                        *status = OpeningDisplay::CapDrawn;
                    }
                    _ => {},
                }
            }
        }
        // A single decorative cap candidate would display as an isolated
        // full room box. Keep contiguous visual strips rather than lone
        // decorative cubes, while leaving direct tiles and local openings
        // above untouched. Evaluate the complete candidate set at once.
        for j in 0..layer {
            if cap[j] && neighbors(start + j).into_iter().flatten().any(|q| cap[q - start]) {
                held[start + j] = true;
            }
        }
    }
    held
}

impl World {
    fn open_damage(&mut self, i: usize) {
        if self.buildings[i].damage.is_some() {
            return;
        }
        let style = self.def(&self.buildings[i]).style;
        let b = &self.buildings[i];
        let g = b.grid();
        let mut hp = vec![0u8; g.nx * g.nz * g.floors];
        for y in 0..g.floors {
            for z in 0..g.nz {
                for x in 0..g.nx {
                    if shape(style, b.seed, g.nx, g.nz, g.floors, x, y, z) {
                        hp[g.index(x, y, z)] = 255;
                    }
                }
            }
        }
        let whole = hp.iter().map(|&h| h as u32).sum();
        let glass = vec![0; hp.len()];
        self.buildings[i].damage = Some(Box::new(Damage { whole, hp, glass, glaze: 0 }));
    }

    /// Blast: walls, glass, people, vehicles, streets and terrain.
    pub fn explode(&mut self, x: f32, y: f32, z: f32, radius: f32, power: f32) {
        let radius = radius.clamp(0.5, 80.0);
        self.emit(Event::Explosion, x, y, z, radius, power, 0.0);
        self.waves.push(Wave { at: [x, y, z], radius, reach: radius * (2.0 + (power / 400.0).min(1.0)), front: 0.0 });
        let reach = (radius / CELL).ceil() as i32;
        let (cx, cz) = ((x / CELL) as i32, (z / CELL) as i32);
        let mut hit: Vec<u32> = vec![];
        for dz in -reach..=reach {
            for dx in -reach..=reach {
                if let Some(i) = self.map.idx(cx + dx, cz + dz) {
                    if self.map.building[i] != 0 {
                        hit.push(self.map.building[i] - 1);
                    }
                }
            }
        }
        hit.sort_unstable();
        hit.dedup();
        for i in hit {
            self.blast_building(i as usize, [x, y, z], radius, power);
        }
        // Movers are the only people outdoors.
        for k in 0..self.movers.len() {
            let i = self.movers[k] as usize;
            let c = &self.people[i];
            if !c.alive || !matches!(c.state, State::Moving | State::Army | State::Possessed) {
                continue;
            }
            let dy = y - self.map.ground(c.x, c.z) - 1.0;
            let d = ((c.x - x).powi(2) + (c.z - z).powi(2) + dy * dy).sqrt();
            if d < radius * 3.0 {
                let at = (c.x, c.z);
                let armour = if c.ride == Ride::Tank { 0.2 } else { 1.0 };
                let shield = if y - self.map.ground(x, z) < 12.0 && self.walled((x, z), at) { 0.25 } else { 1.0 };
                let force = (power / 160.0).clamp(0.2, 1.6);
                // The fireball kills, the pressure wave only throws people down.
                let fire = if d < radius * 0.4 { 0.7 + 1.2 * (1.0 - d / (radius * 0.4)) } else { 0.0 };
                let wave = 0.4 * (1.0 - d / radius).max(0.0);
                let mut harm = (fire + wave) * force * shield;
                // Fragments fly far and miss more often than not.
                let mut hit = force * 1.3 * (1.0 - d / (radius * 3.0)).powi(2) * shield;
                for _ in 0..3 {
                    if !self.rng.chance(hit.min(0.95)) {
                        break;
                    }
                    harm += self.rng.range(0.12, 0.55);
                    hit *= 0.45;
                }
                self.people[i].health -= harm * armour;
                if self.people[i].health <= 0.0 {
                    self.kill(i);
                } else {
                    self.collapse_person(i);
                }
            }
            let c = &self.people[i];
            if c.alive && c.state == State::Moving && c.ride == Ride::Foot && d < (radius * 6.0).clamp(60.0, 260.0) {
                self.take_cover(i, Some((x, z)));
            }
        }
        let height = y - self.map.ground(x, z);
        if height < radius * 0.5 && radius > 5.0 {
            self.crater(x, z, radius);
        }
    }

    /// Whether a house stands between two points of the street.
    fn walled(&self, a: (f32, f32), b: (f32, f32)) -> bool {
        let n = ((a.0 - b.0).hypot(a.1 - b.1) / 3.0).ceil().max(1.0) as i32;
        (1..n).any(|k| {
            let t = k as f32 / n as f32;
            self.map.at(a.0 + (b.0 - a.0) * t, a.1 + (b.1 - a.1) * t).is_some_and(|c| {
                self.map.building[c].checked_sub(1).is_some_and(|b| self.buildings[b as usize].floors > 0)
            })
        })
    }

    fn crater(&mut self, x: f32, z: f32, radius: f32) {
        let r = (radius * 0.55 / CELL).max(0.6);
        let w = self.map.n + 1;
        let (gx, gz) = (x / CELL, z / CELL);
        let reach = r.ceil() as i32 + 1;
        for dz in -reach..=reach {
            for dx in -reach..=reach {
                let (ix, iz) = (gx.floor() as i32 + dx, gz.floor() as i32 + dz);
                let Some(i) = self.map.idx(ix, iz) else { continue };
                let d = ((ix as f32 + 0.5 - gx).powi(2) + (iz as f32 + 0.5 - gz).powi(2)).sqrt();
                let bridge = self.map.is_bridge(i);
                // Even a hit near the corner of the targeted span must count.
                let direct = bridge && dx == 0 && dz == 0;
                if (d >= r && !direct) || self.map.is_water(i) {
                    continue;
                }
                if self.map.road[i] {
                    if radius >= 12.0 {
                        self.set_road(i, false);
                        let delay = if bridge {
                            // A replacement span takes longer than road resurfacing.
                            self.cfg.day_ticks * 7
                        } else {
                            self.map.kind[i] = terrain::SCORCHED;
                            self.hour_ticks() * 20
                        };
                        self.road_repairs.insert(i as u32, self.tick.saturating_add(delay));
                    }
                } else if self.map.building[i] == 0 {
                    self.map.kind[i] = terrain::SCORCHED;
                    let near_lot = (0..4).any(|d| self.map.step(i, d).is_some_and(|j| self.map.building[j] != 0 || self.map.road[j]));
                    let v = iz as usize * w + ix as usize;
                    let sink = (1.0 - d / r) * radius * 0.12;
                    if !near_lot && self.map.height[v] - sink > 0.3 {
                        self.map.height[v] -= sink;
                    }
                    self.map.touch(i);
                }
            }
        }
    }

    // Only the original outer faces fall. Neighbouring rooms keep their partitions.
    fn drop_facade(&mut self, i: usize, k: usize, animate: bool) {
        let b = &self.buildings[i];
        let (g, seed, style, base) = (b.grid(), b.seed, self.def(b).style, b.y);
        let (x, y, z) = (k % g.nx, k / (g.nx * g.nz), k / g.nx % g.nz);
        let c = g.center(x, y, z, base);
        let mut mask = 3;
        for (side, (dx, dz)) in [(0, -1), (1, 0), (0, 1), (-1, 0)].into_iter().enumerate() {
            let (u, v) = ((x as i32 + dx) as usize, (z as i32 + dz) as usize);
            if u < g.nx && v < g.nz && shape(style, seed, g.nx, g.nz, g.floors, u, y, v) { continue; }
            mask |= 4 << side;
            if animate {
                let (a, b) = (dx as f32, dz as f32);
                let pos = [c[0] + a * (g.sx * 0.5 + 0.6), c[1], c[2] + b * (g.sz * 0.5 + 0.6)];
                self.throw_module(pos, [a * 2.4, -1.0, b * 2.4], style, &g);
            }
        }
        self.scars.entry(i as u32).or_insert_with(|| vec![0; g.nx * g.nz * g.floors])[k] |= mask;
    }

    fn blast_building(&mut self, i: usize, at: [f32; 3], radius: f32, power: f32) {
        let def = self.def(&self.buildings[i]).clone();
        if def.floors == 0 {
            return;
        }
        let g = self.buildings[i].grid();
        let y = self.buildings[i].y;
        // Quick reject against the bounding box before allocating module data.
        let near = |lo: f32, hi: f32, p: f32| p - p.clamp(lo, hi);
        let d2 = near(g.x0, g.x0 + g.sx * g.nx as f32, at[0]).powi(2)
            + near(y, y + g.floors as f32 * FLOOR, at[1]).powi(2)
            + near(g.z0, g.z0 + g.sz * g.nz as f32, at[2]).powi(2);
        if d2 > radius * radius {
            return;
        }
        self.open_damage(i);
        let mut d = self.buildings[i].damage.take().expect("opened");
        let id = self.bh(i);
        let seed = self.buildings[i].seed;
        let mut scar = self.scars.remove(&(i as u32)).unwrap_or_else(|| vec![0; d.hp.len()]);
        let mut failed = Vec::new();
        let (mut lost, mut touched) = (0u32, false);
        for fy in 0..g.floors {
            for fz in 0..g.nz {
                for fx in 0..g.nx {
                    let k = g.index(fx, fy, fz);
                    if d.hp[k] == 0 {
                        continue;
                    }
                    let c = g.center(fx, fy, fz, y);
                    let v = [c[0] - at[0], c[1] - at[1], c[2] - at[2]];
                    let dist = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
                    if dist < radius {
                        let f = 1.0 - dist / radius;
                        let loss = power * f * f.sqrt() / def.strength;
                        touched = true;
                        if let Some(w) = self.services.works.get_mut(&id) {
                            w[k] = 0;
                        }
                        scar[k] = scar[k].max(scar[k] & !3 | if loss > 90.0 { 3 } else if loss > 35.0 { 2 } else { (loss > 8.0) as u8 });
                        // A hit tears the outer walls open, sometimes the partitions behind them.
                        let mut torn = 0;
                        for (side, n) in [(0.0f32, -1.0f32), (1.0, 0.0), (0.0, 1.0), (-1.0, 0.0)].into_iter().enumerate() {
                            let (ox, oz) = (fx as i32 + n.0 as i32, fz as i32 + n.1 as i32);
                            let inner = ox >= 0 && oz >= 0 && ox < g.nx as i32 && oz < g.nz as i32
                                && shape(def.style, seed, g.nx, g.nz, g.floors, ox as usize, fy, oz as usize);
                            let facing = -(v[0] * n.0 + v[2] * n.1) / dist.max(0.1);
                            let limit = if facing > 0.12 { 156.0 } else { 320.0 };
                            if !inner && scar[k] & 4 << side == 0 && loss * self.rng.range(0.75, 1.25) > limit {
                                scar[k] |= 4 << side;
                                // Start outside the actual wall, including at recessed corners.
                                let face = [c[0] + n.0 * (g.sx * 0.5 + 0.45), c[1], c[2] + n.1 * (g.sz * 0.5 + 0.45)];
                                for batch in 0..3 {
                                    let speed = 2.4 + batch as f32 * 1.1;
                                    self.throw_module(face, [n.0 * speed, 0.6, n.1 * speed], def.style, &g);
                                }
                                torn += 1;
                            }
                        }
                        if scar[k] & 64 == 0 && loss > 165.0 && self.rng.chance(0.45) {
                            scar[k] |= 64;
                            torn += 1;
                        }
                        // Keep floor slabs intact. Larger hits can widen an existing breach.
                        if scar[k] & 60 != 0 && loss > 100.0 {
                            let widths = self.openings.entry(i as u32).or_insert_with(|| vec![0; d.hp.len()]);
                            let width = ((radius - dist) * 0.95).round().clamp(1.0, 15.0) as u8;
                            widths[k] = widths[k].max(width);
                        }
                        lost += torn;
                        // One is a gutted bay that carries nothing; another hit takes the bay out completely.
                        let hp = match d.hp[k] {
                            _ if loss > 420.0 => 0,
                            1 => (loss <= 60.0) as u8,
                            old => ((old as f32 - loss * 0.5) as u8).max(1),
                        };
                        if hp == 0 {
                            d.hp[k] = 0;
                            d.glass[k] = 0;
                            scar[k] = 0;
                            lost += 2;
                            let inv = (6.0 * f + 2.0) / dist.max(0.5);
                            self.throw_module(c, [v[0] * inv, v[1] * inv + 2.0, v[2] * inv], def.style, &g);
                            self.throw_slabs(c, [v[0] * inv * 0.4, 0.0, v[2] * inv * 0.4], def.style, &g);
                            continue;
                        }
                        if hp == 1 && d.hp[k] > 1 {
                            lost += 1;
                            failed.push(k);
                        }
                        d.hp[k] = hp;
                        if torn > 0 {
                            let inv = (5.0 * f + 2.0) / dist.max(0.5);
                            self.throw_module(c, [v[0] * inv, v[1] * inv + 1.5, v[2] * inv], def.style, &g);
                        }
                    }
                }
            }
        }
        if touched {
            self.unstable.insert(i as u32);
        }
        self.buildings[i].damage = Some(d);
        if scar.iter().any(|&s| s != 0) {
            self.scars.insert(i as u32, scar);
        }
        for k in failed { self.drop_facade(i, k, true); }
        if touched {
            self.changed.insert(i as u32);
        }
        self.add_waste(i, lost);
        if lost > 0 {
            self.hurt_occupants(i, lost);
            self.ignite(i, 48.0);
        }
    }

    /// Moves every pressure front on at the speed of sound; windows break where it passes.
    fn update_waves(&mut self) {
        const STEP: f32 = 34.0;
        for mut w in std::mem::take(&mut self.waves) {
            let (from, to) = (w.front, (w.front + STEP).min(w.reach));
            let r = (to / CELL).ceil() as i32 + 1;
            let (cx, cz) = ((w.at[0] / CELL) as i32, (w.at[2] / CELL) as i32);
            let mut hit = BTreeSet::new();
            for dz in -r..=r {
                for dx in -r..=r {
                    if let Some(i) = self.map.idx(cx + dx, cz + dz) {
                        if self.map.building[i] != 0 {
                            hit.insert(self.map.building[i] - 1);
                        }
                    }
                }
            }
            for i in hit {
                self.blow_windows(i as usize, &w, from, to);
            }
            w.front = to;
            if to < w.reach {
                self.waves.push(w);
            }
        }
    }

    fn blow_windows(&mut self, i: usize, w: &Wave, from: f32, to: f32) {
        let style = self.def(&self.buildings[i]).style;
        let b = &self.buildings[i];
        let (g, y, seed) = (b.grid(), b.y, b.seed);
        let mut hits = vec![];
        let mut mess = vec![];
        for k in 0..g.nx * g.nz * g.floors {
            let (fx, fy, fz) = (k % g.nx, k / (g.nx * g.nz), k / g.nx % g.nz);
            let c = g.center(fx, fy, fz, y);
            let v = [w.at[0] - c[0], w.at[1] - c[1], w.at[2] - c[2]];
            let dist = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
            if dist < from || dist >= to || !shape(style, seed, g.nx, g.nz, g.floors, fx, fy, fz) {
                continue;
            }
            let left = 1.0 - dist / w.reach;
            let mut level = if left > 0.6 { 2 } else { (left > 0.38) as u8 };
            for (side, n) in [(0.0, -1.0), (1.0, 0.0), (0.0, 1.0), (-1.0, 0.0)].into_iter().enumerate() {
                let (ox, oz) = (fx as i32 + n.0 as i32, fz as i32 + n.1 as i32);
                let inner = ox >= 0 && oz >= 0 && ox < g.nx as i32 && oz < g.nz as i32
                    && shape(style, seed, g.nx, g.nz, g.floors, ox as usize, fy, oz as usize);
                if inner {
                    continue;
                }
                // Walls turned away from the blast lie in its shadow.
                let facing = (v[0] * n.0 + v[2] * n.1) / dist.max(0.1);
                let load = left * (0.7 + 0.5 * facing) + self.rng.range(-0.12, 0.12);
                let state = if load > 0.34 { pane::BROKEN } else if load > 0.16 { pane::CRACKED } else { continue };
                hits.push((k, side * 2, state));
                level = level.max(if load > 0.62 { 3 } else if load > 0.34 { 2 } else { (load > 0.25) as u8 });
            }
            if level > 0 {
                mess.push((k, level));
            }
        }
        if hits.is_empty() && mess.is_empty() {
            return;
        }
        self.open_damage(i);
        if !mess.is_empty() {
            let scar = self.scars.entry(i as u32).or_insert_with(|| vec![0; g.nx * g.nz * g.floors]);
            for (k, level) in mess {
                scar[k] = scar[k] & !3 | (scar[k] & 3).max(level);
            }
            self.changed.insert(i as u32);
        }
        let d = self.buildings[i].damage.as_mut().expect("opened");
        let (mut broken, mut any) = (0u32, false);
        for (k, shift, state) in hits {
            let old = d.glass[k] >> shift & 3;
            if d.hp[k] == 0 || old == pane::BROKEN {
                continue;
            }
            // A second blast finishes off cracked panes and tears boards away.
            let new = if state == pane::BROKEN || old == pane::CRACKED { pane::BROKEN } else if old == pane::BOARDED { old } else { state };
            if new != old {
                d.glass[k] = d.glass[k] & !(3 << shift) | new << shift;
                broken += (new == pane::BROKEN) as u32;
                any = true;
            }
        }
        if broken > 0 {
            let (x, z) = self.center_of(i);
            self.emit(Event::Glass, x, y + 3.0, z, broken as f32, i as f32, 0.0);
        }
        if any {
            if AUTO_REPAIR { self.glazing.entry(i as u32).or_insert(0); }
            self.changed.insert(i as u32);
        }
    }

    /// Takes builders off their shift and sends them to houses with damaged windows.
    pub fn send_glaziers(&mut self, k: usize) {
        let city = k as u16 + 1;
        let tick = self.tick;
        let open = |d: &Damage| tick >= d.glaze || d.glass.iter().any(|g| (0..4).any(|s| g >> (s * 2) & 3 == pane::BROKEN));
        let mut sites: Vec<u32> = vec![];
        for (&i, &until) in &self.glazing {
            let b = &self.buildings[i as usize];
            if b.city == city && until <= tick && b.fire <= 0.0 && !self.unstable.contains(&i) && b.damage.as_deref().is_some_and(open) {
                sites.push(i);
            }
        }
        if sites.is_empty() {
            return;
        }
        let mut crew: Vec<usize> = vec![];
        for (i, c) in self.people.iter().enumerate() {
            if c.alive && c.city == city && c.state == State::Inside && c.act == Act::Work && c.place == c.job {
                let builder = self.b(c.job).is_some_and(|b| self.def(b).role == Role::Producer && self.def(b).output as usize == MATERIALS);
                if builder {
                    crew.push(i);
                }
            }
        }
        // Half of the shift keeps the yard running.
        crew.truncate(crew.len().div_ceil(2));
        // Spare hands join the first sites, four to a house at most.
        let places = sites.len() * 4;
        for (n, i) in crew.into_iter().enumerate().take(places) {
            let site = sites[n % sites.len()];
            self.glazing.insert(site, tick + self.hour_ticks() * 4);
            self.go(i, self.bh(site as usize), Act::Repair);
        }
    }

    /// One hour of a glazier: first everything open is covered, days later new glass goes in.
    pub fn mend_glass(&mut self, h: Handle) {
        let Some(b) = self.b(h) else { return };
        let (i, k) = (slot(h), b.city.wrapping_sub(1) as usize);
        let Some(mut d) = self.buildings[i].damage.take() else { return };
        let mut left = 24;
        for g in d.glass.iter_mut() {
            for s in (0..8).step_by(2) {
                if left > 0 && *g >> s & 3 == pane::BROKEN {
                    *g |= 3 << s;
                    left -= 1;
                }
            }
        }
        if left < 24 {
            d.glaze = self.tick + self.hour_ticks() * 6;
        } else if self.tick >= d.glaze && k < self.cities.len() && self.pay_construction(k, 1.0) {
            for g in d.glass.iter_mut() {
                for s in (0..8).step_by(2) {
                    if left > 0 && *g >> s & 3 != pane::WHOLE {
                        *g &= !(3 << s);
                        left -= 1;
                    }
                }
            }
        }
        let clear = d.glass.iter().all(|&g| g == 0);
        if clear {
            self.glazing.remove(&(i as u32));
        } else {
            self.glazing.insert(i as u32, 0);
        }
        if !clear || d.hp.iter().map(|&h| h as u32).sum::<u32>() < d.whole {
            self.buildings[i].damage = Some(d);
        }
        self.changed.insert(i as u32);
    }

    pub fn ignite(&mut self, i: usize, seconds: f32) {
        if self.buildings[i].alive && self.buildings[i].floors > 0 && self.buildings[i].fire <= 0.0 {
            self.buildings[i].fire = seconds;
            self.burning.insert(i as u32);
            let (x, z) = self.center_of(i);
            self.emit(Event::Fire, x, self.buildings[i].y, z, i as f32, seconds, 0.0);
            self.evacuate_building(i);
        }
    }

    fn hurt_occupants(&mut self, i: usize, lost: u32) {
        if self.buildings[i].occupants == 0 {
            return;
        }
        let h = self.bh(i);
        let total = self.buildings[i].damage.as_ref().map_or(1, |d| d.whole / 255).max(1);
        let p = (0.65 + lost as f32 / total as f32).min(0.9);
        for k in 0..self.people.len() {
            let c = &self.people[k];
            if c.alive && c.state == State::Inside && c.place == h && self.rng.chance(p) {
                self.people[k].health -= self.rng.range(0.18, 0.55);
                if self.people[k].health <= 0.0 {
                    self.kill(k);
                }
            }
        }
        if self.buildings[i].integrity()<0.65 {self.evacuate_building(i);}
    }

    fn throw_module(&mut self, at: [f32; 3], vel: [f32; 3], style: u8, g: &Grid) {
        for piece in 0..4 {
            if self.debris.len() >= MAX_DEBRIS {
                return;
            }
            let r = &mut self.rng;
            let k = if piece == 0 { 1.0 } else { 0.4 };
            let jitter = [r.range(-1.2, 1.2), r.range(-0.8, 0.8), r.range(-1.2, 1.2)];
            let d = Debris {
                pos: [at[0] + jitter[0], at[1] + jitter[1], at[2] + jitter[2]],
                vel: [vel[0] + r.range(-2.0, 2.0), vel[1] + r.range(-1.0, 3.0), vel[2] + r.range(-2.0, 2.0)],
                yaw: r.range(0.0, 6.28),
                pitch: r.range(-0.4, 0.4),
                spin: [r.range(-3.0, 3.0), r.range(-3.0, 3.0)],
                size: [(g.sx * 0.28).min(1.4) * k * r.range(0.5, 1.0), k * r.range(0.14, 0.4), (g.sz * 0.28).min(1.4) * k * r.range(0.4, 1.0)],
                style,
                until: self.tick + 300 + r.below(300) as u32,
                rest: false,
                shown: ([0.0; 3], 0),
            };
            self.debris.push(d);
        }
    }

    /// Pieces of floor and wall as large as they really break.
    fn throw_slabs(&mut self, at: [f32; 3], vel: [f32; 3], style: u8, g: &Grid) {
        for piece in 0..3 {
            if self.debris.len() >= MAX_DEBRIS {
                return;
            }
            let r = &mut self.rng;
            let k = r.range(0.28, 0.62);
            self.debris.push(Debris {
                pos: [at[0] + r.range(-1.3, 1.3), at[1] + piece as f32 - 1.0, at[2] + r.range(-1.3, 1.3)],
                vel: [vel[0] + r.range(-1.5, 1.5), vel[1] + r.range(-1.0, 0.5), vel[2] + r.range(-1.5, 1.5)],
                yaw: r.range(0.0, 6.28),
                pitch: r.range(-0.3, 0.3),
                spin: [r.range(-1.2, 1.2), r.range(-1.6, 1.6)],
                size: [g.sx * k, r.range(0.16, 0.26), g.sz * k * r.range(0.6, 1.0)],
                style,
                until: self.tick + 500 + r.below(400) as u32,
                rest: false,
                shown: ([0.0; 3], 0),
            });
        }
    }

    /// Older saves may contain a visually disconnected group even if its
    /// cleanup queue was no longer active. This is a read-only grid query.
    pub(crate) fn has_disconnected_modules(&self, i: usize) -> bool {
        let Some(b) = self.buildings.get(i).filter(|b| b.alive) else { return false };
        let Some(d) = b.damage.as_ref() else { return false };
        let g = b.grid();
        if d.hp.is_empty() || d.hp.len() != g.nx * g.nz * g.floors || d.glass.len() != d.hp.len() { return false; }
        if d.hp.iter().all(|&h| h == 0) { return true; }
        let held = standing_visual_tiles(&d.hp, &g);
        d.hp.iter().zip(held).any(|(&h, connected)| h > 0 && !connected)
    }

    /// One settling step of the fictional grid: disconnected modules fall without mutating the remaining connected modules.
    /// Returns true while the structure keeps moving.
    pub fn settle_structure(&mut self, i: usize) -> bool {
        if !self.buildings[i].alive {
            return false;
        }
        let Some(mut d) = self.buildings[i].damage.take() else { return false };
        let style = self.def(&self.buildings[i]).style;
        let g = self.buildings[i].grid();
        let y0 = self.buildings[i].y;
        let n = d.hp.len();
        let layer = g.nx * g.nz;
        if n != layer * g.floors || d.glass.len() != n {
            // Leave malformed imported state untouched rather than indexing
            // a mismatched module array in the visual cleanup path.
            self.buildings[i].damage = Some(d);
            return false;
        }
        let held = standing_visual_tiles(&d.hp, &g);
        let mut lost = 0;
        let before = d.hp.clone();
        for k in 0..n {
            if d.hp[k] == 0 || held[k] {
                continue;
            }
            // Falls storey by storey so that a collapse is visible, not instant.
            let (x, y, z) = (k % g.nx, k / layer, k / g.nx % g.nz);
            if y > 0 && before[k - layer] > 0 && !held[k - layer] {
                continue;
            }
            d.hp[k] = 0;
            d.glass[k] = 0;
            lost += 1;
            let c = g.center(x, y, z, y0);
            self.throw_slabs(c, [0.0, -2.0, 0.0], style, &g);
            if let Some(scar) = self.scars.get_mut(&(i as u32)) {
                scar[k] = 0;
            }
            // A removed disconnected tile is a local visual event. Do not
            // mutate unrelated, still-connected condition bytes: repeated
            // cleanup passes must not manufacture new defects elsewhere.
        }
        let dead = d.hp.iter().all(|&h| h == 0);
        self.buildings[i].damage = Some(d);
        if lost > 0 {
            let (x, z) = self.center_of(i);
            self.emit(Event::Collapse, x, y0, z, lost as f32, i as f32, 0.0);
            self.changed.insert(i as u32);
            self.hurt_occupants(i, lost);
            self.add_waste(i, lost);
        }
        if dead {
            self.remove_building(i, true);
            return false;
        }
        lost > 0
    }

    pub fn update_destruction(&mut self) {
        if !self.waves.is_empty() {
            self.update_waves();
        }
        if self.tick % 3 == 0 && !self.unstable.is_empty() {
            for i in self.unstable.clone() {
                if !self.settle_structure(i as usize) {
                    self.unstable.remove(&i);
                }
            }
        }
        if self.tick % 20 == 0 && !self.burning.is_empty() {
            for i in self.burning.clone() {
                self.burn(i as usize);
            }
        }
        self.update_debris();
    }

    fn burn(&mut self, i: usize) {
        let brigades = self.services.hoses(self.bh(i));
        self.open_damage(i);
        let b = &mut self.buildings[i];
        b.fire -= 0.6 + brigades.min(6) as f32 * 0.9;
        let out = b.fire <= 0.0;
        let d = b.damage.as_mut().expect("opened");
        // Keep the fire around damaged rooms while any remain.
        let start = self.rng.below(d.hp.len());
        let focus = self.scars.get(&(i as u32)).and_then(|scars| {
            (0..d.hp.len()).map(|j| (j + start) % d.hp.len())
                .filter(|&j| d.hp[j] > 0 && scars[j] & 3 == 3)
                .max_by_key(|&j| (scars[j] & 60 != 0, 255 - d.hp[j]))
        });
        let k = focus.unwrap_or(start);
        let previous = d.hp[k];
        if previous > 0 {
            d.glass[k] = 0b10101010;
            d.hp[k] = d.hp[k].saturating_sub(if focus.is_some() { 3 } else { 20 }).max(1);
        }
        let failed = previous > 1 && d.hp[k] == 1;
        if AUTO_REPAIR { self.glazing.entry(i as u32).or_insert(0); }
        self.changed.insert(i as u32);
        if out {
            self.buildings[i].fire = 0.0;
            self.burning.remove(&(i as u32));
        } else if brigades == 0 && self.rng.chance(0.015) {
            let (x, z) = (self.buildings[i].x as i32, self.buildings[i].z as i32);
            let near = self.map.idx(x + self.rng.below(5) as i32 - 2, z + self.rng.below(5) as i32 - 2);
            if let Some(j) = near.map(|c| self.map.building[c]).filter(|&j| j != 0) {
                self.ignite(j as usize - 1, 40.0);
            }
        }
        if failed {
            self.drop_facade(i, k, true);
            self.add_waste(i, 1);
        }
        if self.buildings[i].occupants > 0 {
            let h = self.bh(i);
            for j in 0..self.people.len() {
                if self.people[j].alive && self.people[j].state == State::Inside && self.people[j].place == h && self.rng.chance(0.05) {
                    self.people[j].health -= 0.06;
                    if self.people[j].health <= 0.0 {
                        self.kill(j);
                    }
                }
            }
        }
    }

    /// What the builders have to do next inside the damaged part of a building.
    pub fn repair_stage(&self, i: usize) -> Stage {
        let scar = self.scars.get(&(i as u32));
        let works = self.services.works.get(&self.bh(i));
        let done = |j: usize| works.map_or(0, |w| w[j] & 7);
        let any = |f: &dyn Fn(usize, u8) -> bool| scar.is_some_and(|s| s.iter().enumerate().any(|(j, &v)| f(j, v)));
        let d = self.buildings[i].damage.as_ref();
        if any(&|j, v| v & 3 == 3 && done(j) == 0) {
            Stage::Clean
        } else if d.is_some_and(|d| d.hp.iter().map(|&h| h as u32).sum::<u32>() < d.whole) {
            Stage::Frame
        } else if any(&|_, v| v & 60 != 0) {
            Stage::Walls
        } else if any(&|_, v| v & 192 != 0) {
            Stage::Partitions
        } else if scar.is_some() {
            Stage::Ceilings
        } else {
            Stage::Glass
        }
    }

    /// Where the fire is worst.
    pub fn seat_of_fire(&self, i: usize) -> u16 {
        let Some(d) = self.buildings[i].damage.as_ref() else { return 0 };
        let scar = self.scars.get(&(i as u32));
        (0..d.hp.len()).filter(|&j| d.hp[j] > 0).max_by_key(|&j| (scar.map_or(0, |s| s[j] & 3), 255 - d.hp[j])).unwrap_or(0) as u16
    }

    /// One job in one bay: boards, soot, frame, a course of brick, partition, ceiling or glass.
    pub fn repair_bay(&mut self, i: usize, j: usize, state: u8) {
        let (id, h) = (i as u32, self.bh(i));
        self.open_damage(i);
        let mut d = self.buildings[i].damage.take().expect("opened");
        let n = d.hp.len();
        let mut scar = self.scars.remove(&id).unwrap_or_else(|| vec![0; n]);
        let mut widths = self.openings.remove(&id).unwrap_or_else(|| vec![0; n]);
        let mut works = self.services.works.remove(&h).unwrap_or_else(|| vec![0; n]);
        let done = SWEPT | TIDY | BULB;
        match state {
            4 => for s in (0..8).step_by(2) {
                if d.glass[j] >> s & 3 == pane::BROKEN && open_window(3 << s & d.glass[j], scar[j]) {
                    d.glass[j] |= 3 << s;
                }
            },
            5 => works[j] = works[j].max(1 | works[j] & done),
            6 => {
                if d.hp[j] == 0 {
                    // A new bay starts as a bare frame.
                    (d.glass[j], scar[j], widths[j], works[j]) = (0, 60 | 64 | 2, 14, 1 | done);
                }
                d.hp[j] = 255;
            }
            7 => {
                let next = (works[j] & 7).max(1) + 1;
                works[j] = works[j] & done | next.min(BRICKED);
                if next > BRICKED {
                    // The new wall comes with its new window.
                    for side in (0..4).filter(|side| scar[j] >> (2 + side) & 1 == 1) {
                        d.glass[j] &= !(3 << (side * 2));
                    }
                    scar[j] &= !60;
                    widths[j] = 0;
                }
            }
            8 => scar[j] &= !192,
            9 => (scar[j], works[j]) = (0, 0),
            _ => d.glass[j] = 0,
        }
        if scar.iter().any(|&s| s != 0) {
            self.scars.insert(id, scar);
            self.openings.insert(id, widths);
            self.services.works.insert(h, works);
        }
        if d.glass.iter().any(|&g| g != 0) || d.hp.iter().map(|&h| h as u32).sum::<u32>() < d.whole {
            self.buildings[i].damage = Some(d);
        }
        self.changed.insert(id);
    }

    fn update_debris(&mut self) {
        const DT: f32 = 0.1;
        let tick = self.tick;
        let map = &self.map;
        let buildings = &self.buildings;
        // Rubble lands on the highest floor that is still there, not on the street below.
        let surface = |pos: [f32; 3], before: f32| {
            let mut under = map.ground(pos[0], pos[2]);
            let cell = map.idx((pos[0] / CELL).floor() as i32, (pos[2] / CELL).floor() as i32);
            if let Some(b) = cell.map(|c| map.building[c]).filter(|&b| b != 0).map(|b| &buildings[b as usize - 1]) {
                let g = b.grid();
                let (x, z) = ((pos[0] - g.x0) / g.sx, (pos[2] - g.z0) / g.sz);
                if let Some(hp) = b.damage.as_ref().map(|d| &d.hp).filter(|_| x >= 0.0 && z >= 0.0 && (x as usize) < g.nx && (z as usize) < g.nz) {
                    let top = (((before - b.y + 0.4) / FLOOR).max(0.0) as usize).min(g.floors);
                    let there = |y: usize| y < g.floors && hp[g.index(x as usize, y, z as usize)] > 0;
                    // Nothing stays on the crumbled edge next to a hole.
                    let edge = |y: usize| [(-0.75, 0.0), (0.75, 0.0), (0.0, -0.75), (0.0, 0.75)].iter().any(|&(dx, dz)| {
                        let (p, q) = (x + dx / g.sx, z + dz / g.sz);
                        p >= 0.0 && q >= 0.0 && (p as usize) < g.nx && (q as usize) < g.nz && [y, y - 1].iter().all(|&l| l >= g.floors || hp[g.index(p as usize, l, q as usize)] == 0)
                    });
                    if let Some(y) = (1..=top).rev().find(|&y| (there(y) || there(y - 1)) && !edge(y)) {
                        under = under.max(b.y + y as f32 * FLOOR);
                    }
                }
            }
            under
        };
        for (k, d) in self.debris.iter_mut().enumerate() {
            if d.rest {
                // The floor under a piece may have come down since it landed.
                if (tick + k as u32) % 3 != 0 || d.pos[1] - d.size[1] * 0.5 - surface(d.pos, d.pos[1]) < 0.15 {
                    continue;
                }
                d.rest = false;
                d.vel = [0.0; 3];
            }
            let before = d.pos[1];
            d.vel[1] -= 9.81 * DT;
            for a in 0..3 {
                d.pos[a] += d.vel[a] * DT;
            }
            d.yaw += d.spin[0] * DT;
            d.pitch += d.spin[1] * DT;
            let under = surface(d.pos, before);
            let floor = under + d.size[1] * 0.5;
            if d.pos[1] < floor {
                d.pos[1] = floor;
                d.vel[1] *= -0.25;
                d.vel[0] *= 0.55;
                d.vel[2] *= 0.55;
                d.spin = [d.spin[0] * 0.5, 0.0];
                d.pitch *= 0.3;
                if d.vel.iter().map(|v| v * v).sum::<f32>() < 0.6 {
                    d.rest = true;
                }
            }
        }
        self.debris.retain(|d| d.until > tick);
    }
}
