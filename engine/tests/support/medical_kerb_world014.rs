//! Neutral synthetic high-rise, one operational four-person clinic, one shared road.
use moderton_engine::{catalog::kind,map::{terrain,DIRS},types::{slot,Act,Ride,State},world::World};
pub(super) fn setup(building_kind: u8, floors: u8) -> (World,u32,u32,Vec<usize>,Vec<usize>,(f32,f32)) {
    setup_oriented(building_kind,floors,false)
}
pub(super) fn setup_oriented(building_kind: u8, floors:u8, vertical:bool) -> (World,u32,u32,Vec<usize>,Vec<usize>,(f32,f32)) {
    let orient=|x,z|if vertical{(z,x)}else{(x,z)};
    let mut w = World::new(128, 13);
    w.map.kind.fill(terrain::GRASS);
    w.map.height.fill(3.0);
    let country = w.add_country().unwrap();
    w.found_city(country, 88, 88, 0).unwrap();
    w.cfg.auto_growth = false;
    w.cfg.auto_war = false;
    for i in (0..w.buildings.len()).filter(|&i| w.buildings[i].alive && w.buildings[i].kind == kind::HOSPITAL).collect::<Vec<_>>() {
        w.remove_building(i, false);
    }
    let (x0,z0)=orient(8,25);let (x1,z1)=orient(85,25);w.draw_road(x0,z0,x1,z1);
    w.roads.rebuild(&w.map);
    w.tick = 10 * w.hour_ticks();
    let (x,z)=orient(40,26);let house = w.place(building_kind, x, z, 1, 1.0).unwrap();
    assert_eq!(w.b(house).unwrap().floors, floors);
    for x in [10, 17, 26, 54, 61, 67, 80] { let (x,z)=orient(x,26); w.place(kind::SHOP, x, z, 1, 1.0).unwrap(); }
    let (x,z)=orient(70,26);let clinic = w.place(kind::HOSPITAL, x, z, 1, 1.0).unwrap();
    for k in 0..4 {
        let i = w.spawn(1, 29., true, 250 + k).unwrap();
        w.people[i].job = clinic;
        w.b_mut(clinic).unwrap().workers += 1;
        w.put_inside(i, clinic, Act::Work, 10000);
    }
    let mut family = Vec::new();
    for k in 0..128 {
        let i = w.spawn(1, 26., true, 1000 + k).unwrap();
        w.people[i].home = house;
        w.people[i].has_car = false;
        let b = w.b_mut(house).unwrap();
        b.residents += 1;
        let flat = k as u16 % floors as u16 * (b.w * b.d) as u16;
        w.flats.insert(w.ph(i), (house, flat));
        w.put_inside(i, house, Act::Home, 10000);
        family.push(i);
    }
    let building = w.b(house).unwrap();
    let door = w.door_approach(building);
    let side = DIRS[building.side as usize];
    let normal = (side.0 as f32, side.1 as f32);
    let tangent = (-normal.1, normal.0);
    let access = building.access;
    let mut patients = Vec::new();
    for (n, offset) in [0., 4., -4., 9.].into_iter().enumerate() {
        let i = w.spawn(1, 35., true, 300 + n as u32).unwrap();
        let p = &mut w.people[i];
        (p.x,p.z) = (door.0 + tangent.0 * offset, door.1 + tangent.1 * offset);
        p.state = State::Hurt; p.ride = Ride::Foot; p.goal = 0; p.wake = w.tick;
        p.health = if n == 3 { 0.18 } else { 0.37 };
        patients.push(i);
    }
    for k in 0..46 {
        let i = w.spawn(1,32.,true,400 + k).unwrap();
        let t = ((k % 13) as f32 - 6.) * 0.7; let n = 1.75 + (k / 13) as f32 * 0.66;
        let p = &mut w.people[i];
        p.home = house; p.has_car = false; p.goal = house; p.act = Act::Eat;
        p.ride = Ride::Foot; p.path = vec![access]; p.leg = 2;
        (p.x,p.z) = (door.0 + tangent.0*t + normal.0*n, door.1 + tangent.1*t + normal.1*n);
    }

    assert_eq!(w.evacuate_building(slot(house)),128);
    w = World::load(&w.save()).unwrap();
    (w,house,clinic,family,patients,door)
}
