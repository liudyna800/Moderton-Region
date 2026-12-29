use crate::catalog::{kind::*, *};
use crate::map::{terrain, CELL};
use crate::rng::hash;
use crate::types::*;
use crate::world::World;
use std::cmp::Reverse;
use std::collections::{BTreeSet, BinaryHeap};

/// Street grid pitch in cells.
const PX: i32 = 8;
const PZ: i32 = 8;

impl World {
    pub fn add_country(&mut self) -> Option<u16> {
        if self.countries.len() >= 60 {
            return None;
        }
        let seed = self.rng.next();
        let n = self.countries.len();
        let (tax, aggression) = (self.rng.range(0.08, 0.2), self.rng.f());
        for c in &mut self.countries {
            c.relations.push(self.rng.range(-30.0, 40.0));
            c.war.push(false);
        }
        let mut relations: Vec<f32> = self.countries.iter().map(|c| c.relations[n]).collect();
        relations.push(100.0);
        self.countries.push(Country {
            alive: true,
            seed,
            cash: 0.0,
            tax,
            capital: 0,
            president: 0,
            election: 0,
            aggression,
            exhaustion: 0.0,
            relations,
            war: vec![false; n + 1],
        });
        self.state_pays(n as u16, 0.0);
        Some(n as u16)
    }

    /// Founds a country together with its capital, or nothing when the place does not suit.
    pub fn settle_country(&mut self, x: i32, z: i32, people: u32) -> Option<u16> {
        if self.cities.len() >= 1000 || !self.block_ok(x, z, (0, 0), 0) {
            return None;
        }
        // Countries that never got a capital give their place away.
        let empty = self.countries.iter().position(|c| c.alive && c.capital == 0).map(|c| c as u16);
        let country = match empty {
            Some(c) => c,
            None => self.add_country()?,
        };
        self.found_city(country, x, z, people)
    }

    fn block_ok(&self, cx: i32, cz: i32, b: (i16, i16), city: u16) -> bool {
        let (x0, z0) = (cx + b.0 as i32 * PX, cz + b.1 as i32 * PZ);
        let mut land = 0;
        for z in z0 - 1..=z0 + PZ + 1 {
            for x in x0 - 1..=x0 + PX + 1 {
                let Some(i) = self.map.idx(x, z) else { return false };
                let k = self.map.kind[i];
                let owner = self.map.city[i];
                if k == terrain::DEEP || k == terrain::ROCK || k == terrain::SNOW || (owner != 0 && owner != city) {
                    return false;
                }
                land += (k > terrain::SHALLOW) as i32;
            }
        }
        land >= (PX + 3) * (PZ + 3) * 8 / 10
    }

    /// Adds one street block; the ground is graded towards the level of the city.
    fn add_block(&mut self, k: usize, b: (i16, i16)) {
        let (cx, cz, level) = (self.cities[k].cx, self.cities[k].cz, self.cities[k].level);
        let (x0, z0) = (cx + b.0 as i32 * PX, cz + b.1 as i32 * PZ);
        let w = self.map.n as i32 + 1;
        for z in z0..=z0 + PZ + 1 {
            for x in x0..=x0 + PX + 1 {
                let on_lot = [(0, 0), (-1, 0), (0, -1), (-1, -1)]
                    .iter()
                    .any(|(a, b)| self.map.idx(x + a, z + b).is_some_and(|i| self.map.building[i] != 0));
                if x < w && z < w && !on_lot {
                    let h = &mut self.map.height[(z * w + x) as usize];
                    *h = level + (*h - level) * 0.25;
                    *h = h.max(0.7);
                }
            }
        }
        for z in z0..=z0 + PZ {
            for x in x0..=x0 + PX {
                if let Some(i) = self.map.idx(x, z) {
                    self.map.city[i] = k as u16 + 1;
                    let edge = x == x0 || z == z0 || x == x0 + PX || z == z0 + PZ;
                    if edge {
                        self.set_road(i, true);
                    } else if self.map.is_water(i) || self.map.kind[i] == terrain::HILL {
                        self.map.kind[i] = terrain::GRASS;
                    }
                    // Lots that stay free become yards with trees.
                    if !edge && self.map.building[i] == 0 && self.map.kind[i] != terrain::SAND {
                        let tree = hash(i as u32 ^ self.cities[k].seed) % 3 == 0;
                        self.map.kind[i] = if tree { terrain::FOREST } else { terrain::GRASS };
                    }
                    self.map.touch(i);
                }
            }
        }
        self.cities[k].blocks.insert(b);
    }

    fn extend(&mut self, k: usize) -> bool {
        let c = &self.cities[k];
        let mut best: Option<(i32, (i16, i16))> = None;
        for &(bx, bz) in &c.blocks {
            for (dx, dz) in [(0, -1), (1, 0), (0, 1), (-1, 0)] {
                let b = (bx + dx, bz + dz);
                if c.blocks.contains(&b) {
                    continue;
                }
                let (px, pz) = (b.0 as i32 * PX, b.1 as i32 * PZ);
                let jitter = hash((b.0 as u32) << 16 ^ b.1 as u32 & 0xffff ^ c.seed) % 60;
                let cost = px * px + pz * pz + jitter as i32;
                if best.is_none_or(|(v, _)| cost < v) && self.block_ok(c.cx, c.cz, b, k as u16 + 1) {
                    best = Some((cost, b));
                }
            }
        }
        match best {
            Some((_, b)) => {
                self.add_block(k, b);
                true
            }
            None => false,
        }
    }

    /// Buildings keep a free cell around them; only small houses and shops may stand in a row.
    fn airy(&self, x: i32, z: i32, w: i32, d: i32) -> bool {
        let clear = |cx: i32, cz: i32| {
            self.map.idx(cx, cz).is_none_or(|i| match self.map.building[i] {
                0 => true,
                slot => w * d == 1 && self.buildings[slot as usize - 1].w * self.buildings[slot as usize - 1].d == 1,
            })
        };
        (x..x + w).all(|cx| clear(cx, z - 1) && clear(cx, z + d)) && (z..z + d).all(|cz| clear(x - 1, cz) && clear(x + w, cz))
    }

    /// Finds a lot; heavy industry prefers the outskirts, everything else the centre.
    fn find_lot(&self, k: usize, kind: u8) -> Option<(i32, i32)> {
        let c = &self.cities[k];
        let def = &self.defs[kind as usize];
        let (w, d) = (def.w as i32, def.d as i32);
        let far = matches!(kind, DUMP | CEMETERY | WAREHOUSE) || matches!(def.role, Role::ThermalPower | Role::NuclearPower | Role::AirDefense | Role::DroneBase | Role::Barracks)
            || def.role == Role::Producer && def.output as usize != SERVICE;
        let mut blocks: Vec<(i32, (i16, i16))> =
            c.blocks.iter().map(|&b| ((b.0 as i32 * PX).pow(2) + (b.1 as i32 * PZ).pow(2), b)).collect();
        blocks.sort_unstable();
        if far {
            blocks.reverse();
        }
        for (_, b) in blocks {
            let (x0, z0) = (c.cx + b.0 as i32 * PX + 1, c.cz + b.1 as i32 * PZ + 1);
            for z in [z0, z0 + PZ - 1 - d] {
                for x in x0..=x0 + PX - 1 - w {
                    if self.fits(x, z, w, d).is_some() && self.airy(x, z, w, d) {
                        return Some((x, z));
                    }
                }
            }
            if w == 1 && d == 1 {
                for z in z0 + 1..z0 + PZ - 2 {
                    for x in [x0, x0 + PX - 2] {
                        if self.fits(x, z, w, d).is_some() && self.airy(x, z, w, d) {
                            return Some((x, z));
                        }
                    }
                }
            }
        }
        None
    }

    /// The most wanted building kind, or None when the city is satisfied.
    fn wanted(&self, k: usize, people: f32, workers: f32) -> Option<u8> {
        let c = &self.cities[k];
        let mut n = [0f32; 256];
        let (mut housing, mut jobs, mut supply, mut demand) = (0.0, 0.0, 0.0, 0.0);
        for &i in &c.buildings {
            let b = &self.buildings[i as usize];
            let def = self.def(b);
            n[b.kind as usize] += 1.0;
            housing += def.housing as f32 * b.floors as f32 / def.floors.max(1) as f32;
            jobs += def.jobs as f32;
            supply += def.supply;
            demand += def.demand * 1.4;
        }
        if self.frontier {
            if housing < people.min(20.0) { return Some(HOUSE); }
            if n[WAREHOUSE as usize] == 0.0 { return Some(WAREHOUSE); }
            if n[FARM as usize] == 0.0 { return Some(FARM); }
            if n[SHOP as usize] == 0.0 { return Some(SHOP); }
        }
        if demand > supply * 0.85 {
            return Some(if demand > 14_000.0 { NPP } else { CHP });
        }
        if n[CITY_HALL as usize] < 1.0 {
            return Some(CITY_HALL);
        }
        // Plan one arrival group ahead. Looking only at current
        // residents lets a full settlement stop creating jobs until
        // after its next housing project, or vice versa.
        let arrivals = if self.frontier { Self::arrival_group(c.stats.people) as f32 } else { 0. };
        if housing < (people + arrivals) * 1.08 + 4.0 {
            let baseline = match people as u32 {
                0..=250 => HOUSE,
                251..=2500 if hash(c.buildings.len() as u32) % 3 != 0 => APARTMENT,
                0..=2500 => HOUSE,
                _ if hash(c.buildings.len() as u32) % 3 == 0 => APARTMENT,
                _ => TOWER,
            };
            if !has_housing_catalog(&self.defs) { return Some(baseline); }
            // Preserve the established density mix, but make each district
            // choose a varied set of residential floorplans and appearances.
            // No extra population or construction slots are allocated.
            let sample=hash(c.seed ^ (c.buildings.len() as u32).wrapping_mul(0x9e3779b9));
            let options:&[u8]=match baseline {
                HOUSE=>&[HOUSE,COTTAGE,DUPLEX,TOWNHOUSE],
                APARTMENT if people>=800. && sample%13==0 =>&[PANEL_TWELVE,COMPLEX_TOWER,POINT_TOWER,PANORAMA],
                APARTMENT=>&[APARTMENT,BRICK_LOWRISE,PANEL_FIVE,PANEL_NINE,COURTYARD_HOME,MODERN_COMPLEX],
                _=>&[TOWER,PANEL_TWELVE,COMPLEX_TOWER,POINT_TOWER,PANORAMA],
            };
            return Some(options[((sample>>8) as usize)%options.len()]);
        }
        // A small town needs a first response network before extra offices.
        for (kind, threshold, per) in [
            (BUILDERS, 12.0, 1500.0), (WAREHOUSE, 12.0, 1800.0), (FIRE, 30.0, 1300.0), (HOSPITAL, 45.0, 1100.0),
            (DUMP, 50.0, 2400.0), (POLICE, 70.0, 1500.0), (CEMETERY, 80.0, 5000.0), (FUNERAL, 80.0, 3000.0),
        ] {
            if people >= threshold && n[kind as usize] < (people / per).ceil() { return Some(kind); }
        }
        if self.frontier {
            // Each staffed warehouse supports four concurrent deliveries.
            // Allow a new depot when the active site limit outgrows them.
            if n[WAREHOUSE as usize] * 4.0 < Self::site_limit(c.stats.people) as f32 {
                return Some(WAREHOUSE);
            }
            if jobs < workers + arrivals {
                return Some(if n[OFFICE as usize] <= n[FACTORY as usize] * 1.5 { OFFICE } else { FACTORY });
            }
        }
        let capital = self.countries[c.country as usize].capital == k as u16 + 1;
        let quota: [(u8, f32); 18] = [
            (FARM, people / 105.0 + 0.6),
            (SHOP, people / 90.0 + 0.8),
            (BUILDERS, people / 900.0 + 0.7),
            (MINE, people / 700.0 + 0.7),
            (RESTAURANT, people / 130.0),
            (SCHOOL, people / 450.0 + 0.5),
            (HOSPITAL, people / 700.0 + 0.4),
            (GOVERNMENT, capital as u8 as f32),
            (PARK, people / 170.0),
            (FIRE, people / 900.0 + 0.3),
            (POLICE, people / 1100.0 + 0.2),
            (BARRACKS, people / 1000.0 + 0.3),
            (AIR_DEFENSE, people / 600.0 + 0.2),
            (FACTORY, people / 420.0 + 0.2),
            (ARMS_FACTORY, people / 2000.0),
            (DRONE_BASE, people / 1500.0 + 0.1),
            (OFFICE, people / 500.0),
            (OFFICE, 0.0),
        ];
        for (kind, want) in quota {
            if n[kind as usize] + 1.0 <= want {
                return Some(kind);
            }
        }
        (jobs < workers * 1.05).then(|| if n[OFFICE as usize] <= n[FACTORY as usize] * 1.5 { OFFICE } else { FACTORY })
    }

    fn build(&mut self, k: usize, kind: u8, progress: f32) -> Option<Handle> {
        for _ in 0..12 {
            if let Some((x, z)) = self.find_lot(k, kind) {
                return self.place(kind, x, z, k as u16 + 1, progress);
            }
            if !self.extend(k) {
                return None;
            }
        }
        None
    }

    /// Prefer space for several blocks, and fall back to one on small islands.
    pub fn starting_site(&mut self) -> Option<usize> {
        let probe = self.rng.clone();
        let site = self.city_site(0);
        self.rng = probe;
        if let Some((x,z)) = site {
            let i = self.map.idx(x+PX/2,z+PZ/2)?;
            if !self.map.is_water(i) { return Some(i); }
        }
        let n = self.map.n as i32;
        for z in 1..n-PZ-1 {
            for x in 1..n-PX-1 {
                let i = self.map.idx(x+PX/2,z+PZ/2)?;
                if !self.map.is_water(i) && self.block_ok(x,z,(0,0),0) { return Some(i); }
            }
        }
        None
    }

    /// A tap inside a town adds residents. Else find a first block containing
    /// the tap, before issuing a charter so rejected taps leave no empty state.
    pub fn pioneers(&mut self, x: i32, z: i32, count: u32) -> Option<usize> {
        let cell = self.map.idx(x, z)?;
        let id = self.map.city[cell];
        if self.population.saturating_add(count) > self.cfg.max_people || self.map.is_water(cell) {
            return None;
        }
        if id != 0 {
            let k = id as usize - 1;
            if !self.cities.get(k)?.alive { return None; }
            self.arrivals(k, count);
            self.refresh_stats();
            return Some(k);
        }
        if self.cities.len() >= 1000 { return None; }
        let (a, b) = (0..=PX).flat_map(|i| (0..=PZ).map(move |j| (x-i, z-j)))
            .filter(|&(a,b)| self.block_ok(a,b,(0,0),0))
            .min_by_key(|&(a,b)| (x-a-PX/2).pow(2) + (z-b-PZ/2).pow(2))?;
        let owner = self.cities.iter().filter(|c| c.alive && self.countries[c.country as usize].alive)
            .min_by_key(|c| (c.cx-x).pow(2)+(c.cz-z).pow(2)).map(|c| c.country);
        match owner {
            Some(c) => self.found_city(c, a, b, count),
            None => self.settle_country(a, b, count),
        }
        .map(|id| id as usize - 1)
    }

    fn arrivals(&mut self, k: usize, count: u32) {
        for _ in 0..count {
            let family = self.rng.next();
            let age = self.rng.range(19.0, 42.0);
            let Some(i) = self.spawn(k as u16 + 1, age, family & 1 != 0, family) else { break };
            let c = &self.cities[k];
            self.people[i].x += (family % PX as u32) as f32 * CELL;
            self.people[i].money = self.state_pays(c.country, 150.0);
            self.find_home(i);
            self.find_job(i);
        }
    }

    /// Founds a city with streets, buildings, companies and families.
    pub fn found_city(&mut self, country: u16, x: i32, z: i32, people: u32) -> Option<u16> {
        self.countries.get(country as usize).filter(|c| c.alive)?;
        if self.cities.len() >= 1000 || !self.block_ok(x, z, (0, 0), 0) {
            return None;
        }
        let k = self.cities.len();
        let level = self.map.cell_height(self.map.idx(x, z)?).max(1.0);
        let seed = self.rng.next();
        let day = self.day();
        self.cities.push(City {
            alive: true,
            seed,
            country,
            cx: x,
            cz: z,
            level,
            cash: 0.0,
            market: 0.0,
            stock: [people as f32 * 24.0, people as f32 * 2.0, 400.0 + people as f32, people as f32 * 3.0, 40.0, people as f32],
            price: BASE_PRICE,
            mayor: 0,
            election: day,
            blocks: BTreeSet::new(),
            buildings: vec![],
            alarm: 0,
            capture: 0.0,
            invader: 0,
            stats: CityStats::default(),
        });
        let id = k as u16 + 1;
        if self.countries[country as usize].capital == 0 {
            self.countries[country as usize].capital = id;
            self.countries[country as usize].election = day;
        }
        let start = self.state_pays(country, people as f64 * 250.0 + 5000.0);
        self.cities[k].cash = start * 0.5;
        self.cities[k].market = start * 0.5;
        self.add_block(k, (0, 0));
        if self.frontier {
            self.cities[k].stock[MATERIALS] += 1100.0;
            self.build(k, HOUSE, 0.02);
            self.build(k, BUILDERS, 0.02);
            self.roads.rebuild(&self.map);
            self.join_roads(k);
            self.arrivals(k, people);
            self.refresh_stats();
            self.emit(Event::CityFounded, x as f32 * CELL, level, z as f32 * CELL, k as f32, country as f32, people as f32);
            return Some(id);
        }
        for _ in 0..people as usize + 200 {
            let Some(kind) = self.wanted(k, people as f32, people as f32 * 0.6) else { break };
            if self.build(k, kind, 1.0).is_none() {
                break;
            }
        }
        self.roads.rebuild(&self.map);
        self.join_roads(k);
        self.refresh_stats();
        self.settle(k, people);
        for i in self.cities[k].buildings.clone() {
            self.open_business(i as usize);
        }
        self.refresh_stats();
        for i in 0..self.people.len() {
            let age = self.age(&self.people[i]);
            if self.people[i].alive && self.people[i].city == id && (18.0..65.0).contains(&age) {
                self.find_job(i);
                if i % 512 == 511 {
                    self.refresh_stats();
                }
            }
        }
        let (px, pz) = ((x as f32 + 0.5) * CELL, (z as f32 + 0.5) * CELL);
        self.emit(Event::CityFounded, px, level, pz, k as f32, country as f32, people as f32);
        Some(id)
    }

    fn settle(&mut self, k: usize, people: u32) {
        let id = k as u16 + 1;
        let mut homes: Vec<Handle> = self.cities[k].stats.open_homes.clone();
        homes.dedup();
        let mut placed = 0;
        let mut at = 0;
        while placed < people && at < homes.len() {
            let family = self.rng.next();
            let age = self.rng.range(20.0, 72.0);
            let single = self.rng.chance(0.25);
            let mut group = vec![(age, self.rng.chance(0.5), 0u8)];
            if !single {
                let male = !group[0].1;
                let other = (age + self.rng.range(-4.0, 4.0)).max(18.0);
                group.push((other, male, 1));
                for _ in 0..self.rng.below(4) {
                    let child = age.min(other) - self.rng.range(20.0, 36.0);
                    if child >= 0.0 && child < 20.0 {
                        group.push((child, self.rng.chance(0.5), 2));
                    }
                }
            }
            let mut ids: Vec<usize> = vec![];
            for (age, male, part) in group {
                if placed >= people {
                    break;
                }
                while at < homes.len() && !self.has_room(homes[at]) {
                    at += 1;
                }
                let Some(&home) = homes.get(at) else { break };
                let Some(i) = self.spawn(id, age, male, family) else { return };
                placed += 1;
                self.people[i].home = home;
                self.b_mut(home).expect("home").residents += 1;
                if age >= 18.0 {
                    let money = self.state_pays(self.cities[k].country, 150.0);
                    self.people[i].money = money;
                }
                if part == 1 {
                    let (a, b) = (self.ph(ids[0]), self.ph(i));
                    self.people[ids[0]].spouse = b;
                    self.people[i].spouse = a;
                } else if part == 2 {
                    for &p in ids.iter().take(2) {
                        let h = self.ph(p);
                        if self.people[p].male {
                            self.people[i].father = h;
                        } else {
                            self.people[i].mother = h;
                        }
                        self.people[p].children += 1;
                    }
                }
                ids.push(i);
                let door = self.b(home).expect("home").door;
                self.movers.pop();
                (self.people[i].x, self.people[i].z) = door;
                let ticks = self.rng.below(900) as u32 + 1;
                self.put_inside(i, home, Act::Home, ticks);
            }
        }
    }

    /// Opens a company in a vacant commercial building, owned by a resident.
    fn open_business(&mut self, i: usize) {
        let b = &self.buildings[i];
        if !b.alive || b.company != 0 || b.progress < 1.0 || self.def(b).public || self.def(b).jobs == 0 {
            return;
        }
        let (city, kind) = (b.city, b.kind);
        // A healthy company of the same trade expands, otherwise somebody starts a new one.
        let rich = self.companies.iter().position(|c| {
            c.alive && c.city == city && c.kind == kind && c.buildings.len() < 6 && c.cash > c.buildings.len() as f64 * 9000.0 + 9000.0
        });
        if let Some(id) = rich {
            let h = self.bh(i);
            self.companies[id].buildings.push(h);
            self.buildings[i].company = id as u16 + 1;
            return;
        }
        let mut owner = 0;
        let mut best = -1.0;
        for _ in 0..24 {
            let k = self.rng.below(self.people.len());
            let Some(p) = self.people.get(k) else { break };
            if p.alive && p.state != State::Corpse && p.city == city && self.age(p) >= 21.0 && p.money > best {
                best = p.money;
                owner = self.ph(k);
            }
        }
        self.found_company(i, owner);
    }

    /// Highway to the nearest city: cheapest way over the terrain, bridges cost extra.
    fn join_roads(&mut self, k: usize) {
        let (cx, cz) = (self.cities[k].cx, self.cities[k].cz);
        let other = (0..self.cities.len())
            .filter(|&j| j != k && self.cities[j].alive)
            .min_by_key(|&j| (self.cities[j].cx - cx).pow(2) + (self.cities[j].cz - cz).pow(2));
        let Some(other) = other else { return };
        let (Some(from), Some(to)) = (self.map.idx(cx, cz), self.map.idx(self.cities[other].cx, self.cities[other].cz)) else {
            return;
        };
        if self.roads.net[from] == self.roads.net[to] {
            return;
        }
        let n = self.map.kind.len();
        let mut cost = vec![u32::MAX; n];
        let mut prev = vec![u32::MAX; n];
        let mut heap = BinaryHeap::from([Reverse((0u32, from as u32))]);
        cost[from] = 0;
        while let Some(Reverse((c, i))) = heap.pop() {
            let i = i as usize;
            if i == to {
                break;
            }
            if c > cost[i] {
                continue;
            }
            for d in 0..4 {
                let Some(j) = self.map.step(i, d) else { continue };
                if self.map.building[j] != 0 {
                    continue;
                }
                let slope = (self.map.cell_height(i) - self.map.cell_height(j)).abs();
                let step = if self.map.road[j] {
                    1
                } else {
                    // Turning costs a little so highways stay straight.
                    let turn = prev[i] != u32::MAX && self.map.step(prev[i] as usize, d) != Some(i);
                    let ground = match self.map.kind[j] {
                        terrain::DEEP => 60,
                        terrain::SHALLOW => 24,
                        terrain::ROCK | terrain::SNOW => 30,
                        _ => 6,
                    };
                    ground + (slope * 6.0) as u32 + turn as u32 * 4
                };
                if c + step < cost[j] {
                    cost[j] = c + step;
                    prev[j] = i as u32;
                    heap.push(Reverse((c + step, j as u32)));
                }
            }
        }
        let mut i = to;
        while prev[i] != u32::MAX {
            self.set_road(i, true);
            i = prev[i] as usize;
        }
        self.roads.rebuild(&self.map);
    }

    // ---- running cities --------------------------------------------------------------------

    pub fn refresh_stats(&mut self) {
        let mut stats: Vec<CityStats> = self
            .cities
            .iter()
            .map(|c| CityStats { demand: c.stats.demand, supply: c.stats.supply, dark: c.stats.dark, ..Default::default() })
            .collect();
        for c in &self.people {
            if !c.alive || c.state == State::Corpse {
                continue;
            }
            let age = self.age(c);
            if let Some(s) = stats.get_mut(c.city.wrapping_sub(1) as usize) {
                s.people += 1;
                s.mood += c.joy;
                s.sick += (c.health < 0.5) as u32;
                s.homeless += (c.home == 0) as u32;
                if (18.0..65.0).contains(&age) {
                    s.adults += 1;
                    s.jobless += (c.job == 0) as u32;
                }
            }
        }
        for (k, s) in stats.iter_mut().enumerate() {
            s.mood /= s.people.max(1) as f32;
            for &i in &self.cities[k].buildings {
                let b = &self.buildings[i as usize];
                let def = self.def(b);
                let h = self.bh(i as usize);
                if b.progress < 1.0 {
                    continue;
                }
                s.housing += def.housing as u32 * b.floors as u32 / def.floors.max(1) as u32;
                s.jobs += def.jobs as u32;
                if self.has_room(h) {
                    s.open_homes.push(h);
                }
                if b.workers < def.jobs && (def.public || b.company != 0) {
                    s.open_jobs.push(h);
                }
            }
        }
        for (c, s) in self.cities.iter_mut().zip(stats) {
            c.stats = s;
        }
    }

    fn arrival_group(population: u32) -> u32 { 4 + population / 18 }
    fn site_limit(population: u32) -> usize { 3 + population as usize / 600 }

    pub fn update_cities(&mut self) {
        if self.tick % 100 == 0 {
            self.refresh_stats();
            self.repair_roads();
            for k in 0..self.cities.len() {
                if self.cities[k].alive {
                    self.construct(k);
                    if self.frontier && self.cfg.auto_growth && self.tick % 3600 == 0 && self.cities[k].alarm < self.tick {
                        let s = &self.cities[k].stats;
                        let space = s.housing.saturating_sub(s.people);
                        if s.people > 0 && space > 0 && s.jobs > s.adults && !s.open_homes.is_empty() {
                            self.settle(k, space.min(Self::arrival_group(s.people)));
                        }
                    }
                }
            }
        }
        let n = self.cities.len();
        if n > 0 && self.cfg.auto_growth {
            let k = self.tick as usize % n.max(60);
            if k < n && self.cities[k].alive && self.cities[k].alarm < self.tick {
                self.grow(k);
            }
        }
        let day_tick = self.tick % self.cfg.day_ticks;
        if n > 0 && day_tick == 0 {
            for k in 0..n {
                if self.cities[k].alive {
                    self.market_day(k);
                    // Demolition waste remains until a truck collects it.
                }
            }
            self.trade_day();
            self.migrate();
        }
        let hour_ticks = self.hour_ticks();
        if n > 0 && [9, 12, 15, 18].iter().any(|&h| day_tick == h * hour_ticks) {
            self.vehicle_market(day_tick == 9 * hour_ticks);
        }
        // Companies close their books spread over the day.
        let total = self.companies.len();
        let span = self.cfg.day_ticks as usize;
        let mut id = day_tick as usize;
        while id < total {
            self.company_day(id);
            id += span;
        }
    }

    fn construct(&mut self, k: usize) {
        let speed = 100.0 / (self.hour_ticks() as f32 * 14.0);
        if crate::destruction::AUTO_REPAIR && self.cities[k].alarm < self.tick && !self.glazing.is_empty() {
            self.send_glaziers(k);
        }
        for i in self.cities[k].buildings.clone() {
            let i = i as usize;
            if self.buildings[i].progress < 1.0 {
                let limit = self.supplied(i).min(1.0);
                if self.buildings[i].progress >= limit { continue; }
                let speed = if self.frontier {
                    let b = &self.buildings[i];
                    if self.cities[k].stats.adults == 0 || b.fire > 0.0 || self.cities[k].alarm > self.tick { continue; }
                    // Local crews do groundwork; people on site accelerate it.
                    let hours = 2.0 + b.floors as f32 * 0.8 + self.def(b).cost * 0.012;
                    let crew = 0.65 + b.occupants.min(6) as f32 * 0.25;
                    speed * 14.0 * crew / hours
                } else { speed };
                let before = (self.buildings[i].progress * 8.0) as u32;
                self.buildings[i].progress = (self.buildings[i].progress + speed).min(limit);
                if self.buildings[i].progress>=1.0 { self.finish_delivery(i); }
                if (self.buildings[i].progress * 8.0) as u32 != before {
                    self.changed.insert(i as u32);
                }
            } else if self.buildings[i].company == 0 && !self.def(&self.buildings[i]).public && self.def(&self.buildings[i]).jobs > 0 {
                if self.rng.chance(0.05) {
                    self.open_business(i);
                }
            }
        }
    }

    /// Distribute public parking on unused parcels before registering the starting fleet.
    pub(crate) fn seed_parking(&mut self, k: usize, people: u32) {
        if people < 45 { return; }
        let kind = self.motor_kind(crate::traffic::PARKING);
        if self.defs.get(kind as usize).is_none_or(|d| d.style != crate::traffic::PARKING) {
            return;
        }
        let (cx, cz) = (self.cities[k].cx, self.cities[k].cz);
        let blocks: Vec<_> = self.cities[k].blocks.iter().copied().collect();
        for (bx, bz) in blocks {
            let (x0, z0) = (cx + bx as i32 * PX + 1, cz + bz as i32 * PZ + 1);
            let center = |p: i32, q: i32| (p - (x0 + 2)).abs() + (q - (z0 + 2)).abs();
            for _ in 0..2 {
                let lot = (z0..=z0 + PZ - 3).flat_map(|z| (x0..=x0 + PX - 3).map(move |x| (x, z)))
                    .filter(|&(x, z)| self.fits(x, z, 2, 2).is_some())
                    .min_by_key(|&(x, z)| center(x, z));
                if let Some((x, z)) = lot {
                    self.place(kind, x, z, k as u16 + 1, 1.0);
                }
            }
        }

    }

    fn transport_needed(&self, k: usize, people: f32) -> Option<u8> {
        // New settlements use their first construction slots for housing and basic services.
        if self.frontier && people < 2800.0 {
            return None;
        }
        let count = |kind| self.cities[k].buildings.iter().filter(|&&i| self.buildings[i as usize].kind == kind).count();
        for (style, minimum, ratio) in [
            (crate::traffic::PARKING, 90.0, 55.0),
            (crate::traffic::FACTORY, 180.0, 2200.0),
            (crate::traffic::DEALER, 160.0, 1000.0),
        ] {
            let kind = self.motor_kind(style);
            if self.defs.get(kind as usize).is_some_and(|d| d.style == style) && people >= minimum && (count(kind) as f32) < (people / ratio).ceil() {
                return Some(kind);
            }
        }
        None
    }

    fn grow(&mut self, k: usize) {
        let s = &self.cities[k].stats;
        let (people, adults) = (s.people as f32, s.adults as f32);
        if people < 1.0 {
            return;
        }
        if self.frontier {
            // Local gathering supplements materials produced by builders.
            let stock = &mut self.cities[k].stock[MATERIALS];
            *stock += (adults * 0.025).min(12.0).min((1800.0 - *stock).max(0.0));
        }
        let building = self.cities[k].buildings.iter().filter(|&&i| self.buildings[i as usize].progress < 1.0).count();
        if building >= Self::site_limit(self.cities[k].stats.people) {
            return;
        }
        let normal = self.wanted(k, people * 1.03, adults);
        let transport = self.transport_needed(k, people);
        let kind = match (normal, transport) {
            (Some(OFFICE | FACTORY), Some(transport)) | (None, Some(transport)) => transport,
            (Some(kind), _) => kind,
            (None, None) => return,
        };
        let cost = self.defs[kind as usize].cost;
        if self.cities[k].stock[MATERIALS] >= cost && self.build(k, kind, 0.02).is_some() {
            self.pay_construction(k, cost);
        }
    }

    /// People without a home or a job move to a city of their country that has both.
    fn migrate(&mut self) {
        for i in 0..self.people.len() {
            let c = &self.people[i];
            if !c.alive || matches!(c.state, State::Corpse | State::Army | State::Transit | State::Duty | State::Hurt) || c.rank != Rank::None {
                continue;
            }
            let lost = c.home == 0 || c.job == 0 && self.age(c) < 60.0 && self.age(c) >= 18.0;
            if !lost || !self.rng.chance(0.05) {
                continue;
            }
            let from = self.people[i].city;
            let Some(country) = self.cities.get(from.wrapping_sub(1) as usize).map(|c| c.country) else { continue };
            let to = (0..self.cities.len()).find_map(|k| {
                let c = &self.cities[k];
                let city = k as u16 + 1;
                if city == from || !c.alive || c.country != country || c.stats.open_homes.len() <= 1 || c.stats.open_jobs.len() <= 1 {
                    return None;
                }
                // The availability snapshot is shared by all residents;
                // earlier moves may have taken its last actual room.
                let vacancy = c.stats.open_homes.iter().copied().find(|&h| {
                    self.b(h).is_some_and(|b| b.city == city) && self.has_room(h)
                })?;
                Some((k, vacancy))
            });
            if let Some((k, vacancy)) = to {
                self.leave_home(i);
                self.quit_job(i);
                self.people[i].city = k as u16 + 1;
                self.find_home(i);
                // Preserve ordinary family-first selection. If all four
                // sampled homes were full, use the confirmed vacant home.
                if self.people[i].home == 0 {
                    self.people[i].home = vacancy;
                    self.b_mut(vacancy).expect("checked vacancy").residents += 1;
                }
                self.find_job(i);
            }
        }
    }

    fn repair_roads(&mut self) {
        let ready: Vec<u32> = self.road_repairs.iter().filter(|(_, &t)| t <= self.tick).map(|(&c, _)| c).collect();
        for c in ready {
            self.road_repairs.remove(&c);
            self.set_road(c as usize, true);
        }
    }

    /// Picks a dry, flat spot for a new city, as far from the others as possible.
    pub fn city_site(&mut self, spacing: i32) -> Option<(i32, i32)> {
        let n = self.map.n as i32;
        let mut best: Option<(i32, i32, i32)> = None;
        for _ in 0..600 {
            let (x, z) = (24 + self.rng.below((n - 48) as usize) as i32, 24 + self.rng.below((n - 48) as usize) as i32);
            let near = self.cities.iter().map(|c| (c.cx - x).abs().max((c.cz - z).abs())).min().unwrap_or(n);
            if near < spacing {
                continue;
            }
            let room = (-2..=2)
                .flat_map(|a| (-2..=2).map(move |b| (a, b)))
                .filter(|&b| self.block_ok(x, z, b, 0))
                .count() as i32;
            let score = room * 8 + near.min(80);
            if room >= 14 && self.block_ok(x, z, (0, 0), 0) && best.is_none_or(|(s, _, _)| score > s) {
                best = Some((score, x, z));
            }
        }
        best.map(|(_, x, z)| (x, z))
    }

    /// Ready-made world: countries with several cities each.
    pub fn populate(&mut self, countries: u32, cities: u32, people: u32) -> u32 {
        let first_city = self.cities.len();
        let first_person = self.people.len();
        let first = self.countries.len();
        for _ in 0..countries {
            self.add_country();
        }
        let last = self.countries.len();
        let mut made = 0;
        for _ in 0..cities {
            for c in first..last {
                if let Some((x, z)) = [48, 40, 30].into_iter().find_map(|gap| self.city_site(gap)) {
                    made += self.found_city(c as u16, x, z, people).is_some() as u32;
                }
            }
        }
        if !self.frontier {
            for k in first_city..self.cities.len() {
                self.seed_parking(k, people);
            }
            self.import_cars(first_person);
        }
        made
    }
}

#[cfg(test)]
mod civilian_migration82_tests {
    use super::*;

    #[test]
    fn migration_retains_current_house_when_cached_destination_vacancies_are_full() {
        let mut w=World::new(128,93);
        w.map.kind.fill(terrain::GRASS);
        w.map.height.fill(4.0);
        let country=w.add_country().unwrap();
        assert_eq!(w.found_city(country,32,32,0),Some(1));
        assert_eq!(w.found_city(country,88,88,0),Some(2));
        w.cfg.auto_growth=false;
        w.cfg.auto_war=false;
        w.draw_road(12,20,36,20);
        w.draw_road(60,70,112,70);
        let old=w.place(HOUSE,20,21,2,1.).unwrap();
        let homes=[w.place(HOUSE,68,71,2,1.).unwrap(),w.place(HOUSE,76,71,2,1.).unwrap()];
        let jobs=[w.place(OFFICE,84,71,2,1.).unwrap(),w.place(OFFICE,96,71,2,1.).unwrap()];
        for h in jobs { w.found_company(slot(h),0); }
        let adult=w.spawn(1,35.,true,3).unwrap();
        w.people[adult].home=old;
        w.b_mut(old).unwrap().residents=1;
        // The city's cached lists have not been refreshed since its homes
        // filled during ordinary admissions.
        w.cities[1].stats.open_homes=homes.to_vec();
        w.cities[1].stats.open_jobs=jobs.to_vec();
        for h in homes {
            let b=w.b(h).unwrap();
            let d=w.def(b);
            let cap=d.housing as u32*b.floors as u32/d.floors.max(1) as u32;
            w.b_mut(h).unwrap().residents=cap as u16;
        }
        for _ in 0..256 { w.migrate(); }
        assert_eq!(w.people[adult].city,1,"don't migrate to a full destination");
        assert_eq!(w.people[adult].home,old);
        assert_eq!(w.b(old).unwrap().residents,1);
        // Release one real home. Migration is now allowed, even if
        // the other listed vacancy still contains no available room.
        w.b_mut(homes[1]).unwrap().residents-=1;
        for _ in 0..256 { w.migrate(); }
        assert_eq!(w.people[adult].city,2);
        assert_eq!(w.people[adult].home,homes[1]);
        assert_eq!(w.b(old).unwrap().residents,0);
        let loaded=World::load(&w.save()).unwrap();
        assert_eq!(loaded.people[adult].home,homes[1]);
    }

    #[test]
    fn homeless_children_and_retirees_relocate_without_taking_jobs() {
        let mut w=World::new(128,82);
        w.map.kind.fill(terrain::GRASS);
        w.map.height.fill(4.0);
        let country=w.add_country().unwrap();
        assert_eq!(w.found_city(country,32,32,0),Some(1));
        assert_eq!(w.found_city(country,88,88,0),Some(2));
        w.cfg.auto_growth=false;
        w.cfg.auto_war=false;
        w.draw_road(60,70,112,70);
        let home1=w.place(HOUSE,68,71,2,1.).unwrap();
        let home2=w.place(HOUSE,76,71,2,1.).unwrap();
        let work1=w.place(OFFICE,84,71,2,1.).unwrap();
        let work2=w.place(OFFICE,96,71,2,1.).unwrap();
        for h in [work1,work2] { w.found_company(slot(h),0); }
        w.cities[0].stats.open_homes.clear();
        w.cities[0].stats.open_jobs.clear();
        w.cities[1].stats.open_homes=vec![home1,home2];
        w.cities[1].stats.open_jobs=vec![work1,work2];
        let child=w.spawn(1,10.,false,1).unwrap();
        let retiree=w.spawn(1,70.,true,2).unwrap();
        let adult=w.spawn(1,35.,true,3).unwrap();
        // All three have no home. Run the ordinary migration method until
        // deterministic daily sampling has considered every one of them.
        for _ in 0..256 { w.migrate(); }
        for i in [child,retiree,adult] {
            assert_eq!(w.people[i].city,2);
            assert!([home1,home2].contains(&w.people[i].home));
        }
        assert_eq!(w.people[child].job,0,"a child must not be employed by the new city's office");
        assert_eq!(w.people[retiree].job,0,"a retiree must not be re-employed by relocation");
        assert!([work1,work2].contains(&w.people[adult].job));
        assert_eq!(w.b(work1).unwrap().workers+w.b(work2).unwrap().workers,1);
        let loaded=World::load(&w.save()).unwrap();
        for i in [child,retiree,adult] {
            assert_eq!(loaded.people[i].city,w.people[i].city);
            assert_eq!(loaded.people[i].home,w.people[i].home);
            assert_eq!(loaded.people[i].job,w.people[i].job);
        }
        assert_eq!(loaded.b(work1).unwrap().workers+loaded.b(work2).unwrap().workers,1);
    }
}

#[cfg(test)]
mod frontier_capacity94_tests {
    use super::*;
    #[test]
    fn frontier_plans_housing_before_next_arrival_group() {
        let mut w=World::new(128,93);
        w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.0);
        let country=w.add_country().unwrap();w.frontier=true;
        w.found_city(country,64,64,0).unwrap();
        for kind in [HOUSE,HOUSE,HOUSE,HOUSE,HOUSE,HOUSE,HOUSE,HOUSE,WAREHOUSE,FARM,SHOP,CITY_HALL] {
            assert!(w.build(0,kind,1.0).is_some());
        }
        // Isolate housing choice from the independent utilities decision.
        for def in &mut w.defs {def.demand=0.0;}
        let housing:f32=w.cities[0].buildings.iter().map(|&i|{
            let b=&w.buildings[i as usize];let d=w.def(b);
            d.housing as f32*b.floors as f32/d.floors.max(1) as f32
        }).sum();
        let people=(housing-4.0)/1.08-0.1;
        assert!(people>=20.0);w.cities[0].stats.people=people as u32;
        let next=w.wanted(0,people,people*0.6).unwrap();
        assert_eq!(w.defs[next as usize].role,Role::Home,"build homes in advance of admitted settlers");
    }
}
