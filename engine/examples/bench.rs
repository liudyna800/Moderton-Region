use moderton_engine::world::World;
use std::time::Instant;

fn main() {
    let arg = |k: usize, d: u32| std::env::args().nth(k).and_then(|v| v.parse().ok()).unwrap_or(d);
    let (size, countries, cities, people, days) = (arg(1, 256), arg(2, 3), arg(3, 2), arg(4, 1000), arg(5, 1));
    let mut w = World::new(size as usize, 7);
    let t = Instant::now();
    let made = w.populate(countries, cities, people);
    println!("cities {made}, people {}, buildings {}, {:?}", w.population, w.buildings.len(), t.elapsed());
    for d in 0..days {
        let t = Instant::now();
        let mut worst = 0.0f64;
        let mut busiest = 0;
        for _ in 0..w.cfg.day_ticks {
            let s = Instant::now();
            w.step();
            worst = worst.max(s.elapsed().as_secs_f64() * 1e3);
            busiest = busiest.max(w.movers.len());
        }
        w.events.clear();
        let mean = t.elapsed().as_secs_f64() * 1e3 / w.cfg.day_ticks as f64;
        let hungry = w.people.iter().filter(|c| c.alive && c.hunger > 1.5).count();
        println!(
            "day {d}: {mean:.3} ms/tick, worst {worst:.2} ms, outdoors max {busiest}, people {}, +{} -{}, hungry {hungry}, buildings {}, firms {}, money err {:.4}",
            w.population, w.births, w.deaths, w.buildings.iter().filter(|b| b.alive).count(),
            w.companies.iter().filter(|c| c.alive).count(), w.total_money() - w.minted
        );
    }
    println!("{}", w.describe(3, 0));
    println!("{}", w.describe(4, 0));
    let c = &w.cities[0];
    let mut n = vec![0; w.defs.len()];
    c.buildings.iter().for_each(|&b| n[w.buildings[b as usize].kind as usize] += 1);
    println!("kinds {n:?} minted {:.0}", w.minted);
}
