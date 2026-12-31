//! Direct independent watchdog contract tests. Movement is simulated by
//! the production people tick; the fixture only places/removes obstacles.
use moderton_engine::{catalog::kind,map::terrain,signals::signal_phase,
                      types::{Act,Handle,Ride,State},world::World};

fn world()->(World,Handle,Handle,usize){
    let mut w=World::new(128,42);w.map.kind.fill(terrain::GRASS);w.map.height.fill(4.);
    w.cfg.auto_growth=false;w.cfg.auto_war=false;
    let country=w.add_country().unwrap();w.found_city(country,84,84,0).unwrap();
    w.draw_road(10,20,60,20);w.draw_road(30,10,30,30);w.roads.rebuild(&w.map);
    let h=w.place(kind::HOUSE,21,21,1,1.).unwrap();
    let j=w.place(kind::OFFICE,39,21,1,1.).unwrap();
    let crossing=w.map.idx(30,20).unwrap();w.tick=11*w.hour_ticks();
    (w,h,j,crossing)
}
fn foot(w:&mut World,x:f32,z:f32,home:Handle,job:Handle)->usize{
    let i=w.spawn(1,25.,true,1).unwrap();
    let p=&mut w.people[i];p.ride=Ride::Foot;p.x=x;p.z=z;p.heading=std::f32::consts::FRAC_PI_2;
    p.home=home;p.job=job;p.has_car=false;p.seed=1;
    w.go(i,job,Act::Work);assert_eq!(w.people[i].goal,job);
    i
}
fn phase(w:&mut World,t:u32){w.tick+=(360+t-signal_phase(w.tick,30,20))%360;}
fn step(w:&mut World){w.update_people();w.tick+=1;}

fn watchdog_snapshot(w:&World,i:usize)->(u32,State,Ride,Handle,u16,Vec<u32>,(u32,u32,u32),(u32,u8,u32),(u32,u32,u32,u32)) {
    let p=&w.people[i];
    (w.ph(i),p.state,p.ride,p.goal,p.leg,p.path.clone(),(p.x.to_bits(),p.z.to_bits(),p.heading.to_bits()),w.watchdog_view(i),w.watchdog_totals())
}

fn run_physical_watchdog(reload_during_escape:bool){
    let (mut w,h,job,k)=world();
    let (cx,cz)=w.map.center(k);
    let center=(cx-25., cz+4.75);
    let i=foot(&mut w,center.0,center.1,h,job);
    let id=w.ph(i);
    let mut blocks=Vec::new();
    for n in 0..6{
        let j=w.spawn(1,30.,true,0).unwrap();
        let a=n as f32*std::f32::consts::TAU/6.;
        let p=&mut w.people[j];p.state=State::Duty;p.ride=Ride::Foot;
        p.x=center.0+a.cos()*0.62;p.z=center.1+a.sin()*0.62;
        p.has_car=false;p.goal=0;
        blocks.push(j);
    }
    let mut min_gap=f32::INFINITY;let mut max_stride=0f32;
    let mut longest_age=0;let mut stage_peak=0;
    let mut saw_real_release=None;
    let mut saved_view=None;
    let mut occupied=true;
    let mut second_reload_at=None;
    let mut uninterrupted=None::<(World,usize)>;
    let mut verified_followup=0;
    for t in 0..2400{
        if second_reload_at==Some(t){
            // This is a second save, after real recovery steps began, rather
            // than another save of a stationary blocked actor. Retain the
            // exact un-reloaded simulation as an independent control.
            let before=watchdog_snapshot(&w,i);
            assert_eq!(before.0,id);
            assert_eq!(before.3,job);
            assert!(before.8.2>0);
            let loaded=World::load(&w.save()).unwrap();
            assert_eq!(watchdog_snapshot(&loaded,i),before);
            let control=std::mem::replace(&mut w,loaded);
            uninterrupted=Some((control,t+16));
        }
        if t==110{
            let before=w.watchdog_view(i);let totals=w.watchdog_totals();
            assert!(before.0>=70&&before.1>=2,"actual immobility missing: {:?}",before);
            assert!(totals.0>=1&&totals.1>=1,"global tracker missed the stuck walker: {:?}",totals);
            let at=(w.people[i].x,w.people[i].z);
            let bytes=w.save();let h=bytes[4];assert!(h>=0x1f,"active watchdog state missing from save");
            w=World::load(&bytes).unwrap();
            assert_eq!(w.ph(i),id);assert_eq!(w.watchdog_view(i),before);
            assert_eq!(w.watchdog_totals(),totals);
            assert_eq!((w.people[i].x,w.people[i].z),at);
            saved_view=Some(before);
        }
        if t==120{
            // Open only the rear. The front three Duty bodies continue
            // blocking the direct approach, so recovery must back out.
            let p=&mut w.people[blocks[3]];
            p.x=cx-52.;p.z=cz+12.;
        }
        let before=(w.people[i].x,w.people[i].z);
        let recoveries_before=w.watchdog_view(i).2;
        let local_before=w.watchdog_totals().2;
        step(&mut w);
        if let Some((control,through))=uninterrupted.as_mut(){
            step(control);
            assert_eq!(watchdog_snapshot(&w,i),watchdog_snapshot(control,i),"reload changed the active physical escape at tick {t}");
            verified_followup+=1;
            if t>=*through {uninterrupted=None;}
        }
        let p=&w.people[i];
        assert!(p.alive);assert_eq!(w.ph(i),id);
        let (age,stage,recovered)=w.watchdog_view(i);
        longest_age=longest_age.max(age);stage_peak=stage_peak.max(stage);
        if p.state==State::Moving{
            let stride=(p.x-before.0).hypot(p.z-before.1);
            max_stride=max_stride.max(stride);
            assert!(stride<=0.301,"forced movement jumped: {stride}");
            for &j in &blocks{
                let q=&w.people[j];
                let gap=(p.x-q.x).hypot(p.z-q.z);
                min_gap=min_gap.min(gap);
                assert!(gap>=0.49,"forced step walked into a real Duty body");
            }
            if w.watchdog_totals().2>local_before&&recovered>recoveries_before{
                assert!(stride>0.001,"local recovery counter increased without moving the walker");
                if t>=120&&saw_real_release.is_none(){
                    saw_real_release=Some((t,p.x,p.z,stride));
                    if reload_during_escape{second_reload_at=Some(t+4);}
                }
            }
            let cell=w.map.at(p.x,p.z).unwrap();
            assert!(w.map.road[cell]||!w.map.is_water(cell));
            if t<120 {assert!((p.x-center.0).hypot(p.z-center.1)<0.6,"walked through closed ring");}
        }
        if p.state==State::Inside&&p.place==job {occupied=false;break}
    }
    eprintln!("watch QA ring actual={saw_real_release:?} saved={saved_view:?} peak={longest_age}/{stage_peak} gap={min_gap:.3} stride={max_stride:.3} totals={:?} arrival={}",w.watchdog_totals(),!occupied);
    assert!(saw_real_release.is_some(),"rear opened, but no successful forced step was recorded");
    assert!(!occupied,"the same resident must physically reach the assigned job");
    if reload_during_escape{
        eprintln!("watch QA mid-escape reload at {second_reload_at:?} gave {verified_followup} bit-exact continuation ticks");
        assert_eq!(verified_followup,17,"must compare active reload continuation against the uninterrupted resident");
    }
}

#[test]
fn physical_watchdog_checks_stationary_feet_preserves_save_and_recovers_after_a_gap(){
    run_physical_watchdog(false);
}

#[test]
fn active_physical_escape_survives_second_save_reload_and_finishes(){
    run_physical_watchdog(true);
}

#[test]
fn safe_red_wait_neither_ages_nor_forces_a_new_crossing(){
    let (mut w,h,job,k)=world();
    let (cx,cz)=w.map.center(k);
    let i=foot(&mut w,cx-10.5,cz+4.8,h,job);
    phase(&mut w,0);
    for _ in 0..85{step(&mut w);}
    let p=&w.people[i];
    assert!((cx-4.8..cx-3.5).contains(&p.x),"fixture must stop near red kerb: offset {}",p.x-cx);
    let old=(p.x,p.z,p.leg,p.goal);
    let old_view=w.watchdog_view(i);
    let old_actions=(w.watchdog_totals().2,w.watchdog_totals().3);
    for _ in 0..95{step(&mut w);}
    let p=&w.people[i];
    assert_eq!((p.x,p.z,p.leg,p.goal),old);
    assert_eq!(w.watchdog_view(i),old_view);
    assert_eq!((w.watchdog_totals().2,w.watchdog_totals().3),old_actions);
    assert_eq!(old_view.1,0,"red waiting classified as a recovery stage");
    phase(&mut w,210);
    for _ in 0..105{step(&mut w);}
    assert!(w.people[i].x>cx+6.,"walker did not resume with permission");
}
