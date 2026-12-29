//! Ordinary civilian street construction. Planning and paving are separate:
//! a plan reserves buildable city cells, while a real service crew can finish
//! one connected cell at a time. The road graph never includes pending land.
use crate::world::World;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::fmt::Write;

/// A bounded project covers one or two groups of local grid streets. This
/// also bounds the cost of choosing the next connected cell and of reloads.
pub const MAX_ROADWORK_CELLS: usize = 128;

#[derive(Clone, Default, Serialize, Deserialize)]
struct Project {
    pending: BTreeSet<u32>,
    completed: u32,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct RoadWorks {
    projects: BTreeMap<u16, Project>,
}

impl RoadWorks {
    pub fn is_empty(&self) -> bool { self.projects.is_empty() }
}

type Call = (u16, u32, u32, (f32, f32)); // city, cell+1, access road cell, world centre

impl World {
    fn roadwork_city_ok(&self, city: u16) -> bool {
        city.checked_sub(1).and_then(|k| self.cities.get(k as usize)).is_some_and(|c| c.alive)
    }

    fn roadwork_cell_ok(&self, city: u16, cell: usize) -> bool {
        self.map.city.get(cell) == Some(&city) && self.map.buildable(cell)
    }

    fn roadwork_access(&self, city: u16, cell: usize) -> Option<usize> {
        if !self.roadwork_cell_ok(city, cell) { return None; }
        // Prefer an existing road of this city. An adjacent public road is
        // also a legitimate connection, without reserving foreign territory.
        (0..4).filter_map(|d| self.map.step(cell,d))
            .filter(|&r| self.map.road[r])
            .min_by_key(|&r| (self.map.city[r] != city, r))
    }

    /// All cells reachable cardinally through this project's buildable land
    /// from existing, real streets. Never invent a graph edge across a gap.
    fn connected_roadwork_cells(&self, city: u16, pending: &BTreeSet<u32>) -> BTreeSet<u32> {
        let mut reached = BTreeSet::new();
        let mut todo = VecDeque::new();
        for &cell in pending {
            if self.roadwork_access(city, cell as usize).is_some() {
                reached.insert(cell);
                todo.push_back(cell);
            }
        }
        while let Some(cell) = todo.pop_front() {
            for j in (0..4).filter_map(|d| self.map.step(cell as usize,d)) {
                let next = j as u32;
                if pending.contains(&next) && self.roadwork_cell_ok(city,j) && reached.insert(next) {
                    todo.push_back(next);
                }
            }
        }
        reached
    }

    /// Accept one atomic city project. Existing roads shared with the new
    /// plan are skipped. A disconnected or invalid plan changes nothing.
    pub fn queue_roadworks(&mut self, city: u16, cells: Vec<u32>) -> bool {
        if !self.roadwork_city_ok(city) || self.roadworks_pending(city)
            || cells.len() > MAX_ROADWORK_CELLS { return false; }
        let mut pending = BTreeSet::new();
        for cell in cells {
            let i = cell as usize;
            if self.map.city.get(i) != Some(&city) { return false; }
            if self.map.road[i] { continue; }
            if !self.roadwork_cell_ok(city,i) { return false; }
            pending.insert(cell);
        }
        if pending.is_empty() || self.connected_roadwork_cells(city,&pending) != pending { return false; }
        self.roadworks.projects.insert(city,Project {pending,completed:0});
        true
    }

    pub fn roadworks_pending(&self, city: u16) -> bool {
        self.roadworks.projects.get(&city).is_some_and(|p| !p.pending.is_empty())
    }

    pub fn roadworks_reserved(&self, cell: usize) -> bool {
        // City ownership is also the index into the active project. This
        // avoids traversing every city's projects for every candidate lot.
        self.map.city.get(cell).and_then(|&city| self.roadworks.projects.get(&city))
            .is_some_and(|p| p.pending.contains(&(cell as u32)))
    }

    pub fn roadwork_contains(&self, city: u16, target: u32) -> bool {
        target.checked_sub(1).is_some_and(|c| self.roadworks.projects.get(&city)
            .is_some_and(|p| p.pending.contains(&c)))
    }

    /// Only a cell touching a physically completed road is dispatchable.
    /// Selection is deterministic, independent of snapshot or query order.
    pub fn roadwork_call(&self, city: u16) -> Option<Call> {
        if !self.roadwork_city_ok(city) { return None; }
        let p = self.roadworks.projects.get(&city)?;
        p.pending.iter().find_map(|&cell| {
            self.roadwork_access(city,cell as usize).map(|r| {
                (city,cell+1,r as u32,self.map.center(cell as usize))
            })
        })
    }

    /// Continue a parked crew's shift on a nearby connected plot rather
    /// than ending the shift merely because a distant branch sorts first.
    pub fn nearby_roadwork_call(&self, city: u16, at: (f32, f32), range: f32) -> Option<Call> {
        if !self.roadwork_city_ok(city) { return None; }
        let project = self.roadworks.projects.get(&city)?;
        let from = self.map.at(at.0, at.1)?;
        project.pending.iter().find_map(|&cell| {
            let aim = self.map.center(cell as usize);
            if (aim.0 - at.0).hypot(aim.1 - at.1) > range { return None; }
            let road = self.roadwork_access(city, cell as usize)?;
            // The van's radius is only a shortlist. A river or solid
            // building may separate two nearby plots. Use the current
            // physical map, not a road graph that can still be dirty from
            // the cell the crew has just completed.
            self.map.detour(from, cell as usize, 1, 2)?;
            Some((city, cell + 1, road as u32, aim))
        })
    }

    pub fn roadwork_calls(&self) -> Vec<Call> {
        self.roadworks.projects.keys().filter_map(|&city| self.roadwork_call(city)).collect()
    }

    /// Dispatch can try the first buildable plot of each *actual* road
    /// network. A disconnected road stub may have a smaller cell index
    /// than every street accessible to the city's staffed builders.
    /// Offering only that first plot starves all reachable work forever.
    pub fn roadwork_dispatch_calls(&self) -> Vec<Call> {
        let mut calls = Vec::new();
        for (&city, project) in &self.roadworks.projects {
            if !self.roadwork_city_ok(city) { continue; }
            let mut nets = BTreeSet::new();
            for &cell in &project.pending {
                if !self.roadwork_cell_ok(city, cell as usize) { continue; }
                let mut access: Vec<_> = (0..4).filter_map(|d| self.map.step(cell as usize, d))
                    .filter(|&r| self.map.road[r]).collect();
                access.sort_unstable_by_key(|&r| (self.map.city[r] != city, r));
                for r in access {
                    let Some(net) = self.roads.net.get(r).copied().filter(|&n| n != 0) else { continue; };
                    if nets.insert(net) {
                        calls.push((city, cell + 1, r as u32, self.map.center(cell as usize)));
                    }
                }
            }
        }
        calls
    }

    /// Finish exactly one reserved cell, only if it can still be built and
    /// reaches a real road. Called after the road workers finish their job;
    /// no timer in the planning module can silently pave a road.
    pub fn complete_roadwork(&mut self, city: u16, target: u32) -> bool {
        if !self.roadwork_city_ok(city) || !self.roadwork_contains(city,target) { return false; }
        let cell = target - 1;
        if self.roadwork_access(city,cell as usize).is_none() || !self.set_road(cell as usize,true) {
            return false;
        }
        let p = self.roadworks.projects.get_mut(&city).expect("checked road project");
        p.pending.remove(&cell);
        p.completed += 1;
        if p.pending.is_empty() { self.roadworks.projects.remove(&city); }
        true
    }

    /// A manual cancellation cannot leave an unbuildable detached suffix.
    /// Manually paved cells likewise leave the queue without double work.
    pub fn cancel_roadwork(&mut self, cell: usize) -> bool {
        let Some(cell) = u32::try_from(cell).ok() else { return false; };
        let mut city = self.map.city.get(cell as usize).copied().unwrap_or(0);
        if !self.roadwork_contains(city,cell.saturating_add(1)) {
            // Manual edits can move ownership; locate the old reservation
            // on this uncommon path rather than scanning during every fit.
            let Some((&owner,_)) = self.roadworks.projects.iter().find(|(_,p)| p.pending.contains(&cell)) else {return false;};
            city = owner;
        }
        let mut p = self.roadworks.projects.remove(&city).expect("checked road project");
        p.pending.remove(&cell);
        p.pending = self.connected_roadwork_cells(city,&p.pending);
        if !p.pending.is_empty() { self.roadworks.projects.insert(city,p); }
        true
    }

    /// Remove obsolete reservations after ordinary edits or a completed
    /// manual street. Existing construction remains intact, but a detached
    /// planned suffix is released so city expansion cannot deadlock forever.
    pub fn reconcile_roadworks(&mut self) {
        if self.roadworks.projects.is_empty() { return; }
        let mut projects = std::mem::take(&mut self.roadworks.projects);
        projects.retain(|&city,p| {
            if !self.roadwork_city_ok(city) { return false; }
            p.pending.retain(|&c| self.roadwork_cell_ok(city,c as usize));
            p.pending = self.connected_roadwork_cells(city,&p.pending);
            !p.pending.is_empty()
        });
        self.roadworks.projects=projects;
    }

    /// Reject malformed saved plans without letting them index outside the
    /// world. A temporarily interrupted access road is valid and can wait.
    pub fn validate_roadworks(&self) -> Result<(), &'static str> {
        if self.roadworks.projects.len() > self.cities.len() { return Err("invalid road projects"); }
        for (&city,p) in &self.roadworks.projects {
            if !self.roadwork_city_ok(city) || p.pending.is_empty()
                || p.pending.len() > MAX_ROADWORK_CELLS
                || p.completed as usize > MAX_ROADWORK_CELLS - p.pending.len()
                || p.pending.iter().any(|&c| self.map.city.get(c as usize) != Some(&city)) {
                return Err("invalid road project");
            }
        }
        Ok(())
    }

    /// Read-only city summary. Coordinates are world metres at cell centres.
    /// Active identifies the next reachable queued cell, not a worker.
    pub fn roadwork_report(&self, k: usize) -> String {
        let Ok(city) = u16::try_from(k.saturating_add(1)) else { return "null".into(); };
        if !self.roadwork_city_ok(city) { return "null".into(); }
        let Some(p) = self.roadworks.projects.get(&city) else {
            return format!("{{\"city\":{k},\"pending\":0,\"completed\":0,\"plots\":[]}}");
        };
        let next = self.roadwork_call(city).map(|(_,target,_,_)| target-1);
        let mut out=format!("{{\"city\":{k},\"pending\":{},\"completed\":{},\"plots\":[",p.pending.len(),p.completed);
        for (n,&cell) in p.pending.iter().enumerate() {
            if n!=0 {out.push(',');}
            let (x,z)=self.map.center(cell as usize);
            let _=write!(&mut out,"{{\"cell\":{cell},\"x\":{x},\"z\":{z},\"active\":{}}}",next==Some(cell));
        }
        out.push_str("]}");
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::map::terrain;

    fn world() -> World {
        let mut w=World::new(64,7);
        w.map.kind.fill(terrain::GRASS);
        w.map.height.fill(2.0);
        let country=w.add_country().unwrap();
        w.frontier=true;
        let city=w.found_city(country,20,20,24).unwrap();
        assert_eq!(city,1);
        w
    }

    fn project(w:&mut World)->Vec<u32>{
        // Extend beyond the central block in a clean, deliberately L-shaped
        // chain. Mark this as civilian territory just as the planner would.
        let cells:Vec<_>=[(29,28),(30,28),(30,29),(30,30)]
            .into_iter().map(|(x,z)| w.map.idx(x,z).unwrap() as u32).collect();
        for &c in &cells {w.map.city[c as usize]=1;}
        cells
    }

    #[test]
    fn roadworks_plan_reserves_without_paving_and_completes_one_connected_cell() {
        let mut w=world();
        let cells=project(&mut w);
        assert!(w.queue_roadworks(1,cells.clone()));
        assert!(w.roadworks_pending(1));
        assert!(cells.iter().all(|&c| w.roadworks_reserved(c as usize) && !w.map.road[c as usize]));
        assert!(!w.queue_roadworks(1,cells.clone()));
        assert!(!w.complete_roadwork(1,cells[3]+1),"cannot complete detached end");
        for (n,&c) in cells.iter().enumerate() {
            let (city,target,access,aim)=w.roadwork_calls()[0];
            assert_eq!((city,target),(1,c+1));
            assert!(w.map.road[access as usize]);
            assert_eq!(aim,w.map.center(c as usize));
            assert!(w.complete_roadwork(city,target));
            assert!(!w.complete_roadwork(city,target));
            assert_eq!(cells.iter().filter(|&&i| w.map.road[i as usize]).count(),n+1);
            assert!(!w.roadworks_reserved(c as usize));
        }
        assert!(w.roadworks.is_empty());
        assert!(!w.roadworks_pending(1));
    }

    #[test]
    fn roadworks_invalid_and_disconnected_requests_are_atomic() {
        let mut w=world();
        let cells=project(&mut w);
        assert!(!w.queue_roadworks(0,cells.clone()));
        assert!(!w.queue_roadworks(1,vec![cells[0],cells[2]]));
        assert!(!w.queue_roadworks(1,vec![cells[0],u32::MAX]));
        w.map.kind[cells[1] as usize]=terrain::SHALLOW;
        assert!(!w.queue_roadworks(1,cells.clone()));
        assert!(w.roadworks.is_empty());
        w.map.kind[cells[1] as usize]=terrain::GRASS;
        assert!(w.queue_roadworks(1,cells.clone()));
        assert!(w.cancel_roadwork(cells[1] as usize));
        assert!(w.roadworks_reserved(cells[0] as usize));
        assert!(!w.roadworks_reserved(cells[2] as usize));
        assert!(!w.roadworks_reserved(cells[3] as usize));
        assert!(w.complete_roadwork(1,cells[0]+1));
        assert!(w.roadworks.is_empty());
    }

    #[test]
    fn roadworks_manual_paving_preserves_connection_and_edits_release_detached_suffix() {
        let mut w=world();
        let cells=project(&mut w);
        assert!(w.queue_roadworks(1,cells.clone()));
        // Manually pave the first segment, then reconcile the old order;
        // this does not double-count work or remove the connected rest.
        assert!(w.set_road(cells[0] as usize,true));
        w.reconcile_roadworks();
        assert!(!w.roadworks_reserved(cells[0] as usize));
        assert!(w.roadworks_reserved(cells[1] as usize));
        assert_eq!(w.roadwork_call(1).unwrap().1,cells[1]+1);
        assert!(w.roadwork_report(0).contains("\"completed\":0"));
        // A player changes the middle reserved cell to water. The queue
        // must not wait forever for detached cells that can no longer build.
        w.map.kind[cells[2] as usize]=terrain::SHALLOW;
        w.reconcile_roadworks();
        assert!(w.roadworks_reserved(cells[1] as usize));
        assert!(!w.roadworks_reserved(cells[2] as usize));
        assert!(!w.roadworks_reserved(cells[3] as usize));
        assert!(w.complete_roadwork(1,cells[1]+1));
        assert!(w.roadworks.is_empty());
        assert_eq!(w.validate_roadworks(),Ok(()));
    }

    #[test]
    fn roadworks_report_readonly_and_project_state_roundtrip() {
        let mut w=world();
        let cells=project(&mut w);
        assert!(w.queue_roadworks(1,cells.clone()));
        assert!(w.complete_roadwork(1,cells[0]+1));
        assert_eq!(w.validate_roadworks(),Ok(()));
        let saved=postcard::to_allocvec(&w.roadworks).unwrap();
        let report=w.roadwork_report(0);
        assert!(report.contains("\"pending\":3"));
        assert!(report.contains("\"completed\":1"));
        assert_eq!(report.matches("\"active\":true").count(),1);
        assert_eq!(w.roadwork_report(9),"null");
        assert_eq!(saved,postcard::to_allocvec(&w.roadworks).unwrap());
        w.roadworks=postcard::from_bytes(&saved).unwrap();
        assert_eq!(w.validate_roadworks(),Ok(()));
        assert_eq!(report,w.roadwork_report(0));
        w.map.city[cells[1] as usize]=0;
        assert!(w.validate_roadworks().is_err());
        w.reconcile_roadworks();
        assert_eq!(w.validate_roadworks(),Ok(()));
        assert!(!w.roadworks_reserved(cells[1] as usize));
    }
}
