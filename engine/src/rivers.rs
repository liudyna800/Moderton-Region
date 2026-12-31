//! River valleys are terrain, not a second water grid. Carve before classification
//! so the road planner, water shader and saved height field agree.
use crate::{
    map::Map,
    rng::{hash, noise},
};

impl Map {
    pub(crate) fn carve_rivers(&mut self, seed: u32) {
        let n = self.n;
        if n < 128 {
            return;
        }
        let count = (n / 256 + 1).min(4);
        let across = hash(seed ^ 0x72697672) & 1 != 0;
        for branch in 0..count {
            let key = hash(seed ^ (0x72697672 + branch as u32));
            let horizontal = across ^ (branch % 2 == 1);
            let at = |u: usize, v: usize| {
                if horizontal {
                    v * (n + 1) + u
                } else {
                    u * (n + 1) + v
                }
            };
            let band = if count <= 2 {
                0.5
            } else if branch < 2 {
                0.33
            } else {
                0.67
            };
            let scale = (n as f32 / 256.).clamp(0.55, 1.8);
            let center = |u: usize, offset: f32| {
                let t = u as f32 / scale;
                (offset
                    + scale
                        * (28. * (noise(t / 72., 0., key) - 0.5)
                            + 7. * (noise(t / 27., 1., key) - 0.5)))
                    .round() as usize
            };
            // Prefer a low pass with usable land on both banks over an existing bay
            // or a deep cut across a mountain. No pathfinding or per-tick work.
            let offset = (-4..=4)
                .map(|k| n as f32 * (band + k as f32 * 0.033))
                .max_by_key(|&offset| {
                    (n / 8..7 * n / 8)
                        .step_by(3)
                        .map(|u| {
                            let v = center(u, offset);
                            let h = self.height[at(u, v)];
                            if h < 0.15 {
                                return -4;
                            }
                            let banks = [v - 8, v + 8]
                                .iter()
                                .filter(|&&b| (0.5..15.).contains(&self.height[at(u, b)]))
                                .count();
                            4 + banks as i32 * 3 - h.min(25.) as i32
                        })
                        .sum::<i32>()
                })
                .unwrap();
            for u in 0..=n {
                let v = center(u, offset);
                let width = 1.8 + scale * (0.8 + 1.4 * noise(u as f32 / 45., 2., key));
                let reach = (width + 5.).ceil() as usize;
                for b in v.saturating_sub(reach)..=(v + reach).min(n) {
                    let d = b.abs_diff(v) as f32 - width;
                    let h = &mut self.height[at(u, b)];
                    let bed = (d * 1.65).max(-3.6);
                    if d < 0.0 {
                        *h = h.min(bed);
                    } else {
                        let t = (d / 5.).min(1.);
                        let blend = t * t * (3. - 2. * t);
                        *h = h.min(d * 0.75 + blend * *h);
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world::World;

    #[test]
    fn channels_are_continuous_across_flat_land() {
        for n in [128, 256, 512, 1024] {
            let mut m = Map::generate(n, 7);
            m.height.fill(5.);
            m.carve_rivers(7);
            // Flood from each edge using only orthogonal moves, just like roads.
            for transpose in [false, true] {
                if n == 128 && transpose != (hash(7 ^ 0x72697672) & 1 != 0) {
                    continue;
                }
                let at = |u, v| if transpose { v * n + u } else { u * n + v };
                let mut seen = vec![false; n * n];
                let mut stack: Vec<usize> = (0..n)
                    .map(|v| at(0, v))
                    .filter(|&i| m.cell_height(i) < 0.)
                    .collect();
                while let Some(i) = stack.pop() {
                    if seen[i] {
                        continue;
                    }
                    seen[i] = true;
                    for d in 0..4 {
                        if let Some(j) = m.step(i, d) {
                            if !seen[j] && m.cell_height(j) < 0. {
                                stack.push(j);
                            }
                        }
                    }
                }
                assert!(
                    (0..n).any(|v| seen[at(n - 1, v)]),
                    "disconnected channel on {n}"
                );
            }
            assert!(m.height.iter().all(|&h| h.is_finite() && h <= 5.));
            assert!(m.height.iter().filter(|&&h| h < 0.).count() < n * n / 8);
        }
    }

    #[test]
    fn new_world_is_repeatable_and_loading_does_not_recarve() {
        let mut world = World::new(256, 73);
        assert_eq!(world.map.height, World::new(256, 73).map.height);
        let i = world.map.height.iter().position(|&y| y < 0.).unwrap();
        world.map.height[i] = 12.;
        let loaded = World::load(&world.save()).unwrap();
        assert_eq!(loaded.map.height, world.map.height);
        assert_eq!(loaded.map.kind, world.map.kind);
    }
}
