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

/// Smaller values are preferred. Planned land use is a soft restriction:
/// tiny or geographically constrained cities may still fill usable lots.
fn district_rank(kind: u8, zone: u8) -> u8 {
    use crate::districts::{AGRICULTURAL as AGR, CENTER, COMMERCIAL, INDUSTRIAL, MIXED, RESIDENTIAL, SUBURBAN};
    match crate::districts::civilian_zone(kind) {
        Some(RESIDENTIAL) => match kind {
            HOUSE | COTTAGE | DUPLEX | TOWNHOUSE => match zone {
                RESIDENTIAL | SUBURBAN => 0, MIXED => 1, CENTER | COMMERCIAL => 2, _ => 4,
            },
            _ => match zone {
                RESIDENTIAL => 0, CENTER | SUBURBAN => 1, COMMERCIAL | MIXED => 2, _ => 4,
            },
        },
        Some(COMMERCIAL) => match kind {
            OFFICE => match zone { CENTER | COMMERCIAL => 0, MIXED => 1, RESIDENTIAL | SUBURBAN => 2, _ => 4 },
            _ => match zone { CENTER | COMMERCIAL => 0, RESIDENTIAL | SUBURBAN | MIXED => 1, _ => 3 },
        },
        Some(INDUSTRIAL) => match zone { INDUSTRIAL => 0, MIXED => 2, _ => 4 },
        Some(AGR) => if zone == AGR {0} else {4},
        Some(CENTER) => match zone { CENTER => 0, COMMERCIAL => 1, RESIDENTIAL | MIXED => 2, _ => 3 },
        Some(MIXED) => match kind {
            DUMP | CEMETERY => match zone { INDUSTRIAL | SUBURBAN => 0, AGR => 1, _ => 3 },
            _ => match zone { CENTER | RESIDENTIAL | COMMERCIAL | MIXED => 0, SUBURBAN => 1, _ => 3 },
        },
        // The non-civilian branch never calls this function to choose a lot.
        _ => 0,
    }
}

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

    /// The prebuilt/explicit grid retains its original complete streets.
    fn add_block(&mut self, k: usize, b: (i16, i16)) {
        self.claim_block(k,b,true);
    }

    /// Reserve and prepare land. Live-growth branches are separate crew
    /// projects and never call `set_road` at this planning step.
    fn claim_block(&mut self,k:usize,b:(i16,i16),pave:bool) {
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
                        if pave {self.set_road(i, true);}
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

    fn civilian_lot_use(&self, kind:u8)->Option<u8> {
        let def=self.defs.get(kind as usize)?;
        crate::districts::known_use(kind,def.role,def.output)
    }

    /// A preferred civilian expansion may add at most two contiguous street
    /// blocks. Usually the first step is the whole extension; the second is
    /// only needed to reach the first outer industrial/agricultural block.
    /// Compactness is measured against the cheapest ordinary frontier step.
    fn extend_for_district(&mut self, k: usize, kind: u8) -> bool {
        use crate::districts::planned_zone;
        let c=&self.cities[k];
        let mut frontier=BTreeSet::new();
        for &(x,z) in &c.blocks {
            for (dx,dz) in [(0,-1),(1,0),(0,1),(-1,0)] {
                let b=(x+dx,z+dz);
                if !c.blocks.contains(&b) {frontier.insert(b);}
            }
        }
        let dist=|(x,z):(i16,i16)| (x as i32).pow(2)+(z as i32).pow(2);
        let mut available=Vec::new();
        // Test each candidate only once; on islands a cell outside the
        // municipal grid or belonging to another city must never be added.
        for b in frontier {
            if self.block_ok(c.cx,c.cz,b,k as u16+1) {available.push(b);}
        }
        let Some(min)=available.iter().map(|&b|dist(b)).min() else {return false;};
        let rank=|b| district_rank(kind,planned_zone(c.seed,b));
        // A large city's compact frontier is wider. Permit one contiguous
        // block beside an established sector even if a few nearer empty
        // parcels belong to another land use; never extend a detached road.
        let radius=c.blocks.iter().map(|&(x,z)|(x as i32).abs().max((z as i32).abs())).max().unwrap_or(0);
        let direct_limit=min+(2*radius+3).max(4);
        let direct=available.iter().copied().filter(|&b|dist(b)<=direct_limit&&rank(b)<=1)
            .min_by_key(|&b|(rank(b),dist(b),b));
        if let Some(b)=direct {self.add_block(k,b);return true;}
        // Only the first two outskirts sectors need a two-step bootstrap.
        // Once the town has enough surrounding blocks, grow compactly as
        // usual instead of sending roads far out to force a zoning label.
        if c.blocks.len()>5 || !matches!(self.civilian_lot_use(kind),Some(crate::districts::INDUSTRIAL|crate::districts::AGRICULTURAL)) {return false;}
        let mut best=None;
        for first in available.into_iter().filter(|&b|dist(b)<=min+2) {
            for (dx,dz) in [(0,-1),(1,0),(0,1),(-1,0)] {
                let second=(first.0+dx,first.1+dz);
                if c.blocks.contains(&second)||dist(second)>min+4||rank(second)>1 {continue;}
                let score=(dist(second),dist(first),first,second);
                if best.is_none_or(|old|score<old)&&self.block_ok(c.cx,c.cz,second,k as u16+1) {best=Some(score);}
            }
        }
        if let Some((_,_,first,second))=best {self.add_block(k,first);self.add_block(k,second);return true;}
        false
    }

    /// Prefer the stable plan for empty parcels; an established old city
    /// can already have a different actual use. Give its existing compatible
    /// footprint credit and avoid inserting farms/factories among established
    /// homes. Only ordinary civilian buildings participate in this score.
    fn district_blocks(&self,k:usize,kind:u8)->Vec<(u8,i32,(i16,i16))> {
        use crate::districts::{planned_zone,CENTER,MIXED,RESIDENTIAL,INDUSTRIAL,AGRICULTURAL};
        use std::collections::BTreeMap;
        let c=&self.cities[k];
        let mut use_by_block=BTreeMap::<(i16,i16),[u32;8]>::new();
        for &i in &c.buildings {
            let b=&self.buildings[i as usize];
            if !b.alive||b.city!=k as u16+1 {continue;}
            let Some(use_kind)=self.civilian_lot_use(b.kind) else {continue;};
            if matches!(use_kind,CENTER|MIXED) {continue;}
            let block=(((b.x as i32+b.w as i32/2-c.cx).div_euclid(PX)) as i16,((b.z as i32+b.d as i32/2-c.cz).div_euclid(PZ)) as i16);
            use_by_block.entry(block).or_default()[use_kind as usize]+=b.w as u32*b.d as u32;
        }
        let desired=self.civilian_lot_use(kind);
        let mut ranked:Vec<_>=c.blocks.iter().map(|&b|{
            let plan=planned_zone(c.seed,b);
            let mut rank=district_rank(kind,plan);
            if let Some(land)=use_by_block.get(&b) {
                let total:u32=land.iter().sum();
                let (dominant,&weight)=land.iter().enumerate().max_by_key(|&(i,v)|(*v,std::cmp::Reverse(i))).unwrap();
                if weight>0&&weight*2>=total {
                    let actual=dominant as u8;
                    let conflict=matches!((desired,actual),(Some(RESIDENTIAL),INDUSTRIAL|AGRICULTURAL)|(Some(INDUSTRIAL|AGRICULTURAL),RESIDENTIAL));
                    if conflict {rank=rank.max(3);}
                    // Keep the original centre free for civic/commercial use,
                    // even if a legacy town has some houses there already.
                    else if plan!=CENTER {rank=rank.min(district_rank(kind,actual).saturating_add(2));}
                }
            }
            let distance=(b.0 as i32*PX).pow(2)+(b.1 as i32*PZ).pow(2);
            (rank,distance,b)
        }).collect();
        ranked.sort_unstable();ranked
    }

    /// Finds a lot, including its civilian district preference.
    fn find_lot(&self, k: usize, kind: u8) -> Option<(i32, i32, u8)> {
        let c = &self.cities[k];
        let def = &self.defs[kind as usize];
        let (w, d) = (def.w as i32, def.d as i32);
        let far = matches!(kind, DUMP | CEMETERY | WAREHOUSE) || matches!(def.role, Role::ThermalPower | Role::NuclearPower | Role::AirDefense | Role::DroneBase | Role::Barracks)
            || def.role == Role::Producer && def.output as usize != SERVICE;
        let civil=self.civilian_lot_use(kind).is_some();
        let blocks=if civil {
            self.district_blocks(k,kind)
        } else {
            // Preserve the exact pre-existing ordering outside the civilian allowlist.
            let mut blocks: Vec<(i32, (i16, i16))> =
                c.blocks.iter().map(|&b| ((b.0 as i32 * PX).pow(2) + (b.1 as i32 * PZ).pow(2), b)).collect();
            blocks.sort_unstable();
            if far {blocks.reverse();}
            blocks.into_iter().map(|(d,b)|(0,d,b)).collect()
        };
        for (rank, _, b) in blocks {
            let (x0, z0) = (c.cx + b.0 as i32 * PX + 1, c.cz + b.1 as i32 * PZ + 1);
            for z in [z0, z0 + PZ - 1 - d] {
                for x in x0..=x0 + PX - 1 - w {
                    if self.fits(x, z, w, d).is_some() && self.airy(x, z, w, d) {
                        return Some((x, z, rank));
                    }
                }
            }
            if w == 1 && d == 1 {
                for z in z0 + 1..z0 + PZ - 2 {
                    for x in [x0, x0 + PX - 2] {
                        if self.fits(x, z, w, d).is_some() && self.airy(x, z, w, d) {
                            return Some((x, z, rank));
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
        let civil=self.civilian_lot_use(kind).is_some();
        // The first few parcels of a tiny settlement remain compact and
        // mixed; only separate uses once residents have a local centre.
        let initial_limit=if self.frontier {2}else{4};
        let bootstrap=self.cities[k].blocks.len()==1&&self.cities[k].buildings.len()<initial_limit;
        let mut tried_preferred=!civil||bootstrap;
        for _ in 0..12 {
            let lot=self.find_lot(k,kind);
            if lot.is_none_or(|(_,_,rank)|rank>1)&&!tried_preferred {
                tried_preferred=true;
                if self.extend_for_district(k,kind) {continue;}
            }
            if let Some((x,z,_))=lot {
                return self.place(kind,x,z,k as u16+1,progress);
            }
            if !self.extend(k) {
                return None;
            }
        }
        None
    }

    /// Ordinary live construction uses the actual street frontage, not just
    /// the old block's two outer rows. This also admits real parcels along
    /// a narrow branch or a dead-end street in the middle of a grid block.
    fn find_live_lot(&self,k:usize,kind:u8)->Option<(i32,i32,u8)> {
        let c=&self.cities[k];let d=&self.defs[kind as usize];let (w,d)=(d.w as i32,d.d as i32);
        if w<1||d<1||w>=PX||d>=PZ{return None;}
        for (rank,_,b) in self.district_blocks(k,kind) {
            let x0=c.cx+b.0 as i32*PX+1;let z0=c.cz+b.1 as i32*PZ+1;
            for z in z0..=z0+PZ-1-d {
                for x in x0..=x0+PX-1-w {
                    if self.fits(x,z,w,d).is_some()&&self.airy(x,z,w,d){return Some((x,z,rank));}
                }
            }
        }
        None
    }

    /// A street proposal has to create real frontage for at least one
    /// free lot of the currently needed kind; do not pave unused squares
    /// merely to expand the city's map colour.
    fn future_lots(&self,k:usize,b:(i16,i16),kind:u8,new_block:bool)->Vec<(i32,i32,u128,u128)> {
        let c=&self.cities[k];let def=&self.defs[kind as usize];let (w,d)=(def.w as i32,def.d as i32);
        if w<1||d<1||w>=PX||d>=PZ{return vec![];}
        let x0=c.cx+b.0 as i32*PX;let z0=c.cz+b.1 as i32*PZ;
        let bit=|x:i32,z:i32|1u128<<((z-z0)*(PX+1)+x-x0);
        let mut lots=Vec::new();
        for z in z0+1..=z0+PZ-d {for x in x0+1..=x0+PX-w {
            if !self.airy(x,z,w,d){continue;}
            let mut lo=f32::MAX;let mut hi=f32::MIN;let mut footprint=0;
            let vacant=(z..z+d).all(|zz|(x..x+w).all(|xx|self.map.idx(xx,zz).is_some_and(|i|{
                let free=self.map.buildable(i)||(new_block&&self.map.kind[i]==terrain::SHALLOW&&!self.map.road[i]&&self.map.building[i]==0);
                let h=self.map.cell_height(i);lo=lo.min(h);hi=hi.max(h);footprint|=bit(xx,zz);
                free&&!self.roadworks_reserved(i)&&!self.car_on_cell(i)
            })));
            if !vacant||!(hi-lo<=if new_block{20.0}else{5.0}){continue;}
            let mut frontage=0;
            for xx in x..x+w{frontage|=bit(xx,z-1)|bit(xx,z+d);}
            for zz in z..z+d{frontage|=bit(x-1,zz)|bit(x+w,zz);}
            lots.push((x,z,footprint,frontage));
        }}
        lots
    }

    /// Evaluate the same row-major, non-overlapping lot selection for each
    /// candidate street. Terrain, height, cars and reservations are constant
    /// during a planning call, so only the new road masks vary by proposal.
    fn future_frontage(lots:&[(i32,i32,u128,u128)],street:u128,w:i32,d:i32)->usize {
        let mut selected=Vec::<(i32,i32)>::new();
        let gap=i32::from(w*d>1);
        for &(x,z,footprint,frontage) in lots {
            if frontage&street!=0&&footprint&street==0&&selected.iter().all(|&(a,b)|x+w+gap<=a||a+w+gap<=x||z+d+gap<=b||b+d+gap<=z) {
                selected.push((x,z));
            }
        }
        selected.len()
    }

    /// Plan one connected local street on the existing grid alignment. The
    /// seed selects families of geometry: short straight access streets,
    /// longer one-corner corridors, and perpendicular branches/dead ends.
    /// A proposal must not complete another closed 8x8 perimeter.
    fn local_street(&self,k:usize,b:(i16,i16),kind:u8,new_block:bool)->Option<Vec<u32>> {
        let c=&self.cities[k];let city=k as u16+1;
        let x=c.cx+b.0 as i32*PX;let z=c.cz+b.1 as i32*PZ;
        let edges:[Vec<(i32,i32)>;4]=[
            (0..=PX).map(|a|(x+a,z)).collect(),
            (0..=PZ).map(|a|(x+PX,z+a)).collect(),
            (0..=PX).rev().map(|a|(x+a,z+PZ)).collect(),
            (0..=PZ).rev().map(|a|(x,z+a)).collect(),
        ];
        // A shared edge belongs to two grid blocks; a single shared
        // corner also belongs to four. The previous test only inspected
        // the block being planned, so later projects could close the
        // entire perimeter of an adjacent block. Record every still-open
        // uniform perimeter that could be completed by this proposal.
        // Existing loops (including old saves) remain unchanged.
        let mut closing_masks=Vec::new();
        for dz in -1..=1 {for dx in -1..=1 {
            let bx=x+dx*PX;let bz=z+dz*PZ;
            let mut missing=0u128;let mut possible=true;
            for zz in bz..=bz+PZ {for xx in bx..=bx+PX {
                if xx!=bx&&xx!=bx+PX&&zz!=bz&&zz!=bz+PZ{continue;}
                match self.map.idx(xx,zz) {
                    Some(i) if self.map.road[i]=>{},
                    Some(_) if (x..=x+PX).contains(&xx)&&(z..=z+PZ).contains(&zz)=>{
                        missing|=1u128<<((zz-z)*(PX+1)+xx-x);
                    },
                    _=>possible=false,
                }
            }}
            if possible&&missing!=0{closing_masks.push(missing);}
        }}
        let mut shapes=Vec::<(u8,Vec<(i32,i32)>)>::new();
        for side in 0..4 {
            shapes.push((0,edges[side].clone()));
            shapes.push((0,edges[side].iter().copied().take(5).collect()));
            shapes.push((0,edges[side].iter().copied().rev().take(5).collect()));
            let mut corner=edges[side].clone();corner.extend(edges[(side+1)%4].iter().copied());
            shapes.push((1,corner));
            // Real house entrances/plots can occupy the geometric midpoint.
            // Offset branches along the existing grid rather than forcing a
            // road through a building or always repeating the centre line.
            for offset in 2..=6 {
                let (sx,sz,dx,dz)=match side{0=>(x+offset,z,0,1),1=>(x+PX,z+offset,-1,0),2=>(x+offset,z+PZ,0,-1),_=>(x,z+offset,1,0)};
                shapes.push((2,(0..=4).map(|a|(sx+dx*a,sz+dz*a)).collect()));
                shapes.push((2,(0..=8).map(|a|(sx+dx*a,sz+dz*a)).collect()));
            }
        }
        let seed=hash(c.seed^(b.0 as u16 as u32).rotate_left(11)^(b.1 as u16 as u32).rotate_left(23));
        let desired=(seed%3) as u8;
        let lots=self.future_lots(k,b,kind,new_block);
        if lots.is_empty(){return None;}
        let def=&self.defs[kind as usize];let (w,d)=(def.w as i32,def.d as i32);

        // Each proposal is contained in this 9×9 planning window. Inspect
        // the immutable map state once; later candidates use exact masks.
        let mut valid_mask=0u128;
        let mut road_mask=0u128;
        let mut connected_mask=0u128;
        let mut ids=[0u32;81];
        let mut west=0u128;let mut east=0u128;
        for zz in 0..=PZ {for xx in 0..=PX {
            let bit_index=(zz*(PX+1)+xx) as usize;
            let bit=1u128<<bit_index;
            if xx==0 {west|=bit;} if xx==PX {east|=bit;}
            let Some(i)=self.map.idx(x+xx,z+zz)else{continue;};
            ids[bit_index]=i as u32;
            let owner=self.map.city[i];
            if owner!=city&&!(new_block&&owner==0){continue;}
            if self.map.road[i] {valid_mask|=bit;road_mask|=bit;}
            else if self.map.buildable(i)&&!self.roadworks_reserved(i)&&!self.car_on_cell(i) {
                valid_mask|=bit;
                if (0..4).filter_map(|d|self.map.step(i,d)).any(|r|self.map.road[r]) {connected_mask|=bit;}
            }
        }}
        type Candidate=((std::cmp::Reverse<usize>,usize,u32,usize),Vec<u32>);
        let mut best:[Option<Candidate>;3]=[None,None,None];
        let mut short:[Option<Candidate>;3]=[None,None,None];
        for (n,(shape,points)) in shapes.into_iter().enumerate() {
            let proposed=points.into_iter().fold(0u128,|mask,(xx,zz)|mask|1u128<<((zz-z)*(PX+1)+xx-x));
            if proposed&!valid_mask!=0{continue;}
            let mask=proposed&!road_mask;
            if mask==0{continue;}
            let mut seen=mask&connected_mask;
            loop {
                let spread=(seen|((seen&!west)>>1)|((seen&!east)<<1)|(seen>>(PX+1))|(seen<<(PX+1)))&mask;
                if spread==seen{break;}
                seen=spread;
            }
            if seen!=mask{continue;}
            if closing_masks.iter().any(|&missing|mask&missing==missing){continue;}
            let capacity=Self::future_frontage(&lots,mask,w,d);
            if capacity==0{continue;}
            let len=mask.count_ones() as usize;
            let score=(std::cmp::Reverse(capacity),len,hash(seed^n as u32)%17,n);
            let cells=||{let mut bits=mask;let mut out=Vec::with_capacity(len);while bits!=0{let i=bits.trailing_zeros() as usize;out.push(ids[i]);bits&=bits-1;}out};
            let short_slot=&mut short[shape as usize];
            if len<=5&&capacity>=2&&short_slot.as_ref().is_none_or(|(old,_)|score<*old){*short_slot=Some((score,cells()));}
            let slot=&mut best[shape as usize];
            if slot.as_ref().is_none_or(|(old,_)|score<*old){*slot=Some((score,cells()));}
        }
        let maximum=best.iter().filter_map(|p|p.as_ref().map(|(s,_)|s.0.0)).max().unwrap_or(0);
        // A minority of grid branches are genuinely short local streets.
        // Select them only when they still serve several usable parcels and
        // at least half the frontage of the efficient longer corridor.
        if hash(seed^0xd97c_120f)%3==0&&short[desired as usize].as_ref().is_some_and(|(s,_)|s.0.0*2>=maximum){
            return short[desired as usize].take().map(|(_,cells)|cells);
        }
        if best[desired as usize].as_ref().is_some_and(|(s,_)|s.0.0*2>=maximum){return best[desired as usize].take().map(|(_,v)|v);}
        best.into_iter().flatten().min_by_key(|(score,_)|*score).map(|(_,cells)|cells)
    }

    /// Plan land only after the reservation can be accepted. Initially mark
    /// just its road cells as city land; if validation rejects the project,
    /// restore their exact owner. No road or ground is changed on failure.
    fn queue_local_street(&mut self,k:usize,b:(i16,i16),cells:Vec<u32>,new_block:bool)->bool {
        let city=k as u16+1;
        let old:Vec<_>=cells.iter().map(|&i|(i as usize,self.map.city[i as usize])).collect();
        for &(i,_) in &old{self.map.city[i]=city;}
        if !self.queue_roadworks(city,cells){for (i,owner) in old{self.map.city[i]=owner;}return false;}
        if new_block{self.claim_block(k,b,false);}
        else {for (i,owner) in old{if owner!=city{self.map.touch(i);}}}
        true
    }

    fn start_live_street(&mut self,k:usize,kind:u8,preferred_only:bool)->bool {
        use crate::districts::planned_zone;
        if self.roadworks_pending(k as u16+1){return false;}
        // When all actual lots are occupied, a compact new neighborhood
        // gives a coherent group of parcels. Avoid burying the existing
        // neighborhood under repeated tiny streets between its houses.
        let existing=self.district_blocks(k,kind);
        let c=&self.cities[k];let mut adjacent=BTreeSet::new();
        for &(x,z) in &c.blocks {for (dx,dz) in [(0,-1),(1,0),(0,1),(-1,0)] {
            let b=(x+dx,z+dz);if !c.blocks.contains(&b)&&self.block_ok(c.cx,c.cz,b,k as u16+1){adjacent.insert(b);}
        }}
        let dist=|(x,z):(i16,i16)|(x as i32).pow(2)+(z as i32).pow(2);
        let min=adjacent.iter().map(|&b|dist(b)).min().unwrap_or(0);
        let radius=c.blocks.iter().map(|&(x,z)|(x as i32).abs().max((z as i32).abs())).max().unwrap_or(0);
        let limit=min+(2*radius+3).max(4);
        let mut blocks:Vec<_>=adjacent.into_iter().map(|b|{
            let rank=district_rank(kind,planned_zone(c.seed,b));(rank,dist(b),b)
        }).filter(|&(rank,d,_)|!preferred_only||(rank<=1&&d<=limit)).collect();blocks.sort_unstable();
        for (_,_,b) in blocks {
            if let Some(cells)=self.local_street(k,b,kind,true){if self.queue_local_street(k,b,cells,true){return true;}}
        }
        // A constrained island or valley may have no contiguous vacant
        // new block, so then an additional internal branch is appropriate.
        for (rank,_,b) in existing {if !preferred_only||rank<=1 {
            if let Some(cells)=self.local_street(k,b,kind,false){if self.queue_local_street(k,b,cells,false){return true;}}
        }}
        false
    }

    fn build_live_civilian(&mut self,k:usize,kind:u8,progress:f32)->Option<Handle>{
        // Do not start another land/road project while the crew is busy.
        // Old parcels (and the portion of a new street already paved) are
        // still legitimate construction sites: the fit checks physical
        // frontage and excludes every pending road reservation.
        let lot=self.find_live_lot(k,kind);
        if self.roadworks_pending(k as u16+1){return lot.and_then(|(x,z,_)|self.place(kind,x,z,k as u16+1,progress));}
        if let Some((x,z,_))=lot {
            // Zoning remains a soft ranking among actual usable parcels;
            // never postpone ordinary construction for a preferred colour.
            return self.place(kind,x,z,k as u16+1,progress);
        }
        self.start_live_street(k,kind,false);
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
        if self.frontier {
            // A freshly founded settlement needs one real starter street
            // so the first house and builders' yard can be occupied. All
            // subsequent ordinary street growth is a road crew project.
            self.claim_block(k,(0,0),false);
            for a in x..=x+PX {if let Some(i)=self.map.idx(a,z+PZ){self.set_road(i,true);}}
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
        self.add_block(k,(0,0));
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
        // Existing prebuilt or saved towns keep the original paved corner.
        // A new frontier has just its short southern starter street, so
        // use that actual connected vertex instead of an unpaved cell whose
        // network id is zero. The intercity route search below is unchanged.
        let anchor=|x,z|self.map.idx(x,z).map(|i|{
            if self.frontier&&!self.map.road[i] {
                self.map.idx(x,z+PZ).filter(|&j|self.map.road[j]).unwrap_or(i)
            }else{i}
        });
        let (Some(from), Some(to))=(anchor(cx,cz),anchor(self.cities[other].cx,self.cities[other].cz)) else{return;};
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
        if self.cities[k].stock[MATERIALS]>=cost {
            let placed=if self.civilian_lot_use(kind).is_some(){self.build_live_civilian(k,kind,0.02)}else if self.roadworks_pending(k as u16+1){None}else{self.build(k,kind,0.02)};
            if placed.is_some(){self.pay_construction(k,cost);}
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

    /// Refine a newly generated town's preliminary parcel-grid streets, after
    /// the buildings and parking have chosen real doors, before cars exist.
    /// Retain the street at every entrance and preserve the whole connected
    /// road network (including the intercity highways). Cut only genuinely
    /// redundant straight reaches, turning paired square blocks into larger
    /// blocks and short access lanes. This is initial world generation only.
    fn shape_prebuilt_streets(&mut self,k:usize,original:&[bool]) {
        let city=k as u16+1;
        let c=&self.cities[k];
        let seed=c.seed;
        if c.blocks.len()<2{return;}
        let mut streets=BTreeSet::new();
        for &(bx,bz) in &c.blocks {
            let (x,z)=(c.cx+bx as i32*PX,c.cz+bz as i32*PZ);
            for zz in z..=z+PZ {for xx in x..=x+PX {
                if let Some(i)=self.map.idx(xx,zz) {
                    if self.map.road[i]&&self.map.city[i]==city {streets.insert(i);}
                }
            }}
        }
        let access:BTreeSet<_>=self.buildings.iter().filter(|b|b.alive).map(|b|b.access as usize).collect();
        let anchor=self.map.idx(c.cx,c.cz);
        let blocks=c.blocks.len();
        let is_straight=|i|matches!(self.map.road_mask(i),0b0101|0b1010);
        let removable=|i| streets.contains(&i)&&!original.get(i).copied().unwrap_or(false)&&!access.contains(&i)&&Some(i)!=anchor&&is_straight(i);
        // Find maximal vacant runs, not single-cell holes scattered everywhere.
        let mut runs=Vec::<Vec<usize>>::new();
        for &i in &streets {
            if !removable(i){continue;}
            let d=if self.map.road_mask(i)==0b0101 {0}else{1};
            if self.map.step(i,d).is_some_and(removable){continue;}
            let mut run=vec![i];
            let mut at=i;
            while let Some(j)=self.map.step(at,(d+2)%4).filter(|&j|removable(j)) {
                if self.map.road_mask(j)!=self.map.road_mask(i){break;}
                run.push(j);at=j;
            }
            if run.len()>=2 {runs.push(run);}
        }
        runs.sort_by_key(|r|{
            let i=r[r.len()/2];
            let sides=if self.map.road_mask(i)==0b0101 {[1,3]}else{[0,2]};
            let interior=sides.iter().all(|&d|self.map.step(i,d).is_some_and(|j|self.map.city[j]==city));
            // Interior cuts merge neighboring blocks first; exterior cuts
            // then break the repetitive outline into shorter access lanes.
            (!interior,Reverse(r.len()/3),hash(seed^r[0] as u32))
        });
        let mut removed=0;
        let budget=streets.len()/5;
        let mut gaps=0;
        for run in runs {
            if gaps>=blocks*2/3 || removed+run.len()>budget {continue;}
            // Earlier accepted gaps alter junction degrees. Check the entire
            // interval again, then verify its two surviving ends have an
            // alternate real route. If so no connected component can split.
            if run.iter().any(|&i|!self.map.road[i]||!matches!(self.map.road_mask(i),0b0101|0b1010)){continue;}
            let blocked:BTreeSet<_>=run.iter().copied().collect();
            let mut ends=Vec::new();
            for &i in &run {for d in 0..4 {if let Some(j)=self.map.step(i,d){if self.map.road[j]&&!blocked.contains(&j){ends.push(j);}}}}
            if ends.len()!=2||ends[0]==ends[1]{continue;}
            // Check connectivity using a shortest bounded detour, rather
            // than allowing a cut to force traffic across several blocks.
            let mut visited=BTreeSet::from([ends[0]]);
            let mut frontier=std::collections::VecDeque::from([(ends[0],0usize)]);
            let mut reachable=false;
            while let Some((i,distance))=frontier.pop_front() {
                if i==ends[1]{reachable=true;break;}
                if distance>=28{continue;}
                for d in 0..4 {
                    if let Some(j)=self.map.step(i,d) {
                        if self.map.road[j]&&!blocked.contains(&j)&&visited.insert(j){frontier.push_back((j,distance+1));}
                    }
                }
            }
            if !reachable{continue;}
            for &i in &run {self.set_road(i,false);}
            gaps+=1;removed+=run.len();
        }
        // Extend a few quiet side streets into vacant interior parcels. A
        // seeded turn makes a genuine L-shaped local road where space allows.
        let mut claimed=BTreeSet::new();
        let mut starts:Vec<_>=streets.iter().copied().filter(|&i|self.map.road[i]).collect();
        starts.sort_by_key(|&i|hash(seed.rotate_left(13)^i as u32));
        let mut branches=0;
        for i in starts {
            if branches>=blocks.div_ceil(4){break;}
            if self.map.road_mask(i).count_ones()!=2 {continue;}
            for d in 0..4 {
                let turn=(d+if hash(seed^i as u32)%2==0 {1}else{3})%4;
                let mut tip=i;let mut branch=Vec::new();
                for step in 0..4 {
                    let dir=if step<2 {d}else{turn};
                    let Some(j)=self.map.step(tip,dir)else{break;};
                    let (xx,zz)=self.map.xz(j);
                    let (rx,rz)=((xx-self.cities[k].cx).rem_euclid(PX),(zz-self.cities[k].cz).rem_euclid(PZ));
                    if rx==0||rz==0||self.map.city[j]!=city||!self.map.buildable(j)||branch.contains(&j)||
                        !(0..4).all(|n|self.map.step(j,n).is_none_or(|a|!self.map.road[a]||a==i)) {break;}
                    branch.push(j);tip=j;
                }
                if branch.len()<3{continue;}
                let (tx,tz)=self.map.xz(branch[0]);
                let sector=((tx-self.cities[k].cx).div_euclid(PX),(tz-self.cities[k].cz).div_euclid(PZ));
                if claimed.contains(&sector){continue;}
                for j in branch {self.set_road(j,true);}
                claimed.insert(sector);branches+=1;break;
            }
        }
        self.roads.rebuild(&self.map);
    }

    /// Ready-made world: countries with several cities each.
    pub fn populate(&mut self, countries: u32, cities: u32, people: u32) -> u32 {
        let first_city = self.cities.len();
        let original_roads=if self.frontier {Vec::new()}else{self.map.road.clone()};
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
            for k in first_city..self.cities.len() {self.shape_prebuilt_streets(k,&original_roads);}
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

#[cfg(test)]
mod civilian_district98_plan_tests {
    use super::*;
    use crate::districts::planned_zone;

    fn fixture(seed: u32) -> World {
        let mut w=World::new(128,97);
        w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.0);
        let country=w.add_country().unwrap();w.frontier=true;
        assert_eq!(w.found_city(country,64,64,0),Some(1));
        w.cities[0].seed=seed;
        w
    }
    fn block_of(w:&World,h:Handle)->(i16,i16) {
        let c=&w.cities[0];let b=w.b(h).unwrap();
        (((b.x as i32+b.w as i32/2-c.cx).div_euclid(PX)) as i16,((b.z as i32+b.d as i32/2-c.cz).div_euclid(PZ)) as i16)
    }

    #[test]
    fn established_grid_clusters_ordinary_buildings_by_land_use() {
        for seed in 0..4 {
            let mut w=fixture(seed);
            let old:Vec<_>=w.cities[0].buildings.iter().map(|&i|{
                let b=&w.buildings[i as usize];(i,b.x,b.z,b.kind,b.access)
            }).collect();
            for x in -2..=2 {for z in -2..=2 {if (x,z)!=(0,0){w.add_block(0,(x,z));}}}
            let mut uses=Vec::new();
            for kind in [COTTAGE,APARTMENT,OFFICE,SHOP,FACTORY,FARM,WAREHOUSE] {
                let h=w.build(0,kind,1.0).expect("civilian lot available");
                let block=block_of(&w,h);let zone=planned_zone(seed,block);
                uses.push((kind,block,zone));
            }
            assert!(uses.iter().all(|&(kind,_,zone)|match kind {
                COTTAGE=>matches!(zone,2|6), APARTMENT=>zone==2,
                OFFICE|SHOP=>matches!(zone,1|3), FACTORY|WAREHOUSE=>zone==4, FARM=>zone==5,
                _=>false
            }),"ordinary land uses should cluster in their own districts, seed={seed}: {uses:?}");
            assert_eq!(w.cities[0].blocks.len(),25,"already available lots must not force growth");
            for (i,x,z,kind,access) in old {let b=&w.buildings[i as usize];assert_eq!((b.x,b.z,b.kind,b.access),(x,z,kind,access));}
            let restored=World::load(&w.save()).unwrap();
            assert_eq!(restored.cities[0].blocks,w.cities[0].blocks);
        }
    }

    #[test]
    fn farming_prefers_a_compact_connected_outskirts_extension() {
        for seed in 0..4 {
            let mut w=fixture(seed);
            // Fill out a tiny settlement, then establish its first farm.
            assert!(w.build(0,HOUSE,1.0).is_some());
            assert!(w.build(0,SHOP,1.0).is_some());
            let before=w.cities[0].blocks.len();
            let h=w.build(0,FARM,1.0).expect("farm must build");
            assert_eq!(planned_zone(seed,block_of(&w,h)),5,"farm should establish a rural district if close suitable land exists");
            assert!(w.cities[0].blocks.len()<=before+2,"no chain of empty blocks for one farm");
        }
    }

    #[test]
    fn small_isolated_settlement_may_use_mixed_center_lots() {
        let mut w=fixture(3);
        for z in 0..128 {for x in 0..128 {
            if !(63..=73).contains(&x)||!(63..=73).contains(&z) {
                let i=w.map.idx(x,z).unwrap();w.map.kind[i]=terrain::DEEP;
            }
        }}
        let h=w.build(0,SHOP,1.0).expect("a compact island still needs a shop");
        assert_eq!(block_of(&w,h),(0,0));
        assert_eq!(w.cities[0].blocks.len(),1);
        assert!(w.map.road[w.b(h).unwrap().access as usize]);
    }
}

#[cfg(test)]
mod civilian_live_roads99_tests {
    use super::*;

    impl World {
    fn old_future_frontage(&self,k:usize,b:(i16,i16),kind:u8,new_block:bool,street:&BTreeSet<u32>)->usize {
        let c=&self.cities[k];let def=&self.defs[kind as usize];let (w,d)=(def.w as i32,def.d as i32);
        if w<1||d<1||w>=PX||d>=PZ{return 0;}
        let x0=c.cx+b.0 as i32*PX+1;let z0=c.cz+b.1 as i32*PZ+1;
        let new_road=|x,z|self.map.idx(x,z).is_some_and(|i|street.contains(&(i as u32)));
        let mut lots=Vec::<(i32,i32)>::new();
        let gap=i32::from(w*d>1);
        for z in z0..=z0+PZ-1-d {for x in x0..=x0+PX-1-w {
            let fronts=(x..x+w).any(|a|new_road(a,z-1)||new_road(a,z+d))
                ||(z..z+d).any(|a|new_road(x-1,a)||new_road(x+w,a));
            if !fronts||!self.airy(x,z,w,d){continue;}
            let mut lo=f32::MAX;let mut hi=f32::MIN;
            let vacant=(z..z+d).all(|zz|(x..x+w).all(|xx|self.map.idx(xx,zz).is_some_and(|i|{
                let free=self.map.buildable(i)||(new_block&&self.map.kind[i]==terrain::SHALLOW&&!self.map.road[i]&&self.map.building[i]==0);
                let h=self.map.cell_height(i);lo=lo.min(h);hi=hi.max(h);
                free&&!street.contains(&(i as u32))&&!self.roadworks_reserved(i)&&!self.car_on_cell(i)
            })));
            // Initial land preparation grades the new block, but not an
            // existing storied neighborhood. The actual fit is rechecked
            // after a crew completes the street.
            if vacant&&hi-lo<=if new_block{20.0}else{5.0} {
                // Count slots which can coexist; overlapping alternatives
                // do not make a longer street look more valuable.
                if lots.iter().all(|&(a,b)|x+w+gap<=a||a+w+gap<=x||z+d+gap<=b||b+d+gap<=z){lots.push((x,z));}
            }
        }}
        lots.len()
    }

    }

    #[test]
    fn frontage_mask_preserves_old_exact_capacity() {
        let mut old_time=std::time::Duration::ZERO;
        let mut new_time=std::time::Duration::ZERO;
        let mut w=frontier(13);
        let (x,z)=(w.cities[0].cx,w.cities[0].cz);
        for step in 0..6 {
            if step>0 {
                let i=w.map.idx(x+step,z+step).unwrap();
                if w.map.building[i]==0 {w.map.kind[i]=if step%2==0{terrain::RUBBLE}else{terrain::SHALLOW};}
            }
            for kind in [HOUSE,SHOP,OFFICE,FACTORY,FARM] {for new in [false,true] {
                let t=std::time::Instant::now();
                let lots=w.future_lots(0,(0,0),kind,new);
                new_time+=t.elapsed();
                let def=&w.defs[kind as usize];
                for seed in 0..50u32 {
                    let mut cells=BTreeSet::new();let mut mask=0u128;
                    for dz in 0..=PZ {for dx in 0..=PX {
                        let b=(dz*(PX+1)+dx) as u32;
                        if hash(seed^b.rotate_left(15))%5==0 {
                            cells.insert(w.map.idx(x+dx,z+dz).unwrap() as u32);mask|=1u128<<b;
                        }
                    }}
                    let t=std::time::Instant::now();
                    let old=w.old_future_frontage(0,(0,0),kind,new,&cells);
                    old_time+=t.elapsed();
                    let t=std::time::Instant::now();
                    let current=World::future_frontage(&lots,mask,def.w as i32,def.d as i32);
                    new_time+=t.elapsed();
                    assert_eq!(current,old);
                }
            }}
        }
        println!("3000 candidate scores: old {old_time:?}, prepared {new_time:?}");
    }


    fn frontier(seed:u32)->World{
        let mut w=World::new(96,91);w.map.kind.fill(terrain::GRASS);w.map.height.fill(3.0);
        let country=w.add_country().unwrap();w.frontier=true;
        assert_eq!(w.found_city(country,44,44,24),Some(1));w.cities[0].seed=seed;w
    }
    fn streets(w:&World)->usize{w.map.road.iter().filter(|&&r|r).count()}
    fn pending(w:&World)->Vec<usize>{(0..w.map.n*w.map.n).filter(|&i|w.roadworks_reserved(i)).collect()}
    fn finish_neutral(w:&mut World)->usize{
        let mut n=0;
        while let Some((city,target,access,_))=w.roadwork_call(1){
            assert!(w.map.road[access as usize]);let before=streets(w);
            assert!(w.complete_roadwork(city,target));assert_eq!(streets(w),before+1);n+=1;
            assert!(n<=17);
        }
        assert!(!w.roadworks_pending(1));n
    }

    #[test]
    fn fresh_frontier_has_only_the_necessary_straight_starter_street(){
        let w=frontier(1);
        assert_eq!(w.cities[0].blocks.len(),1);
        assert_eq!(streets(&w),9,"do not pave a whole square at settlement bootstrap");
        assert_eq!(w.cities[0].buildings.len(),2);
        for &i in &w.cities[0].buildings{let b=&w.buildings[i as usize];assert!(w.map.road[b.access as usize]);}
        assert!(!w.roadworks_pending(1));
    }

    #[test]
    fn ordinary_growth_waits_for_road_cells_and_claims_only_once(){
        let mut w=frontier(17);
        // An ordinary established but occupied block cannot offer a new
        // parcel. Leave its original real houses and street unchanged.
        let c=&w.cities[0];let (cx,cz)=(c.cx,c.cz);
        for &i in &w.cities[0].buildings{w.buildings[i as usize].progress=1.0;}
        for z in cz+1..cz+PZ{for x in cx+1..cx+PX {
            let i=w.map.idx(x,z).unwrap();if w.map.building[i]==0{w.map.kind[i]=terrain::RUBBLE;}
        }}
        w.refresh_stats();let roads=streets(&w);let slots=w.cities[0].buildings.len();
        w.grow(0);
        assert!(w.roadworks_pending(1),"ordinary growth must reserve a road project");
        assert_eq!(streets(&w),roads,"plan must not pave in the growth update");
        assert_eq!(w.cities[0].blocks.len(),2);assert_eq!(w.cities[0].buildings.len(),slots);
        let cells=pending(&w);assert!(!cells.is_empty());assert!(cells.len()<=17);
        let owner=w.map.city.clone();
        for _ in 0..4{w.grow(0);assert_eq!(pending(&w),cells);assert_eq!(w.map.city,owner);assert_eq!(streets(&w),roads);assert_eq!(w.cities[0].blocks.len(),2);}
        assert_eq!(finish_neutral(&mut w),cells.len());assert_eq!(streets(&w),roads+cells.len());
        w.grow(0);
        assert!(w.cities[0].buildings.len()>slots,"a real parcel becomes available after physical street completion");
        let b=&w.buildings[*w.cities[0].buildings.last().unwrap() as usize];assert!(w.map.road[b.access as usize]);
    }

    #[test]
    fn live_grid_plans_vary_in_shape_and_length_without_closed_perimeters(){
        let mut lengths=BTreeSet::new();let mut topology=BTreeSet::new();
        for seed in 0..20 {
            let mut w=frontier(seed);let old=streets(&w);
            assert!(w.start_live_street(0,SHOP,false));let cells=pending(&w);lengths.insert(cells.len());
            assert_eq!(streets(&w),old);
            let (cx,cz)=(w.cities[0].cx,w.cities[0].cz);
            let inner=cells.iter().any(|&i|{let (x,z)=w.map.xz(i);w.cities[0].blocks.iter().any(|&(bx,bz)|{let x0=cx+bx as i32*PX;let z0=cz+bz as i32*PZ;x>x0&&x<x0+PX&&z>z0&&z<z0+PZ})});
            let rows:BTreeSet<_>=cells.iter().map(|&i|w.map.xz(i).1).collect();let cols:BTreeSet<_>=cells.iter().map(|&i|w.map.xz(i).0).collect();
            topology.insert((inner,rows.len()>1&&cols.len()>1));
            assert_eq!(finish_neutral(&mut w),cells.len());
            for &(bx,bz) in &w.cities[0].blocks {
                let x0=cx+bx as i32*PX;let z0=cz+bz as i32*PZ;
                let closed=(0..=PX).all(|a|[z0,z0+PZ].iter().all(|&z|w.map.road[w.map.idx(x0+a,z).unwrap()]))
                    &&(0..=PZ).all(|a|[x0,x0+PX].iter().all(|&x|w.map.road[w.map.idx(x,z0+a).unwrap()]));
                assert!(!closed,"live grid must not close another uniform square");
            }
        }
        assert!(lengths.len()>=3,"street lengths were {lengths:?}");
        assert!(topology.iter().any(|&(inner,_)|inner),"at least one real internal branch: {topology:?}");
        assert!(topology.iter().any(|&(_,corner)|corner),"at least one actual corner: {topology:?}");
    }

    #[test]
    fn two_new_frontier_towns_use_their_real_starter_streets_for_connection(){
        let mut w=World::new(128,92);w.map.kind.fill(terrain::GRASS);w.map.height.fill(3.0);
        let country=w.add_country().unwrap();w.frontier=true;
        assert_eq!(w.found_city(country,28,28,24),Some(1));
        assert_eq!(w.found_city(country,82,82,24),Some(2));
        let a=w.map.idx(28,28+PZ).unwrap();let b=w.map.idx(82,82+PZ).unwrap();
        assert!(w.map.road[a]&&w.map.road[b]);assert_ne!(w.roads.net[a],0);
        assert_eq!(w.roads.net[a],w.roads.net[b],"actual starter streets share a real road network");
    }

    #[test]
    fn frontier_real_settlers_finish_a_street_then_build_the_next_parcel(){
        use crate::services::{Duty,Phase};
        let mut w=World::new(96,91);w.map.kind.fill(terrain::GRASS);w.map.height.fill(3.0);
        let country=w.add_country().unwrap();w.frontier=true;w.cfg.auto_growth=true;
        assert_eq!(w.found_city(country,44,44,24),Some(1));
        let initial=streets(&w);assert_eq!(initial,9);
        let mut queued=false;let mut worked=false;let mut complete=false;let mut had_pending=false;let mut slots=0;let mut previous=initial;
        // Simulate only ordinary civilian updates. No shortcut moves or
        // synthetic completion calls: first settlers finish construction,
        // go to their jobs and a real two-person crew completes the street.
        for _ in 0..20_000 {
            w.tick+=1;
            if w.roads.dirty&&w.tick%10==0{w.roads.rebuild(&w.map);}
            w.update_people();w.update_services();if w.tick%10==0{w.update_power();}w.update_cities();
            let pending=w.roadworks_pending(1);let count=streets(&w);
            if pending&&!queued {queued=true;slots=w.cities[0].buildings.len();assert_eq!(count,initial);}
            if w.services.fleet.iter().any(|t|t.duty==Duty::RoadBuild&&t.phase==Phase::Work&&t.crew.len()==2&&t.crew[0].who!=t.crew[1].who&&t.crew.iter().all(|h|w.p(h.who).is_some_and(|p|p.state==State::Duty))){worked=true;}
            if (pending||had_pending)&&count>previous{assert_eq!(count,previous+1);assert!(worked,"ordinary crew reaches site before paving");}
            if queued&&had_pending&&!pending&&count>initial {complete=true;}
            if complete&&w.cities[0].buildings.len()>slots {
                let b=&w.buildings[*w.cities[0].buildings.last().unwrap() as usize];assert!(w.map.road[b.access as usize]);
                assert!(worked);return;
            }
            had_pending=pending;previous=count;
        }
        panic!("frontier failed to resume: queued={queued} crew={worked} completed={complete}");
    }

    #[test]
    fn repeated_live_streets_never_complete_neighboring_uniform_square(){
        for seed in 0..24 {
            let mut w=frontier(seed);
            for phase in 0..20 {
                assert!(w.start_live_street(0,SHOP,false),"seed {seed} phase {phase}");
                finish_neutral(&mut w);
                let (cx,cz)=(w.cities[0].cx,w.cities[0].cz);
                for &(bx,bz) in &w.cities[0].blocks {
                    let x0=cx+bx as i32*PX;let z0=cz+bz as i32*PZ;
                    let closed=(0..=PX).all(|a|[z0,z0+PZ].iter().all(|&z|w.map.road[w.map.idx(x0+a,z).unwrap()]))
                        &&(0..=PZ).all(|a|[x0,x0+PX].iter().all(|&x|w.map.road[w.map.idx(x,z0+a).unwrap()]));
                    assert!(!closed,"seed {seed} phase {phase} closed ({bx},{bz})");
                }
            }
        }
    }

    #[test]
    fn rejected_road_plan_does_not_claim_or_grade_any_land(){
        let mut w=frontier(1);let owner=w.map.city.clone();let heights=w.map.height.clone();let roads=w.map.road.clone();let blocks=w.cities[0].blocks.clone();
        let detached=w.map.idx(70,70).unwrap() as u32;
        assert!(!w.queue_local_street(0,(3,3),vec![detached],true));
        assert_eq!(w.map.city,owner);assert_eq!(w.map.height,heights);assert_eq!(w.map.road,roads);assert_eq!(w.cities[0].blocks,blocks);
    }
}

#[cfg(test)]
mod civilian_prebuilt010_tests {
    use super::*;
    fn rings(w:&World,k:usize)->usize{
        let c=&w.cities[k];
        c.blocks.iter().filter(|&&(bx,bz)| {
            let (x,z)=(c.cx+bx as i32*PX,c.cz+bz as i32*PZ);
            (0..=PX).all(|dx|[z,z+PZ].iter().all(|&zz|w.map.idx(x+dx,zz).is_some_and(|i|w.map.road[i])))
            && (0..=PZ).all(|dz|[x,x+PX].iter().all(|&xx|w.map.idx(xx,z+dz).is_some_and(|i|w.map.road[i])))
        }).count()
    }
    #[test]
    fn ready_towns_have_diverse_connected_streets_with_every_real_entrance(){
        let mut total_removed=0;let mut total_rings=0;
        for seed in [7,13,42,93,127]{
            let mut w=World::new(128,seed);
            w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.0);
            let country=w.add_country().unwrap();w.found_city(country,64,64,900).unwrap();
            w.seed_parking(0,900);w.roads.rebuild(&w.map);
            let before=w.map.road.clone();let loops=rings(&w,0);
            let buildings=w.cities[0].buildings.clone();
            let bound:Vec<_>=buildings.iter().map(|&i|w.buildings[i as usize].access as usize).collect();
            let nets=w.roads.nets;
            w.shape_prebuilt_streets(0,&[]);
            let after=rings(&w,0);
            let removed=before.iter().zip(&w.map.road).filter(|(a,b)|**a&&!**b).count();
            let added=before.iter().zip(&w.map.road).filter(|(a,b)|!**a&&**b).count();
            eprintln!("seed {seed}: loops {loops}->{after}, roads removed {removed}, added {added}, nets {nets}->{}",w.roads.nets);
            total_removed+=removed;total_rings+=loops-after;
            assert_eq!(w.roads.nets,nets);
            assert_eq!(w.cities[0].buildings,buildings);
            assert!(bound.iter().all(|&a|w.map.road[a]&&w.roads.net[a]==w.roads.net[bound[0]]));
            assert!(after<loops,"must change visible square pattern on every seed");
        }
        assert!(total_removed>=30&&total_rings>=10);
    }
}

#[cfg(test)]
mod civilian_street_masks013_tests {
    use super::*;
    impl World {
    fn local_street_old013(&self,k:usize,b:(i16,i16),kind:u8,new_block:bool)->Option<Vec<u32>> {
        let c=&self.cities[k];let city=k as u16+1;
        let x=c.cx+b.0 as i32*PX;let z=c.cz+b.1 as i32*PZ;
        let edges:[Vec<(i32,i32)>;4]=[
            (0..=PX).map(|a|(x+a,z)).collect(),
            (0..=PZ).map(|a|(x+PX,z+a)).collect(),
            (0..=PX).rev().map(|a|(x+a,z+PZ)).collect(),
            (0..=PZ).rev().map(|a|(x,z+a)).collect(),
        ];
        // A shared edge belongs to two grid blocks; a single shared
        // corner also belongs to four. The previous test only inspected
        // the block being planned, so later projects could close the
        // entire perimeter of an adjacent block. Record every still-open
        // uniform perimeter that could be completed by this proposal.
        // Existing loops (including old saves) remain unchanged.
        let mut closing_masks=Vec::new();
        for dz in -1..=1 {for dx in -1..=1 {
            let bx=x+dx*PX;let bz=z+dz*PZ;
            let mut missing=0u128;let mut possible=true;
            for zz in bz..=bz+PZ {for xx in bx..=bx+PX {
                if xx!=bx&&xx!=bx+PX&&zz!=bz&&zz!=bz+PZ{continue;}
                match self.map.idx(xx,zz) {
                    Some(i) if self.map.road[i]=>{},
                    Some(_) if (x..=x+PX).contains(&xx)&&(z..=z+PZ).contains(&zz)=>{
                        missing|=1u128<<((zz-z)*(PX+1)+xx-x);
                    },
                    _=>possible=false,
                }
            }}
            if possible&&missing!=0{closing_masks.push(missing);}
        }}
        let mut shapes=Vec::<(u8,Vec<(i32,i32)>)>::new();
        for side in 0..4 {
            shapes.push((0,edges[side].clone()));
            shapes.push((0,edges[side].iter().copied().take(5).collect()));
            shapes.push((0,edges[side].iter().copied().rev().take(5).collect()));
            let mut corner=edges[side].clone();corner.extend(edges[(side+1)%4].iter().copied());
            shapes.push((1,corner));
            // Real house entrances/plots can occupy the geometric midpoint.
            // Offset branches along the existing grid rather than forcing a
            // road through a building or always repeating the centre line.
            for offset in 2..=6 {
                let (sx,sz,dx,dz)=match side{0=>(x+offset,z,0,1),1=>(x+PX,z+offset,-1,0),2=>(x+offset,z+PZ,0,-1),_=>(x,z+offset,1,0)};
                shapes.push((2,(0..=4).map(|a|(sx+dx*a,sz+dz*a)).collect()));
                shapes.push((2,(0..=8).map(|a|(sx+dx*a,sz+dz*a)).collect()));
            }
        }
        let seed=hash(c.seed^(b.0 as u16 as u32).rotate_left(11)^(b.1 as u16 as u32).rotate_left(23));
        let desired=(seed%3) as u8;
        let lots=self.future_lots(k,b,kind,new_block);
        if lots.is_empty(){return None;}
        let def=&self.defs[kind as usize];let (w,d)=(def.w as i32,def.d as i32);

        type Candidate=((std::cmp::Reverse<usize>,usize,u32,usize),Vec<u32>);
        let mut best:[Option<Candidate>;3]=[None,None,None];
        let mut short:[Option<Candidate>;3]=[None,None,None];
        for (n,(shape,points)) in shapes.into_iter().enumerate() {
            let mut cells=BTreeSet::new();
            let valid=points.into_iter().all(|(x,z)|self.map.idx(x,z).is_some_and(|i|{
                let owner=self.map.city[i];
                if owner!=city&&!(new_block&&owner==0){return false;}
                if self.map.road[i]{return true;}
                if !self.map.buildable(i)||self.roadworks_reserved(i)||self.car_on_cell(i){return false;}
                cells.insert(i as u32);true
            }));
            if !valid||cells.is_empty(){continue;}
            let mut seen=BTreeSet::new();let mut todo=Vec::new();
            for &i in &cells {
                if (0..4).filter_map(|d|self.map.step(i as usize,d)).any(|r|self.map.road[r]) {
                    seen.insert(i);todo.push(i);
                }
            }
            while let Some(i)=todo.pop(){for j in (0..4).filter_map(|d|self.map.step(i as usize,d)) {
                let j=j as u32;if cells.contains(&j)&&seen.insert(j){todo.push(j);}
            }}
            if seen.len()!=cells.len(){continue;}
            let mask=cells.iter().fold(0u128,|mask,&i|{
                let (cx,cz)=self.map.xz(i as usize);
                mask|1u128<<((cz-z)*(PX+1)+cx-x)
            });
            if closing_masks.iter().any(|&missing|mask&missing==missing){continue;}
            let capacity=Self::future_frontage(&lots,mask,w,d);
            if capacity==0{continue;}
            let score=(std::cmp::Reverse(capacity),cells.len(),hash(seed^n as u32)%17,n);
            let short_slot=&mut short[shape as usize];
            if cells.len()<=5&&capacity>=2&&short_slot.as_ref().is_none_or(|(old,_)|score<*old){*short_slot=Some((score,cells.iter().copied().collect()));}
            let slot=&mut best[shape as usize];
            if slot.as_ref().is_none_or(|(old,_)|score<*old){*slot=Some((score,cells.into_iter().collect()));}
        }
        let maximum=best.iter().filter_map(|p|p.as_ref().map(|(s,_)|s.0.0)).max().unwrap_or(0);
        // A minority of grid branches are genuinely short local streets.
        // Select them only when they still serve several usable parcels and
        // at least half the frontage of the efficient longer corridor.
        if hash(seed^0xd97c_120f)%3==0&&short[desired as usize].as_ref().is_some_and(|(s,_)|s.0.0*2>=maximum){
            return short[desired as usize].take().map(|(_,cells)|cells);
        }
        if best[desired as usize].as_ref().is_some_and(|(s,_)|s.0.0*2>=maximum){return best[desired as usize].take().map(|(_,v)|v);}
        best.into_iter().flatten().min_by_key(|(score,_)|*score).map(|(_,cells)|cells)
    }

    }

    #[test]
    fn exact_street_plans_and_cost() {
        let mut w=World::new(256,7);w.cfg.auto_war=false;w.cfg.auto_growth=false;
        assert_eq!(w.populate(2,3,900),6);
        let mut cases=Vec::new();
        for (k,c) in w.cities.iter().enumerate(){
            for &(x,z) in &c.blocks {
                for kind in [HOUSE,SHOP,OFFICE,FARM]{
                    for (dx,dz) in [(0,0),(1,0),(0,1),(-1,0),(0,-1)] {
                        let b=(x+dx,z+dz);
                        cases.push((k,b,kind,!c.blocks.contains(&b)));
                    }
                }
            }
        }
        let now=std::time::Instant::now();
        let expected:Vec<_>=cases.iter().map(|&(k,b,kind,new)|w.local_street_old013(k,b,kind,new)).collect();
        let old=now.elapsed();
        let now=std::time::Instant::now();
        let actual:Vec<_>=cases.iter().map(|&(k,b,kind,new)|w.local_street(k,b,kind,new)).collect();
        let optimized=now.elapsed();
        assert_eq!(expected,actual);
        eprintln!("{} actual city street proposals: old {:?} new {:?}, {} feasible",cases.len(),old,optimized,actual.iter().filter(|a|a.is_some()).count());
        let mut pair=Vec::new();
        for r in 0..4 {
            let reference=||{let t=std::time::Instant::now();for &(k,b,kind,new) in &cases {std::hint::black_box(w.local_street_old013(k,b,kind,new));}t.elapsed()};
            let current=||{let t=std::time::Instant::now();for &(k,b,kind,new) in &cases {std::hint::black_box(w.local_street(k,b,kind,new));}t.elapsed()};
            let (a,b)=if r%2==0{(reference(),current())}else{let b=current();(reference(),b)};
            pair.push((a,b));
        }
        eprintln!("alternating warmed planner comparisons: {pair:?}");
    }

    #[test]
    fn exact_frontier_masks_near_edges_and_pending_projects() {
        for seed in [1,7,17,31,42,99] {
            let mut w=World::new(96,seed);w.map.kind.fill(terrain::GRASS);w.map.height.fill(3.);
            let country=w.add_country().unwrap();w.frontier=true;
            assert_eq!(w.found_city(country,8,8,24),Some(1));
            let compare=|w:&World| {
                for bz in -2..=2 {for bx in -2..=2 {
                    let b=(bx,bz);
                    for kind in [HOUSE,SHOP,OFFICE,FARM] {for new in [false,true] {
                        assert_eq!(w.local_street_old013(0,b,kind,new),w.local_street(0,b,kind,new),"seed {seed} {b:?} {kind} {new}");
                    }}
                }}
            };
            compare(&w);
            assert!(w.start_live_street(0,SHOP,false));assert!(w.roadworks_pending(1));compare(&w);
            let road=w.map.idx(8,16).unwrap();w.set_road(road,false); // dirty graph, pending reservation remains
            compare(&w);
            w.roads.rebuild(&w.map);compare(&w);
        }
    }
}
