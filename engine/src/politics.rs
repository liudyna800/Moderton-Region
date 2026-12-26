use crate::map::CELL;
use crate::types::*;
use crate::world::World;

impl World {
    pub fn update_politics(&mut self) {
        if self.tick % self.hour_ticks() != 0 {
            return;
        }
        let day = self.day();
        for k in 0..self.cities.len() {
            if self.cities[k].alive && self.cities[k].election <= day {
                self.elect_mayor(k);
            }
        }
        for c in 0..self.countries.len() {
            if self.countries[c].alive && self.countries[c].election <= day {
                self.elect_president(c);
            }
        }
        if self.tick % self.cfg.day_ticks == 0 {
            self.diplomacy_day();
        }
    }

    /// Everybody of age casts a real vote. Happy people lean towards the incumbent.
    fn vote(&mut self, incumbent: Handle, belongs: impl Fn(&World, &Citizen) -> bool) -> Option<(Handle, u32, u32)> {
        let voters: Vec<usize> = (0..self.people.len())
            .filter(|&i| {
                let c = &self.people[i];
                c.alive && c.state != State::Corpse && self.age(c) >= 18.0 && belongs(self, c)
            })
            .collect();
        if voters.is_empty() {
            return None;
        }
        let mut runners: Vec<(Handle, f32)> = vec![];
        if let Some(p) = self.p(incumbent) {
            runners.push((incumbent, p.charisma));
        }
        for _ in 0..40 {
            let i = voters[self.rng.below(voters.len())];
            let (h, c) = (self.ph(i), &self.people[i]);
            if self.age(c) >= 25.0 && c.rank == Rank::None && !runners.iter().any(|r| r.0 == h) {
                runners.push((h, c.charisma));
            }
        }
        if runners.is_empty() {
            runners.push((self.ph(voters[0]), 0.5));
        }
        runners[..].sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
        if let Some(k) = runners.iter().position(|r| r.0 == incumbent) {
            let own = runners.remove(k);
            runners.insert(0, own);
        }
        runners.truncate(4);
        let mut votes = vec![0u32; runners.len()];
        for &v in &voters {
            let joy = self.people[v].joy;
            let mut best = (f32::MIN, 0);
            for (k, r) in runners.iter().enumerate() {
                let bonus = if r.0 == incumbent { (joy - 0.55) * 1.2 } else { 0.0 };
                let s = r.1 * 0.7 + bonus + self.rng.f();
                if s > best.0 {
                    best = (s, k);
                }
            }
            votes[best.1] += 1;
        }
        let k = (0..votes.len()).max_by_key(|&k| (votes[k], Handle::MAX - runners[k].0))?;
        Some((runners[k].0, votes[k], voters.len() as u32))
    }

    fn elect_mayor(&mut self, k: usize) {
        self.cities[k].election = self.day() + (self.cfg.term_years * self.cfg.year_days) as i32;
        let old = self.cities[k].mayor;
        let id = k as u16 + 1;
        let Some((who, votes, total)) = self.vote(old, |_, c| c.city == id) else { return };
        if let Some(p) = self.p_mut(old).filter(|p| p.rank == Rank::Mayor) {
            p.rank = Rank::None;
        }
        self.cities[k].mayor = who;
        if let Some(p) = self.p_mut(who).filter(|p| p.rank == Rank::None) {
            p.rank = Rank::Mayor;
        }
        self.emit(Event::MayorElected, k as f32, 0.0, 0.0, who as f32, votes as f32, total as f32);
    }

    fn elect_president(&mut self, c: usize) {
        self.countries[c].election = self.day() + (self.cfg.term_years * self.cfg.year_days) as i32;
        let old = self.countries[c].president;
        let vote = self.vote(old, |w, p| w.cities.get(p.city.wrapping_sub(1) as usize).is_some_and(|k| k.country as usize == c));
        let Some((who, votes, total)) = vote else { return };
        if let Some(p) = self.p_mut(old) {
            p.rank = Rank::None;
        }
        // The new leader brings their own policy.
        let (tax, aggression) = (self.rng.range(0.07, 0.24), self.rng.f());
        let country = &mut self.countries[c];
        country.president = who;
        if who != old {
            country.tax = tax;
            country.aggression = aggression;
        }
        if let Some(p) = self.p_mut(who) {
            p.rank = Rank::President;
        }
        self.emit(Event::Election, c as f32, 0.0, 0.0, who as f32, votes as f32, total as f32);
    }

    /// A dead leader triggers an early election.
    pub fn on_leader_lost(&mut self, who: Handle, rank: Rank) {
        let soon = self.day() + 1;
        match rank {
            Rank::Mayor => {
                for c in self.cities.iter_mut().filter(|c| c.mayor == who) {
                    c.mayor = 0;
                    c.election = soon;
                }
            }
            Rank::President => {
                for c in self.countries.iter_mut().filter(|c| c.president == who) {
                    c.president = 0;
                    c.election = soon;
                }
            }
            Rank::None => {}
        }
    }

    fn diplomacy_day(&mut self) {
        let n = self.countries.len();
        for a in 0..n {
            for b in a + 1..n {
                if !self.countries[a].alive || !self.countries[b].alive {
                    continue;
                }
                let tension = (self.countries[a].aggression + self.countries[b].aggression) * 0.5;
                let drift = self.rng.range(-6.0, 6.0) - tension * 2.5 + 0.9;
                let r = (self.countries[a].relations[b] + drift).clamp(-100.0, 100.0);
                self.countries[a].relations[b] = r;
                self.countries[b].relations[a] = r;
                if self.countries[a].war[b] {
                    let tired = self.countries[a].exhaustion.max(self.countries[b].exhaustion);
                    if tired > 1.0 && self.cfg.auto_war {
                        self.set_war(a, b, false);
                    }
                } else if self.cfg.auto_war && r < -70.0 && self.rng.chance(tension * 0.4) {
                    self.set_war(a, b, true);
                }
            }
        }
        for c in &mut self.countries {
            let fighting = c.war.iter().any(|&w| w);
            c.exhaustion = (c.exhaustion + if fighting { 0.12 } else { -0.1 }).clamp(0.0, 2.0);
        }
    }

    pub fn set_war(&mut self, a: usize, b: usize, on: bool) -> bool {
        let n = self.countries.len();
        if a >= n || b >= n || a == b || self.countries[a].war[b] == on {
            return false;
        }
        for (x, y) in [(a, b), (b, a)] {
            self.countries[x].war[y] = on;
            self.countries[x].relations[y] = if on { -100.0 } else { -20.0 };
            if !on {
                self.countries[x].exhaustion = 0.0;
            }
        }
        let e = if on { Event::WarDeclared } else { Event::Peace };
        self.emit(e, 0.0, 0.0, 0.0, a as f32, b as f32, 0.0);
        true
    }

    pub fn at_war(&self, a: u16, b: u16) -> bool {
        a != b && self.countries.get(a as usize).is_some_and(|c| c.war.get(b as usize).copied().unwrap_or(false))
    }

    pub fn country_of(&self, city: u16) -> Option<u16> {
        self.cities.get(city.wrapping_sub(1) as usize).map(|c| c.country)
    }

    pub fn capture_city(&mut self, k: usize, by: u16) {
        let old = self.cities[k].country;
        self.cities[k].country = by;
        self.cities[k].capture = 0.0;
        self.cities[k].invader = 0;
        self.cities[k].election = self.day() + 1;
        for (cx, cz) in [(self.cities[k].cx, self.cities[k].cz)] {
            self.emit(Event::CityCaptured, cx as f32 * CELL, 0.0, cz as f32 * CELL, k as f32, by as f32, old as f32);
        }
        self.map.touch_all();
        let id = k as u16 + 1;
        let rest = (0..self.cities.len()).find(|&j| self.cities[j].alive && self.cities[j].country == old);
        match rest {
            Some(j) => {
                if self.countries[old as usize].capital == id {
                    self.countries[old as usize].capital = j as u16 + 1;
                }
            }
            None => {
                // The state ceases to exist; its treasury goes to the winner.
                let cash = std::mem::take(&mut self.countries[old as usize].cash);
                self.countries[by as usize].cash += cash;
                let president = std::mem::take(&mut self.countries[old as usize].president);
                if let Some(p) = self.p_mut(president) {
                    p.rank = Rank::None;
                }
                self.countries[old as usize].alive = false;
                for j in 0..self.countries.len() {
                    if self.countries[old as usize].war[j] {
                        self.set_war(old as usize, j, false);
                    }
                }
                self.emit(Event::CountryFell, 0.0, 0.0, 0.0, old as f32, by as f32, 0.0);
            }
        }
    }
}
