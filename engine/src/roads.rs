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

    /// Route from one road cell to another as a list of turning cells, both ends included.
    pub fn route(&mut self, map: &Map, a: usize, b: usize) -> Option<Vec<u32>> {
        if !map.road[a] || !map.road[b] || self.net[a] != self.net[b] || self.net[a] == 0 {
            return None;
        }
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
