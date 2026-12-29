//! Public civilian roads: reservations, manual edits, and backward-compatible saves.
use moderton_engine::{catalog::kind::HOUSE, map::terrain, world::World};

// This is the exact 0.0.98 public save tuple/header. The test checks the
// serialized layout rather than only comparing new reader to new writer.
fn legacy_save(w:&World)->Vec<u8> {
    let mut bytes=(if w.frontier { b"MDRE\x1c" } else { b"MDRE\x1b" }).to_vec();
    bytes.extend(postcard::to_allocvec(&(w,&w.services,&w.services.works,&w.services.plans,&w.traffic,&w.traffic.rules,w.motion(),&w.flats,&w.hosts,&w.talks,&w.indoor_journeys,&w.routines)).unwrap());
    bytes
}

fn fixture(frontier:bool)->(World,[u32;3]) {
    let mut w=World::new(64,7);
    w.map.kind.fill(terrain::GRASS);
    w.map.height.fill(2.0);
    let c=w.add_country().unwrap();
    // Initial founding still makes a real, connected starter street.
    w.frontier=true;
    assert_eq!(w.found_city(c,20,20,24),Some(1));
    w.frontier=frontier;
    let cells=[(29,28),(30,28),(31,28)].map(|(x,z)|w.map.idx(x,z).unwrap() as u32);
    for &cell in &cells {w.map.city[cell as usize]=1;}
    assert!(w.map.road[w.map.idx(28,28).unwrap()]);
    assert!(w.fits(29,28,1,1).is_some(),"unreserved land beside real road is a valid lot");
    (w,cells)
}

#[test]
fn idle_save_retains_identical_legacy_header_and_tuple() {
    for frontier in [false,true] {
        let (w,_) =fixture(frontier);
        assert!(w.roadworks.is_empty());
        let old=legacy_save(&w);
        assert_eq!(w.save(),old);
        let loaded=World::load(&old).unwrap();
        assert_eq!(loaded.frontier,frontier);
        assert!(loaded.roadworks.is_empty());
        assert_eq!(loaded.save(),old);
    }
}

#[test]
fn active_project_has_new_header_and_survives_reload_without_paving() {
    for frontier in [false,true] {
        let (mut w,cells)=fixture(frontier);
        assert!(w.queue_roadworks(1,cells.to_vec()));
        assert!(w.complete_roadwork(1,cells[0]+1));
        let report=w.roadwork_report(0);
        let saved=w.save();
        assert_eq!(&saved[..5],if frontier {b"MDRE\x1e"} else {b"MDRE\x1d"});
        let mut loaded=World::load(&saved).unwrap();
        assert_eq!(loaded.frontier,frontier);
        assert_eq!(loaded.roadwork_report(0),report);
        assert_eq!(loaded.save(),saved);
        assert!(loaded.map.road[cells[0] as usize]);
        for &cell in &cells[1..] {
            assert!(loaded.roadworks_reserved(cell as usize));
            assert!(!loaded.map.road[cell as usize]);
        }
        assert!(loaded.complete_roadwork(1,cells[1]+1));
        assert!(loaded.complete_roadwork(1,cells[2]+1));
        assert!(loaded.roadworks.is_empty());
        assert_eq!(loaded.save(),legacy_save(&loaded));
    }
}

#[test]
fn reservations_prevent_buildings_and_manual_cancellation_is_final() {
    let (mut w,cells)=fixture(false);
    assert!(w.queue_roadworks(1,cells.to_vec()));
    assert!(w.fits(29,28,1,1).is_none());
    assert!(w.place(HOUSE,29,28,1,1.0).is_none());
    assert_eq!(w.command(&[6.,29.,28.]),1.0,"road removal also cancels an unpaved plan");
    assert!(w.roadworks.is_empty(),"detached suffix is cancelled with its access cell");
    assert!(!w.complete_roadwork(1,cells[0]+1),"old construction claim cannot pave cancelled cell");
    assert!(!w.map.road[cells[0] as usize]);
    assert!(w.place(HOUSE,29,28,1,1.0).is_some());
}

#[test]
fn manual_paving_reconciles_queue_but_keeps_connected_suffix() {
    let (mut w,cells)=fixture(true);
    assert!(w.queue_roadworks(1,cells.to_vec()));
    assert_eq!(w.command(&[5.,29.,28.,29.,28.]),1.);
    assert!(w.map.road[cells[0] as usize]);
    assert!(!w.roadworks_reserved(cells[0] as usize));
    assert!(!w.complete_roadwork(1,cells[0]+1),"manual street is not created twice");
    for &cell in &cells[1..] {
        assert!(w.roadworks_reserved(cell as usize));
        assert!(!w.map.road[cell as usize]);
    }
    assert_eq!(w.roadwork_call(1).unwrap().1,cells[1]+1);
    assert_eq!(w.command(&[6.,30.,28.]),1.);
    assert!(w.roadworks.is_empty());
    assert!(w.map.road[cells[0] as usize]);
    assert!(!w.map.road[cells[1] as usize]);
}

#[test]
fn malformed_new_tail_is_rejected_before_a_world_can_be_loaded() {
    let (mut w,cells)=fixture(false);
    assert!(w.queue_roadworks(1,cells.to_vec()));
    let good=w.save();
    let mut truncated=good.clone(); truncated.pop();
    assert!(World::load(&truncated).is_err());
    let mut trailing=good.clone(); trailing.push(0);
    assert!(World::load(&trailing).is_err());
    w.map.city[cells[0] as usize]=0;
    assert!(World::load(&w.save()).is_err(),"pending cell falsely owned by a different city");
}

#[test]
fn deleting_access_or_repainting_land_releases_detached_reservations() {
    let (mut w,cells)=fixture(false);
    assert!(w.queue_roadworks(1,cells.to_vec()));
    assert_eq!(w.command(&[6.,28.,28.]),1.,"delete completed access street");
    assert!(w.roadworks.is_empty());
    assert!(cells.iter().all(|&c|!w.roadworks_reserved(c as usize)&&!w.map.road[c as usize]));
    let (mut w,cells)=fixture(false);
    assert!(w.queue_roadworks(1,cells.to_vec()));
    let (x,z)=w.map.center(cells[0] as usize);
    assert_eq!(w.command(&[4.,x as f64,z as f64,6.,terrain::ROCK as f64,0.]),1.);
    assert_eq!(w.map.kind[cells[0] as usize],terrain::ROCK);
    assert!(w.roadworks.is_empty());
    assert!(cells.iter().all(|&c|!w.roadworks_reserved(c as usize)&&!w.map.road[c as usize]));
}
