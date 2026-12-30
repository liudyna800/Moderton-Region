use crate::map::CELL;
use crate::catalog::*;
use crate::rng::hash;
use crate::types::*;
use crate::world::World;

const CORE_LIMIT: f32 = 1200.0;

impl World {
    /// Power grid, once per second of simulated time. Cables follow the streets, so a network
    /// is a connected piece of road; a crater in the only street cuts everything behind it off.
    pub fn update_power(&mut self) {
        let nets = self.roads.nets + 1;
        let mut supply = vec![0.0f32; nets];
        let mut demand = vec![0.0f32; nets];
        let mut made = vec![];
        let winter = 1.0 + self.winter() * 0.4;
        let hour = self.hour();
        let evening = if (6.0..23.0).contains(&hour) { 1.0 } else { 0.55 };
        for i in 0..self.buildings.len() {
            let b = &self.buildings[i];
            if !b.alive {
                continue;
            }
            let def = &self.defs[b.kind as usize];
            let b_city = b.city;
            let net = self.roads.net[b.access as usize] as usize;
            match def.role {
                Role::ThermalPower | Role::NuclearPower => {
                    let out = self.run_plant(i);
                    supply[net] += out;
                    made.push((b_city, out));
                }
                _ if b.progress >= 1.0 => {
                    let scale = if def.role == Role::Home { winter * evening } else { winter };
                    demand[net] += def.demand * scale;
                }
                _ => {}
            }
        }
        supply[0] = 0.0;
        // Rolling blackouts: hospitals and defence first, then districts in a rotating order.
        let slot = self.tick / (self.hour_ticks() * 2);
        let mut left = supply.clone();
        let mut order: Vec<(u32, u32)> = vec![];
        for i in 0..self.buildings.len() {
            let b = &self.buildings[i];
            if !b.alive {
                continue;
            }
            let net = self.roads.net[b.access as usize] as usize;
            let def = &self.defs[b.kind as usize];
            let short = supply[net] < demand[net];
            let key = match def.role {
                _ if !short => 0,
                Role::Hospital | Role::AirDefense | Role::Fire | Role::NuclearPower | Role::ThermalPower => 0,
                // Without fuel and food the whole city stops, so mines and farms go before homes.
                Role::Producer if matches!(def.output as usize, FUEL | FOOD) => 0,
                Role::CityHall | Role::Government | Role::Barracks | Role::DroneBase | Role::Police => 1,
                _ => 2 + hash((b.x as u32 / 12) << 16 ^ (b.z as u32 / 12) ^ slot.wrapping_mul(7919)) % 0xffff,
            };
            order.push((key, i as u32));
        }
        order.sort_unstable();
        let was: Vec<u32> = self.cities.iter().map(|c| c.stats.dark).collect();
        for c in &mut self.cities {
            c.stats.dark = 0;
            c.stats.demand = 0.0;
            c.stats.supply = 0.0;
        }
        for (city, out) in made {
            if let Some(c) = self.cities.get_mut(city.wrapping_sub(1) as usize) {
                c.stats.supply += out;
            }
        }
        for (_, i) in order {
            let i = i as usize;
            let b = &self.buildings[i];
            let def = &self.defs[b.kind as usize];
            let net = self.roads.net[b.access as usize] as usize;
            let scale = if def.role == Role::Home { winter * evening } else { winter };
            let need = if b.progress >= 1.0 { def.demand * scale } else { 0.0 };
            // Unfinished construction has no active service even when its
            // allocated demand is zero and neighbouring lamps are lit.
            let ok = b.progress >= 1.0 && net != 0 && supply[net] > 0.0 && left[net] >= need && b.fault <= self.tick;
            if ok {
                left[net] -= need;
            }
            if let Some(c) = self.cities.get_mut(b.city.wrapping_sub(1) as usize) {
                c.stats.demand += need;
                c.stats.dark += (!ok && need > 0.0) as u32;
            }
            self.buildings[i].powered = ok;
        }
        if self.tick % 100 == 0 {
            self.light_streets(&supply, &demand);
        }
        for (k, was) in was.into_iter().enumerate() {
            let c = &self.cities[k];
            let (dark, n) = (c.stats.dark, c.buildings.len() as u32);
            let (x, z) = (c.cx as f32 * CELL, c.cz as f32 * CELL);
            if n > 8 && dark * 4 > n && was * 4 <= n {
                self.emit(Event::Blackout, x, 0.0, z, k as f32, dark as f32, n as f32);
            } else if was * 4 > n && dark * 4 <= n {
                self.emit(Event::PowerBack, x, 0.0, z, k as f32, dark as f32, n as f32);
            }
        }
    }

    /// Street lamps take their supply from the nearest building along the street.
    fn light_streets(&mut self, supply: &[f32], demand: &[f32]) {
        let mut fed = vec![false; self.map.road.len()];
        for b in self.buildings.iter().filter(|b| b.alive && b.powered) {
            let access=b.access as usize;
            if !self.map.road.get(access).copied().unwrap_or(false) { continue; }
            fed[access]=true;
            // Local lamp feeds extend along the actual continuous street.
            // A vacant gap (including between the new irregular city
            // streets) must not light the far segment through empty land.
            for dir in 0..4 {
                let mut cursor=access;
                for _ in 0..3 {
                    let Some(i)=self.map.step(cursor,dir).filter(|&i|self.map.road[i]) else { break; };
                    fed[i]=true;
                    cursor=i;
                }
            }
        }
        for i in 0..fed.len() {
            // A stale visual lamp flag from an earlier map/saved cell
            // must not remain set if that cell is not a street any more.
            let on = self.map.road[i] && {
                let net = self.roads.net[i] as usize;
                supply[net] > 0.0 && (fed[i] || supply[net] >= demand[net])
            };
            if on != self.map.powered[i] {
                self.map.powered[i] = on;
                self.map.touch(i);
            }
        }
    }

    /// Output of one plant in kW, with its fuel, staff and reactor physics.
    fn run_plant(&mut self, i: usize) -> f32 {
        let b = &self.buildings[i];
        if b.progress < 1.0 || b.fault > self.tick {
            return 0.0;
        }
        let def = self.def(b).clone();
        let staff = ((b.on_duty as f32 * 3.0 + 1.0) / def.jobs.max(1) as f32 * 1.5).clamp(0.35, 1.0);
        // Machines stop where the walls are torn open, even while the frame stands.
        let torn = self.scars.get(&(i as u32)).map_or(0, |s| s.iter().filter(|&&s| s > 3).count());
        let modules = b.damage.as_ref().map_or(1, |d| d.whole / 255).max(1);
        let whole = (b.integrity() - torn as f32 / modules as f32 * 0.6).max(0.0);
        let k = b.city.wrapping_sub(1) as usize;
        let load = self.cities.get(k).map_or(1.0, |c| (c.stats.demand * 1.15 / def.supply.max(1.0)).clamp(0.15, 1.0));
        if def.role == Role::ThermalPower {
            // A tripped unit cannot buy coal or feed the grid. Nuclear cooling stays independent.
            if !self.safe(i) || whole < 0.70 { return 0.0; }
            // Coal burnt per second at full load; the city buys it from the market.
            let need = 200.0 * load / self.cfg.day_ticks as f32 * 10.0;
            let Some(c) = self.cities.get_mut(k) else { return def.supply * staff * whole };
            let mut got = need.min(c.stock[FUEL]);
            let unit = c.price[FUEL];
            let budget = c.cash.max(0.0);
            let mut paid = (got * unit) as f64;
            if paid > budget {
                // The market only releases the coal the city can actually pay for.
                // Round the constrained quantity down if the f32 cast went over budget.
                got = got.min((budget / unit as f64) as f32);
                if got as f64 * unit as f64 > budget {
                    got = f32::from_bits(got.to_bits().saturating_sub(1));
                }
                paid = got as f64 * unit as f64;
            }
            c.stock[FUEL] -= got;
            c.cash -= paid;
            c.market += paid;
            // An emergency reserve keeps a fifth of the output without fuel.
            let fuel = if need > 0.0 { (got / need).max(0.2) } else { 1.0 };
            return def.supply * staff * whole * whole * fuel;
        }
        let grid = b.powered;
        let running = b.reactor.as_ref().is_some_and(|r| !r.scram && !r.melted);
        let Some(r) = self.buildings[i].reactor.as_mut() else { return 0.0 };
        if r.melted {
            return 0.0;
        }
        if whole < 0.85 {
            r.scram = true;
            r.coolant = (r.coolant - (0.85 - whole) * 0.02).max(0.0);
        } else {
            r.coolant = (r.coolant + 0.01).min(1.0);
            if r.temp < 400.0 {
                r.scram = false;
            }
        }
        // Decay heat keeps the core hot after a shutdown; pumps need power from anywhere.
        let heat = if r.scram { 5.0 } else { 14.0 };
        let pumps = if grid || running { 1.0 } else { 0.35 };
        let cooling = 14.0 * pumps * r.coolant * ((r.temp - 280.0) / 300.0).max(0.0);
        r.temp = (r.temp + heat - cooling).max(250.0);
        if r.temp > 900.0 {
            r.scram = true;
        }
        let (temp, scram) = (r.temp, r.scram);
        if temp > CORE_LIMIT {
            r.melted = true;
            self.meltdown(i);
            return 0.0;
        }
        if scram {
            0.0
        } else {
            def.supply * staff * whole
        }
    }

    pub fn meltdown(&mut self, i: usize) {
        let (x, z) = self.center_of(i);
        let y = self.buildings[i].y;
        self.emit(Event::Meltdown, x, y, z, 0.0, 0.0, 0.0);
        self.explode(x, y + 8.0, z, 34.0, 420.0);
        self.contaminate(x, z, 320.0);
    }

    pub fn contaminate(&mut self, x: f32, z: f32, radius: f32) {
        let r = (radius / CELL) as i32;
        let (cx, cz) = ((x / CELL) as i32, (z / CELL) as i32);
        for dz in -r..=r {
            for dx in -r..=r {
                let d = ((dx * dx + dz * dz) as f32).sqrt() / r.max(1) as f32;
                if let Some(i) = self.map.idx(cx + dx, cz + dz).filter(|_| d < 1.0) {
                    let wind = crate::rng::noise(dx as f32 * 0.12, dz as f32 * 0.12, self.seed) * 0.6 + 0.5;
                    let v = ((1.0 - d) * wind * 255.0).min(255.0) as u8;
                    self.map.radiation[i] = self.map.radiation[i].max(v);
                    self.map.touch(i);
                }
            }
        }
    }
}

#[cfg(test)]
mod civilian_street_lamps011_tests {
    use super::*;
    use crate::map::terrain;

    #[test]
    fn lamps_in_short_supply_follow_real_streets_not_across_unpaved_gaps() {
        let mut w=World::new(128,17);
        w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
        let country=w.add_country().unwrap();
        w.found_city(country,84,84,0).unwrap();
        // Two nearby street ends with an unpaved gap; an ordinary
        // detour around the block connects the same network.
        w.draw_road(10,20,20,20);
        w.draw_road(22,20,32,20);
        w.draw_road(10,20,10,15);
        w.draw_road(10,15,32,15);
        w.draw_road(32,15,32,20);
        w.roads.rebuild(&w.map);
        let h=w.place(kind::HOUSE,19,21,1,1.).unwrap();
        let access=w.b(h).unwrap().access as usize;
        let (x,z)=w.map.xz(access);
        assert_eq!(z,20);
        assert!((18..=20).contains(&x));
        w.b_mut(h).unwrap().powered=true;
        let near=w.map.idx(20,20).unwrap();
        let gap=w.map.idx(21,20).unwrap();
        let far=w.map.idx(22,20).unwrap();
        assert!(22-x<=3, "fixture access must be within the old light radius");
        assert!(!w.map.road[gap]);
        assert_eq!(w.roads.net[near],w.roads.net[far]);
        let mut supply=vec![0.;w.roads.nets+1];
        let mut demand=supply.clone();let net=w.roads.net[access] as usize;
        supply[net]=10.;demand[net]=20.;
        let bytes=w.save();w=World::load(&bytes).unwrap();assert_eq!(bytes,w.save());
        w.light_streets(&supply,&demand);
        assert!(w.map.powered[near]);
        assert!(!w.map.powered[gap]);
        assert!(!w.map.powered[far],"street lamps must not jump over vacant land when the grid is short of power");
        // A connected street can light normally after the missing cell
        // is paved, and a fully supplied network does not need a local feed.
        w.set_road(gap,true);w.roads.rebuild(&w.map);
        w.light_streets(&supply,&demand);
        assert!(w.map.powered[far]);
        w.set_road(gap,false);w.roads.rebuild(&w.map);
        supply[net]=20.;
        w.light_streets(&supply,&demand);
        assert!(w.map.powered[far]);
        assert!(!w.map.powered[gap]);
    }
}
