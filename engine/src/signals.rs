//! Civilian road signals. Phases depend only on the simulation tick and map coordinates,
//! so saves, paused views and different simulation speeds display exactly the same state.
use crate::map::Map;
use crate::world::World;

pub const SIGNAL_CYCLE:u32=360;
pub const NORTH_SOUTH_GREEN_END:u32=80;
pub const NORTH_SOUTH_AMBER_END:u32=95;
pub const EAST_WEST_GREEN_START:u32=105;
pub const EAST_WEST_GREEN_END:u32=185;
pub const EAST_WEST_AMBER_END:u32=200;
pub const PEDESTRIAN_START:u32=210;
pub const PEDESTRIAN_END:u32=340;

#[derive(Debug,Clone,Copy,PartialEq,Eq)]
pub enum Signal { Red, Amber, Green }

pub fn signal_phase(tick:u32,x:i32,z:i32)->u32 {
    (tick%SIGNAL_CYCLE + (x as u32*37+z as u32*53)%SIGNAL_CYCLE)%SIGNAL_CYCLE
}
pub fn vehicle_signal(phase:u32,east_west:bool)->Signal{
    if east_west {
        if (EAST_WEST_GREEN_START..EAST_WEST_GREEN_END).contains(&phase) {Signal::Green}
        else if (EAST_WEST_GREEN_END..EAST_WEST_AMBER_END).contains(&phase){Signal::Amber}
        else {Signal::Red}
    } else if phase<NORTH_SOUTH_GREEN_END {Signal::Green}
    else if phase<NORTH_SOUTH_AMBER_END {Signal::Amber}
    else {Signal::Red}
}
pub fn pedestrian_signal(phase:u32)->Signal{
    if (PEDESTRIAN_START..PEDESTRIAN_END).contains(&phase){Signal::Green}else{Signal::Red}
}
pub fn signalized(map:&Map,cell:usize)->bool {map.road[cell]&&map.road_mask(cell).count_ones()>=3}

// Same pavement shape as web/src/street.ts. No waiting once a person is
// already in the road: an amber/red transition must not strand them there.
pub(crate) fn carriageway(map:&Map,cell:usize,point:(f32,f32))->bool{
    if !map.road[cell]{return false;}
    let (cx,cz)=map.center(cell);
    let (x,z)=(point.0-cx,point.1-cz);
    let (a,b)=(x.abs(),z.abs());
    const ROAD:f32=3.6;const ROUND:f32=1.6;
    if a<ROAD&&b<ROAD{return true;}
    // No road arm extends into the far diagonal of the pavement.
    if a>=ROAD+ROUND&&b>=ROAD{return false;}
    if b>=ROAD+ROUND&&a>=ROAD{return false;}
    let f=map.road_mask(cell);
    let horizontal=f&(if x>0.0{2}else{8})!=0;
    let vertical=f&(if z>0.0{4}else{1})!=0;
    if a<ROAD{return vertical;}
    if b<ROAD{return horizontal;}
    let corner=ROAD+ROUND;
    horizontal&&vertical&&a<corner&&b<corner&&(a-corner).powi(2)+(b-corner).powi(2)>ROUND*ROUND
}

impl World {
    /// A car may leave a junction it has already entered; otherwise it must
    /// approach on green. Check the front bumper, not just the centre.
    pub fn vehicle_signal_open(&self,from:(f32,f32),to:(f32,f32),direction:(f32,f32))->bool{
        self.vehicle_entry(from, to, direction)
            .is_none_or(|cell| self.approach_signal_open(cell, from))
    }

    /// Only the first signal ahead matters. The driver must reserve that
    /// junction on the same step that carries the bumper across its edge.
    pub(crate) fn vehicle_entry(&self, from: (f32, f32), to: (f32, f32), direction: (f32, f32)) -> Option<usize> {
        let length = direction.0.hypot(direction.1);
        if length < 0.0001 { return None; }
        let current = self.map.at(from.0, from.1);
        let entering = |&k: &usize| Some(k) != current && signalized(&self.map, k);
        self.map.at(to.0, to.1).filter(entering).or_else(|| {
            let scale = crate::traffic::CAR_HALF / length;
            self.map.at(to.0 + direction.0 * scale, to.1 + direction.1 * scale).filter(entering)
        })
    }

    /// Same phase decision for normal service trucks, which brake based on
    /// their own longer front-bumper lookahead rather than a car's dimensions.
    pub(crate) fn approach_signal_open(&self,cell:usize,from:(f32,f32))->bool{
        if !signalized(&self.map,cell){return true;}
        let (cx,cz)=self.map.center(cell);
        let east_west=(from.0-cx).abs()>(from.1-cz).abs();
        let (x,z)=self.map.xz(cell);
        vehicle_signal(signal_phase(self.tick,x,z),east_west)==Signal::Green
    }

    /// True on any actual carriageway, including the outer arms of a crossing.
    pub(crate) fn pedestrian_roadway(&self,p:(f32,f32))->bool{
        self.map.at(p.0,p.1).is_some_and(|cell|carriageway(&self.map,cell,p))
    }

    /// A zebra midpoint or paved corner is a passage plane, not an exact
    /// appointment. Allow a pedestrian who skirted another person to
    /// continue from the outgoing sidewalk without returning to the corner.
    pub(crate) fn crossing_anchor_passed(&self,i:usize,leg:usize,target:(f32,f32))->bool{
        let p=&self.people[i];
        if leg==0||leg+1>=p.path.len(){return false;}
        let cell=p.path[leg] as usize;
        if !signalized(&self.map,cell)||self.map.at(target.0,target.1)!=Some(cell){return false;}
        let here=self.map.xz(cell);
        let prev=self.map.xz(p.path[leg-1] as usize);
        let next=self.map.xz(p.path[leg+1] as usize);
        let incoming=((here.0-prev.0).signum(),(here.1-prev.1).signum());
        let outgoing=((next.0-here.0).signum(),(next.1-here.1).signum());
        if incoming.0.abs()+incoming.1.abs()!=1||outgoing.0.abs()+outgoing.1.abs()!=1{return false;}
        let (dx,dz)=(p.x-target.0,p.z-target.1);
        let (u,v)=(outgoing.0 as f32,outgoing.1 as f32);
        let forward=dx*u+dz*v;
        let shoulder=dx*v-dz*u;
        if incoming==outgoing {
            return carriageway(&self.map,cell,target)&&(-0.04..=6.0).contains(&forward)&&shoulder.abs()<=1.45;
        }
        // A right/left turn follows two zebra or kerb segments meeting on
        // a paved corner. Only release its anchor after reaching that same
        // corner and the outgoing sidewalk; never skip across the roadway.
        if incoming==(-outgoing.0,-outgoing.1)||carriageway(&self.map,cell,target)
            ||self.pedestrian_roadway((p.x,p.z)){return false;}
        let (cx,cz)=self.map.center(cell);
        let target_side=(target.0-cx)*v-(target.1-cz)*u;
        let current_side=(p.x-cx)*v-(p.z-cz)*u;
        current_side*target_side>0.0
            && current_side.abs()>=3.6
            && (-0.04..=3.0).contains(&forward)
            && shoulder.abs()<=1.5
    }

    /// A conversation must not hold up a crosswalk or its waiting area.
    /// Walkers can still socialize elsewhere on ordinary pavements and lawns.
    pub(crate) fn pedestrian_chat_safe(&self,p:(f32,f32))->bool{
        let Some(cell)=self.map.at(p.0,p.1)else{return true};
        if !self.map.road[cell]{return true;}
        if signalized(&self.map,cell)||carriageway(&self.map,cell,p){return false;}
        // The first few metres of pavement outside every arm are the queue
        // and exit area of the crossing. Conversations there used to block
        // the only free ways out even when the crossing itself was clear.
        let (cx,cz)=self.map.center(cell);
        let (dx,dz)=(p.0-cx,p.1-cz);
        for (dir,v) in [(0,-dz),(1,dx),(2,dz),(3,-dx)] {
            if v>3.0&&self.map.step(cell,dir).is_some_and(|next|signalized(&self.map,next)){return false;}
        }
        true
    }

    /// The controlled crossing includes a junction's carriageway and the
    /// outer metre of its connected arms in neighbouring cells. Keeping one
    /// identity across that cell boundary lets a committed walker finish
    /// on red, without allowing an unrelated roadway to grant entry.
    pub(crate) fn pedestrian_crossing_zone(&self,p:(f32,f32))->Option<usize>{
        let cell=self.map.at(p.0,p.1)?;
        if !carriageway(&self.map,cell,p){return None;}
        if signalized(&self.map,cell){return Some(cell);}
        let (cx,cz)=self.map.center(cell);
        let (dx,dz)=(p.0-cx,p.1-cz);
        let arm=if dx>5.0{1}else if dx< -5.0{3}
            else if dz>5.0{2}else if dz< -5.0{0}else{return None;};
        self.map.step(cell,arm).filter(|&k|signalized(&self.map,k))
    }

    /// Stop a walker only on entering a controlled crossing. Someone
    /// already inside this same crossing may finish, including across the
    /// map-cell seam; being on an unrelated road is not a green signal.
    pub fn pedestrian_signal_open(&self,from:(f32,f32),to:(f32,f32))->bool{
        let Some(cell)=self.pedestrian_crossing_zone(to) else{return true;};
        if self.pedestrian_crossing_zone(from)==Some(cell){
            let origin=self.map.at(from.0,from.1);
            let destination=self.map.at(to.0,to.1);
            // Already inside the junction, or clearing the same outer arm,
            // is a continuation. Entering the junction longitudinally from
            // an adjacent street is not: a road-centre walker must wait.
            // Permit only a transverse zebra movement or a short drift at
            // its kerb-side seam, where a crossing really can span cells.
            if origin==Some(cell)||destination!=Some(cell){return true;}
            if let Some(arm)=origin{
                let (ax,az)=self.map.xz(arm);let (jx,jz)=self.map.xz(cell);
                let (cx,cz)=self.map.center(cell);
                let horizontal=(ax-jx).abs()>(az-jz).abs();
                let (side_a,side_b,along)=if horizontal{
                    (from.1-cz,to.1-cz,(to.0-from.0).abs())
                }else{
                    (from.0-cx,to.0-cx,(to.1-from.1).abs())
                };
                let transverse=(side_b-side_a).abs();
                let short_step=along.hypot(transverse)<=0.9;
                let kerb_drift=side_a*side_b>0.0&&side_a.abs()>=3.0&&side_b.abs()>=3.0;
                if short_step&&(transverse>0.04&&transverse>=along*0.9||kerb_drift){return true;}
            }
        }
        let (x,z)=self.map.xz(cell);
        pedestrian_signal(signal_phase(self.tick,x,z))==Signal::Green
    }
}
