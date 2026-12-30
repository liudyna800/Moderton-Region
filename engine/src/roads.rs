use crate::map::{Map, DIRS};
use serde::{Deserialize, Serialize};
use std::cmp::Reverse;
use std::collections::BinaryHeap;

const NONE: u32 = u32::MAX;

#[derive(Clone, Default, Serialize, Deserialize)]
struct Node {
    cell: u32,
    link: [(u32, u32); 4],
}

/// Road network compressed to junctions, corners and dead ends. Every edge is a straight
/// street, so a route is a short list of cells to walk between in straight lines.
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Roads {
    nodes: Vec<Node>,
    node_at: Vec<u32>,
    /// Connected component per road cell (0 = no road); also used as the cable network.
    pub net: Vec<u16>,
    pub nets: usize,
    pub dirty: bool,
    #[serde(skip)]
    scratch: Scratch,
}

#[derive(Clone, Default)]
struct Scratch {
    g: Vec<u32>,
    from: Vec<u32>,
    stamp: Vec<u32>,
    now: u32,
    heap: BinaryHeap<Reverse<(u32, u32)>>,
    route_cache: Vec<Option<CachedRoute>>,
    #[cfg(test)]
    cache_disabled: bool,
    #[cfg(test)]
    route_counts: (usize,usize),
}

// Direct-mapped bounded cache: repeated home/work/parking and service
// destinations reuse the exact same ordered path. It never changes search
// tie-breaking, and memory does not grow with the number of distinct pairs.
const ROUTE_CACHE_SIZE: usize = 2048;
const ROUTE_CACHE_MAX_POINTS: usize = 128;
#[derive(Clone)]
struct CachedRoute {
    from: usize,
    to: usize,
    path: Vec<u32>,
}

fn is_node(mask: u8) -> bool {
    mask != 0b0101 && mask != 0b1010
}

impl Roads {
    /// Validate indices before using the loaded graph, even when a road
    /// edit is pending and the graph intentionally lags the terrain.
    pub(crate) fn valid_indices(&self, cells: usize) -> bool {
        let node = |id: u32| id == NONE || (id as usize) < self.nodes.len();
        self.net.len() == cells && self.node_at.len() == cells
            && self.node_at.iter().all(|&id| node(id))
            && self.nodes.iter().all(|n| (n.cell as usize) < cells
                && n.link.iter().all(|&(id, _)| node(id)))
    }

    pub fn rebuild(&mut self, map: &Map) {
        let cells = map.n * map.n;
        self.dirty = false;
        self.scratch.route_cache.clear();
        self.nodes.clear();
        self.node_at.clear();
        self.node_at.resize(cells, NONE);
        self.net.clear();
        self.net.resize(cells, 0);
        for i in 0..cells {
            if map.road[i] && is_node(map.road_mask(i)) {
                self.node_at[i] = self.nodes.len() as u32;
                self.nodes.push(Node { cell: i as u32, link: [(NONE, 0); 4] });
            }
        }
        for k in 0..self.nodes.len() {
            for d in 0..4 {
                if let Some(link) = self.walk(map, self.nodes[k].cell as usize, d) {
                    self.nodes[k].link[d] = link;
                }
            }
        }
        self.nets = 0;
        let mut stack = vec![];
        for i in 0..cells {
            if !map.road[i] || self.net[i] != 0 {
                continue;
            }
            self.nets += 1;
            self.net[i] = self.nets as u16;
            stack.push(i);
            while let Some(c) = stack.pop() {
                for d in 0..4 {
                    if let Some(j) = map.step(c, d) {
                        if map.road[j] && self.net[j] == 0 {
                            self.net[j] = self.nets as u16;
                            stack.push(j);
                        }
                    }
                }
            }
        }
    }

    fn walk(&self, map: &Map, from: usize, d: usize) -> Option<(u32, u32)> {
        let (mut c, mut len) = (from, 0);
        loop {
            c = map.step(c, d).filter(|&j| map.road[j])?;
            len += 1;
            if self.node_at[c] != NONE {
                return Some((self.node_at[c], len));
            }
        }
    }

    /// Junctions reachable from a cell without passing another junction.
    fn exits(&self, map: &Map, cell: usize) -> [(u32, u32); 2] {
        let mut out = [(NONE, 0); 2];
        if self.node_at[cell] != NONE {
            out[0] = (self.node_at[cell], 0);
            return out;
        }
        let mut k = 0;
        for d in 0..4 {
            if let Some(link) = self.walk(map, cell, d) {
                if k < 2 {
                    out[k] = link;
                    k += 1;
                }
            }
        }
        out
    }

    fn straight(&self, map: &Map, a: usize, b: usize) -> bool {
        let ((ax, az), (bx, bz)) = (map.xz(a), map.xz(b));
        if ax != bx && az != bz {
            return false;
        }
        let d = (0..4).find(|&d| DIRS[d] == ((bx - ax).signum(), (bz - az).signum()));
        let Some(d) = d else { return true };
        let mut c = a;
        while c != b {
            match map.step(c, d).filter(|&j| map.road[j]) {
                Some(j) => c = j,
                None => return false,
            }
        }
        true
    }

    /// A street edit can change a compressed edge or split/join component
    /// IDs before the periodic update. Refresh once on demand, after the
    /// entire sequence of edits, before using either representation.
    pub(crate) fn ensure_current(&mut self, map:&Map) {
        if self.dirty||self.net.len()!=map.road.len()||self.node_at.len()!=map.road.len(){self.rebuild(map);}
    }

    /// Route from one road cell to another as a list of turning cells, both ends included.
    pub fn route(&mut self, map: &Map, a: usize, b: usize) -> Option<Vec<u32>> {
        if a>=map.road.len()||b>=map.road.len(){return None;}
        self.ensure_current(map);
        if !map.road[a] || !map.road[b] || self.net[a] != self.net[b] || self.net[a] == 0 {
            return None;
        }
        #[cfg(test)]
        {
            self.scratch.route_counts.0+=1;
            if self.scratch.cache_disabled {return self.search_route(map,a,b);}
        }
        // A self-route needs neither graph search nor cache lookup.
        if a == b {return Some(vec![a as u32]);}
        let hash = (a as u32).wrapping_mul(0x9e3779b1)
            ^ (b as u32).rotate_left(16).wrapping_mul(0x85ebca6b);
        let index = (crate::rng::hash(hash) as usize) & (ROUTE_CACHE_SIZE-1);
        if let Some(c) = self.scratch.route_cache.get(index).and_then(|c|c.as_ref()) {
            if c.from == a && c.to == b {
                #[cfg(test)]
                {self.scratch.route_counts.1+=1;}
                return Some(c.path.clone());
            }
        }
        let result = self.search_route(map, a, b);
        if let Some(path) = result.as_ref().filter(|p|p.len()>2&&p.len()<=ROUTE_CACHE_MAX_POINTS) {
            if self.scratch.route_cache.is_empty() {
                self.scratch.route_cache.resize_with(ROUTE_CACHE_SIZE,||None);
            }
            self.scratch.route_cache[index]=Some(CachedRoute{from:a,to:b,path:path.clone()});
        }
        result
    }

    /// Exact graph search on a current topology.
    fn search_route(&mut self,map:&Map,a:usize,b:usize)->Option<Vec<u32>> {
        if self.straight(map, a, b) {
            return Some(if a == b { vec![a as u32] } else { vec![a as u32, b as u32] });
        }
        let (start, goal) = (self.exits(map, a), self.exits(map, b));
        let (bx, bz) = map.xz(b);
        let h = |cell: u32| {
            let (x, z) = map.xz(cell as usize);
            ((x - bx).abs() + (z - bz).abs()) as u32
        };
        let total = self.nodes.len();
        let end = total as u32;
        let mut s = std::mem::take(&mut self.scratch);
        if s.stamp.len() <= total {
            s.stamp = vec![0; total + 1];
            s.g = vec![0; total + 1];
            s.from = vec![NONE; total + 1];
            s.now = 0;
        }
        s.now += 1;
        s.heap.clear();
        let relax = |s: &mut Scratch, k: u32, g: u32, from: u32, est: u32| {
            let i = k as usize;
            if s.stamp[i] != s.now || g < s.g[i] {
                s.stamp[i] = s.now;
                s.g[i] = g;
                s.from[i] = from;
                s.heap.push(Reverse((g + est, k)));
            }
        };
        for (k, d) in start {
            if k != NONE {
                relax(&mut s, k, d, NONE, h(self.nodes[k as usize].cell));
            }
        }
        let mut found = false;
        while let Some(Reverse((f, k))) = s.heap.pop() {
            if k == end {
                found = true;
                break;
            }
            let node = &self.nodes[k as usize];
            let g = s.g[k as usize];
            if f > g + h(node.cell) {
                continue;
            }
            for (goal_node, d) in goal {
                if goal_node == k {
                    relax(&mut s, end, g + d, k, 0);
                }
            }
            for (to, len) in node.link {
                if to != NONE {
                    relax(&mut s, to, g + len, k, h(self.nodes[to as usize].cell));
                }
            }
        }
        let path = found.then(|| {
            let mut out = vec![b as u32];
            let mut k = s.from[total];
            while k != NONE {
                let cell = self.nodes[k as usize].cell;
                if *out.last().unwrap() != cell {
                    out.push(cell);
                }
                k = s.from[k as usize];
            }
            if *out.last().unwrap() != a as u32 {
                out.push(a as u32);
            }
            out.reverse();
            out
        });
        self.scratch = s;
        path
    }
}

#[cfg(test)]
mod civilian_route_cache011_tests {
    use crate::world::World;

    #[test]
    fn civilian_schedule_and_service_updates_remain_byte_identical_with_cache() {
        let mut origin=World::new(256,7);
        origin.cfg.auto_growth=false;origin.cfg.auto_war=false;
        assert_eq!(origin.populate(2,3,900),6);
        let save=origin.save();
        let mut fast=World::load(&save).unwrap();
        let mut slow=World::load(&save).unwrap();
        slow.roads.scratch.cache_disabled=true;
        let run=|w:&mut World|{
            let start=std::time::Instant::now();
            for _ in 0..1200 {w.update_people();w.update_services();w.tick+=1;}
            start.elapsed()
        };
        let a=run(&mut slow);let b=run(&mut fast);
        eprintln!("5400 people, 1200 ticks: uncached {a:?}, cached {b:?}; exact routes cache hits / calls {:?}",
            (fast.roads.scratch.route_counts.1,fast.roads.scratch.route_counts.0));
        assert_eq!(slow.roads.scratch.route_counts.0,fast.roads.scratch.route_counts.0);
        assert!(fast.roads.scratch.route_counts.1>0,"ordinary activity should reuse routes");
        assert!(slow.save()==fast.save(),"caching must not change actual resident, road, car or service state");
    }

    #[test]
    fn cached_ordinary_routes_match_exact_search_after_edits_and_reload() {
        let mut w=World::new(256,7);
        w.cfg.auto_growth=false;w.cfg.auto_war=false;
        assert_eq!(w.populate(2,3,900),6);
        let doors:Vec<_>=w.buildings.iter().filter(|b|b.alive).map(|b|b.access as usize).collect();
        let pairs:Vec<_>=(0..1024).map(|i|(doors[i%doors.len()],doors[(i*79+23)%doors.len()])).collect();
        let expected:Vec<_>=pairs.iter().map(|&(a,b)|w.roads.search_route(&w.map,a,b)).collect();
        let mut uncached=std::time::Duration::ZERO;let mut cached=std::time::Duration::ZERO;
        for round in 0..10 {
            let start=std::time::Instant::now();
            for (&(a,b),want) in pairs.iter().zip(&expected){assert_eq!(&w.roads.search_route(&w.map,a,b),want);}
            uncached+=start.elapsed();
            let start=std::time::Instant::now();
            for (&(a,b),want) in pairs.iter().zip(&expected){assert_eq!(&w.roads.route(&w.map,a,b),want);}
            if round>0{cached+=start.elapsed();}
        }
        eprintln!("1024 civilian door pairs: 10 uncached rounds {:?}, 9 warm cached rounds {:?}",uncached,cached);
        let save=w.save();let mut loaded=World::load(&save).unwrap();
        assert_eq!(loaded.save(),save);
        for (&(a,b),want) in pairs.iter().zip(&expected){assert_eq!(&loaded.roads.route(&loaded.map,a,b),want);}
        // After a real edit, compare the lazy refresh to an independent
        // explicit rebuild and exact uncached search on the new graph.
        // The old cached path must not cross the newly closed street.
        let remove=w.map.road.iter().enumerate().find(|&(i,r)|*r&&w.map.road_mask(i).count_ones()==2&&!doors.contains(&i)).unwrap().0;
        assert!(w.set_road(remove,false));
        let mut reference=w.roads.clone();
        reference.rebuild(&w.map);
        for &(a,b) in pairs.iter().take(128) {
            let want=if reference.net[a]==reference.net[b]&&reference.net[a]!=0{reference.search_route(&w.map,a,b)}else{None};
            assert_eq!(w.roads.route(&w.map,a,b),want);
        }
        assert!(!w.roads.dirty);
        assert_eq!(w.roads.net,reference.net);
        w.roads.rebuild(&w.map);
        for &(a,b) in &pairs {
            let want=if w.roads.net[a]==w.roads.net[b]&&w.roads.net[a]!=0{w.roads.search_route(&w.map,a,b)}else{None};
            assert_eq!(w.roads.route(&w.map,a,b),want);
            assert_eq!(w.roads.route(&w.map,a,b),want);
        }
        assert!(w.set_road(remove,true));w.roads.rebuild(&w.map);
        for (&(a,b),want) in pairs.iter().zip(&expected){assert_eq!(&w.roads.route(&w.map,a,b),want);}
    }
}
