//! Scratch roster for one civilian simulation tick. No saved state and no
//! camera dependency: reconstruct exclusively from the authoritative residents.
use crate::types::{handle, slot, Citizen, Handle, State};

#[derive(Default)]
pub(crate) struct CivilianTick {
    order: Vec<Handle>,
    seen: Vec<bool>,
}

impl CivilianTick {
    /// Preserve the first occurrence (legacy saves can contain duplicate slots).
    /// This also prevents an outdoor index from including a stale indoor body.
    pub(crate) fn prune(&mut self, movers: &mut Vec<u32>, people: &[Citizen]) {
        self.seen.resize(people.len(), false);
        self.seen.fill(false);
        movers.retain(|&id| {
            let i = id as usize;
            let Some(p) = people.get(i) else { return false };
            if !p.alive || p.state == State::Inside || self.seen[i] { return false; }
            self.seen[i] = true;
            true
        });
    }

    /// Freeze the roster and generation at the start of a movement pass.
    /// New or reused slots must never receive two updates in one tick.
    /// Alternate the iteration direction to prevent permanently favouring
    /// one stream of pedestrians, and rotate the first participant fairly.
    pub(crate) fn snapshot(&mut self, movers: &[u32], people: &[Citizen], tick: u32) {
        self.order.clear();
        self.order.extend(movers.iter().map(|&id| handle(id as usize, people[id as usize].gen)));
        if !self.order.is_empty() {
            let offset = (tick as usize) % self.order.len();
            self.order.rotate_left(offset);
            if tick & 1 != 0 { self.order.reverse(); }
        }
    }

    pub(crate) fn visits(&self) -> impl Iterator<Item = (Handle, usize)> + '_ {
        self.order.iter().copied().map(|id|(id,slot(id)))
    }
}

/// Placement for the exceptional case in which the user removes the entire
/// building (its interior no longer exists). Normal departures never use it.
/// Candidates are deterministic and reserved at body spacing, rather than
/// piling every former occupant onto one doorway.
pub(crate) struct EvictionSpots {
    origin: (f32,f32),
    ring: i32,
    index: i32,
    cells: std::collections::BTreeMap<(i32,i32), Vec<(f32,f32)>>,
}
impl EvictionSpots {
    const STEP: f32 = 0.78;
    const CLEARANCE: f32 = 0.72;
    pub(crate) fn new(origin:(f32,f32))->Self {
        Self{origin,ring:0,index:0,cells:Default::default()}
    }
    fn key(p:(f32,f32))->(i32,i32) {
        ((p.0/Self::CLEARANCE).floor() as i32,(p.1/Self::CLEARANCE).floor() as i32)
    }
    pub(crate) fn reserve(&mut self,p:(f32,f32)) {
        self.cells.entry(Self::key(p)).or_default().push(p);
    }
    pub(crate) fn clear(&self,p:(f32,f32))->bool {
        let (x,z)=Self::key(p);
        (-1..=1).all(|dz|(-1..=1).all(|dx|
            self.cells.get(&(x+dx,z+dz)).into_iter().flatten().all(|q|
                (p.0-q.0).powi(2)+(p.1-q.1).powi(2)>=Self::CLEARANCE.powi(2))))
    }
    pub(crate) fn next(&mut self)->Option<(f32,f32)> {
        if self.ring>192 {return None;}
        let r=self.ring;
        if r==0 {self.ring=1;return Some(self.origin);}
        let idx=self.index;
        let (x,z)=match idx/(2*r) {
            0=>(-r+idx,-r),
            1=>(r,-r+idx-2*r),
            2=>(r-(idx-4*r),r),
            _=>(-r,r-(idx-6*r)),
        };
        self.index+=1;
        if self.index==8*r {self.index=0;self.ring+=1;}
        Some((self.origin.0+x as f32*Self::STEP,self.origin.1+z as f32*Self::STEP))
    }
}
