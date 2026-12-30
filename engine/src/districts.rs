//! A read-only civilian land-use view of the established city street grid.
//!
//! The plan depends only on a city's original seed and block coordinates:
//! expansion, save/load and unrelated randomness never repaint the plan.
//! The actual layer deliberately describes only ordinary civilian buildings.
use crate::catalog::{kind::*, Role};
use crate::map::CELL;
use crate::world::World;
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write;

pub const CENTER: u8 = 1;
pub const RESIDENTIAL: u8 = 2;
pub const COMMERCIAL: u8 = 3;
pub const INDUSTRIAL: u8 = 4;
pub const AGRICULTURAL: u8 = 5;
pub const SUBURBAN: u8 = 6;
pub const MIXED: u8 = 7;
pub const BLOCK_CELLS: i32 = 8;

/// The urban ring is independent of current city size. A village may have
/// just one central block; when it grows the existing centre doesn't move.
pub fn band(block: (i16, i16)) -> u8 {
    match (block.0 as i32).abs().max((block.1 as i32).abs()) {
        0 => 1,
        1 => 2,
        _ => 3,
    }
}

/// A connected commercial avenue in the inner ring and separate industrial,
/// agricultural and low-density residential directions outside it. Rotation
/// varies the plan between cities without consuming simulation RNG state.
pub fn planned_zone(seed: u32, block: (i16, i16)) -> u8 {
    let (a, b) = (block.0 as i32, block.1 as i32);
    let (x, z) = match seed % 4 {
        0 => (a, b),
        1 => (b, -a),
        2 => (-a, -b),
        _ => (-b, a),
    };
    let r = x.abs().max(z.abs());
    match r {
        0 => CENTER,
        1 if z < 0 && -z >= x.abs() => COMMERCIAL,
        1 => RESIDENTIAL,
        _ if x >= z.abs() => INDUSTRIAL,
        _ if -x >= z.abs() => AGRICULTURAL,
        2 if z < 0 => COMMERCIAL,
        _ => SUBURBAN,
    }
}

/// Explicit ordinary-civilian catalogue allowlist. Unknown, specialized
/// infrastructure and non-civilian kinds do not contribute to this layer.
pub fn civilian_zone(kind: u8) -> Option<u8> {
    Some(match kind {
        HOUSE | APARTMENT | TOWER | COTTAGE..=PANORAMA => RESIDENTIAL,
        SHOP | RESTAURANT | OFFICE | crate::traffic::DEALER => COMMERCIAL,
        CHP | FACTORY | MINE | BUILDERS | WAREHOUSE | crate::traffic::FACTORY => INDUSTRIAL,
        FARM => AGRICULTURAL,
        CITY_HALL => CENTER,
        HOSPITAL | SCHOOL | FIRE | PARK | CEMETERY | FUNERAL | DUMP | crate::traffic::PARKING => MIXED,
        _ => return None,
    })
}

#[derive(Default)]
struct Totals {
    blocks: u32,
    buildings: u32,
    housing: u32,
    jobs: u32,
    residents: u32,
}
impl Totals {
    fn add(&mut self, other: &Self) {
        self.blocks += other.blocks;
        self.buildings += other.buildings;
        self.housing += other.housing;
        self.jobs += other.jobs;
        self.residents += other.residents;
    }
}

#[derive(Default)]
struct BlockUse {
    totals: Totals,
    area: [u32; 8],
    lowrise: u32,
}

/// The actual land use is based on occupied civilian footprint, not on a
/// particular building handle, floor count or simulation tick. Old mixed
/// urban blocks remain mixed; unlocked land retains its planned colour.
fn actual_zone(plan: u8, ring: u8, usage: &BlockUse) -> u8 {
    if ring == 1 { return CENTER; }
    let sum: u32 = usage.area.iter().sum();
    if sum == 0 { return plan; }
    let dominant = (CENTER..=MIXED)
        .max_by_key(|&z| usage.area[z as usize]).unwrap_or(MIXED);
    if usage.area[dominant as usize] * 100 < sum * 55 {
        return MIXED;
    }
    // Civic buildings make the centre prominent without labelling every
    // satellite block that contains a town hall as a new city centre.
    if dominant == CENTER {
        return MIXED;
    }
    if dominant == RESIDENTIAL && ring == 3
        && usage.lowrise * 2 >= usage.area[RESIDENTIAL as usize] {
        return SUBURBAN;
    }
    dominant
}

/// Checked catalogue attributes prevent a custom saved catalogue from
/// introducing an unrelated kind at one of the default civilian IDs.
pub(crate) fn known_use(kind: u8, role: Role, output: u8) -> Option<u8> {
    if role == Role::Producer && output as usize == crate::catalog::ARMS { return None; }
    let zone = civilian_zone(kind)?;
    let matches_role = match zone {
        RESIDENTIAL => role == Role::Home,
        COMMERCIAL => matches!(role, Role::Shop | Role::Meal) || role == Role::Producer && kind == OFFICE,
        INDUSTRIAL | AGRICULTURAL => (role == Role::Producer && output as usize != crate::catalog::ARMS)
            || role == Role::Depot && kind == WAREHOUSE || role == Role::ThermalPower && kind == CHP,
        CENTER => role == Role::CityHall,
        MIXED => matches!(role, Role::Hospital | Role::School | Role::Fire | Role::Park | Role::Depot),
        _ => false,
    };
    matches_role.then_some(zone)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Parcel {
    x: i32,
    z: i32,
    w: usize,
    d: usize,
    zone: u8,
    band: u8,
    occupied: bool,
}

impl Parcel {
    fn write(&self, s: &mut String) {
        let _ = write!(s, "{{\"x\":{},\"z\":{},\"w\":{},\"d\":{},\"zone\":{},\"band\":{},\"occupied\":{}}}",
            self.x as f32 * CELL, self.z as f32 * CELL, self.w, self.d, self.zone, self.band, self.occupied);
    }
}

/// Split free land in a block into stable, non-overlapping rectangles. The
/// block perimeter is the street grid, not a buildable parcel. Avoid using
/// a transient car/pedestrian position as a permanent zoning constraint.
/// The plan identifies eligible land, not a guarantee that every possible
/// building fits (actual construction still checks access and clearance).
fn vacant_parcels(world: &World, city: u16, x0: i32, z0: i32, zone: u8, ring: u8, out: &mut Vec<Parcel>) {
    const N: usize = BLOCK_CELLS as usize - 1;
    let mut free = [[false; N]; N];
    for (z,row) in free.iter_mut().enumerate() {
        for (x,cell) in row.iter_mut().enumerate() {
            *cell = world.map.idx(x0 + 1 + x as i32, z0 + 1 + z as i32)
                .is_some_and(|i| world.map.city[i] == city && world.map.buildable(i) && !world.roadworks_reserved(i));
        }
    }
    for z in 0..N {
        for x in 0..N {
            if !free[z][x] { continue; }
            let w = free[z][x..].iter().take_while(|&&v| v).count();
            let d = free[z..].iter().take_while(|row| row[x..x+w].iter().all(|&v| v)).count();
            for row in &mut free[z..z+d] {
                row[x..x+w].fill(false);
            }
            out.push(Parcel { x: x0+1+x as i32, z: z0+1+z as i32, w, d, zone, band:ring, occupied:false });
        }
    }
}

impl World {
    /// JSON for the atlas and district card. Computed only on request; no
    /// added save fields, frame packets, tick work or simulation mutation.
    /// Each known city building is counted once, at the centre of its lot.
    /// Land outside actual established city blocks remains unassigned.
    pub fn district_report(&self, k: usize) -> String {
        let Some(city) = self.cities.get(k).filter(|c| c.alive) else {
            return "null".into();
        };
        let mut blocks: BTreeMap<_, BlockUse> =
            city.blocks.iter().map(|&p| (p, BlockUse::default())).collect();
        let mut plots = Vec::new();
        let mut seen_buildings = BTreeSet::new();
        for &i in &city.buildings {
            if !seen_buildings.insert(i) { continue; }
            let Some(b) = self.buildings.get(i as usize).filter(|b| b.alive && b.city as usize == k + 1) else { continue };
            let Some(def) = self.defs.get(b.kind as usize) else { continue };
            let Some(zone) = known_use(b.kind, def.role, def.output) else { continue };
            // Lots cannot cross normal block roads; choosing a footprint
            // centre also handles old manually built lots without duplicates.
            let bx = (b.x as i32 + b.w as i32 / 2 - city.cx).div_euclid(BLOCK_CELLS);
            let bz = (b.z as i32 + b.d as i32 / 2 - city.cz).div_euclid(BLOCK_CELLS);
            let (Ok(bx), Ok(bz)) = (i16::try_from(bx), i16::try_from(bz)) else { continue };
            let Some(u) = blocks.get_mut(&(bx,bz)) else { continue };
            let ring = band((bx,bz));
            let parcel_zone = if zone == RESIDENTIAL && ring == 3 && b.floors <= 3 { SUBURBAN }
                else if zone == CENTER && ring != 1 { MIXED } else { zone };
            // Old manual structures can cross a municipal boundary. Never
            // emit a plot over a neighboring city, road, water or missing
            // cell just because its building record still has this city ID.
            let fits_here = b.w > 0 && b.d > 0 && (0..b.d as i32).all(|dz|
                (0..b.w as i32).all(|dx| self.map.idx(b.x as i32+dx,b.z as i32+dz)
                    .is_some_and(|c| self.map.city[c] as usize == k+1
                        && self.map.building[c] == i+1 && !self.map.road[c] && !self.map.is_water(c))));
            if fits_here {
                plots.push(Parcel { x:b.x as i32,z:b.z as i32,w:b.w as usize,d:b.d as usize,
                    zone:parcel_zone,band:ring,occupied:true });
            }
            let area = b.w as u32 * b.d as u32;
            u.area[zone as usize] += area;
            if zone == RESIDENTIAL && b.floors <= 3 { u.lowrise += area; }
            u.totals.buildings += 1;
            if b.progress >= 1.0 {
                u.totals.housing += def.housing as u32 * b.floors as u32 / def.floors.max(1) as u32;
                u.totals.jobs += def.jobs as u32;
                // The existing resident count is the actual household
                // assignment, not a count of visitors visible on the street.
                if zone == RESIDENTIAL { u.totals.residents += b.residents as u32; }
            }
        }
        let mut districts: [Totals; 8] = std::array::from_fn(|_| Totals::default());
        let mut s = format!("{{\"city\":{k},\"blocks\":[");
        for (j, ((bx,bz), mut usage)) in blocks.into_iter().enumerate() {
            let plan = planned_zone(city.seed,(bx,bz));
            let ring = band((bx,bz));
            vacant_parcels(self, (k+1) as u16, city.cx+bx as i32*BLOCK_CELLS,
                city.cz+bz as i32*BLOCK_CELLS,plan,ring,&mut plots);
            let zone = actual_zone(plan, ring, &usage);
            usage.totals.blocks = 1;
            let x = (city.cx + bx as i32 * BLOCK_CELLS + BLOCK_CELLS / 2) as f32 * CELL;
            let z = (city.cz + bz as i32 * BLOCK_CELLS + BLOCK_CELLS / 2) as f32 * CELL;
            if j != 0 { s.push(','); }
            let t = &usage.totals;
            let _ = write!(s, "{{\"bx\":{bx},\"bz\":{bz},\"x\":{x},\"z\":{z},\"zone\":{zone},\"band\":{ring},\"planned\":{plan},\"buildings\":{},\"housing\":{},\"jobs\":{},\"residents\":{}}}",
                t.buildings,t.housing,t.jobs,t.residents);
            districts[zone as usize].add(t);
        }
        s.push_str("],\"districts\":[");
        let mut first = true;
        for zone in CENTER..=MIXED {
            let t = &districts[zone as usize];
            if t.blocks == 0 { continue; }
            if !first { s.push(','); }
            first = false;
            let _ = write!(s, "{{\"zone\":{zone},\"blocks\":{},\"buildings\":{},\"housing\":{},\"jobs\":{},\"residents\":{}}}",
                t.blocks,t.buildings,t.housing,t.jobs,t.residents);
        }
        s.push_str("],\"plots\":[");
        plots.sort_unstable_by_key(|p| (p.z,p.x,p.occupied));
        for (j,p) in plots.into_iter().enumerate() {
            if j!=0 { s.push(','); }
            p.write(&mut s);
        }
        s.push_str("]}");
        s
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::{BTreeSet, VecDeque};

    #[test]
    fn all_plan_sectors_are_connected_and_stable_under_expansion() {
        for seed in [0,1,2,3,42,123456789,u32::MAX] {
            let cells: Vec<_> = (-5i16..=5).flat_map(|x| (-5i16..=5).map(move |z| (x,z))).collect();
            assert_eq!(planned_zone(seed,(0,0)), CENTER);
            assert_eq!(band((0,0)),1);
            assert_eq!(band((1,-1)),2);
            assert_eq!(band((-2,1)),3);
            assert_eq!(band((i16::MIN,i16::MAX)),3);
            for zone in CENTER..=SUBURBAN {
                let set: BTreeSet<_> = cells.iter().copied().filter(|&p| planned_zone(seed,p)==zone).collect();
                assert!(!set.is_empty(),"zone {zone}, seed {seed}");
                // Suburban north and south may be separate suburbs; the
                // industrial, agricultural, commercial and residential
                // planned sectors must each share continuous street blocks.
                if zone == SUBURBAN { continue; }
                let start=*set.iter().next().unwrap();
                let mut seen = BTreeSet::from([start]);
                let mut queue = VecDeque::from([start]);
                while let Some((x,z))=queue.pop_front() {
                    for q in [(x-1,z),(x+1,z),(x,z-1),(x,z+1)] {
                        if set.contains(&q) && seen.insert(q) { queue.push_back(q); }
                    }
                }
                assert_eq!(seen,set,"zone {zone}, seed {seed}");
            }
        }
    }

    #[test]
    fn actual_use_overrides_plan_only_for_developed_civilian_blocks() {
        let mut u = BlockUse::default();
        assert_eq!(actual_zone(INDUSTRIAL,3,&u), INDUSTRIAL);
        u.area[RESIDENTIAL as usize]=12;
        u.lowrise=12;
        assert_eq!(actual_zone(INDUSTRIAL,3,&u), SUBURBAN);
        assert_eq!(actual_zone(COMMERCIAL,2,&u), RESIDENTIAL);
        u.area[COMMERCIAL as usize]=12;
        assert_eq!(actual_zone(RESIDENTIAL,2,&u), MIXED);
        assert_eq!(actual_zone(RESIDENTIAL,1,&u), CENTER);
        u.area[COMMERCIAL as usize]=40;
        assert_eq!(actual_zone(RESIDENTIAL,2,&u), COMMERCIAL);
    }

    #[test]
    fn allowlist_does_not_classify_unknown_or_specialized_kinds() {
        assert_eq!(civilian_zone(HOUSE),Some(RESIDENTIAL));
        assert_eq!(civilian_zone(FARM),Some(AGRICULTURAL));
        assert_eq!(civilian_zone(FACTORY),Some(INDUSTRIAL));
        assert_eq!(civilian_zone(SHOP),Some(COMMERCIAL));
        assert_eq!(civilian_zone(255),None);
        assert_eq!(known_use(SHOP,Role::Home,0),None);
    }

    #[test]
    fn vacant_parcels_cover_eligible_cells_once_never_roads_or_water() {
        let mut w=World::new(64,42);
        w.map.kind.fill(crate::map::terrain::GRASS);
        let (x0,z0)=(20,20);
        for z in z0..=z0+8 { for x in x0..=x0+8 {
            let i=w.map.idx(x,z).unwrap();
            w.map.city[i]=1;
            w.map.road[i]=x==x0 || x==x0+8 || z==z0 || z==z0+8;
        }}
        let road=w.map.idx(x0+3,z0+4).unwrap();w.map.road[road]=true;
        let water=w.map.idx(x0+2,z0+2).unwrap();w.map.kind[water]=crate::map::terrain::DEEP;
        let occupied=w.map.idx(x0+5,z0+5).unwrap();w.map.building[occupied]=1;
        let outside=w.map.idx(x0+6,z0+6).unwrap();w.map.city[outside]=2;
        let mut plots=Vec::new();
        vacant_parcels(&w,1,x0,z0,AGRICULTURAL,3,&mut plots);
        let mut seen=BTreeSet::new();
        for p in &plots {
            assert_eq!((p.zone,p.band,p.occupied),(AGRICULTURAL,3,false));
            for dz in 0..p.d as i32 { for dx in 0..p.w as i32 {
                let i=w.map.idx(p.x+dx,p.z+dz).unwrap();
                assert!(w.map.buildable(i));
                assert_eq!(w.map.city[i],1);
                assert!(seen.insert(i),"parcel overlap");
            }}
        }
        assert_eq!(seen.len(),49-4);
        let mut repeat=Vec::new();
        vacant_parcels(&w,1,x0,z0,AGRICULTURAL,3,&mut repeat);
        assert_eq!(plots,repeat);
    }

    #[test]
    fn planned_street_is_reserved_outside_vacant_building_parcels() {
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS);
        w.map.height.fill(4.0);
        let country=w.add_country().unwrap();
        w.found_city(country,80,80,0).unwrap();
        let (x0,z0)=(20,20);
        for z in z0..=z0+8 { for x in x0..=x0+8 {
            let i=w.map.idx(x,z).unwrap();
            w.map.city[i]=1;
            w.map.road[i]=z==z0;
        }}
        let a=w.map.idx(x0+4,z0+1).unwrap();
        let b=w.map.idx(x0+4,z0+2).unwrap();
        assert!(w.queue_roadworks(1,vec![a as u32,b as u32]));
        let mut plots=Vec::new();
        vacant_parcels(&w,1,x0,z0,RESIDENTIAL,2,&mut plots);
        let mut seen=BTreeSet::new();
        for p in plots { for dz in 0..p.d as i32 { for dx in 0..p.w as i32 {
            let i=w.map.idx(p.x+dx,p.z+dz).unwrap();
            assert!(!w.roadworks_reserved(i));
            assert!(seen.insert(i));
        }}}
        assert_eq!(seen.len(),47);
        assert!(!w.map.road[a] && !w.map.road[b]);
    }

    #[test]
    fn district_report_is_read_only_and_save_compatible() {
        let mut w=World::new(128,42);
        w.map.kind.fill(crate::map::terrain::GRASS);
        w.map.height.fill(4.0);
        let country=w.add_country().unwrap();
        w.found_city(country,48,48,0).unwrap();
        let before=w.save();
        let report=w.district_report(0);
        assert!(report.starts_with("{\"city\":0,\"blocks\":["));
        assert!(report.contains("{\"bx\":0,\"bz\":0,\"x\":624,\"z\":624,\"zone\":1,\"band\":1,\"planned\":1,"));
        assert!(report.contains("\"districts\":[{\"zone\":1,"));
        assert!(report.contains("\"plots\":["));
        assert!(report.contains("\"occupied\":true"));
        assert_eq!(w.district_report(999999),"null");
        assert_eq!(before,w.save());
        let loaded=World::load(&before).unwrap();
        assert_eq!(loaded.district_report(0),report);
        assert_eq!(loaded.save(),before);
    }
}
