use crate::catalog::*;
use crate::map::CELL;
use crate::rng::hash;
use crate::types::*;
use crate::world::World;
use std::collections::BTreeMap;

/// Attacker used for strikes ordered by the player rather than by a country.
pub const NATURE: u16 = u16::MAX;
const BUCKET: f32 = 48.0;

impl World {
    pub fn update_combat(&mut self) {
        let war = self.countries.iter().any(|c| c.alive && c.war.iter().any(|&w| w));
        if war && self.tick % (self.hour_ticks() / 2).max(1) == 0 {
            self.mobilise();
        }
        self.update_air_defense();
        if war {
            self.update_drone_bases();
        }
        let army: Vec<u32> = self
            .movers
            .iter()
            .copied()
            .filter(|&i| self.people[i as usize].alive && self.people[i as usize].state == State::Army)
            .collect();
        if army.is_empty() {
            return;
        }
        if !war {
            for &i in &army {
                self.dismiss(i as usize);
            }
            return;
        }
        for &i in &army {
            self.march(i as usize);
        }
        if self.tick % 5 == 0 {
            self.fight(&army);
        }
        if self.tick % 20 == 0 {
            self.sieges(&army);
        }
    }

    fn dismiss(&mut self, i: usize) {
        let c = &mut self.people[i];
        c.state = State::Moving;
        c.ride = Ride::Foot;
        c.front = 0;
        c.firing = false;
        c.goal = 0;
        c.path.clear();
    }

    /// Calls soldiers up and sends them to the nearest enemy city or to defend their own.
    fn mobilise(&mut self) {
        let n = self.cities.len();
        let mut target = vec![0u16; n];
        for k in 0..n {
            let me = &self.cities[k];
            let best = (0..n)
                .filter(|&j| self.cities[j].alive && self.at_war(me.country, self.cities[j].country))
                .min_by_key(|&j| (self.cities[j].cx - me.cx).pow(2) + (self.cities[j].cz - me.cz).pow(2));
            target[k] = best.map_or(0, |j| j as u16 + 1);
        }
        for i in 0..self.people.len() {
            let c = &self.people[i];
            if !c.alive || c.rank != Rank::None {
                continue;
            }
            let k = c.city.wrapping_sub(1) as usize;
            let front = target.get(k).copied().unwrap_or(0);
            match c.state {
                State::Army if front == 0 => self.dismiss(i),
                State::Army => {
                    let holds = c.seed % 3 == 0;
                    let f = if holds { c.city } else { front };
                    self.people[i].front = f;
                }
                State::Inside | State::Moving if front != 0 => {
                    if self.b(c.job).is_none_or(|b| self.def(b).role != Role::Barracks) || c.health < 0.6 {
                        continue;
                    }
                    let inside = c.state == State::Inside;
                    let holds = c.seed % 3 == 0;
                    let tank = c.seed % 7 == 0 && self.cities[k].stock[ARMS] >= 4.0;
                    if !self.cancel_drive(i) { continue; }
                    if tank {
                        self.cities[k].stock[ARMS] -= 4.0;
                    }
                    self.leave(i);
                    let c = &mut self.people[i];
                    c.state = State::Army;
                    c.ride = if tank { Ride::Tank } else { Ride::Foot };
                    c.front = if holds { c.city } else { front };
                    c.path.clear();
                    c.goal = 0;
                    if inside {
                        self.movers.push(i as u32);
                    }
                }
                _ => {}
            }
        }
        // Keep only steering fields somebody still follows.
        let used: Vec<u16> = {
            let mut v: Vec<u16> = self.people.iter().filter(|c| c.alive && c.state == State::Army).map(|c| c.front).collect();
            v.sort_unstable();
            v.dedup();
            v
        };
        self.fields.retain(|k, _| used.contains(k));
        for f in used {
            if self.fields.get(&f).is_none_or(|x| self.tick - x.made > self.hour_ticks() * 2) {
                self.make_field(f);
            }
        }
    }

    fn make_field(&mut self, front: u16) {
        let Some(c) = self.cities.get(front.wrapping_sub(1) as usize) else { return };
        let Some(start) = self.map.idx(c.cx, c.cz) else { return };
        let mut dist = vec![u16::MAX; self.map.kind.len()];
        dist[start] = 0;
        let mut queue = vec![start as u32];
        let mut head = 0;
        while head < queue.len() {
            let i = queue[head] as usize;
            head += 1;
            for d in 0..4 {
                if let Some(j) = self.map.step(i, d) {
                    if dist[j] == u16::MAX && !self.map.is_water(j) && self.map.building[j] == 0 {
                        dist[j] = dist[i] + 1;
                        queue.push(j as u32);
                    }
                }
            }
        }
        self.fields.insert(front, Field { made: self.tick, dist });
    }

    fn march(&mut self, i: usize) {
        let c = &self.people[i];
        if c.firing {
            return;
        }
        let Some(field) = self.fields.get(&c.front) else { return };
        let Some(at) = self.map.at(c.x, c.z) else { return };
        let (x, z) = self.map.xz(at);
        let here = field.dist[at];
        if here != u16::MAX && here <= 2 + (c.seed % 7) as u16 {
            return;
        }
        // Steepest descent over eight neighbours; diagonals only if both sides are open.
        let mut best = (here as i32 * 2, at);
        for dz in -1..=1 {
            for dx in -1..=1 {
                let Some(j) = self.map.idx(x + dx, z + dz).filter(|&j| j != at) else { continue };
                let v = field.dist[j];
                if v == u16::MAX {
                    continue;
                }
                if dx != 0 && dz != 0 {
                    let open = |a: Option<usize>| a.is_some_and(|a| field.dist[a] != u16::MAX);
                    if !open(self.map.idx(x + dx, z)) || !open(self.map.idx(x, z + dz)) {
                        continue;
                    }
                }
                let score = v as i32 * 2 + (hash(c.seed ^ j as u32) % 2) as i32;
                if score < best.0 || best.1 == at && here == u16::MAX {
                    best = (score, j);
                }
            }
        }
        if best.1 == at {
            return;
        }
        let (tx, tz) = self.map.center(best.1);
        let (jx, jz) = ((c.seed % 13) as f32 * 0.5 - 3.0, (c.seed / 13 % 13) as f32 * 0.5 - 3.0);
        let (dx, dz) = (tx + jx - c.x, tz + jz - c.z);
        let len = (dx * dx + dz * dz).sqrt().max(0.01);
        let speed = if c.ride == Ride::Tank { 0.7 } else { 0.32 };
        let c = &mut self.people[i];
        c.x += dx / len * speed;
        c.z += dz / len * speed;
        c.heading = dx.atan2(dz);
    }

    fn fight(&mut self, army: &[u32]) {
        let mut grid: BTreeMap<(i32, i32), Vec<u32>> = BTreeMap::new();
        for &i in army {
            let c = &self.people[i as usize];
            grid.entry(((c.x / BUCKET) as i32, (c.z / BUCKET) as i32)).or_default().push(i);
        }
        for &i in army {
            let i = i as usize;
            let c = &self.people[i];
            if c.state != State::Army {
                continue;
            }
            let Some(mine) = self.country_of(c.city) else { continue };
            let (x, z, tank) = (c.x, c.z, c.ride == Ride::Tank);
            let range: f32 = if tank { 90.0 } else { 45.0 };
            let (bx, bz) = ((x / BUCKET) as i32, (z / BUCKET) as i32);
            let mut foe: Option<(f32, usize)> = None;
            let reach = (range / BUCKET).ceil() as i32;
            for gz in bz - reach..=bz + reach {
                for gx in bx - reach..=bx + reach {
                    for &j in grid.get(&(gx, gz)).map_or(&[][..], |v| v) {
                        let e = &self.people[j as usize];
                        let d = (e.x - x).powi(2) + (e.z - z).powi(2);
                        if d < range * range && foe.is_none_or(|(b, _)| d < b) && e.state == State::Army {
                            if self.country_of(e.city).is_some_and(|k| self.at_war(mine, k)) {
                                foe = Some((d, j as usize));
                            }
                        }
                    }
                }
            }
            let front = self.people[i].front;
            self.people[i].firing = foe.is_some();
            if self.people[i].cooldown > 0 {
                self.people[i].cooldown -= 1;
                continue;
            }
            let aim = match foe {
                Some((_, j)) => Some((self.people[j].x, self.people[j].z, Some(j))),
                // Tanks shell buildings of the besieged city when nobody resists.
                None if tank && self.country_of(front).is_some_and(|k| self.at_war(mine, k)) => {
                    self.building_near(x, z, 60.0, front).map(|b| {
                        let (bx, bz) = self.center_of(b);
                        (bx, bz, None)
                    })
                }
                _ => None,
            };
            let Some((tx, tz, foe)) = aim else { continue };
            let y = self.map.ground(x, z);
            self.people[i].heading = (tx - x).atan2(tz - z);
            if tank {
                self.people[i].cooldown = 9;
                let ty = self.map.ground(tx, tz) + if foe.is_some() { 0.5 } else { 4.0 };
                let from = [x, y + 2.4, z];
                self.fire_shell(from, [tx, ty, tz], mine);
                self.emit(Event::Shot, x, y + 2.4, z, tx, tz, 1.0);
            } else if let Some(j) = foe {
                self.people[i].cooldown = 1 + (self.rng.next() % 3) as u8;
                self.emit(Event::Shot, x, y + 1.4, z, tx, tz, 0.0);
                let dist = ((tx - x).powi(2) + (tz - z).powi(2)).sqrt();
                if self.rng.chance(0.4 * (1.0 - dist / 70.0)) {
                    let armour = if self.people[j].ride == Ride::Tank { 0.06 } else { 1.0 };
                    self.people[j].health -= self.rng.range(0.15, 0.5) * armour;
                    if self.people[j].health <= 0.0 {
                        self.kill(j);
                    }
                }
            }
        }
    }

    fn building_near(&mut self, x: f32, z: f32, range: f32, city: u16) -> Option<usize> {
        for _ in 0..8 {
            let (px, pz) = (x + self.rng.range(-range, range), z + self.rng.range(-range, range));
            let Some(i) = self.map.at(px, pz) else { continue };
            let b = self.map.building[i];
            if b != 0 && self.buildings[b as usize - 1].city == city && self.buildings[b as usize - 1].floors > 0 {
                return Some(b as usize - 1);
            }
        }
        None
    }

    fn sieges(&mut self, army: &[u32]) {
        let n = self.cities.len();
        let mut attack = vec![0i32; n];
        let mut defend = vec![0i32; n];
        let mut leader = vec![0u16; n];
        for &i in army {
            let c = &self.people[i as usize];
            let k = c.front.wrapping_sub(1) as usize;
            if k >= n || c.state != State::Army {
                continue;
            }
            let t = &self.cities[k];
            let d = (c.x / CELL - t.cx as f32).abs().max((c.z / CELL - t.cz as f32).abs());
            let Some(mine) = self.country_of(c.city) else { continue };
            if mine == t.country {
                defend[k] += (d < 16.0) as i32;
            } else if self.at_war(mine, t.country) && d < 16.0 {
                attack[k] += 1;
                leader[k] = mine + 1;
            }
            if self.at_war(mine, self.cities[k].country) && d < 60.0 {
                self.raise_alarm(k, 300);
            }
        }
        for k in 0..n {
            if attack[k] > defend[k] {
                self.cities[k].invader = leader[k];
                self.cities[k].capture += 0.02 * ((attack[k] - defend[k]) as f32 / 10.0).min(1.0);
                if self.cities[k].capture >= 1.0 {
                    self.capture_city(k, leader[k] - 1);
                }
            } else {
                self.cities[k].capture = (self.cities[k].capture - 0.02).max(0.0);
            }
        }
    }

    pub fn raise_alarm(&mut self, k: usize, ticks: u32) {
        let was = self.cities[k].alarm > self.tick;
        self.cities[k].alarm = self.cities[k].alarm.max(self.tick + ticks);
        if was {
            return;
        }
        let (x, z) = (self.cities[k].cx as f32 * CELL, self.cities[k].cz as f32 * CELL);
        self.emit(Event::Alarm, x, 0.0, z, k as f32, 0.0, 0.0);
        // People outdoors change their plans at once and run for shelter.
        for m in 0..self.movers.len() {
            let i = self.movers[m] as usize;
            let c = &self.people[i];
            if c.alive && c.state == State::Moving && c.city == k as u16 + 1 && c.act != Act::Shelter {
                self.people[i].goal = 0;
                self.take_cover(i, None);
            }
        }
    }

    // ---- air war ---------------------------------------------------------------------------

    fn hostile(&self, shooter: u16, country: u16) -> bool {
        shooter == NATURE || self.at_war(shooter, country)
    }

    pub fn launch(&mut self, kind: Shot, country: u16, from: [f32; 3], target: [f32; 3]) -> u32 {
        if self.projectiles.len() >= 2000 || !from.iter().chain(&target).all(|v| v.is_finite()) {
            return 0;
        }
        let id = self.next_projectile;
        self.next_projectile = self.next_projectile.wrapping_add(1).max(1);
        let vel = match kind {
            Shot::Bomb => [0.0, 0.0, 0.0],
            _ => [0.0, 3.0, 0.0],
        };
        let life = match kind {
            Shot::Interceptor => 90,
            Shot::Shell => 200,
            _ => 6000,
        };
        self.projectiles.push(Projectile { id, kind, country, pos: from, vel, target, chase: 0, life, shown: ([0.0; 3], 0) });
        if kind != Shot::Shell {
            self.emit(Event::Launch, from[0], from[1], from[2], kind as u8 as f32, id as f32, 0.0);
        }
        id
    }

    fn fire_shell(&mut self, from: [f32; 3], to: [f32; 3], country: u16) {
        let (dx, dz) = (to[0] - from[0], to[2] - from[2]);
        let t = ((dx * dx + dz * dz).sqrt() / 90.0).max(0.2);
        let id = self.launch(Shot::Shell, country, from, to);
        if id != 0 {
            let p = self.projectiles.last_mut().expect("just launched");
            p.vel = [dx / t, (to[1] - from[1]) / t + 4.9 * t, dz / t];
        }
    }

    fn update_drone_bases(&mut self) {
        if self.tick % 50 != 0 {
            return;
        }
        for i in 0..self.buildings.len() {
            let b = &self.buildings[i];
            if !b.alive || self.defs[b.kind as usize].role != Role::DroneBase || b.progress < 1.0 || b.on_duty == 0 {
                continue;
            }
            let Some(country) = self.country_of(b.city) else { continue };
            let k = b.city as usize - 1;
            if self.cities[k].stock[ARMS] < 2.0 || !self.rng.chance(0.08) {
                continue;
            }
            let foes: Vec<usize> =
                (0..self.cities.len()).filter(|&j| self.cities[j].alive && self.at_war(country, self.cities[j].country)).collect();
            if foes.is_empty() {
                continue;
            }
            let j = foes[self.rng.below(foes.len())];
            let list = &self.cities[j].buildings;
            let energy: Vec<u32> = list.iter().copied().filter(|&t| self.defs[self.buildings[t as usize].kind as usize].supply > 0.0).collect();
            let (x, z) = self.center_of(i);
            let y = self.buildings[i].y + 5.0;
            for s in 0..4 {
                let list = &self.cities[j].buildings;
                if list.is_empty() || self.cities[k].stock[ARMS] < 1.0 {
                    break;
                }
                let t = if !energy.is_empty() && self.rng.chance(0.5) {
                    energy[self.rng.below(energy.len())]
                } else {
                    list[self.rng.below(list.len())]
                } as usize;
                self.cities[k].stock[ARMS] -= 1.0;
                let (tx, tz) = self.center_of(t);
                let ty = self.buildings[t].y + self.buildings[t].floors as f32 * 1.5;
                self.launch(Shot::Drone, country, [x + s as f32 * 3.0, y, z], [tx, ty, tz]);
            }
        }
    }

    fn update_air_defense(&mut self) {
        if self.projectiles.is_empty() || self.tick % 5 != 0 {
            return;
        }
        let mut threats: Vec<(u32, u16, [f32; 3])> = self
            .projectiles
            .iter()
            .filter(|p| matches!(p.kind, Shot::Drone | Shot::Missile))
            .filter(|p| !self.projectiles.iter().any(|q| q.kind == Shot::Interceptor && q.chase == p.id))
            .map(|p| (p.id, p.country, p.pos))
            .collect();
        if self.tick % 10 == 0 {
            for k in 0..self.cities.len() {
                let c = &self.cities[k];
                let near = self.projectiles.iter().any(|p| {
                    matches!(p.kind, Shot::Drone | Shot::Missile)
                        && self.hostile(p.country, c.country)
                        && (p.target[0] / CELL - c.cx as f32).abs().max((p.target[2] / CELL - c.cz as f32).abs()) < 60.0
                });
                if near {
                    self.raise_alarm(k, 300);
                }
            }
        }
        if threats.is_empty() {
            return;
        }
        for i in 0..self.buildings.len() {
            let b = &self.buildings[i];
            let range = self.defs[b.kind as usize].range;
            if !b.alive || range <= 0.0 || b.progress < 1.0 {
                continue;
            }
            if b.cooldown > 0 {
                self.buildings[i].cooldown -= 1;
                continue;
            }
            let Some(country) = self.country_of(b.city) else { continue };
            let (x, z) = self.center_of(i);
            let y = b.y + 4.0;
            let seen = threats.iter().position(|t| {
                self.hostile(t.1, country) && (t.2[0] - x).powi(2) + (t.2[1] - y).powi(2) + (t.2[2] - z).powi(2) < range * range
            });
            if let Some(t) = seen {
                let (id, _, at) = threats.swap_remove(t);
                if self.launch(Shot::Interceptor, country, [x, y, z], at) != 0 {
                    self.projectiles.last_mut().expect("just launched").chase = id;
                    self.buildings[i].cooldown = 3;
                }
            }
        }
    }

    pub fn update_projectiles(&mut self) {
        if self.projectiles.is_empty() {
            return;
        }
        let mut list = std::mem::take(&mut self.projectiles);
        let mut gone: Vec<u32> = vec![];
        let mut blasts: Vec<([f32; 3], f32, f32)> = vec![];
        for k in 0..list.len() {
            let mut p = list[k].clone();
            if gone.contains(&p.id) {
                continue;
            }
            p.life = p.life.saturating_sub(1);
            let ground = self.map.ground(p.pos[0], p.pos[2]);
            let (radius, power, speed) = match p.kind {
                Shot::Drone => (9.0, 330.0, 5.0),
                Shot::Missile => (15.0, 560.0, 18.0),
                Shot::Shell => (5.0, 230.0, 0.0),
                Shot::Bomb => (20.0, 700.0, 0.0),
                Shot::Interceptor => (0.0, 0.0, 16.0),
            };
            let manual = self.pilot.filter(|(id, _)| *id == p.id && p.kind == Shot::Drone);
            match p.kind {
                Shot::Drone if manual.is_some() => {
                    // Same speed and inertia as autonomous flight. Neutral input brakes.
                    let (_, axes) = manual.unwrap();
                    let edge = self.map.size() - 0.1;
                    for a in 0..3 {
                        p.vel[a] += (axes[a] * speed * 10. - p.vel[a]) * 0.25;
                        let next = p.pos[a] + p.vel[a] * 0.1;
                        p.pos[a] = if a == 1 { next.min(250.) } else { next.clamp(0.1, edge) };
                        if p.pos[a] != next { p.vel[a] = 0.; }
                    }
                }
                Shot::Drone | Shot::Missile | Shot::Interceptor => {
                    let mut aim = p.target;
                    if p.kind == Shot::Interceptor {
                        match list.iter().find(|q| q.id == p.chase && !gone.contains(&q.id)) {
                            Some(q) => aim = q.pos,
                            None => p.life = 0,
                        }
                    } else {
                        let flat = ((aim[0] - p.pos[0]).powi(2) + (aim[2] - p.pos[2]).powi(2)).sqrt();
                        let dive = if p.kind == Shot::Drone { 90.0 } else { 160.0 };
                        if flat > dive {
                            aim[1] = ground.max(0.0) + if p.kind == Shot::Drone { 62.0 } else { 90.0 };
                            // Climb first, then cruise.
                            let k = 60.0 / flat;
                            aim[0] = p.pos[0] + (aim[0] - p.pos[0]) * k;
                            aim[2] = p.pos[2] + (aim[2] - p.pos[2]) * k;
                        }
                    }
                    let d = [aim[0] - p.pos[0], aim[1] - p.pos[1], aim[2] - p.pos[2]];
                    let len = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt().max(0.01);
                    let turn = if p.kind == Shot::Interceptor { 0.7 } else { 0.25 };
                    for a in 0..3 {
                        // Velocity is in metres per second, a tick lasts a tenth of it.
                        p.vel[a] += (d[a] / len * speed * 10.0 - p.vel[a]) * turn;
                        p.pos[a] += p.vel[a] * 0.1;
                    }
                    if p.kind == Shot::Interceptor {
                        if len < speed * 1.2 {
                            let target = list.iter().find(|q| q.id == p.chase).map(|q| q.kind);
                            let hit = self.rng.chance(if target == Some(Shot::Missile) { 0.55 } else { 0.8 });
                            if hit {
                                gone.push(p.chase);
                            }
                            gone.push(p.id);
                            self.emit(Event::Intercept, p.pos[0], p.pos[1], p.pos[2], hit as u8 as f32, p.chase as f32, 0.0);
                        } else if p.life == 0 {
                            gone.push(p.id);
                        }
                        list[k] = p;
                        continue;
                    }
                }
                Shot::Shell | Shot::Bomb => {
                    p.vel[1] -= 0.981;
                    for a in 0..3 {
                        p.pos[a] += p.vel[a] * 0.1;
                    }
                }
            }
            let ground = self.map.ground(p.pos[0], p.pos[2]);
            let roof = self.map.at(p.pos[0], p.pos[2]).map(|c| self.map.building[c]).filter(|&b| b != 0).map(|b| {
                let b = &self.buildings[b as usize - 1];
                b.y + b.floors as f32 * 3.0
            });
            let near = manual.is_none() && p.kind != Shot::Shell
                && p.kind != Shot::Bomb
                && (0..3).map(|a| (p.target[a] - p.pos[a]).powi(2)).sum::<f32>() < (speed * 0.7).powi(2);
            if p.pos[1] <= ground.max(0.0) || roof.is_some_and(|r| p.pos[1] < r) || near || p.life == 0 {
                p.pos[1] = p.pos[1].max(ground.max(0.0));
                blasts.push((p.pos, radius, power));
                gone.push(p.id);
            }
            list[k] = p;
        }
        list.retain(|p| !gone.contains(&p.id));
        // Nothing may be lost if an explosion launches something new.
        if self.pilot.is_some_and(|(id, _)| !list.iter().any(|p| p.id == id)) {
            self.pilot = None;
        }
        list.append(&mut self.projectiles);
        self.projectiles = list;
        for (at, radius, power) in blasts {
            self.explode(at[0], at[1], at[2], radius, power);
        }
    }
}
