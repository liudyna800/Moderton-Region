use serde::{Deserialize, Serialize};

/// What a building does. The simulation only looks at roles and numbers, never at concrete
/// kinds, so a game can register new building kinds without touching the engine.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[repr(u8)]
pub enum Role {
    Home,
    Shop,
    Meal,
    Producer,
    ThermalPower,
    NuclearPower,
    Hospital,
    School,
    Fire,
    Police,
    CityHall,
    Government,
    Barracks,
    AirDefense,
    DroneBase,
    Park,
    /// Works for the city crews only: landfill, cemetery, undertaker, warehouse.
    Depot,
}
impl Role {
    pub fn from(v: u8) -> Role {
        use Role::*;
        const ALL: [Role; 17] = [
            Home, Shop, Meal, Producer, ThermalPower, NuclearPower, Hospital, School, Fire, Police, CityHall, Government,
            Barracks, AirDefense, DroneBase, Park, Depot,
        ];
        ALL[(v as usize).min(16)]
    }
}

pub const FOOD: usize = 0;
pub const GOODS: usize = 1;
pub const MATERIALS: usize = 2;
pub const FUEL: usize = 3;
pub const ARMS: usize = 4;
pub const SERVICE: usize = 5;
pub const GOOD_COUNT: usize = 6;
pub const BASE_PRICE: [f32; GOOD_COUNT] = [4.0, 20.0, 8.0, 10.0, 100.0, 15.0];

#[derive(Clone, Serialize, Deserialize)]
pub struct Def {
    pub role: Role,
    /// Visual style understood by the renderer.
    pub style: u8,
    pub w: u8,
    pub d: u8,
    pub floors: u8,
    pub housing: u16,
    pub jobs: u16,
    /// Paid by the city instead of a company.
    pub public: bool,
    pub round_the_clock: bool,
    /// kW
    pub demand: f32,
    /// kW
    pub supply: f32,
    pub output: u8,
    /// Units produced by one worker per shift.
    pub rate: f32,
    pub input: u8,
    /// Units of `input` per unit of output.
    pub input_rate: f32,
    /// Structural strength multiplier.
    pub strength: f32,
    /// Air defence range, metres.
    pub range: f32,
    /// Construction materials.
    pub cost: f32,
}

pub const DEF_FIELDS: usize = 18;

impl Def {
    pub fn from_fields(f: &[f32]) -> Option<Def> {
        if f.len() < DEF_FIELDS || f.iter().any(|v| !v.is_finite() || *v < 0.0) {
            return None;
        }
        let d = Def {
            role: Role::from(f[0] as u8),
            style: f[1] as u8,
            w: f[2] as u8,
            d: f[3] as u8,
            floors: f[4] as u8,
            housing: f[5] as u16,
            jobs: f[6] as u16,
            public: f[7] > 0.0,
            round_the_clock: f[8] > 0.0,
            demand: f[9],
            supply: f[10],
            output: (f[11] as u8).min(GOOD_COUNT as u8 - 1),
            rate: f[12],
            input: (f[13] as u8).min(GOOD_COUNT as u8 - 1),
            input_rate: f[14],
            strength: f[15].max(0.05),
            range: f[16],
            cost: f[17],
        };
        ((1..=6).contains(&d.w) && (1..=6).contains(&d.d) && d.floors <= 60).then_some(d)
    }
}

pub mod kind {
    pub const HOUSE: u8 = 0;
    pub const APARTMENT: u8 = 1;
    pub const TOWER: u8 = 2;
    pub const SHOP: u8 = 3;
    pub const RESTAURANT: u8 = 4;
    pub const OFFICE: u8 = 5;
    pub const FACTORY: u8 = 6;
    pub const FARM: u8 = 7;
    pub const MINE: u8 = 8;
    pub const CHP: u8 = 9;
    pub const NPP: u8 = 10;
    pub const HOSPITAL: u8 = 11;
    pub const SCHOOL: u8 = 12;
    pub const FIRE: u8 = 13;
    pub const POLICE: u8 = 14;
    pub const CITY_HALL: u8 = 15;
    pub const GOVERNMENT: u8 = 16;
    pub const BARRACKS: u8 = 17;
    pub const AIR_DEFENSE: u8 = 18;
    pub const DRONE_BASE: u8 = 19;
    pub const ARMS_FACTORY: u8 = 20;
    pub const PARK: u8 = 21;
    pub const BUILDERS: u8 = 22;
    pub const DUMP: u8 = 23;
    pub const CEMETERY: u8 = 24;
    pub const FUNERAL: u8 = 25;
    pub const WAREHOUSE: u8 = 26;
}

pub fn defaults() -> Vec<Def> {
    #[rustfmt::skip]
    let rows: [[f32; DEF_FIELDS]; 30] = [
        // role sty w  d  fl hous jobs pub 24h  kW     supply  out rate in in/u  str  range cost
        [0., 0., 1.,1.,2.,  5.,  0., 0.,0.,   3.,     0., 0., 0., 0.,0.,  0.7,   0.,  20.],
        [0., 1., 2.,2.,5., 48.,  0., 0.,0.,  40.,     0., 0., 0., 0.,0.,  1.0,   0., 120.],
        [0., 2., 2.,2.,12.,130., 0., 0.,0., 120.,     0., 0., 0., 0.,0.,  1.2,   0., 300.],
        [1., 3., 1.,1.,1.,  0.,  4., 0.,0.,  12.,     0., 0., 0., 0.,0.,  0.7,   0.,  20.],
        [2., 4., 1.,1.,1.,  0.,  5., 0.,0.,  18.,     0., 0., 0., 0.,0.,  0.7,   0.,  25.],
        [3., 5., 2.,2.,8.,  0., 40., 0.,0., 110.,     0., 5., 6., 2.,0.,  1.0,   0., 200.],
        [3., 6., 3.,2.,2.,  0., 30., 0.,0., 260.,     0., 1., 6., 2.,0.3, 1.0,   0., 150.],
        [3., 7., 3.,3.,1.,  0., 10., 0.,0.,  15.,     0., 0.,36., 0.,0.,  0.6,   0.,  40.],
        [3., 8., 2.,2.,2.,  0., 16., 0.,0., 120.,     0., 3.,12., 0.,0.,  1.0,   0.,  80.],
        [4., 9., 4.,3.,3.,  0., 18., 1.,1.,   0.,  4500., 0., 0., 3.,0.,  1.5,   0., 400.],
        [5.,10., 4.,4.,4.,  0., 30., 1.,1.,   0., 40000., 0., 0., 3.,0.,  3.0,   0.,1500.],
        [6.,11., 3.,2.,4.,  0., 24., 1.,1., 120.,     0., 0., 0., 0.,0.,  1.0,   0., 200.],
        [7.,12., 3.,2.,2.,  0., 14., 1.,0.,  50.,     0., 0., 0., 0.,0.,  1.0,   0., 120.],
        [8.,13., 2.,1.,2.,  0., 16., 1.,1.,  20.,     0., 0., 0., 0.,0.,  1.0,   0.,  60.],
        [9.,14., 2.,1.,2.,  0.,  9., 1.,1.,  20.,     0., 0., 0., 0.,0.,  1.0,   0.,  60.],
        [10.,15.,2.,2.,3.,  0., 12., 1.,0.,  40.,     0., 0., 0., 0.,0.,  1.2,   0., 120.],
        [11.,16.,3.,2.,3.,  0., 20., 1.,0.,  60.,     0., 0., 0., 0.,0.,  1.5,   0., 250.],
        [12.,17.,3.,2.,2.,  0., 48., 1.,1.,  50.,     0., 0., 0., 0.,0.,  1.5,   0., 150.],
        [13.,18.,1.,1.,1.,  0.,  6., 1.,1.,  30.,     0., 0., 0., 0.,0.,  1.5, 400.,  80.],
        [14.,19.,2.,2.,1.,  0.,  9., 1.,1.,  30.,     0., 0., 0., 0.,0.,  1.5,   0., 100.],
        [3., 20.,3.,2.,2.,  0., 24., 0.,0., 300.,     0., 4., 1.4,2.,1.0, 1.2,   0., 220.],
        [15.,21.,2.,2.,0.,  0.,  0., 1.,0.,   2.,     0., 0., 0., 0.,0.,  1.0,   0.,  15.],
        [3., 22.,2.,2.,2.,  0., 16., 0.,0.,  90.,     0., 2.,15., 0.,0.,  1.0,   0.,  80.],
        [16.,23.,3.,3.,0., 0., 24., 1.,1.,  8., 0.,0.,0.,0.,0.,1.,0.,45.],
        [16.,24.,3.,3.,0., 0., 2., 1.,0.,  2., 0.,0.,0.,0.,0.,1.,0.,25.],
        [16.,25.,2.,1.,1., 0., 8., 1.,1.,  6., 0.,0.,0.,0.,0.,1.,0.,40.],
        [16.,26.,3.,2.,1., 0., 16., 1.,1., 12., 0.,2.,0.,0.,0.,1.,0.,60.],
        [3.,27.,3.,2.,2., 0., 30., 0.,0., 130., 0.,1.,0.,2.,0.,1.,0.,180.],
        [1.,28.,2.,2.,1., 0.,  8., 0.,0.,  20., 0.,0.,0.,0.,0.,1.,0.,90.],
        [16.,29.,2.,2.,0., 0., 0., 1.,0.,   0., 0.,0.,0.,0.,0.,1.,0.,20.],
    ];
    rows.iter().map(|r| Def::from_fields(r).expect("built-in definition")).collect()
}
