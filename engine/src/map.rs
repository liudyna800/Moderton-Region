use crate::rng::{fbm, noise};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

/// Cell edge in metres. All world coordinates are metres, x to the east, z to the south, y up.
pub const CELL: f32 = 12.0;
/// Edge of a streamed terrain/building chunk in cells.
pub const CHUNK: usize = 32;
pub const DIRS: [(i32, i32); 4] = [(0, -1), (1, 0), (0, 1), (-1, 0)];

pub mod terrain {
    pub const DEEP: u8 = 0;
    pub const SHALLOW: u8 = 1;
    pub const SAND: u8 = 2;
    pub const GRASS: u8 = 3;
    pub const FOREST: u8 = 4;
    pub const HILL: u8 = 5;
    pub const ROCK: u8 = 6;
    pub const SNOW: u8 = 7;
    pub const RUBBLE: u8 = 8;
    pub const SCORCHED: u8 = 9;
    pub const FIELD: u8 = 10;
    pub const COUNT: u8 = 11;
}
use terrain::*;

#[derive(Clone, Serialize, Deserialize)]
pub struct Map {
    pub n: usize,
    /// (n+1)^2 vertex heights in metres; sea level is 0.
    pub height: Vec<f32>,
    pub kind: Vec<u8>,
    pub road: Vec<bool>,
    /// building slot + 1, or 0.
    pub building: Vec<u32>,
    /// city index + 1, or 0.
    pub city: Vec<u16>,
    pub radiation: Vec<u8>,
    pub powered: Vec<bool>,
    pub dirty: BTreeSet<u32>,
}

impl Map {
    pub fn generate(n: usize, seed: u32) -> Map {
        let cells = n * n;
        let mut m = Map {
            n,
            height: vec![0.0; (n + 1) * (n + 1)],
            kind: vec![GRASS; cells],
            road: vec![false; cells],
            building: vec![0; cells],
            city: vec![0; cells],
            radiation: vec![0; cells],
            powered: vec![false; cells],
            dirty: BTreeSet::new(),
        };
        let inv = 1.0 / n as f32;
        for z in 0..=n {
            for x in 0..=n {
                let (u, v) = (x as f32 * inv * 2.0 - 1.0, z as f32 * inv * 2.0 - 1.0);
                let (fx, fz) = (x as f32 / 64.0, z as f32 / 64.0);
                let warp = noise(fx * 0.9, fz * 0.9, seed ^ 77) - 0.5;
                let e = fbm(fx + warp, fz - warp, seed, 5);
                let edge = u.abs().max(v.abs());
                let falloff = ((edge - 0.72) / 0.28).clamp(0.0, 1.0);
                let land = e - 0.40 - falloff * falloff * 0.6;
                let ridge = 1.0 - (noise(fx * 1.3 + 40.0, fz * 1.3, seed ^ 991) * 2.0 - 1.0).abs();
                let mountain = ((ridge - 0.78) / 0.22).clamp(0.0, 1.0) * ((land - 0.05) / 0.15).clamp(0.0, 1.0);
                let h = if land < 0.0 {
                    (land * 90.0).max(-18.0)
                } else {
                    0.4 + land * 26.0 + mountain * mountain * 60.0 * (0.7 + 0.6 * noise(fx * 6.0, fz * 6.0, seed ^ 5))
                };
                m.height[z * (n + 1) + x] = h;
            }
        }
        for i in 0..cells {
            m.kind[i] = m.classify(i, seed);
        }
        m.touch_all();
        m
    }

    fn classify(&self, i: usize, seed: u32) -> u8 {
        let (x, z) = (i % self.n, i / self.n);
        let h = self.cell_height(i);
        let wood = fbm(x as f32 / 14.0, z as f32 / 14.0, seed ^ 4242, 3);
        match h {
            h if h < -4.0 => DEEP,
            h if h < 0.15 => SHALLOW,
            h if h < 1.1 => SAND,
            h if h > 38.0 => SNOW,
            h if h > 22.0 => ROCK,
            h if h > 13.0 => HILL,
            _ if wood > 0.54 => FOREST,
            _ => GRASS,
        }
    }

    pub fn natural_kind(&self, i: usize) -> u8 {
        match self.cell_height(i) {
            h if h < -4.0 => DEEP,
            h if h < 0.15 => SHALLOW,
            h if h < 1.1 => SAND,
            h if h > 38.0 => SNOW,
            h if h > 22.0 => ROCK,
            h if h > 13.0 => HILL,
            _ => GRASS,
        }
    }

    pub fn idx(&self, x: i32, z: i32) -> Option<usize> {
        let n = self.n as i32;
        (x >= 0 && z >= 0 && x < n && z < n).then(|| (z * n + x) as usize)
    }
    pub fn at(&self, x: f32, z: f32) -> Option<usize> {
        self.idx((x / CELL).floor() as i32, (z / CELL).floor() as i32)
    }
    pub fn xz(&self, i: usize) -> (i32, i32) {
        ((i % self.n) as i32, (i / self.n) as i32)
    }
    pub fn center(&self, i: usize) -> (f32, f32) {
        ((i % self.n) as f32 * CELL + CELL * 0.5, (i / self.n) as f32 * CELL + CELL * 0.5)
    }
    pub fn step(&self, i: usize, dir: usize) -> Option<usize> {
        let (x, z) = self.xz(i);
        self.idx(x + DIRS[dir].0, z + DIRS[dir].1)
    }
    pub fn size(&self) -> f32 {
        self.n as f32 * CELL
    }
    pub fn cell_height(&self, i: usize) -> f32 {
        let (x, z) = (i % self.n, i / self.n);
        let w = self.n + 1;
        (self.height[z * w + x] + self.height[z * w + x + 1] + self.height[(z + 1) * w + x] + self.height[(z + 1) * w + x + 1])
            * 0.25
    }
    /// Height of the rendered surface: each cell is split along the (0,0)-(1,1) diagonal,
    /// exactly like the terrain mesh, so nothing floats or sinks.
    pub fn ground(&self, x: f32, z: f32) -> f32 {
        let n = self.n;
        let gx = (x / CELL).clamp(0.0, n as f32 - 0.001);
        let gz = (z / CELL).clamp(0.0, n as f32 - 0.001);
        let (xi, zi) = (gx as usize, gz as usize);
        let (fx, fz) = (gx - xi as f32, gz - zi as f32);
        let w = n + 1;
        let a = self.height[zi * w + xi];
        let b = self.height[zi * w + xi + 1];
        let c = self.height[(zi + 1) * w + xi];
        let d = self.height[(zi + 1) * w + xi + 1];
        if fx >= fz {
            a + (b - a) * fx + (d - b) * fz
        } else {
            a + (d - c) * fx + (c - a) * fz
        }
    }
    pub fn is_water(&self, i: usize) -> bool {
        self.kind[i] <= SHALLOW && !self.road[i]
    }
    // A crossing retains its original bed in the existing save fields.
    pub fn is_bridge(&self, i: usize) -> bool {
        self.road[i] && self.kind[i] <= SHALLOW
    }
    pub fn buildable(&self, i: usize) -> bool {
        !self.is_water(i) && !self.road[i] && self.building[i] == 0 && !matches!(self.kind[i], ROCK | SNOW | RUBBLE)
    }
    pub fn road_mask(&self, i: usize) -> u8 {
        // Valid grid cells have four fixed neighbouring offsets. Compute
        // row and column once instead of converting coordinates for each arm.
        if i>=self.road.len() {
            return (0..4).filter(|&d| self.step(i,d).is_some_and(|j|self.road[j])).fold(0,|m,d|m|1<<d);
        }
        let n=self.n;let x=i%n;
        let north=i>=n&&self.road[i-n];
        let east=x+1<n&&self.road[i+1];
        let south=i+n<self.road.len()&&self.road[i+n];
        let west=x>0&&self.road[i-1];
        (north as u8)|((east as u8)<<1)|((south as u8)<<2)|((west as u8)<<3)
    }
    /// Marks the chunk of a cell (and of its neighbours sharing border data) for upload.
    pub fn touch(&mut self, i: usize) {
        let (x, z) = self.xz(i);
        let per = self.n.div_ceil(CHUNK) as i32;
        for (dx, dz) in [(-1, -1), (1, -1), (-1, 1), (1, 1)] {
            let cx = (x + dx).clamp(0, self.n as i32 - 1) / CHUNK as i32;
            let cz = (z + dz).clamp(0, self.n as i32 - 1) / CHUNK as i32;
            self.dirty.insert((cz * per + cx) as u32);
        }
    }
    pub fn touch_all(&mut self) {
        let per = self.n.div_ceil(CHUNK) as u32;
        self.dirty.extend(0..per * per);
    }
    /// Sets the terrain vertices of a cell rectangle to one height.
    pub fn flatten(&mut self, x: i32, z: i32, w: i32, d: i32, h: f32) {
        let vw = self.n + 1;
        for vz in z..=z + d {
            for vx in x..=x + w {
                if vx >= 0 && vz >= 0 && (vx as usize) < vw && (vz as usize) < vw {
                    self.height[vz as usize * vw + vx as usize] = h;
                }
            }
        }
        for cz in z - 1..=z + d {
            for cx in x - 1..=x + w {
                if let Some(i) = self.idx(cx, cz) {
                    self.touch(i);
                }
            }
        }
    }

    /// Way on foot where no street leads: around buildings, avoiding water without a bridge.
    pub fn detour(&self, from: usize, to: usize, street: u32, lawn: u32) -> Option<Vec<u32>> {
        let (tx, tz) = self.xz(to);
        let guess = |i: usize| {
            let (x, z) = self.xz(i);
            ((x - tx).abs() + (z - tz).abs()) as u32 * street.min(lawn)
        };
        // Short ways are looked for close by, so that thousands of walkers stay cheap.
        let (fx, fz) = self.xz(from);
        let room = if (fx - tx).abs() + (fz - tz).abs() < 30 { 10 } else { self.n as i32 };
        let (x0, z0) = ((fx.min(tx) - room).max(0), (fz.min(tz) - room).max(0));
        let (x1, z1) = ((fx.max(tx) + room).min(self.n as i32 - 1), (fz.max(tz) + room).min(self.n as i32 - 1));
        let width = x1 - x0 + 1;
        let slot = |i: usize| {
            let (x, z) = self.xz(i);
            (x >= x0 && x <= x1 && z >= z0 && z <= z1).then(|| ((z - z0) * width + x - x0) as usize)
        };
        let mut best = vec![(u32::MAX, 0u32); (width * (z1 - z0 + 1)) as usize];
        best[slot(from)?] = (0, from as u32);
        let mut open = std::collections::BinaryHeap::from([std::cmp::Reverse((guess(from), 0u32, from))]);
        while let Some(std::cmp::Reverse((_, cost, i))) = open.pop() {
            if i == to {
                let (mut path, mut at) = (vec![to as u32], to);
                while at != from {
                    at = best[slot(at)?].1 as usize;
                    path.push(at as u32);
                }
                path.reverse();
                return Some(path);
            }
            if cost > best[slot(i)?].0 {
                continue;
            }
            for next in (0..4).filter_map(|d| self.step(i, d)) {
                let Some(k) = slot(next) else { continue };
                if (self.building[next] != 0 && next != to)
                    || (self.is_water(next) && !self.road[next]) {
                    continue;
                }
                let total = cost + if self.road[next] { street } else if self.kind[next] == terrain::RUBBLE { 6 * lawn } else { lawn };
                if total < best[k].0 {
                    best[k] = (total, i as u32);
                    open.push(std::cmp::Reverse((total + guess(next), total, next)));
                }
            }
        }
        None
    }
}


#[cfg(test)]
mod civilian_road_masks014_tests {
    use super::*;
    #[test]
    fn exact_road_arm_masks_at_boundaries_and_edits(){
        let mut map=Map::generate(256,7);
        for i in 0..map.road.len(){map.road[i]=crate::rng::hash(i as u32)%3==0;}
        let old=|i| (0..4).filter(|&d|map.step(i,d).is_some_and(|j|map.road[j])).fold(0u8,|mask,d|mask|1<<d);
        let cells=map.road.len();
        for i in 0..cells {assert_eq!(old(i),map.road_mask(i));}
        assert_eq!(old(cells),map.road_mask(cells));
        let mut baseline=Vec::new();let mut next=Vec::new();
        for round in 0..6 {
            let bench=|old_mode| {let t=std::time::Instant::now();let mut total=0u64;for k in 0..2_000_000 {let i=std::hint::black_box((k*7919)%cells);total+=if old_mode{old(i)}else{map.road_mask(i)} as u64;} (t.elapsed(),total)};
            let (a,b)=if round%2==0{(bench(true),bench(false))}else{let b=bench(false);(bench(true),b)};
            assert_eq!(a.1,b.1);baseline.push(a.0);next.push(b.0);
        }
        eprintln!("old {:?} new {:?}",baseline,next);
    }
}
