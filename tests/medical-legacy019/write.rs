// Genuine .1.18 synthetic city, paused while one team is carrying and the
// second van is stuck entering its parking bay. No private input.
#[path="support/medical_kerb_world014.rs"] mod fixture;
use moderton_engine::catalog::kind;
use std::{fs,path::PathBuf};
fn freeze(f:u8){let k=if f==16{kind::COMPLEX_TOWER}else{kind::POINT_TOWER};
 let(mut w,_,clinic,_,patients,_)=fixture::setup_oriented(k,f,true);
 let mut admitted=std::collections::BTreeSet::new();
 for _ in 0..2201{w.tick+=1;w.update_people();w.update_services();
    for &i in &patients {let p=&w.people[i];if p.place==clinic&&p.state==moderton_engine::types::State::Inside&&p.act==moderton_engine::types::Act::Heal {admitted.insert(i);}}}
 assert_eq!(w.services.treated,1);assert_eq!(admitted,std::collections::BTreeSet::from([patients[3]]));
 fs::write(PathBuf::from(std::env::var_os("MODERTON_VERTICAL").unwrap()).join(format!("v{f}.moderton")),w.save()).unwrap();
}
#[test]fn sixteen(){freeze(16)}
#[test]fn eighteen(){freeze(18)}
