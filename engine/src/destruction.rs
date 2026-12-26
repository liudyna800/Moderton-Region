use crate::catalog::*;
use crate::map::{terrain, CELL};
use crate::rng::hash;
use crate::types::*;
use crate::world::World;

/// Gap between the wall and the edge of the lot, metres.
pub const INSET: f32 = 0.9;
pub const FLOOR: f32 = 3.0;
const MAX_DEBRIS: usize = 1500;
/// How many modules a floor can overhang without a wall below.
const SPAN: u8 = 3;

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
        self.buildings[i].damage = Some(Box::new(Damage { whole, hp, glass }));
    }

    /// Blast: walls, glass, people, vehicles, streets and terrain.
    pub fn explode(&mut self, x: f32, y: f32, z: f32, radius: f32, power: f32) {
        let radius = radius.clamp(0.5, 80.0);
        self.emit(Event::Explosion, x, y, z, radius, power, 0.0);
        let glass = radius * 3.2;
        let reach = (glass / CELL).ceil() as i32;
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
            self.blast_building(i as usize, [x, y, z], radius, glass, power);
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
            if d < radius * 1.5 {
                let armour = if c.ride == Ride::Tank { 0.2 } else { 1.0 };
                self.people[i].health -= (1.0 - d / (radius * 1.5)) * power / 160.0 * armour;
                if self.people[i].health <= 0.0 {
                    self.kill(i);
                }
            }
        }
        let height = y - self.map.ground(x, z);
        if height < radius * 0.5 && radius > 5.0 {
            self.crater(x, z, radius);
        }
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
                if d >= r || self.map.is_water(i) {
                    continue;
                }
                if self.map.road[i] {
                    if radius >= 12.0 {
                        self.set_road(i, false);
                        self.map.kind[i] = terrain::SCORCHED;
                        self.road_repairs.insert(i as u32, self.tick + self.hour_ticks() * 20);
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

    fn blast_building(&mut self, i: usize, at: [f32; 3], radius: f32, glass: f32, power: f32) {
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
        if d2 > glass * glass {
            return;
        }
        self.open_damage(i);
        let mut d = self.buildings[i].damage.take().expect("opened");
        let (mut lost, mut panes, mut touched) = (0u32, 0u32, false);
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
                        let hp = d.hp[k] as f32 - loss;
                        touched = true;
                        if hp <= 0.0 {
                            d.hp[k] = 0;
                            lost += 1;
                            let push = 9.0 * f + 2.0;
                            let inv = push / dist.max(0.5);
                            self.throw_module(c, [v[0] * inv, v[1] * inv + 3.0, v[2] * inv], def.style, &g);
                            continue;
                        }
                        d.hp[k] = hp as u8;
                    }
                    if dist < glass {
                        let p = 1.3 * (1.0 - dist / glass);
                        for side in 0..4u8 {
                            if d.glass[k] & 1 << side == 0 && self.rng.chance(p) {
                                d.glass[k] |= 1 << side;
                                panes += 1;
                            }
                        }
                    }
                }
            }
        }
        self.buildings[i].damage = Some(d);
        if panes > 0 {
            let (x, z) = self.center_of(i);
            self.emit(Event::Glass, x, y + 3.0, z, panes as f32, i as f32, 0.0);
        }
        if panes > 0 || touched {
            self.changed.insert(i as u32);
        }
        if lost > 0 {
            self.unstable.insert(i as u32);
            self.hurt_occupants(i, lost);
            if self.rng.chance(0.35) {
                self.ignite(i, 30.0);
            }
        }
    }

    pub fn ignite(&mut self, i: usize, seconds: f32) {
        if self.buildings[i].alive && self.buildings[i].floors > 0 && self.buildings[i].fire <= 0.0 {
            self.buildings[i].fire = seconds;
            self.burning.insert(i as u32);
            let (x, z) = self.center_of(i);
            self.emit(Event::Fire, x, self.buildings[i].y, z, i as f32, seconds, 0.0);
        }
    }

    fn hurt_occupants(&mut self, i: usize, lost: u32) {
        if self.buildings[i].occupants == 0 {
            return;
        }
        let h = self.bh(i);
        let total = self.buildings[i].damage.as_ref().map_or(1, |d| d.whole / 255).max(1);
        let p = (lost as f32 / total as f32 * 0.8).min(0.9);
        for k in 0..self.people.len() {
            let c = &self.people[k];
            if c.alive && c.state == State::Inside && c.place == h && self.rng.chance(p) {
                self.people[k].health -= self.rng.range(0.3, 1.3);
                if self.people[k].health <= 0.0 {
                    self.kill(k);
                }
            }
        }
    }

    fn throw_module(&mut self, at: [f32; 3], vel: [f32; 3], style: u8, g: &Grid) {
        for piece in 0..3 {
            if self.debris.len() >= MAX_DEBRIS {
                return;
            }
            let r = &mut self.rng;
            let big = piece == 0;
            let k = if big { 0.7 } else { 0.35 };
            let jitter = [r.range(-1.2, 1.2), r.range(-0.8, 0.8), r.range(-1.2, 1.2)];
            let d = Debris {
                pos: [at[0] + jitter[0], at[1] + jitter[1], at[2] + jitter[2]],
                vel: [vel[0] + r.range(-2.0, 2.0), vel[1] + r.range(-1.0, 3.0), vel[2] + r.range(-2.0, 2.0)],
                yaw: r.range(0.0, 6.28),
                pitch: r.range(-0.4, 0.4),
                spin: [r.range(-3.0, 3.0), r.range(-3.0, 3.0)],
                size: [g.sx * k * r.range(0.6, 1.0), if big { 0.4 } else { r.range(0.3, 0.9) }, g.sz * k * r.range(0.5, 1.0)],
                style,
                until: self.tick + 300 + r.below(300) as u32,
                rest: false,
                shown: ([0.0; 3], 0),
            };
            self.debris.push(d);
        }
    }

    /// One settling step: modules without a load path to the ground fall and hit those below.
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
        let count = |hp: &[u8], y: usize| hp[y * layer..(y + 1) * layer].iter().filter(|&&h| h > 0).count();
        // A storey crushed under the weight of everything above it.
        let mut crushed = None;
        let mut above = 0;
        for y in (0..g.floors).rev() {
            let here = count(&d.hp, y);
            if above > 0 && here * 10 < (above / (g.floors - y - 1).max(1)) * 4 {
                crushed = Some(y);
            }
            above += here;
        }
        let mut support = vec![0u8; n];
        for y in 0..g.floors {
            let mut queue = vec![];
            for k in y * layer..(y + 1) * layer {
                if d.hp[k] > 0 {
                    let s = if y == 0 { SPAN + 1 } else { support[k - layer] };
                    let s = if s > 0 { SPAN + 1 } else { 0 };
                    support[k] = s;
                    if s > 0 {
                        queue.push(k);
                    }
                }
            }
            if crushed == Some(y) {
                support[y * layer..(y + 1) * layer].fill(0);
                queue.clear();
            }
            let mut head = 0;
            while head < queue.len() {
                let k = queue[head];
                head += 1;
                let s = support[k];
                if s <= 1 {
                    continue;
                }
                let (x, z) = (k % g.nx, k / g.nx % g.nz);
                let mut spread = |j: usize| {
                    if d.hp[j] > 0 && support[j] + 1 < s {
                        support[j] = s - 1;
                        queue.push(j);
                    }
                };
                if x > 0 {
                    spread(k - 1);
                }
                if x + 1 < g.nx {
                    spread(k + 1);
                }
                if z > 0 {
                    spread(k - g.nx);
                }
                if z + 1 < g.nz {
                    spread(k + g.nx);
                }
            }
        }
        let mut lost = 0;
        let before = d.hp.clone();
        for k in 0..n {
            if d.hp[k] == 0 || support[k] > 0 {
                continue;
            }
            // Falls storey by storey so that a collapse is visible, not instant.
            let (x, y, z) = (k % g.nx, k / layer, k / g.nx % g.nz);
            if y > 0 && before[k - layer] > 0 && support[k - layer] == 0 {
                continue;
            }
            d.hp[k] = 0;
            d.glass[k] = 0;
            lost += 1;
            let c = g.center(x, y, z, y0);
            self.throw_module(c, [0.0, -2.0, 0.0], style, &g);
            for below in (0..y).rev().map(|yy| g.index(x, yy, z)) {
                if d.hp[below] > 0 {
                    d.hp[below] = d.hp[below].saturating_sub(70);
                    break;
                }
            }
        }
        let dead = d.hp.iter().all(|&h| h == 0);
        self.buildings[i].damage = Some(d);
        if lost > 0 {
            let (x, z) = self.center_of(i);
            self.emit(Event::Collapse, x, y0, z, lost as f32, i as f32, 0.0);
            self.changed.insert(i as u32);
            self.hurt_occupants(i, lost);
        }
        if dead {
            self.remove_building(i, true);
            return false;
        }
        lost > 0
    }

    pub fn update_destruction(&mut self) {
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
        let city = self.buildings[i].city;
        let brigades = self.cities.get(city.wrapping_sub(1) as usize).map_or(0, |c| {
            c.buildings
                .iter()
                .filter(|&&k| {
                    let b = &self.buildings[k as usize];
                    self.def(b).role == Role::Fire && b.progress >= 1.0 && b.on_duty > 0
                })
                .count()
        });
        self.open_damage(i);
        let b = &mut self.buildings[i];
        b.fire -= 2.0 + brigades.min(3) as f32 * 3.0;
        let out = b.fire <= 0.0;
        let d = b.damage.as_mut().expect("opened");
        let k = self.rng.below(d.hp.len());
        let mut lost = false;
        if d.hp[k] > 0 {
            d.glass[k] = 15;
            d.hp[k] = d.hp[k].saturating_sub(60);
            lost = d.hp[k] == 0;
        }
        self.changed.insert(i as u32);
        if lost {
            self.unstable.insert(i as u32);
        }
        if out {
            self.buildings[i].fire = 0.0;
            self.burning.remove(&(i as u32));
        } else if brigades == 0 && self.rng.chance(0.05) {
            let (x, z) = (self.buildings[i].x as i32, self.buildings[i].z as i32);
            let near = self.map.idx(x + self.rng.below(5) as i32 - 2, z + self.rng.below(5) as i32 - 2);
            if let Some(j) = near.map(|c| self.map.building[c]).filter(|&j| j != 0) {
                self.ignite(j as usize - 1, 40.0);
            }
        }
    }

    /// Restores a few modules, bottom storeys first.
    pub fn repair(&mut self, k: usize, i: usize) {
        if self.cities[k].stock[MATERIALS] < 3.0 {
            return;
        }
        self.open_damage(i);
        let style = self.def(&self.buildings[i]).style;
        let b = &self.buildings[i];
        let (g, seed) = (b.grid(), b.seed);
        let mut d = self.buildings[i].damage.take().expect("opened");
        let mut fixed = 0;
        for j in 0..d.hp.len() {
            let (x, y, z) = (j % g.nx, j / (g.nx * g.nz), j / g.nx % g.nz);
            if (d.hp[j] < 255 || d.glass[j] != 0) && shape(style, seed, g.nx, g.nz, g.floors, x, y, z) {
                d.hp[j] = 255;
                d.glass[j] = 0;
                fixed += 1;
                if fixed == 3 {
                    break;
                }
            }
        }
        self.changed.insert(i as u32);
        if fixed == 3 {
            self.buildings[i].damage = Some(d);
        }
        self.pay_construction(k, fixed as f32);
    }

    fn update_debris(&mut self) {
        const DT: f32 = 0.1;
        let tick = self.tick;
        let map = &self.map;
        for d in &mut self.debris {
            if d.rest {
                continue;
            }
            d.vel[1] -= 9.81 * DT;
            for a in 0..3 {
                d.pos[a] += d.vel[a] * DT;
            }
            d.yaw += d.spin[0] * DT;
            d.pitch += d.spin[1] * DT;
            let floor = map.ground(d.pos[0], d.pos[2]) + d.size[1] * 0.5;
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
