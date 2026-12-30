//! Thin C ABI for WebAssembly. One world per module instance; buffers stay valid until the next call.
use crate::catalog::Def;
use crate::export::View;
use crate::types::*;
use crate::world::World;
use std::cell::RefCell;

#[derive(Default)]
struct Host {
    world: Option<World>,
    words: Vec<u32>,
    bytes: Vec<u8>,
    input: Vec<u64>,
}
thread_local!(static HOST: RefCell<Host> = RefCell::new(Host::default()));

fn with<R: Default>(f: impl FnOnce(&mut World, &mut Vec<u32>, &mut Vec<u8>) -> R) -> R {
    HOST.with_borrow_mut(|h| match h.world.as_mut() {
        Some(w) => f(w, &mut h.words, &mut h.bytes),
        None => R::default(),
    })
}

/// Reserves an 8-byte aligned input buffer and returns its address.
#[no_mangle]
pub extern "C" fn input(bytes: usize) -> *mut u64 {
    HOST.with_borrow_mut(|h| {
        h.input.clear();
        h.input.resize(bytes.div_ceil(8), 0);
        h.input.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn create(size: usize, seed: u32) {
    HOST.with_borrow_mut(|h| h.world = Some(World::new(size, seed)));
}
#[no_mangle]
pub extern "C" fn step(ticks: u32) {
    with(|w, _, _| (0..ticks).for_each(|_| w.step()));
}
#[no_mangle]
pub extern "C" fn words() -> *const u32 {
    HOST.with_borrow(|h| h.words.as_ptr())
}
#[no_mangle]
pub extern "C" fn bytes() -> *const u8 {
    HOST.with_borrow(|h| h.bytes.as_ptr())
}
#[no_mangle]
pub extern "C" fn map_size() -> u32 {
    with(|w, _, _| w.map.n as u32)
}
#[no_mangle]
pub extern "C" fn snapshot(x: f32, z: f32, dx: f32, dz: f32, near: f32, far: f32, follow: u32, limit: usize) -> usize {
    with(|w, out, _| {
        w.snapshot(&View { x, z, dx, dz, near, far, follow, limit }, out);
        out.len()
    })
}
#[no_mangle]
pub extern "C" fn fleet() -> usize {
    with(|w, out, _| { w.write_fleet(out); out.len() })
}
#[no_mangle]
pub extern "C" fn building_flags() -> usize {
    with(|w, _, out| {
        w.building_flags(out);
        out.len()
    })
}
#[no_mangle]
pub extern "C" fn take_chunks(limit: usize) -> usize {
    with(|w, out, _| {
        w.take_chunks(limit, out);
        out.len()
    })
}
#[no_mangle]
pub extern "C" fn take_buildings(limit: usize) -> usize {
    with(|w, out, _| {
        w.take_buildings(limit, out);
        out.len()
    })
}
#[no_mangle]
pub extern "C" fn describe(what: u32, id: u32) -> usize {
    with(|w, _, out| {
        if what == 1 && w.p(id).is_some() {
            w.flat(slot(id));
        }
        *out = w.describe(what, id).into_bytes();
        out.len()
    })
}
#[no_mangle]
pub extern "C" fn save() -> usize {
    with(|w, _, out| {
        *out = w.save();
        out.len()
    })
}
/// Loads a save from the input buffer; returns 1 on success and leaves the old world otherwise.
#[no_mangle]
pub extern "C" fn load(len: usize) -> u32 {
    HOST.with_borrow_mut(|h| {
        let have = h.input.len() * 8;
        // SAFETY: u64 storage is initialised and may be read as bytes; the length is clamped.
        let data = unsafe { std::slice::from_raw_parts(h.input.as_ptr() as *const u8, len.min(have)) };
        match World::load(data) {
            Ok(w) => {
                h.world = Some(w);
                1
            }
            Err(_) => 0,
        }
    })
}
/// Runs a command: an opcode followed by numbers in the input buffer. Returns a handle, count or 0/1.
#[no_mangle]
pub extern "C" fn command(len: usize) -> f64 {
    let args: Vec<f64> = HOST.with_borrow(|h| h.input.iter().take(len).map(|&v| f64::from_bits(v)).collect());
    with(|w, _, _| w.command(&args))
}

impl World {
    pub fn command(&mut self, a: &[f64]) -> f64 {
        let n = |i: usize| a.get(i).copied().filter(|v| v.is_finite()).unwrap_or(0.0);
        let f = |i: usize| n(i).clamp(-1e6, 1e6) as f32;
        let i = |k: usize| n(k).clamp(-100_000.0, 100_000.0) as i32;
        let u = |k: usize| n(k) as u32;
        let flag = |b: bool| b as u32 as f64;
        match u(0) {
            1 => self.populate(u(1).min(60), u(2).min(50), u(3).min(20_000)) as f64,
            2 => self.add_country().map_or(-1.0, |c| c as f64),
            3 => {
                let first = self.people.len();
                let people = u(4).min(20_000);
                // A negative country asks for a new one with this city as its capital.
                let city = if n(1) < 0.0 { self.settle_country(i(2), i(3), people) } else { self.found_city(u(1) as u16, i(2), i(3), people) };
                let Some(city) = city else { return -1.0 };
                if !self.frontier {
                    self.seed_parking(city as usize - 1, people);
                    self.import_cars(first);
                }
                city as f64 - 1.0
            }
            4 => {
                self.brush(f(1), f(2), f(3), u(4) as u8, f(5));
                if !self.roadworks.is_empty() { self.reconcile_roadworks(); }
                1.0
            }
            5 => {
                let made = self.draw_road(i(1), i(2), i(3), i(4));
                if !self.roadworks.is_empty() { self.reconcile_roadworks(); }
                self.roads.rebuild(&self.map);
                made as f64
            }
            6 => {
                let on = self.map.idx(i(1), i(2)).is_some_and(|c| {
                    let repaired = self.road_repairs.remove(&(c as u32)).is_some();
                    let planned = self.cancel_roadwork(c);
                    self.set_road(c, false) || repaired || planned
                });
                if !self.roadworks.is_empty() { self.reconcile_roadworks(); }
                self.roads.rebuild(&self.map);
                flag(on)
            }
            7 => {
                // City by explicit index, otherwise the owner of the land.
                let city = match i(4) {
                    c if c >= 0 && (c as usize) < self.cities.len() => c as u16 + 1,
                    _ => self.map.idx(i(2), i(3)).map_or(0, |c| self.map.city[c]),
                };
                if u(1) as u8 == crate::catalog::kind::CHP {
                    use crate::districts::{planned_zone, BLOCK_CELLS, INDUSTRIAL};
                    let Some(c)=self.cities.get(city.wrapping_sub(1) as usize) else {return 0.0};
                    let block=|x:i32,z:i32| ((x-c.cx).div_euclid(BLOCK_CELLS) as i16,(z-c.cz).div_euclid(BLOCK_CELLS) as i16);
                    let def=&self.defs[crate::catalog::kind::CHP as usize];
                    let (x,z)=(i(2),i(3));
                    if self.map.idx(x,z).is_none() || planned_zone(c.seed,block(x,z))!=INDUSTRIAL
                        || block(x,z)!=block(x+def.w as i32-1,z+def.d as i32-1) {return 0.0;}
                }
                self.place(u(1) as u8, i(2), i(3), city, if n(5) > 0.0 { f(5).min(1.0) } else { 1.0 }).unwrap_or(0) as f64
            }
            8 => {
                let ok = self.b(u(1)).is_some();
                if ok {
                    self.remove_building(slot(u(1)), n(2) > 0.0);
                }
                flag(ok)
            }
            9 => {
                self.explode(f(1), f(2), f(3), f(4), f(5));
                1.0
            }
            10 => {
                let kind = [Shot::Drone, Shot::Missile, Shot::Interceptor, Shot::Shell, Shot::Bomb][(u(1) as usize).min(4)];
                let country = if i(8) < 0 { crate::combat::NATURE } else { u(8) as u16 };
                self.launch(kind, country, [f(2), f(3), f(4)], [f(5), f(6), f(7)]) as f64
            }
            11 => flag(self.set_war(u(1) as usize, u(2) as usize, n(3) > 0.0)),
            12 => flag(self.possess(u(1))),
            13 => {
                self.unpossess(u(1));
                1.0
            }
            14 => {
                self.drive(u(1), f(2), f(3), f(4), n(5) > 0.0);
                1.0
            }
            15 => {
                match u(1) {
                    0 => self.cfg.auto_growth = n(2) > 0.0,
                    1 => self.cfg.auto_war = n(2) > 0.0,
                    2 => self.cfg.max_people = u(2).min(500_000),
                    3 => self.cfg.year_days = u(2).clamp(1, 400),
                    4 => self.cfg.term_years = u(2).clamp(1, 50),
                    _ => return 0.0,
                }
                1.0
            }
            16 => match self.countries.get_mut(u(1) as usize) {
                Some(c) => {
                    match u(2) {
                        0 => c.tax = f(3).clamp(0.0, 0.9),
                        1 => c.aggression = f(3).clamp(0.0, 1.0),
                        _ => return 0.0,
                    }
                    1.0
                }
                None => 0.0,
            },
            17 => {
                let ok = self.b(u(1)).is_some();
                if ok {
                    self.ignite(slot(u(1)), f(2).clamp(1.0, 600.0));
                }
                flag(ok)
            }
            18 => {
                let until = self.tick.saturating_add(u(2).min(10_000_000));
                self.b_mut(u(1)).map_or(0.0, |b| {
                    b.fault = until;
                    1.0
                })
            }
            19 => {
                let fields: Vec<f32> = a[1..].iter().map(|&v| v as f32).collect();
                match Def::from_fields(&fields) {
                    Some(d) if self.defs.len() < 255 => {
                        self.defs.push(d);
                        self.defs.len() as f64 - 1.0
                    }
                    _ => -1.0,
                }
            }
            20 => {
                self.contaminate(f(1), f(2), f(3).clamp(8.0, 1000.0));
                1.0
            }
            22 if self.cities.is_empty() && self.countries.is_empty() => {
                self.frontier = true;
                self.cfg.max_people = 500_000;
                1.0
            }
            23 if self.frontier => self.pioneers(i(1), i(2), u(3).clamp(4, 100)).map_or(-1.0, |k| k as f64),
            23 => -1.0,
            // Conversation between two people; without the second one it ends.
            25 if u(2) == 0 => {
                if self.p(u(1)).is_some() {
                    self.part(slot(u(1)));
                }
                1.0
            }
            25 => flag(self.greet(u(1), u(2), u(3).min(2000))),
            24 => self.starting_site().map_or(-1.0, |i| i as f64),
            // Nearest person outdoors, for picking with the pointer.
            21 => {
                let best = self
                    .movers
                    .iter()
                    .map(|&k| k as usize)
                    .filter(|&k| self.people[k].alive && !matches!(self.people[k].state, State::Inside | State::Corpse | State::Transit))
                    .map(|k| ((self.people[k].x - f(1)).powi(2) + (self.people[k].z - f(2)).powi(2), k))
                    .min_by(|a, b| a.0.total_cmp(&b.0))
                    .filter(|b| b.0 < f(3) * f(3));
                // A map tap targets visible people only. The person camera
                // can also start in an occupied building before commuters
                // have left home. Scan indoors only on an explicit miss.
                if let Some((_, i)) = best { return self.ph(i) as f64; }
                if u(4) == 0 { return 0.; }
                let (x, z, radius) = (f(1), f(2), f(3));
                self.people.iter().enumerate()
                    .filter(|(_, c)| c.alive && c.state == State::Inside
                        && self.b(c.place).is_some_and(|b| b.floors > 0))
                    .map(|(i, c)| ((c.x - x).powi(2) + (c.z - z).powi(2), i))
                    .filter(|(d, _)| *d < radius * radius)
                    .min_by(|a, b| a.0.total_cmp(&b.0))
                    .map_or(0., |(_, i)| self.ph(i) as f64)
            }
            _ => 0.0,
        }
    }
}
