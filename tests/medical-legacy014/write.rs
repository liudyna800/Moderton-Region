//! Build genuine, ordinary 0.1.13 medical snapshots with the old engine.
//! No privately supplied world, weapon, playback, timer edit or relocation.
#[path="support/medical_kerb_world014.rs"] mod fixture;
use moderton_engine::{catalog::kind,services::{Duty,Phase},types::State};
use std::{env,fs,path::PathBuf};

fn freeze(kind:u8, floors:u8, ticks:u32) {
    let (mut w,_,_,_,patients,_)=fixture::setup(kind,floors);
    let start=w.tick; let id=w.ph(patients[1]);
    while w.tick-start<ticks { w.tick+=1; w.update_people(); w.update_services(); }
    let trip=w.services.fleet.iter().find(|t|t.duty==Duty::Medic && t.target==id && t.phase==Phase::Back && t.load==1).unwrap();
    assert_eq!(w.people[patients[1]].state, State::Transit);
    assert!(trip.wait>=100 && (trip.x-512.).abs()<0.05 && (trip.z-306.07).abs()<0.06);
    assert!(w.services.fleet.iter().any(|t|t.id!=trip.id && t.duty==Duty::Medic && t.phase==Phase::Work && (t.x-512.).hypot(t.z-310.2)<0.02));
    let file=PathBuf::from(env::var_os("MODERTON_TEST_WORLDS").unwrap()).join(format!("stuck-{kind}.moderton"));
    fs::write(file,w.save()).unwrap();
}
#[test] fn freeze_panel(){freeze(kind::PANEL_TWELVE,12,3000);}
#[test] fn freeze_complex(){freeze(kind::COMPLEX_TOWER,16,2300);}
