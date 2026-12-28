use moderton_engine::world::World;
use std::{time::Instant,fs};
fn main() {
 let mut w=World::new(384,7);w.cfg.auto_war=false;w.cfg.auto_growth=false;
 assert_eq!(w.populate(1,6,900),6);assert_eq!(w.population,5400);
 let t=Instant::now();
 let mut samples=Vec::new();let mut max_movers=0;
 for i in 0..1800 {
  let s=Instant::now();w.tick+=1;w.update_people();samples.push(s.elapsed().as_secs_f64()*1000.0);max_movers=max_movers.max(w.movers.len());
  if i%600==599 {w.events.clear();}
 }
 samples.sort_by(|a,b|a.total_cmp(b));
 println!("population={} cars={} max_movers={} mean={:.4}ms p95={:.4}ms elapsed={:.2}s",w.population,w.traffic.vehicles.len(),max_movers,samples.iter().sum::<f64>()/samples.len() as f64,samples[samples.len()*95/100],t.elapsed().as_secs_f64());
 fs::write(std::env::args().nth(1).expect("save output path"),w.save()).unwrap();
}
