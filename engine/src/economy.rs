use crate::catalog::*;
use crate::map::terrain;
use crate::people::WAGE;
use crate::types::*;
use crate::world::World;

const SALES_TAX: f64 = 0.05;
const USED_CAR: f64 = 420.0;
pub(crate) const PANTRY_CAP: u8 = 30;

/// Stable civilian prices move toward a supply-dependent quote instead of
/// compounding indefinitely. When a shortage ends, affordability recovers.
fn civilian_quote(old: f32, base: f32, gap: f32) -> f32 {
    let target = base * if gap >= 0.0 { 1.0 + 1.25 * gap } else { 1.0 + 0.35 * gap };
    (old + (target - old) * 0.16).clamp(base * 0.5, base * 2.5)
}

/// Ordinary businesses whose production and retail premises pay the daily
/// electricity fee only while they actually have grid service.
fn civilian_business(def: &Def) -> bool {
    matches!(def.role, Role::Shop | Role::Meal)
        || (def.role == Role::Producer
            && (matches!(def.style, kind::FARM | kind::FACTORY | kind::OFFICE)
                && matches!(def.output as usize, FOOD | GOODS | SERVICE)
                || !def.public && def.style == kind::BUILDERS && def.output as usize == MATERIALS))
}

/// Ordinary private employers whose closed premises release their workers.
fn civilian_employer(def: &Def) -> bool {
    !def.public && civilian_business(def)
}

impl World {
    /// The state pays; when the treasury is empty it issues money, and `minted` records it.
    pub fn state_pays(&mut self, country: u16, amount: f64) -> f64 {
        let Some(c) = self.countries.get_mut(country as usize) else { return 0.0 };
        if c.cash < amount {
            let issue = amount - c.cash;
            c.cash += issue;
            self.minted += issue;
        }
        c.cash -= amount;
        amount
    }

    pub fn city_pays(&mut self, city: u16, amount: f64) -> f64 {
        let Some(k) = city.checked_sub(1).map(|k| k as usize).filter(|&k| k < self.cities.len()) else { return 0.0 };
        if self.cities[k].cash < amount {
            let country = self.cities[k].country;
            let grant = self.state_pays(country, amount - self.cities[k].cash.max(0.0) + 500.0);
            self.cities[k].cash += grant;
        }
        self.cities[k].cash -= amount;
        amount
    }

    fn tax(&self, city: u16) -> f64 {
        self.cities
            .get(city.wrapping_sub(1) as usize)
            .and_then(|c| self.countries.get(c.country as usize))
            .map_or(0.13, |c| c.tax as f64)
    }

    /// Salary for a finished shift and everything the shift produced.
    pub fn pay_shift(&mut self, i: usize, place: Handle) {
        let Some(b) = self.b(place) else { return };
        let (def, company, city, powered) = (self.def(b).clone(), b.company, b.city, b.powered);
        // An old civilian shift can finish after employment changes.
        // It must not pay a former employee or revoke their new job.
        let public_civic = def.public && matches!(def.role,
            Role::Hospital | Role::School | Role::CityHall | Role::Depot | Role::Park);
        if (civilian_employer(&def) || public_civic) && self.people[i].job != place { return; }
        let health = b.integrity();
        let skill = self.people[i].skill;
        let gross = WAGE * (0.6 + 0.4 * skill as f64);
        let k = city.wrapping_sub(1) as usize;
        if k >= self.cities.len() {
            return;
        }
        let paid = if def.public {
            match def.role {
                Role::Barracks | Role::AirDefense | Role::DroneBase | Role::Government => {
                    let country = self.cities[k].country;
                    self.state_pays(country, gross)
                }
                _ => self.city_pays(city, gross),
            }
        } else {
            let Some(c) = self.companies.get_mut(company.wrapping_sub(1) as usize) else {
                self.quit_job(i);
                return;
            };
            let paid = gross.min(c.cash.max(0.0));
            c.cash -= paid;
            c.spent += paid;
            paid
        };
        let tax = paid * self.tax(city);
        self.people[i].money += paid - tax;
        self.cities[k].cash += tax;
        self.people[i].skill = (skill + 0.001).min(2.0);
        if paid < gross * 0.5 {
            self.quit_job(i);
        }
        if def.role == Role::Producer {
            let q = def.rate * skill * health * if powered { 1.0 } else if def.output as usize == FOOD { 0.7 } else { 0.35 };
            self.produce(k, company, &def, q);
        }
    }

    fn produce(&mut self, k: usize, company: u16, def: &Def, mut q: f32) {
        let city = &mut self.cities[k];
        // Ordinary food, consumer-goods and office production needs a paying
        // buyer. Do not consume inputs for a shipment the market can't afford.
        // The market replenishes liquidity with retail sales and daily grants.
        if matches!(def.style, kind::FARM | kind::FACTORY | kind::OFFICE)
            && matches!(def.output as usize, FOOD | GOODS | SERVICE)
            && (def.input_rate <= 0.0 || def.input as usize != ARMS) {
            let unit = city.price[def.output as usize] as f64 * 0.85;
            if unit > 0.0 { q = q.min((city.market.max(0.0) / unit) as f32); }
        }
        let Some(firm) = self.companies.get_mut(company.wrapping_sub(1) as usize) else { return };
        if def.input_rate > 0.0 {
            let good = def.input as usize;
            q = q.min(city.stock[good] / def.input_rate);
            let need = q * def.input_rate;
            let cost = (need * city.price[good]) as f64;
            let part = if cost > 0.0 { (firm.cash / cost).clamp(0.0, 1.0) } else { 1.0 };
            q *= part as f32;
            city.stock[good] -= need * part as f32;
            firm.cash -= cost * part;
            firm.spent += cost * part;
            city.market += cost * part;
        }
        let good = def.output as usize;
        let value = (q * city.price[good] * 0.85) as f64;
        let paid = value.min(city.market.max(0.0));
        city.market -= paid;
        firm.cash += paid;
        firm.income += paid;
        city.stock[good] += q;
    }

    /// Retail purchase: the market gets the wholesale price, the shop its margin, the city the tax.
    pub fn buy(&mut self, i: usize, place: Handle, good: usize, want: f32, markup: f32) {
        if !matches!(good, FOOD | GOODS | SERVICE) || !want.is_finite() || want <= 0.0
            || !markup.is_finite() || markup < 1.0 { return; }
        let Some(b) = self.b(place) else { return };
        let role = self.def(b).role;
        if b.progress < 1.0 || b.fire > 0.0 || b.integrity() < 0.55
            || !self.open_now(b) || self.civilian_venue_closed(place,b) { return; }
        // A restaurant serves a meal on site, a store fills a pantry, and a
        // park offers leisure. Closed or inappropriate venues don't sell.
        let served = good == FOOD && markup > 2.0;
        if !match good {
            FOOD if served => role == Role::Meal,
            FOOD | GOODS => role == Role::Shop,
            SERVICE => matches!(role, Role::Park | Role::Meal),
            _ => false,
        } { return; }
        let (company, bcity) = (b.company, b.city);
        let Some(city) = self.cities.get_mut(bcity.wrapping_sub(1) as usize) else { return };
        let price = (city.price[good] * markup) as f64 * (1.0 + SALES_TAX);
        if !(price > 0.0 && price.is_finite()) { return; }
        let c = &mut self.people[i];
        let room = if good == FOOD && !served { PANTRY_CAP.saturating_sub(c.meals) as f32 }
            else if served { 1.0 } else { want };
        let mut q = want.min(room).min(city.stock[good]).min((c.money / price) as f32).max(0.0);
        if good == FOOD {
            q = q.floor();
        }
        // Conversion to f32 can round a fractional affordable quantity up.
        // Preserve a nonnegative wallet even at the exact price boundary.
        if q as f64 * price > c.money {
            q = if good == FOOD { q - 1.0 } else { f32::from_bits(q.to_bits().saturating_sub(1)) };
        }
        if q <= 0.0 { return; }
        let total = q as f64 * price;
        let wholesale = (q * city.price[good]) as f64;
        let tax = total * SALES_TAX / (1.0 + SALES_TAX);
        c.money -= total;
        city.stock[good] -= q;
        city.cash += tax;
        city.market += wholesale;
        let margin = total - tax - wholesale;
        match self.companies.get_mut(company.wrapping_sub(1) as usize) {
            Some(f) => {
                f.cash += margin;
                f.income += margin;
            }
            None => city.market += margin,
        }
        match good {
            FOOD if markup > 2.0 => {
                c.hunger = (c.hunger - 0.8).max(0.0);
                c.joy = (c.joy + 0.15).min(1.0);
            }
            FOOD => c.meals = c.meals.saturating_add(q as u8).min(PANTRY_CAP),
            _ => c.joy = (c.joy + 0.12 * q).min(1.0),
        }
    }

    /// Utilities, and support for people without income.
    pub fn pay_bills(&mut self, i: usize, city: u16) {
        let Some(k) = city.checked_sub(1).map(|k| k as usize).filter(|&k| k < self.cities.len()) else { return };
        let bill = self.people[i].money.clamp(0.0, 4.0);
        self.people[i].money -= bill;
        self.cities[k].cash += bill;
        if self.people[i].job == 0 {
            let help = self.city_pays(city, 8.0 + 4.0 * self.cities[k].price[FOOD] as f64);
            self.people[i].money += help;
        }
        // The wealthy deposit part of their savings with local business.
        let extra = self.people[i].money - 3000.0;
        if extra > 0.0 {
            self.people[i].money -= extra * 0.1;
            self.cities[k].market += extra * 0.1;
        }
        // A used car from outside the city, for those who did not wait for the dealer.
        if !self.people[i].has_car && self.people[i].money > USED_CAR * 1.5 && (18.0..70.0).contains(&self.age(&self.people[i])) && self.settle_car(i) {
            self.people[i].money -= USED_CAR;
            self.cities[k].market += USED_CAR;
        }
    }

    /// Free food from the city for a hungry person.
    pub fn food_aid(&mut self, city: u16, want: f32) -> u8 {
        let Some(k) = city.checked_sub(1).map(|k| k as usize).filter(|&k| k < self.cities.len()) else { return 0 };
        let q = want.min(self.cities[k].stock[FOOD]).floor().max(0.0);
        let price = (q * self.cities[k].price[FOOD]) as f64;
        self.city_pays(city, price);
        self.cities[k].stock[FOOD] -= q;
        self.cities[k].market += price;
        q as u8
    }

    pub fn found_company(&mut self, building: usize, owner: Handle) {
        let b = &self.buildings[building];
        let (city, kind, h) = (b.city, b.kind, self.bh(building));
        let k = city.wrapping_sub(1) as usize;
        if k >= self.cities.len() || self.defs[kind as usize].public {
            return;
        }
        // Reserve a registry slot before issuing capital. At capacity,
        // repeated attempts to open a business must not debit the treasury
        // for a company which cannot be registered.
        let id = match self.companies.iter().position(|c| !c.alive) {
            Some(id) => id,
            None if self.companies.len() < 60_000 => self.companies.len(),
            None => return,
        };
        // Start capital: a city loan counted as part of the money supply.
        let country = self.cities[k].country;
        let jobs = self.defs[kind as usize].jobs as f64;
        let cash = self.state_pays(country, jobs * WAGE * 6.0 + 500.0);
        let seed = self.rng.next();
        let firm = Company {
            alive: true,
            seed,
            city,
            owner,
            cash,
            income: 0.0,
            spent: 0.0,
            losses: 0,
            kind,
            buildings: vec![h],
        };
        if id == self.companies.len() {
            self.companies.push(firm);
        } else {
            self.companies[id] = firm;
        }
        self.buildings[building].company = id as u16 + 1;
        let (x, z) = self.center_of(building);
        self.emit(Event::CompanyFounded, x, 0.0, z, id as f32, 0.0, 0.0);
    }

    fn close_company(&mut self, id: usize) {
        let c = &mut self.companies[id];
        c.alive = false;
        let (cash, city) = (std::mem::take(&mut c.cash), c.city);
        let mut released = std::collections::BTreeSet::new();
        for h in std::mem::take(&mut c.buildings) {
            // Bankrupt civilian producers and venues are no longer
            // employers, unlike temporarily closed workplaces.
            let civilian = self.b(h).is_some_and(|b| b.company as usize == id + 1
                && civilian_employer(self.def(b)));
            if let Some(b) = self.b_mut(h) {
                b.company = 0;
            }
            if civilian { released.insert(h); }
        }
        if !released.is_empty() {
            for i in 0..self.people.len() {
                if released.contains(&self.people[i].job) {
                    self.quit_job(i);
                }
            }
        }
        if let Some(c) = self.cities.get_mut(city.wrapping_sub(1) as usize) {
            c.market += cash;
        }
        self.emit(Event::Bankruptcy, 0.0, 0.0, 0.0, id as f32, city as f32, 0.0);
    }

    /// Books of one company, once a day.
    pub fn company_day(&mut self, id: usize) {
        if !self.companies[id].alive {
            return;
        }
        let city = self.companies[id].city;
        let rate = self.tax(city);
        let energy: f64 = self.companies[id].buildings.iter().filter_map(|&h| self.b(h)).map(|b| {
            let def = self.def(b);
            // The same private builder yard that releases jobs on real
            // bankruptcy must not go bankrupt on electricity it never got.
            if civilian_business(def) && (!b.powered || b.progress < 1.0) {
                0.0
            } else {
                def.demand as f64 * 0.1
            }
        }).sum();
        let c = &mut self.companies[id];
        let energy = energy.min(c.cash.max(0.0));
        c.cash -= energy;
        c.spent += energy;
        let profit = c.income - c.spent;
        let tax = (profit * rate).max(0.0).min(c.cash.max(0.0));
        c.cash -= tax;
        c.losses = if profit < 0.0 { c.losses + 1 } else { 0 };
        c.income = 0.0;
        c.spent = 0.0;
        let reserve = c.buildings.len() as f64 * 6000.0 + 4000.0;
        let dividend = ((c.cash - reserve) * 0.25).max(0.0);
        let owner = c.owner;
        c.cash -= dividend;
        let broke = c.buildings.is_empty() || (c.losses > 6 && c.cash < 200.0);
        if let Some(t) = self.cities.get_mut(city.wrapping_sub(1) as usize) {
            t.cash += tax + energy;
        }
        if let Some(p) = self.p_mut(owner).filter(|p| p.state != State::Corpse) {
            p.money += dividend;
        } else if let Some(t) = self.cities.get_mut(city.wrapping_sub(1) as usize) {
            t.market += dividend;
        }
        if broke {
            self.close_company(id);
        }
    }

    /// Prices follow the ratio between stock and what the city consumes.
    pub fn market_day(&mut self, k: usize) {
        let people = self.cities[k].stats.people as f32;
        const DAYS: [f32; GOOD_COUNT] = [10.0, 3.0, 2.0, 3.0, 0.4, 2.0];
        let country = self.cities[k].country;
        let c = &mut self.cities[k];
        for g in 0..GOOD_COUNT {
            let target = (people * DAYS[g]).max(20.0);
            let gap = ((target - c.stock[g]) / target).clamp(-1.0, 1.0);
            c.price[g] = if matches!(g, FOOD | GOODS | SERVICE) {
                civilian_quote(c.price[g], BASE_PRICE[g], gap)
            } else {
                (c.price[g] * (1.0 + 0.08 * gap)).clamp(BASE_PRICE[g] * 0.5, BASE_PRICE[g] * 2.5)
            };
        }
        c.stock[SERVICE] *= 0.7;
        // Food spoils above a two-month reserve.
        c.stock[FOOD] = c.stock[FOOD].min(people * 60.0 + 200.0);
        for g in [GOODS, MATERIALS, FUEL, ARMS] {
            c.stock[g] = c.stock[g].min(people * 20.0 + 500.0);
        }
        // State arms orders and money to keep the wholesale market liquid.
        let arms = (c.stock[ARMS] * 0.1).min(20.0) as f64 * c.price[ARMS] as f64;
        let share = (c.cash - people as f64 * 40.0).max(0.0) * 0.2;
        c.cash -= share;
        let floor = people as f64 * 120.0;
        let lack = (floor - c.market).max(0.0) * 0.5 + arms;
        if let Some(s) = self.countries.get_mut(country as usize) {
            s.cash += share;
        }
        let paid = self.state_pays(country, lack);
        self.cities[k].market += paid;
        // An overfull market returns money to the state.
        let over = (self.cities[k].market - floor * 1.5).max(0.0) * 0.2;
        self.cities[k].market -= over;
        if let Some(s) = self.countries.get_mut(country as usize) {
            s.cash += over;
        }
    }

    // Use the same junctions as join_roads. A crater at the junction
    // itself should not isolate a city whose surrounding streets still work.
    fn market_net(&self, k: usize) -> u16 {
        let c = &self.cities[k];
        let Some(i) = self.map.idx(c.cx, c.cz) else { return 0 };
        std::iter::once(i).chain((0..4).filter_map(|d| self.map.step(i, d)))
            .filter(|&j| self.map.road[j])
            .filter_map(|j| self.roads.net.get(j).copied())
            .find(|&net| net != 0).unwrap_or(0)
    }

    fn trade_route(&self, a: usize, b: usize) -> bool {
        let (ca, cb) = (self.cities[a].country as usize, self.cities[b].country as usize);
        if ca != cb && self.countries[ca].war[cb] { return false; }
        let net = self.market_net(a);
        net != 0 && net == self.market_net(b)
    }

    // The trade loop considers three successors per city, in both directions.
    pub(crate) fn supply_links(&self, k: usize) -> usize {
        let n = self.cities.len();
        (0..n).filter(|&j| {
            let d = j.abs_diff(k);
            d > 0 && d.min(n - d) <= 3 && self.cities[j].alive && self.trade_route(k, j)
        }).count()
    }

    /// Goods flow from cheap to expensive cities, except across a front line.
    pub fn trade_day(&mut self) {
        // Repairs and city growth may have changed the graph on this tick.
        if self.roads.dirty { self.roads.rebuild(&self.map); }
        let n = self.cities.len();
        for a in 0..n {
            for step in 1..=3.min(n.saturating_sub(1)) {
                let b = (a + step) % n;
                if !self.cities[a].alive || !self.cities[b].alive {
                    continue;
                }
                if !self.trade_route(a, b) {
                    continue;
                }
                for g in 0..SERVICE {
                    let (from, to) = if self.cities[a].price[g] < self.cities[b].price[g] { (a, b) } else { (b, a) };
                    if self.cities[to].price[g] < self.cities[from].price[g] * 1.05 {
                        continue;
                    }
                    let price = (self.cities[from].price[g] + self.cities[to].price[g]) as f64 * 0.5;
                    let reserve = self.cities[from].stats.people as f32 * if g == FOOD { 6.0 } else { 0.5 };
                    let q = ((self.cities[from].stock[g] - reserve) * 0.25)
                        .max(0.0)
                        .min((self.cities[to].market.max(0.0) * 0.2 / price) as f32);
                    let paid = q as f64 * price;
                    self.cities[from].stock[g] -= q;
                    self.cities[to].stock[g] += q;
                    self.cities[to].market -= paid;
                    self.cities[from].market += paid;
                }
            }
        }
    }

    /// Pays for construction out of the city budget; materials come from the market.
    pub fn pay_construction(&mut self, k: usize, cost: f32) -> bool {
        if self.cities[k].stock[MATERIALS] < cost {
            return false;
        }
        let price = (cost * self.cities[k].price[MATERIALS]) as f64;
        self.city_pays(k as u16 + 1, price);
        let c = &mut self.cities[k];
        c.stock[MATERIALS] -= cost;
        c.market += price;
        true
    }

    pub fn clear_ruins(&mut self, k: usize) {
        let (cx, cz) = (self.cities[k].cx, self.cities[k].cz);
        for _ in 0..40 {
            let (x, z) = (cx + self.rng.below(81) as i32 - 40, cz + self.rng.below(81) as i32 - 40);
            if let Some(i) = self.map.idx(x, z) {
                if matches!(self.map.kind[i], terrain::RUBBLE | terrain::SCORCHED) && self.map.building[i] == 0 {
                    self.map.kind[i] = self.map.natural_kind(i);
                    self.map.touch(i);
                }
            }
        }
    }
}
