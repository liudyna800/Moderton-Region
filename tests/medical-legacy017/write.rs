//! Generate a paused, synthetic 0.1.16 save using only civilian systems.
#[path="support/medical_kerb_world014.rs"] mod fixture;
use moderton_engine::{catalog::kind,services::{Duty,Phase}};
#[test] fn freeze_simultaneous_return(){
    let(mut w,_,_,_,_,_)=fixture::setup(kind::POINT_TOWER,18);
    for _ in 0..901{w.tick+=1;w.update_people();w.update_services();}
    let stuck:Vec<_>=w.services.fleet.iter().filter(|t|t.duty==Duty::Medic&&t.phase==Phase::Back&&t.load==1&&t.wait>=150).collect();
    assert_eq!(stuck.len(),2,"both real crews already hold patients in the old queue");
    std::fs::write(std::env::var_os("MODERTON_JAM_FILE").unwrap(),w.save()).unwrap();
}
