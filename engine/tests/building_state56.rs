use moderton_engine::{
    catalog::kind::POINT_TOWER,
    map::terrain,
    services::Plan,
    types::{pane, slot, Damage, Handle},
    world::World,
};

// Independent civilian maintenance fixture, with damage metadata staged
// directly. No damage-production systems or event simulation are invoked.
fn fixture() -> (World, Handle, Handle, usize) {
    let mut w = World::new(128, 42);
    w.map.kind.fill(terrain::GRASS);
    w.map.height.fill(4.0);
    w.draw_road(5, 20, 120, 20);
    let stable = w.place(POINT_TOWER, 12, 21, 0, 1.0).unwrap();
    let pending = w.place(POINT_TOWER, 24, 21, 0, 1.0).unwrap();
    let b = w.b(stable).unwrap();
    assert_eq!(b.floors, 18);
    let g = b.grid();
    let n = g.nx*g.nz*g.floors;
    let bay = g.index(0, g.floors/2, 0);
    let hp = vec![255; n];
    let mut glass = vec![0; n];
    glass[bay] = pane::BROKEN;
    w.b_mut(stable).unwrap().damage = Some(Box::new(Damage {
        whole: n as u32 * 255, hp: hp.clone(), glass, glaze: 0,
    }));
    let mut local = hp;
    local[bay] = 192;
    w.b_mut(pending).unwrap().damage = Some(Box::new(Damage {
        whole: n as u32 * 255, hp: local, glass: vec![0; n], glaze: 0,
    }));
    // An old maintenance plan is not evidence that queued work finished.
    w.tick = 1000;
    w.services.plans.insert(pending, Plan { since: 1, ..Default::default() });
    w.unstable.insert(slot(pending) as u32);
    (w, stable, pending, bay)
}

#[test]
fn settled_local_civilian_damage_and_pending_work_keep_distinct_saved_states() {
    let (w, stable, pending, bay) = fixture();
    let save = w.save();
    let loaded = World::load(&save).unwrap();
    assert!(!loaded.unstable.contains(&(slot(stable) as u32)),
        "saving a settled home with an ordinary broken pane must not create a new settling job");
    assert!(loaded.unstable.contains(&(slot(pending) as u32)),
        "work already queued must continue after reload");
    assert_eq!(loaded.unstable, w.unstable);
    assert_eq!(loaded.save(), save);
    assert_eq!(loaded.b(stable).unwrap().damage.as_ref().unwrap().glass[bay], pane::BROKEN);
}

#[test]
fn localized_tower_window_and_room_metadata_remain_local_in_export_and_repair() {
    let (w, stable, pending, bay) = fixture();
    let mut loaded = World::load(&w.save()).unwrap();
    for id in [stable, pending] {
        let i = slot(id);
        assert!(!loaded.condemned(i));
        let b = loaded.b(id).unwrap();
        assert_eq!(b.floors, 18);
        assert!(b.integrity() > 0.99);
        let n = b.grid().nx * b.grid().nz * b.grid().floors;
        let words = n.div_ceil(4);
        // The wire format emits one 17-word building header followed by
        // packed module, window and scar bytes.
        loaded.changed.clear();
        loaded.changed.insert(i as u32);
        let mut data = Vec::new();
        loaded.take_buildings(1, &mut data);
        assert_eq!(data[0], 1);
        assert_eq!(data[2], 1); // alive
        assert_eq!(data[9], 18); // floors
        assert_eq!(data[15], id);
        let byte = |start: usize, k: usize| (data[start+k/4] >> ((k%4)*8)) as u8;
        let modules = 18;
        let panes = modules+words;
        for k in 0..n {
            assert_ne!(byte(modules,k)&1,0,"all room modules still exist");
            assert_eq!(byte(panes,k), if id == stable && k == bay { pane::BROKEN } else { 0 });
        }
        if id == stable {
            assert_eq!(loaded.repair_state(i), 4); // weatherproofing, not demolition
        }
    }
}

#[test]
fn reload_discards_only_invalid_or_clean_buildings_from_saved_queue() {
    let (mut w, _, pending, _) = fixture();
    let clean = w.place(POINT_TOWER, 36, 21, 0, 1.0).unwrap();
    w.unstable.insert(slot(clean) as u32);
    w.unstable.insert(u32::MAX);
    let loaded = World::load(&w.save()).unwrap();
    assert_eq!(loaded.unstable.into_iter().collect::<Vec<_>>(), vec![slot(pending) as u32]);
}
