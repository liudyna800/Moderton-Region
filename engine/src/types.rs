use crate::catalog::GOOD_COUNT;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

/// Stable reference to a pooled object: slot in the low 20 bits, generation above. 0 = none.
pub type Handle = u32;
pub const SLOT_BITS: u32 = 20;
pub const SLOT_MASK: u32 = (1 << SLOT_BITS) - 1;
pub fn slot(h: Handle) -> usize {
    (h & SLOT_MASK) as usize
}
pub fn handle(slot: usize, gen: u16) -> Handle {
    slot as u32 | (gen as u32) << SLOT_BITS
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Config {
    pub day_ticks: u32,
    pub year_days: u32,
    pub max_people: u32,
    /// Cities build roads and houses on their own.
    pub auto_growth: bool,
    /// Countries may declare wars on their own.
    pub auto_war: bool,
    pub term_years: u32,
}
impl Default for Config {
    fn default() -> Self {
        Config { day_ticks: 14_400, year_days: 12, max_people: 200_000, auto_growth: true, auto_war: true, term_years: 4 }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub enum State {
    Inside,
    Moving,
    Army,
    Possessed,
    Corpse,
    /// Riding in a service vehicle or busy inside a site.
    Transit,
    /// At work outdoors as part of a crew.
    Duty,
    /// Lies on the ground waiting for an ambulance.
    Hurt,
}

/// State of one window.
pub mod pane {
    pub const WHOLE: u8 = 0;
    pub const CRACKED: u8 = 1;
    pub const BROKEN: u8 = 2;
    /// Covered with plywood or plastic sheet.
    pub const BOARDED: u8 = 3;
}

/// Pressure front of an explosion on its way outwards.
#[derive(Clone, Serialize, Deserialize)]
pub struct Wave {
    pub at: [f32; 3],
    pub radius: f32,
    pub reach: f32,
    pub front: f32,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub enum Act {
    Home,
    Sleep,
    Work,
    Eat,
    Shop,
    Leisure,
    Study,
    Heal,
    Shelter,
    /// On site, boarding up or glazing windows.
    Repair,
    Build,
    /// At a friend's place.
    Visit,
    // Keep legacy discriminants stable: append new civilian activities.
    Cook,
    Wash,
    Bathe,
    Clean,
    Dishes,
    Read,
    Relax,
    Laundry,
    Plants,
    Walk,
    Phone,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[repr(u8)]
pub enum Ride {
    Foot,
    Car,
    Tank,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub enum Rank {
    None,
    Mayor,
    President,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Citizen {
    pub alive: bool,
    pub gen: u16,
    pub male: bool,
    /// Day of birth, may be negative for people older than the world.
    pub born: i32,
    pub seed: u32,
    pub family: u32,
    pub x: f32,
    pub z: f32,
    pub heading: f32,
    pub state: State,
    pub act: Act,
    /// Building the person is in (valid in `State::Inside`).
    pub place: Handle,
    pub goal: Handle,
    pub wake: u32,
    pub since: u32,
    pub day: i32,
    pub home: Handle,
    pub job: Handle,
    pub shift: u8,
    pub city: u16,
    pub money: f64,
    pub meals: u8,
    pub hunger: f32,
    pub energy: f32,
    pub joy: f32,
    pub health: f32,
    pub skill: f32,
    pub charisma: f32,
    pub spouse: Handle,
    pub mother: Handle,
    pub father: Handle,
    pub children: u8,
    pub path: Vec<u32>,
    pub leg: u16,
    pub ride: Ride,
    pub has_car: bool,
    pub lane: u32,
    pub waited: u8,
    pub cooldown: u8,
    /// City index + 1 the soldier is marching to.
    pub front: u16,
    pub firing: bool,
    pub rank: Rank,
    #[serde(skip)]
    pub shown: (f32, f32, u32),
}

/// Structural state of a building: one entry per 4x4x3 m module.
#[derive(Clone, Serialize, Deserialize)]
pub struct Damage {
    /// Sum of `hp` of the intact building.
    pub whole: u32,
    pub hp: Vec<u8>,
    /// Broken window bits per side (N, E, S, W).
    /// Two bits per side of a module, see `pane`.
    pub glass: Vec<u8>,
    /// Tick from which boards may be swapped for new glass.
    pub glaze: u32,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Reactor {
    pub temp: f32,
    pub coolant: f32,
    pub scram: bool,
    pub melted: bool,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Building {
    pub alive: bool,
    pub gen: u16,
    pub kind: u8,
    pub x: u16,
    pub z: u16,
    pub w: u8,
    pub d: u8,
    pub floors: u8,
    /// Side of the entrance, index into `DIRS`.
    pub side: u8,
    pub access: u32,
    pub door: (f32, f32),
    pub y: f32,
    pub seed: u32,
    pub city: u16,
    pub company: u16,
    pub progress: f32,
    pub residents: u16,
    pub workers: u16,
    pub occupants: u16,
    pub powered: bool,
    pub fire: f32,
    pub fault: u32,
    pub cooldown: u16,
    pub on_duty: u16,
    pub damage: Option<Box<Damage>>,
    pub reactor: Option<Box<Reactor>>,
}

impl Building {
    pub fn integrity(&self) -> f32 {
        self.damage.as_ref().map_or(1.0, |d| d.hp.iter().map(|&h| h as u32).sum::<u32>() as f32 / d.whole.max(1) as f32)
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Company {
    pub alive: bool,
    pub seed: u32,
    pub city: u16,
    pub owner: Handle,
    pub cash: f64,
    pub income: f64,
    pub spent: f64,
    pub losses: u16,
    pub kind: u8,
    pub buildings: Vec<Handle>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct City {
    pub alive: bool,
    pub seed: u32,
    pub country: u16,
    pub cx: i32,
    pub cz: i32,
    pub level: f32,
    pub cash: f64,
    pub market: f64,
    pub stock: [f32; GOOD_COUNT],
    pub price: [f32; GOOD_COUNT],
    pub mayor: Handle,
    pub election: i32,
    pub blocks: BTreeSet<(i16, i16)>,
    pub buildings: Vec<u32>,
    pub alarm: u32,
    pub capture: f32,
    pub invader: u16,
    pub stats: CityStats,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct CityStats {
    pub people: u32,
    pub adults: u32,
    pub jobless: u32,
    pub homeless: u32,
    pub sick: u32,
    pub mood: f32,
    pub housing: u32,
    pub jobs: u32,
    pub demand: f32,
    pub supply: f32,
    pub dark: u32,
    pub open_jobs: Vec<u32>,
    pub open_homes: Vec<u32>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Country {
    pub alive: bool,
    pub seed: u32,
    pub cash: f64,
    pub tax: f32,
    pub capital: u16,
    pub president: Handle,
    pub election: i32,
    pub aggression: f32,
    pub exhaustion: f32,
    /// Relation to each other country, -100..100.
    pub relations: Vec<f32>,
    pub war: Vec<bool>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[repr(u8)]
pub enum Shot {
    Drone,
    Missile,
    Interceptor,
    Shell,
    Bomb,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Projectile {
    pub id: u32,
    pub kind: Shot,
    pub country: u16,
    pub pos: [f32; 3],
    pub vel: [f32; 3],
    pub target: [f32; 3],
    /// Projectile id chased by an interceptor.
    pub chase: u32,
    pub life: u32,
    #[serde(skip)]
    pub shown: ([f32; 3], u32),
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Debris {
    pub pos: [f32; 3],
    pub vel: [f32; 3],
    pub yaw: f32,
    pub pitch: f32,
    pub spin: [f32; 2],
    pub size: [f32; 3],
    pub style: u8,
    pub until: u32,
    pub rest: bool,
    #[serde(skip)]
    pub shown: ([f32; 3], u32),
}

/// Steering field towards a city: distance per cell, shared by a whole army.
#[derive(Clone, Serialize, Deserialize)]
pub struct Field {
    pub made: u32,
    pub dist: Vec<u16>,
}
pub type Fields = BTreeMap<u16, Field>;

/// One-shot things the presentation layer reacts to. Numeric so they cross the wasm boundary as is.
#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(u8)]
pub enum Event {
    Explosion = 1,
    Glass,
    Collapse,
    Shot,
    Launch,
    Intercept,
    Alarm,
    AllClear,
    Blackout,
    PowerBack,
    Meltdown,
    WarDeclared,
    Peace,
    Election,
    MayorElected,
    CityCaptured,
    CityFounded,
    CompanyFounded,
    Bankruptcy,
    Fire,
    Death,
    Birth,
    Hit,
    CountryFell,
}
pub const EVENT_FLOATS: usize = 7;
