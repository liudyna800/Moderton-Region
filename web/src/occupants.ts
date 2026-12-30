import { FLOOR, Interior, type Leaf, type Spot, type Use } from './interior';
import type { Building } from './buildings';
import type { MeshWriter } from './mesh';
import { hash } from './math';
import { CELL, OCCUPANT_WORDS } from './protocol';
import { journeyFraction, sampleRoute, withDoorStops, routeLength, rebindRouteLeaves, type Journey, type IndoorPoint } from './indoor-motion';
import { SpotReservations } from './crowd';
import { IndoorTraffic } from './indoor-traffic';
import { angleDelta, turnToward, strideFactor, wrapAngle, packGait } from './citizen-motion';

const enum Act { Home, Sleep, Work, Eat, Shop, Leisure, Study, Heal, Shelter, Repair, Build, Visit, Cook, Wash, Bathe, Clean, Dishes, Read, Relax, Laundry, Plants, Walk, Phone, Leave }
const WANTS: Record<number, Use[]> = {
  [Act.Home]: ['sit', 'eat', 'work'], [Act.Sleep]: ['sleep', 'sit'], [Act.Work]: ['work', 'stand'], [Act.Eat]: ['eat', 'sit'], [Act.Shop]: ['browse', 'eat', 'stand'],
  [Act.Cook]: ['cook','work'], [Act.Wash]: ['wash','dishes'], [Act.Bathe]: ['bathe','wash'], [Act.Clean]: ['clean','stand'], [Act.Dishes]: ['dishes','wash'], [Act.Read]: ['read','sit','study'], [Act.Relax]: ['relax','sit'], [Act.Laundry]: ['laundry','wash'], [Act.Plants]: ['plants','clean'], [Act.Phone]: ['relax','sit','read','stand'],
  [Act.Leisure]: ['eat', 'sit', 'browse'], [Act.Study]: ['study', 'sit'], [Act.Heal]: ['sleep', 'sit'], [Act.Shelter]: ['stand', 'sit'], [Act.Repair]: ['stand', 'work'], [Act.Visit]: ['sit', 'eat', 'stand'],
};
const WALK = 1, TALK=13, SLEEP = 5, SIT = 7, STAND = 0, HANDS = 14, CLEANING = 15;
/** A paused ordinary exit keeps the resident on its existing floor. */
const pausedExit=(j:Journey)=>j.phase>1&&j.start===j.end;
const scheduledExit=(j:Journey,tick:number)=>j.phase>1&&tick<j.start;
// Two spare packed-animation IDs reuse the same instanced models and mesh.
function restingPose(p:Person):number {
  if(p.act===Act.Sleep&&p.spot.use==='sleep')return SLEEP;
  if([Act.Clean,Act.Plants,Act.Laundry].includes(p.act))return CLEANING;
  if([Act.Cook,Act.Wash,Act.Bathe,Act.Dishes].includes(p.act))return HANDS;
  if(p.spot.seated)return SIT;
  return STAND;
}

export interface Person { x: number; y: number; z: number; heading: number; pose: number; info: number; act: number; spot: Spot; path: IndoorPoint[]; journey: Journey; route: IndoorPoint[]; local?:{route:IndoorPoint[];start:number;end:number}; seen: number; gait?:number; stride?:number; gaze?:number; cursor?:{route:IndoorPoint[];fraction:number;tick:number;offset:number;laneChoice?:number;laneUntil?:number;waiting?:number;detour?:IndoorPoint[];detourFraction?:number;detourOffset?:number;retry?:number;yield?:{id:number;start:number;heading:number;pocket?:boolean;side:number;chain?:number}; blocked?:number}; fresh?:boolean; recovery?:{start:number;end:number}; routeBlocked?:boolean; unplaced?:boolean; noInitialPosition?:boolean; blockedRetry?:number }

/** People inside the building the camera is in: the core says who and why, this finds them a place and walks them there. */
export class Occupants {
  readonly people = new Map<number, Person>();
  /** Instance data for the renderer: x, z, x, z, id, info, y. */
  words = new Uint32Array(7 * 32);
  motion=new Float32Array(4*32);
  private floats = new Float32Array(this.words.buffer);
  count = 0;
  private slot = -1;
  private inside: Interior | null = null;
  private stamp = 0;
  private pausedPicture?:{stamp:number;tick:number;showAll:boolean;from?:number;to?:number;lights?:Uint32Array;settled:boolean};
  private lastList:Uint32Array=new Uint32Array(0);
  private atTick=0;
  private doors:Leaf[]=[];
  private readonly doorDemand=new Map<Leaf,number>();
  private readonly taken = new SpotReservations();
  private readonly traffic=new IndoorTraffic();
  private readonly doorOwners=new Map<Leaf,number>();
  private readonly talkPairs=new Map<number,{other:number;start:number;first:boolean}>();
  private talkTurn=-1;
  private fireAlarm=false;
  /** Building the people are in, -1 when it is empty or has no rooms. */
  get place(): number { return this.slot; }
  get talkTick():number{return this.atTick;}

  /** Stable simulation-clock conversations between nearby resting neighbours.
   * No conversations at doors or on stairs, and no chair swivels. */
  private eligible(p:Person):boolean{
    const i=this.inside;
    if(!i||p.routeBlocked||p.unplaced||p.journey.phase||p.local||p.path.length||[Act.Sleep,Act.Leave,Act.Shelter,Act.Heal,Act.Wash,Act.Bathe,Act.Clean,Act.Cook,Act.Dishes,Act.Laundry,Act.Phone,Act.Work,Act.Study].includes(p.act))return false;
    const c=i.cellAt(p.x,p.z),floor=Math.round((p.y-i.b.y)/FLOOR);
    if(c<0||floor!==p.spot.floor||c===i.stairs||c===i.landing||i.requiresFit(p.act)&&!i.fit(c,floor))return false;
    // A reservation may lag the actual body. Only use its room for chat
    // grouping when the person really occupies that room on that floor.
    const room=i.room(c,floor);if(!room||room.id!==i.room(p.spot.cell,floor)?.id)return false;
    // Circulation space around a real door is reserved for people walking.
    return !this.doors.some(l=>l.floor===p.spot.floor&&(l.x-p.x)**2+(l.z-p.z)**2<1.15**2);
  }
  private chatValid(p:Person,q:Person):boolean{
    const i=this.inside;
    return !!(i&&this.eligible(p)&&this.eligible(q)&&p.spot.floor===q.spot.floor&&i.room(p.spot.cell,p.spot.floor)?.id===i.room(q.spot.cell,q.spot.floor)?.id&&Math.hypot(p.x-q.x,p.z-q.z)<=3.2);
  }
  private refreshChats(tick:number):void{
    const i=this.inside,turn=Math.floor(tick/340);
    if(!i||this.fireAlarm)return;
    if(turn===this.talkTurn){
      for(const [id,t] of this.talkPairs)if(t.first){
        const p=this.people.get(id),q=this.people.get(t.other);
        if(!p||!q||!this.chatValid(p,q)){this.talkPairs.delete(id);this.talkPairs.delete(t.other);}
      }
      return;
    }
    this.talkTurn=turn;this.talkPairs.clear();
    const rooms=new Map<string,number[]>();
    for(const [id,p] of this.people){
      if(!this.eligible(p))continue;
      const room=i.room(p.spot.cell,p.spot.floor);if(!room)continue;
      const key=p.spot.floor+':'+room.id;let ids=rooms.get(key);if(!ids)rooms.set(key,ids=[]);ids.push(id);
    }
    for(const ids of rooms.values()){
      if(ids.length<2||hash(ids[0]+turn)%3===0)continue;
      const at=hash(turn+ids[0])%ids.length,a=ids[at],p=this.people.get(a)!;
      let other=0,best=3.2;
      for(let k=1;k<ids.length;k++){const id=ids[(at+k)%ids.length],q=this.people.get(id)!,d=Math.hypot(p.x-q.x,p.z-q.z);if(d>.48&&d<best){best=d;other=id;}}
      if(other){const first=Math.min(a,other),second=Math.max(a,other);this.talkPairs.set(first,{other:second,start:turn*340,first:true});this.talkPairs.set(second,{other:first,start:turn*340,first:false});}
    }
  }
  chats(_clock:number):[number,number,number][]{
    this.refreshChats(this.atTick);const out:[number,number,number][]=[];
    for(const [id,t] of this.talkPairs)if(t.first&&this.atTick-t.start<288){const p=this.people.get(id),q=this.people.get(t.other);if(p&&q&&this.chatValid(p,q))out.push([id,t.other,t.start]);}
    return out;
  }

  /** Whether somebody of the flat is at home and awake to open the door. */
  answers(l: Leaf): boolean {
    const i = this.inside;
    for (const p of this.people.values()) if (i && !p.unplaced && !p.noInitialPosition && !p.journey.phase && p.act !== Act.Sleep && Math.round((p.y - i.b.y) / FLOOR) === l.floor && i.room(i.cellAt(p.x, p.z), l.floor)?.unit === l.unit) return true;
    return false;
  }

  /** Doors open for whoever comes close and fall shut behind them. */
  swing(leaves: Leaf[], dt: number, visitor: [number, number, number] | null, shut: Set<Leaf>, floor: number): void {
    for (const l of leaves) {
      const y = floor + l.floor * FLOOR, near = (x: number, z: number, h: number, r: number): boolean => Math.abs(h - y) < 1.2 && Math.hypot(x - l.x, z - l.z) < r;
      let want = visitor && !shut.has(l) && near(visitor[0], visitor[2], visitor[1] - 1.6, 1.5) ? 1 : 0;
      // NPCs request only the door that their route actually crosses. The
      // timed approach opens it before the body reaches the plane.
      const demand=this.doorDemand.get(l)??0;
      want=Math.max(want,demand);
      l.open=Math.max(demand,l.open+Math.max(-dt*1.6,Math.min(dt*3.2,want-l.open)));
    }
  }

  clear(): void { this.pausedPicture=undefined;this.people.clear(); this.taken.clear();this.lastList=new Uint32Array(0); this.slot = -1; this.inside = null; this.count = 0; this.doors=[];this.doorDemand.clear();this.traffic.clear();this.doorOwners.clear();this.talkPairs.clear();this.talkTurn=-1;this.fireAlarm=false; }

  /** The real simulation owns the roster and transition clock; the camera never spawns a substitute crowd. */
  sync(b: Building | undefined, list: Uint32Array, tick: number, immediate=true, fireAlarm=false): void {
    const inside = b ? Interior.of(b) : null;
    if (!b || !inside) return this.clear();
    const previous=this.inside,affected=inside.navigationDefects()||!!previous?.navigationDefects();
    const moved = this.slot !== b.slot || this.inside?.b.handle !== b.handle, changed = this.inside !== inside;
    const bytesSame=(a?:Uint8Array,b?:Uint8Array)=>a===b||!!a&&!!b&&a.length===b.length&&a.every((v,k)=>v===b[k]);
    const navChanged=changed&&(!previous||previous.b.floors!==b.floors||previous.b.x!==b.x||previous.b.z!==b.z||previous.b.y!==b.y||previous.b.w!==b.w||previous.b.d!==b.d||previous.b.side!==b.side||previous.b.style!==b.style||previous.b.kind!==b.kind||previous.b.seed!==b.seed||previous.b.progress!==b.progress||!bytesSame(previous.b.modules,b.modules)||!bytesSame(previous.b.scars,b.scars)||!bytesSame(previous.b.glass,b.glass)||!bytesSame(previous.b.works,b.works));
    if (moved) this.clear();
    this.slot = b.slot; this.inside = inside;
    this.atTick=tick;
    // The building flag and indoor roster need not change on the same
    // frame. Invalidate both the speech bubbles and packed speaking poses,
    // including a paused snapshot which otherwise reuses its visual cache.
    if(this.fireAlarm!==fireAlarm){this.fireAlarm=fireAlarm;this.talkPairs.clear();this.talkTurn=-1;this.pausedPicture=undefined;}
    if(!immediate&&!changed&&!moved&&list.length===this.lastList.length&&list.every((n,k)=>n===this.lastList[k])&&
      !Array.from(this.people.values()).some(p=>p.routeBlocked&&tick>=(p.blockedRetry??0)))return;
    this.lastList=list;this.stamp++;
    // Existing defects do not imply a new navigation graph. Immutable
    // snapshots can update lighting/integrity while all wall and door data
    // stays equal; keeping references to old leaves would open invisible doors.
    const sameGeometry=changed&&!moved&&!navChanged;
    if(changed||moved){
      const old=this.doors;this.doors=inside.leaves(0,inside.top);
      if(sameGeometry){
        const key=(l:Leaf)=>l.floor+':'+l.cell+':'+l.side;
        const by=new Map(this.doors.map(l=>[key(l),l])), replacements=new Map<Leaf,Leaf>();
        for(const leaf of old){const next=by.get(key(leaf));if(next){next.open=leaf.open;replacements.set(leaf,next);}}
        for(const p of this.people.values()){
          rebindRouteLeaves(p.route,replacements);
          if(p.local)rebindRouteLeaves(p.local.route,replacements);
          if(p.cursor)rebindRouteLeaves(p.cursor.route,replacements);
        }
        for(const [leaf,id] of [...this.doorOwners]){this.doorOwners.delete(leaf);const next=replacements.get(leaf);if(next)this.doorOwners.set(next,id);}
        for(const [leaf,value] of [...this.doorDemand]){this.doorDemand.delete(leaf);const next=replacements.get(leaf);if(next)this.doorDemand.set(next,value);}
      }else{
        // A different layout has different doorway ownership; routes below
        // are recovered from actual body positions, not old leaf samples.
        this.doorOwners.clear();this.doorDemand.clear();
      }
    }
    // Release assignments before placing new arrivals, so departed people do not reserve furniture.
    const ids = new Set<number>(); for(let k=0;k<list.length;k+=OCCUPANT_WORDS) ids.add(list[k]);
    for(const id of this.people.keys()) if(!ids.has(id)){this.people.delete(id);this.taken.release(id);}
    if(changed&&!sameGeometry) this.taken.clear();
    const floats = new Float32Array(list.buffer,list.byteOffset,list.length);
    // During new paused placements, reservations cover task destinations as
    // well as actual bodies. Build the real position index once per such sync.
    let placementIndexed=false;
    const indexPlacement=()=>{
      if(!placementIndexed){this.traffic.reset(new Map([...this.people].filter(([,p])=>!p.unplaced)));placementIndexed=true;}
    };
    for(let k=0;k<list.length;k+=OCCUPANT_WORDS) {
      const id=list[k], act=list[k+1], info=list[k+2];
      const j:Journey={phase:list[k+4],start:list[k+5],end:list[k+6],from:floats[k+7],floor:list[k+8]};
      let p=this.people.get(id);
      const paused=pausedExit(j),scheduled=scheduledExit(j,tick);
      const flat=info&4095,apartmentOwner=flat>0&&(b.style===1||b.style===2);
      const assignedFlat=apartmentOwner?inside.flatUnit(flat,j.floor):null;
      const missingAssignedFlat=apartmentOwner&&!assignedFlat;
      if(!p) {
        if(paused||scheduled) {
          indexPlacement();
          const chosen=this.blockedStandingSpot(id,info,j.floor);
          const spot=chosen??this.waitingSpot(id);
          p={x:spot.x,y:spot.y,z:spot.z,heading:spot.heading,pose:STAND,info,act,spot,path:[],journey:j,route:[],seen:this.stamp,fresh:false,
            routeBlocked:true,unplaced:!chosen,noInitialPosition:!chosen,blockedRetry:chosen?(paused?Infinity:j.start):tick+12};
          this.people.set(id,p);
          if(chosen){this.taken.reserve(id,spot);this.traffic.register(id,p);}
          continue;
        }
        // A departing occupant may need a standing point in a damaged
        // room to reconstruct the actual descent from an old roster.
        // Never place an arriving worker at a damaged workstation.
        const origin=affected&&j.phase===1?'entry':undefined;
        const onlyFloor=affected&&j.phase!==1?j.floor:undefined;
        // The old occupant can still be physically on a released seat
        // while walking to its new reservation. A freshly streamed resting
        // resident must choose a genuinely empty body position as well.
        const bodyClear=j.phase===0;
        if(bodyClear)indexPlacement();
        const selected=this.choose(id,act,0,info,j.floor,origin,onlyFloor,false,bodyClear)
          ?? (affected&&j.phase!==1?this.choose(id,Act.Leave,0,info,j.floor,undefined,onlyFloor,true,bodyClear)
            :j.phase===2||j.phase===3?this.choose(id,Act.Leave,0,info,j.floor):null);
        const spot=selected??this.waitingSpot(id,bodyClear);
        p={x:spot.x,y:spot.y,z:spot.z,heading:spot.heading,pose:STAND,info,act,spot,path:[],journey:j,route:[],seen:this.stamp,fresh:!!j.phase};
        this.people.set(id,p);
        this.taken.reserve(id,spot);
        if((affected||apartmentOwner)&&!selected){p.routeBlocked=true;p.unplaced=j.phase!==1;p.noInitialPosition=p.unplaced;p.fresh=false;p.blockedRetry=tick+12;}
        else if(!selected&&j.phase<=1){
          // A full ordinary building may stream an exterior waiting body.
          // Retry when indoor space frees, including during arrival,
          // instead of treating the queue as a permanent task destination.
          p.routeBlocked=true;p.fresh=false;p.blockedRetry=tick+12;
        }
        else if(j.phase){p.route=this.doorRoute(spot);if(p.route.length){const fraction=journeyFraction(j,tick),sample=sampleRoute(p.route,fraction,j.phase!==1);p.heading=sample.heading;[p.x,p.y,p.z]=sample.point;p.cursor={route:p.route,fraction,tick,offset:0};}
          else if(affected){
            // This person has never been drawn. Use a free standing point
            // on the assigned surviving floor, not a chair or stair mouth.
            if(j.phase>1) {
              indexPlacement();this.taken.release(id);
              const chosen=this.blockedStandingSpot(id,info,j.floor);
              if(chosen){p.spot=chosen;[p.x,p.y,p.z]=[chosen.x,chosen.y,chosen.z];p.heading=chosen.heading;this.taken.reserve(id,chosen);this.traffic.register(id,p);}
              else {p.unplaced=true;p.noInitialPosition=true;}
            }
            p.routeBlocked=true;p.fresh=false;p.blockedRetry=tick+12;
          }}
        if(placementIndexed&&!p.unplaced&&!p.fresh)this.traffic.register(id,p);
      } else {
        const was=p.journey.phase;
        // A household can be reassigned within the same building while
        // keeping its current activity (e.g. at home). An old private
        // destination is not valid for the new unit, even with no act change.
        const oldRoom=assignedFlat&&!j.phase?inside.room(p.spot.cell,p.spot.floor):null;
        const newFlatDestination=!!assignedFlat&&!j.phase&&((p.info&4095)!==flat||p.spot.floor!==assignedFlat[0]||!!oldRoom&&oldRoom.unit>0&&oldRoom.unit!==assignedFlat[1]);
        // An incoming resident may change activity or assigned apartment before reaching its room.
        // Rebuild from the actual walking position instead of walking to the
        // former flat until the authoritative arrival timer expires.
        const arrivalReassigned=was===1&&j.phase===1&&(p.act!==act||!!assignedFlat&&((p.info&4095)!==flat||p.journey.floor!==j.floor));
        if(affected||navChanged||p.recovery||p.routeBlocked||paused||pausedExit(p.journey)||scheduled||missingAssignedFlat||arrivalReassigned){
          const changedDirection=(was===1)!==(j.phase===1)||!was!==!j.phase;
          const changedPause=paused!==pausedExit(p.journey);
          const changedSchedule=scheduled!==scheduledExit(p.journey,tick)||scheduled&&j.start!==p.journey.start;
          if(arrivalReassigned||navChanged||p.routeBlocked&&tick>=(p.blockedRetry??0)||changedDirection||changedPause||changedSchedule||p.act!==act||newFlatDestination&&((p.info&4095)!==flat||p.journey.floor!==j.floor)){
            if(p.noInitialPosition)indexPlacement();
            this.recover(p,id,act,info,j);
            if(placementIndexed&&!p.unplaced)this.traffic.register(id,p);
          }
          else if(this.taken.free(p.spot,id))this.taken.reserve(id,p.spot);
          p.act=act;p.info=info;p.journey=j;p.seen=this.stamp;
          continue;
        }
        if(j.phase) {
          if(was&&was!==j.phase&&p.cursor){
            const c=p.cursor;c.yield=undefined;c.blocked=undefined;
            if((was===1)!==(j.phase===1)){
              // A detour and its lane were planned for the old direction.
              // Reverse the local coordinate convention, but keep the
              // actual position and route fraction unchanged.
              c.offset=-c.offset;c.detour=undefined;c.detourFraction=undefined;c.detourOffset=undefined;
              c.laneChoice=undefined;c.laneUntil=undefined;c.waiting=0;c.retry=undefined;
            }
          }
          if(!was || !p.route.length || changed&&!sameGeometry) {
            const route=!was && j.phase!==1 && p.path.length ? this.doorRouteAt(p) : this.doorRoute(p.spot);
            if(!route.length){
              // The body may be on a disconnected landing or already at an
              // exterior queue. Keep the actual point and retry the reachable
              // graph instead of falling back to its outdated task anchor.
              this.recover(p,id,act,info,j);
            }else if(route!==p.route){p.route=route;p.cursor={route,fraction:j.phase===1?j.from:1,tick,offset:0};p.local=undefined;}
          }
          p.path=p.route.length ? [p.route[j.phase===1?p.route.length-1:0]] : [];
        } else if(was===1) {
          // The core's activity begins on time. If a real queue slowed the
          // visual arrival, finish the exact same route instead of snapping.
          const fraction=p.cursor?.route===p.route?p.cursor.fraction:1;
          if(p.route.length&&(fraction<.9999||Math.hypot(p.x-p.spot.x,p.z-p.spot.z)>.04)){
            const duration=Math.max(1,routeLength(p.route)/.15);
            p.local={route:p.route,start:tick-fraction*duration,end:tick+(1-fraction)*duration};
            p.path=[p.route[p.route.length-1]];
          }else{p.path=[];p.local=undefined;p.cursor=undefined;}
          p.route=[];
          if(p.act!==act||newFlatDestination){
            const next=this.choose(id,act,0,info,j.floor,this.selectionOrigin(p));
            if(next&&next!==p.spot)this.send(p,next,id);
            else if(!next)this.recover(p,id,act,info,j);
          }
        } else if(was>1) {
          // A cancelled ordinary departure must return from the actual
          // hallway or stair position, even when its activity is unchanged.
          this.recover(p,id,act,info,j);
        } else if(p.act!==act||newFlatDestination) {
          const next=this.choose(id,act,0,info,j.floor,this.selectionOrigin(p));
          if(next&&next!==p.spot)this.send(p,next,id);
          else if(!next)this.recover(p,id,act,info,j);
        }
      }
      if(inside.requiresFit(act)&&!inside.fit(p.spot.cell,p.spot.floor)&&!j.phase&&!p.local){
        const next=this.choose(id,act,0,info,j.floor,this.selectionOrigin(p));
        if(next)this.send(p,next,id);
        else this.recover(p,id,act,info,j);
      }
      p.act=act;p.info=info;p.journey=j;p.seen=this.stamp;
      if(j.phase && !p.route.length&&!p.routeBlocked)p.route=this.doorRoute(p.spot);
      if(j.phase && p.route.length)p.path=[p.route[j.phase===1?p.route.length-1:0]];
    }
    if(this.people.size*7>this.words.length){this.words=new Uint32Array(Math.max(this.people.size*7,this.words.length*2));this.floats=new Float32Array(this.words.buffer);this.motion=new Float32Array(Math.floor(this.words.length/7)*4);}
    if(immediate)this.update(0,tick,true);
  }

  /** Initial visual reconstruction of an already-paused resident. The
   * core owns their ID and floor, but never a shared display landing. */
  private blockedStandingSpot(id:number,info:number,floor:number):Spot|null {
    const i=this.inside!;
    if(floor<0||floor>=i.b.floors)return null;
    const flat=info&4095,own=i.flatUnit(flat,floor);
    if(flat>0&&(i.b.style===1||i.b.style===2)&&!own)return null;
    const cells=Array.from({length:i.layer},(_,c)=>c).filter(c=>{
      if(c===i.stairs||c===i.landing||!i.present(c,floor))return false;
      const room=i.room(c,floor);
      return !!room&&(!own||room.unit<=0||own[0]===floor&&room.unit===own[1]);
    });
    // Do not use the evacuation activity's hall preference for an already
    // paused occupant: it would concentrate all of their family at one
    // circulation cell. Prefer all non-circulation rooms in the assigned
    // unit, dispersed by ID, before using the unit's hall or public space.
    const priority=(c:number)=>{
      const room=i.room(c,floor)!,circulation=['hall','corridor','reception','stairs'].includes(room.kind);
      return room.unit>0?(circulation?1:0):(circulation?3:2);
    };
    cells.sort((a,b)=>priority(a)-priority(b)||(hash(id^a*4099)>>>0)-(hash(id^b*4099)>>>0));
    for(const c of cells){
      const list=i.standingSpots(c,floor),start=hash(id^c*97)%Math.max(1,list.length);
      for(let k=0;k<list.length;k++){
        const s=list[(start+k)%list.length];
        if(this.taken.free(s,id)&&this.traffic.at(id,s.x,s.y,s.z,.50))return {...s,heading:hash(id^c^floor*4099)%628*.01};
      }
    }
    return null;
  }
  private waitingSpot(id:number,bodyClear=false):Spot {
    const i=this.inside!,[x,z]=i.front(),[dx,dz]=[[0,-1],[1,0],[0,1],[-1,0]][i.b.side];
    // Extreme old saves may contain more people than a building physically
    // fits. Preserve their IDs in an orderly exterior waiting area.
    for(let k=0;k<4096;k++){
      const row=Math.floor(k/8),col=(k%8)-3.5,offset=1.15+row*.56;
      const spot:Spot={use:'stand',x:x+dx*offset-dz*col*.56,y:i.b.y,z:z+dz*offset+dx*col*.56,heading:Math.atan2(-dx,-dz),seated:false,floor:0,cell:i.entry};
      if(this.taken.free(spot,id)&&(!bodyClear||this.traffic.at(id,spot.x,spot.y,spot.z,.5)))return spot;
    }
    return {use:'stand',x:x+dx*(1.15+id%97*.56),z:z+dz*(1.15+id%97*.56),y:i.b.y,heading:0,seated:false,floor:0,cell:i.entry};
  }
  private throughDoor(path:IndoorPoint[]):IndoorPoint[] {return withDoorStops(path,this.doors,this.inside!.b.y);}
  private entrance():IndoorPoint[] {
    const i=this.inside!,[x,z]=i.front(),[dx,dz]=[[0,-1],[1,0],[0,1],[-1,0]][i.b.side];
    return [[x+dx*.7,i.b.y,z+dz*.7],[x,i.b.y,z]];
  }
  private doorRouteAt(p:Person):IndoorPoint[] {
    const i=this.inside!,cell=i.cellAt(p.x,p.z),floor=Math.max(0,Math.min(i.top,Math.round((p.y-i.b.y)/FLOOR)));
    if(cell<0){
      // A short visit can finish while its visual arrival still waits
      // outside. Walk only to the exterior handoff position, never back
      // into the reserved upstairs room of the now-ended visit.
      if(Math.abs(p.y-i.b.y)<.15)return [this.entrance()[0],this.point(p)];
      return [];
    }
    // The graph joins floor landings, not the middle of a stair flight.
    // A disconnected actual point has no route; a reserved room on the
    // other side of the obstruction is never a substitute origin.
    if(cell===i.stairs){
      const path=i.routeAt(this.point(p),{cell:i.entry,floor:0});
      return path.length?this.throughDoor([...path,...this.entrance().reverse()].reverse()):[];
    }
    const path=i.route({cell:i.entry,floor:0},{cell,floor});
    return path.length?this.throughDoor([...this.entrance(),...path,[p.x,p.y,p.z]]):[];
  }
  private doorRoute(spot:Spot):IndoorPoint[] {
    const i=this.inside!;if(i.cellAt(spot.x,spot.z)<0)return [this.entrance()[0],[spot.x,spot.y,spot.z]];
    const path=i.route({cell:i.entry,floor:0},spot);
    if(!path.length)return [];
    return this.throughDoor([...this.entrance(),...path,[spot.x,spot.y,spot.z]]);
  }

  /** Discard routes computed for older room geometry. No replacement
   * route means waiting at the last actual point until the way reopens. */
  private recover(p:Person,id:number,act:number,info:number,j:Journey):void {
    const i=this.inside!;
    // A streamed roster without a surviving initial room never materializes
    // downstairs. A later snapshot may finally supply its assigned floor.
    const paused=pausedExit(j),scheduled=scheduledExit(j,this.atTick);
    if(p.noInitialPosition){
      if(j.phase===1){
        const q=this.entryQueuePoint(id);
        if(!q){p.blockedRetry=this.atTick+12;return;}
        p.noInitialPosition=false;p.unplaced=false;[p.x,p.y,p.z]=q;
      }else{
        const spot=paused||scheduled?this.blockedStandingSpot(id,info,j.floor):
          this.choose(id,act,0,info,j.floor,undefined,j.floor,false,true)??this.choose(id,Act.Leave,0,info,j.floor,undefined,j.floor,true,true);
        if(!spot){p.blockedRetry=this.atTick+12;return;}
        p.noInitialPosition=false;p.unplaced=false;p.spot=spot;[p.x,p.y,p.z]=[spot.x,spot.y,spot.z];
      }
    }
    const point=this.point(p),cell=i.cellAt(p.x,p.z),outside=cell<0&&Math.abs(p.y-i.b.y)<1;
    const h=outside?i.b.y:i.support(p.x,p.z,p.y),supported=h!==null&&Math.abs(h-p.y)<.95;
    const wasLocal=!!p.local;
    p.route=[];p.path=[];p.cursor=undefined;p.local=undefined;p.recovery=undefined;p.fresh=false;
    p.routeBlocked=true;p.blockedRetry=this.atTick+12;p.unplaced=!supported;
    this.taken.release(id);
    if(!supported)return;
    if(paused||scheduled){
      // Preserve an already-rendered body's actual point. A pause or future
      // assigned departure time is not a request to advance the route clock.
      p.spot={...p.spot,x:p.x,y:p.y,z:p.z,cell:cell>=0?cell:i.entry,floor:Math.max(0,Math.round((p.y-i.b.y)/FLOOR)),use:'stand',seated:false};
      this.taken.reserve(id,p.spot);p.blockedRetry=paused?Infinity:j.start;return;
    }
    const entry={cell:i.entry,floor:0};
    let route:IndoorPoint[]=[];
    if(j.phase>1){
      if(p.unplaced)return;
      // A delayed visitor may still be outside when its reserved departure
      // starts. Its route ends at the same exterior handoff as a normal
      // departure, rather than freezing at the old queue point.
      const way=outside?[this.entrance()[0],point]:i.routeAt(point,entry);
      if(way.length)route=this.throughDoor(outside?way:[...way,...this.entrance().reverse()].reverse());
    }else{
      const old=p.spot,fit=old.floor<i.b.floors&&i.present(old.cell,old.floor)&&(!i.requiresFit(act)||i.fit(old.cell,old.floor))&&i.support(old.x,old.z,old.y)!==null;
      // A recovery cursor may outlive a household reassignment. Keep its
      // old destination only when it still belongs to the assigned flat.
      const flat=info&4095,privateHome=flat>0&&(i.b.style===1||i.b.style===2);
      const assigned=privateHome?i.flatUnit(flat,j.floor):null,room=assigned?i.room(old.cell,old.floor):null;
      const privateValid=!privateHome||!!assigned&&old.floor===assigned[0]&&!!room&&(room.unit<=0||room.unit===assigned[1]);
      const currentAnchor=fit?(old.use==='stand'
        ?i.clearStanding(old.x,old.z,old.y)?old:undefined
        :i.spotsOnFloor(old.floor).find(s=>s.cell===old.cell&&s.use===old.use&&s.seated===old.seated&&Math.hypot(s.x-old.x,s.y-old.y,s.z-old.z)<.045)):undefined;
      const keep=p.act===act&&currentAnchor&&privateValid&&i.cellAt(old.x,old.z)>=0&&this.taken.free(currentAnchor,id)?currentAnchor:undefined;
      if(!j.phase&&!wasLocal&&keep&&Math.hypot(p.x-keep.x,p.y-keep.y,p.z-keep.z)<.06){
        p.spot=keep;p.routeBlocked=false;p.unplaced=false;this.taken.reserve(id,keep);return;
      }
      const origin=outside?'entry':p;
      let target=keep&&(outside?i.route(entry,keep):i.routeAt(point,keep)).length?keep:this.choose(id,act,0,info,j.floor,origin);
      if(!target&&!outside)target=this.choose(id,Act.Leave,0,info,j.floor,p,undefined,true);
      if(target){
        const way=outside?i.route(entry,target):i.routeAt(point,target);
        if(way.length){
          route=this.throughDoor([...(outside?[point,...this.entrance()]:[]),...way,[target.x,target.y,target.z]]);
          p.spot=target;
        }
      }
    }
    if(!route.length){p.spot={...p.spot,x:p.x,y:p.y,z:p.z,cell:cell>=0?cell:i.entry,floor:Math.max(0,Math.round((p.y-i.b.y)/FLOOR)),use:'stand',seated:false};this.taken.reserve(id,p.spot);return;}
    p.routeBlocked=false;this.taken.reserve(id,p.spot);
    const duration=Math.max(1,routeLength(route)/.15);
    p.cursor={route,fraction:j.phase>1?1:0,tick:this.atTick,offset:0};
    if(j.phase){const start=Math.max(this.atTick,j.start);p.route=route;p.recovery={start,end:start+duration};}
    else p.local={route,start:this.atTick,end:this.atTick+duration};
    p.path=[route[j.phase>1?0:route.length-1]];
  }
  private journeyTarget(p:Person,tick:number):number {
    if(!p.recovery)return journeyFraction(p.journey,tick);
    const t=Math.max(0,Math.min(1,(tick-p.recovery.start)/Math.max(1,p.recovery.end-p.recovery.start)));
    return p.journey.phase>1?1-t:t;
  }

  private selectionOrigin(p:Person):Person|'entry' {
    const i=this.inside!;
    return i.cellAt(p.x,p.z)<0&&Math.abs(p.y-i.b.y)<.15?'entry':p;
  }

  /** Walks somebody to another place, never through walls or ceilings. */
  private send(p: Person, to: Spot,id:number): void {
    const i=this.inside!,cell=i.cellAt(p.x,p.z),floor=Math.max(0,Math.min(i.top,Math.round((p.y-i.b.y)/FLOOR)));
    // A timed arrival can still be queued outside when its next activity
    // starts. Its reserved spot may be upstairs, but its actual approach
    // must go from the ground-level entrance, never from that reservation.
    const exterior=cell<0&&Math.abs(p.y-i.b.y)<.15&&i.cellAt(to.x,to.z)>=0;
    const from=exterior?{cell:i.entry,floor:0}:cell>=0?{cell,floor}:p.spot;
    // Stair cells cannot be BFS origins: the graph joins floor landings.
    // Re-route from the actual point on the flight, through a reachable
    // landing, rather than keeping the obsolete upstairs activity.
    const onStair=cell>=0&&cell===i.stairs;
    const way=onStair?i.routeAt(this.point(p),to).slice(1):i.route(from,to);
    if(!way.length&&(onStair||from.cell!==to.cell||from.floor!==to.floor)){
      // A reachable room can disappear while a task changes. Stop the old
      // path at the actual position and retry from there; neither the old
      // reservation nor a new unreachable chair is the resident's location.
      p.route=[];p.path=[];p.cursor=undefined;p.local=undefined;p.recovery=undefined;
      p.routeBlocked=true;p.blockedRetry=this.atTick+12;
      this.taken.release(id);
      p.spot={...p.spot,x:p.x,y:p.y,z:p.z,cell:cell>=0?cell:i.entry,floor,use:'stand',seated:false};
      this.taken.reserve(id,p.spot);
      return;
    }
    // A short walk inside one room need not visit its centre first.
    // Bypass that waypoint only when the entire flat segment stays in
    // this cell and clears its furniture, never at a stair or doorway.
    let direct=way.length>0&&cell===to.cell&&floor===to.floor&&cell!==i.stairs&&cell!==i.landing&&Math.abs(p.y-to.y)<.05;
    if(direct){
      const steps=Math.max(1,Math.ceil(Math.hypot(p.x-to.x,p.z-to.z)/.12));
      for(let k=0;k<=steps;k++){
        const t=k/steps,x=p.x+(to.x-p.x)*t,z=p.z+(to.z-p.z)*t,y=p.y+(to.y-p.y)*t;
        if(i.cellAt(x,z)!==cell||!i.clearStanding(x,z,y)){direct=false;break;}
      }
    }
    const route=this.throughDoor([[p.x,p.y,p.z],...(exterior?this.entrance():[]),...(direct?[]:way),[to.x,to.y,to.z]]);
    this.taken.release(id);
    this.taken.reserve(id,to);p.spot=to;
    p.local={route,start:this.atTick,end:this.atTick+Math.max(1,routeLength(route)/.15)};
    p.cursor={route,fraction:0,tick:this.atTick,offset:0};
    p.path=[[to.x,to.y,to.z]];
  }

  private choose(id: number, act: number, salt: number, info = this.people.get(id)?.info ?? 0, floor = 0,origin?:Person|'entry',onlyFloor?:number,standingOnly=false,bodyClear=false): Spot | null {
    const i=this.inside!,flat=info&4095,h=hash(id+salt*977);
    const ownFlat=i.flatUnit(flat,floor),apartmentOwner=flat>0&&(i.b.style===1||i.b.style===2);
    // The authoritative journey/flat floor is not a global index into the
    // visible subset of units. Missing upper display floors cannot wrap
    // the resident into another floor or another private apartment.
    if(apartmentOwner&&!ownFlat)return null;
    const room=i.activityRoom(id,act,flat,floor);
    const desired=apartmentOwner?ownFlat![0]:room?.floor??Math.min(i.top,floor);
    const constrainedFloor=onlyFloor??(apartmentOwner?desired:undefined);
    const privateCell=(c:number,y:number)=>{if(!ownFlat)return true;const r=i.room(c,y);return !!r&&(r.unit<=0||y===ownFlat[0]&&r.unit===ownFlat[1]);};
    const safe=i.requiresFit(act);
    const usable=(c:number,y:number)=>privateCell(c,y)&&(!safe||i.fit(c,y));
    const primary=(room?.floor===desired?room.cells:[]).filter(c=>usable(c,desired));
    const reachable=(s:Spot)=>origin==='entry'?i.route({cell:i.entry,floor:0},s).length>0:origin?i.routeAt(this.point(origin),s).length>0:true;
    const free=(s:Spot)=>s.cell!==i.stairs&&s.cell!==i.landing&&(!standingOnly||s.use==='stand')&&(constrainedFloor===undefined||s.floor===constrainedFloor)&&this.taken.free(s,id)&&(!bodyClear||this.traffic.at(id,s.x,s.y,s.z,.5))&&reachable(s);
    const pick=(list:Spot[],randomHeading=false):Spot|null=>{
      if(!list.length)return null;const start=h%list.length;
      for(let k=0;k<list.length;k++){const s=list[(start+k)%list.length];if(free(s))return randomHeading?{...s,heading:hash(id^s.cell^s.floor*4099)%628*.01}:s;}
      return null;
    };
    // Search the assigned room first. A different chair is not a different resident.
    let own=i.spotsOnFloor(desired).filter(s=>primary.includes(s.cell));

    if(i.b.style===12&&(act===Act.Work||act===Act.Study)){
      const use=act===Act.Work?'work':'study';
      // Fill the assigned classroom first, then other suitable work/lesson
      // anchors; a teacher should not occupy a pupil desk or vice versa.
      let s=pick(own.filter(p=>p.use===use));if(s)return s;
      for(const y of [desired,...Array.from({length:i.top+1},(_,n)=>n).filter(n=>n!==desired)]){
        s=pick(i.spotsOnFloor(y).filter(p=>p.use===use&&usable(p.cell,p.floor)));if(s)return s;
      }
      own=own.filter(p=>p.use!=='study'&&p.use!=='work');
    }
    const wants=act===Act.Shelter?((h&3)===0?['sit','stand']:['stand','sit']):(WANTS[act]??[]);
    for(const use of wants){const s=pick(own.filter(p=>p.use===use),act===Act.Shelter&&use==='stand');if(s)return s;}
    if(act!==Act.Shelter){const s=pick(act===Act.Study?own.filter(p=>p.use!=='work'):i.b.style===12&&act===Act.Work?own.filter(p=>p.use!=='study'):own);if(s)return s;}
    const standing=(cells:number[],y:number):Spot|null=>{
      if(!cells.length)return null;const start=h%cells.length;
      for(let n=0;n<cells.length;n++){const c=cells[(start+n)%cells.length];const s=pick(i.standingSpots(c,y),true);if(s)return s;}
      return null;
    };
    let s=standing(primary,desired);if(s)return s;
    // Overflow uses an actual free floor position, not the same centre of one
    // hall. Other rooms/floors are searched only when the intended room is full.
    if(ownFlat){
      const [y,unit]=ownFlat,ownCells=Array.from({length:i.layer},(_,c)=>c).filter(c=>i.present(c,y)&&usable(c,y)&&i.room(c,y)?.unit===unit&&!(y===desired&&primary.includes(c)));
      for(const use of wants){s=pick(i.spotsOnFloor(y).filter(p=>ownCells.includes(p.cell)&&p.use===use));if(s)return s;}
      s=standing(ownCells,y);if(s)return s;
      s=pick(i.spotsOnFloor(y).filter(p=>ownCells.includes(p.cell)));if(s)return s;
    }
    const levels=constrainedFloor!==undefined?[constrainedFloor]:[desired,...Array.from({length:i.top+1},(_,y)=>y).filter(y=>y!==desired).sort((a,b)=>Math.abs(a-desired)-Math.abs(b-desired))];
    for(const y of levels){
      const cells=Array.from({length:i.layer},(_,c)=>c).filter(c=>i.present(c,y)&&c!==i.stairs&&usable(c,y)&&(!ownFlat||i.room(c,y)!.unit<=0)&&(y!==desired||!primary.includes(c)));
      // Preserve private-room assignment first, then find genuinely free space.
      const chairs=i.spotsOnFloor(y).filter(p=>cells.includes(p.cell)&&p.seated);
      if(act===Act.Shelter&&(h&3)===0){s=pick(chairs);if(s)return s;}
      s=standing(cells,y);if(s)return s;
      s=pick(i.spotsOnFloor(y).filter(p=>cells.includes(p.cell)&&(act!==Act.Study||p.use!=='work')&&(i.b.style!==12||act!==Act.Work||p.use!=='study')));if(s)return s;
    }
    return null;
  }

  /** A few props only for visible, stationary people; batched with moving doors.
   * They are not scene objects and do not add an extra draw call. */
  writeTaskProps(m:MeshWriter,from:number,to:number,eye:[number,number,number],clock:number):void {
    if(!this.inside||this.fireAlarm)return;
    const color=(hex:number)=>((hex&255)<<16)|(hex&0xff00)|(hex>>16);
    m.slot=this.inside.b.slot;
    for(const p of this.people.values()){
      // Most residents have no task prop. Reject them before testing
      // room condition, distance or computing the prop transform.
      switch(p.act){
        case Act.Clean: case Act.Cook: case Act.Wash: case Act.Dishes:
        case Act.Bathe: case Act.Read: case Act.Plants: case Act.Laundry: break;
        default: continue;
      }
      if(p.routeBlocked||p.unplaced||p.journey.phase||p.path.length||p.spot.floor<from||p.spot.floor>to||Math.hypot(p.x-eye[0],p.y-eye[1],p.z-eye[2])>14||(this.inside.requiresFit(p.act)&&!this.inside.fit(p.spot.cell,p.spot.floor)))continue;
      const a=p.heading,c=Math.cos(a),s=Math.sin(a),wave=Math.sin(clock*4+(p.info>>>12&4095)*.17);
      m.lamp=[p.x,p.z];m.flags=0;m.move=[c,0,s,p.x,0,1,0,p.y,-s,0,c,p.z];
      const box=(x:number,y:number,z:number,w:number,h:number,d:number,tint:number)=>m.box(x-w/2,y,z-d/2,x+w/2,y+h,z+d/2,color(tint),12);
      if(p.act===Act.Clean&&p.spot.use==='clean'){
        const u=.12+.2*wave;box(u,.05,.32,.28,.065,.15,0x9a774d);box(u,.115,.32,.035,1.05,.035,0xb68e5b);
      }else if(p.act===Act.Cook&&p.spot.use==='cook'){
        box(.15,.91,.42,.25,.06,.24,0x353940);box(.15,.95,.42,.2,.027,.19,0xc49a56);box(.32,.94,.42,.19,.03,.04,0x292929);
      }else if((p.act===Act.Wash||p.act===Act.Dishes)&&['wash','dishes'].includes(p.spot.use)){
        box(.04,.93,.35,.035,.14,.035,0x8ec7d9);if(p.act===Act.Dishes)box(-.13,.91,.31,.16,.035,.15,0xe6e2d7);
      }else if(p.act===Act.Bathe&&p.spot.use==='bathe'){
        for(let k=0;k<5;k++){const u=((k*17)%11-5)*.022,fall=(clock*2.4+k*.19)%1.;box(u,.65+fall*.98,.18,.017,.10,.017,0x9ac9df);}
      }else if(p.act===Act.Read&&p.spot.seated){box(0,.72,.24,.25,.032,.19,0xe7ded0);box(0,.706,.24,.26,.018,.2,0x76564a);}
      else if(p.act===Act.Plants&&p.spot.use==='plants'){box(.18,.83,.24,.12,.15,.14,0x658b58);}
      else if(p.act===Act.Laundry&&p.spot.use==='laundry'){box(.05,.76,.23,.24,.075,.19,0xb2bec9);}
    }
    m.move=null;m.lamp=null;m.flags=0;
  }

  private point(p:Person):IndoorPoint{return [p.x,p.y,p.z];}
  /** Local floor grid only for a persistently blocked last room waypoint.
   * Search actual walkable space, avoid bodies, and accept a different free
   * standing anchor only when the original is physically inaccessible. */
  private floorDetour(id:number,p:Person):IndoorPoint[]|null{
    const i=this.inside!,cell=i.cellAt(p.x,p.z);
    if(cell<0||cell!==p.spot.cell||Math.round((p.y-i.b.y)/FLOOR)!==p.spot.floor)return null;
    const ox=p.x,oz=p.z,y=p.y,step=.24;
    const nodes:[number,number,number][]=[[0,0,-1]],seen=new Set(['0:0']);
    const world=(a:number,b:number):IndoorPoint=>[ox+a*step,y,oz+b*step];
    const unpack=(n:number):IndoorPoint[]=>{
      const out:IndoorPoint[]=[];while(n>0){const [a,b,previous]=nodes[n];out.unshift(world(a,b));n=previous;}
      // BFS guarantees a walkable path, but its small square-grid steps can
      // look robotic. Shortcut only within this cell, sweeping furniture and
      // resident clearance continuously along the proposed straight segment.
      const smooth:IndoorPoint[]=[];let from:IndoorPoint=[ox,y,oz],k=0;
      while(k<out.length){
        let end=k;
        for(let j=out.length-1;j>k;j--){
          const to=out[j],distance=Math.hypot(to[0]-from[0],to[2]-from[2]);
          if(!this.traffic.free(id,from,to))continue;
          let open=true;
          const steps=Math.max(1,Math.ceil(distance/.12));
          for(let a=1;a<=steps;a++){
            const t=a/steps,x=from[0]+(to[0]-from[0])*t,z=from[2]+(to[2]-from[2])*t;
            if(i.cellAt(x,z)!==cell||!i.clearStanding(x,z,y)){open=false;break;}
          }
          if(open){end=j;break;}
        }
        from=out[end];smooth.push(from);k=end+1;
      }
      return smooth;
    };
    let nearby:number|undefined,nearDist=Infinity;
    const delayed=(p.cursor?.waiting??0)>100;
    // A reserved furnishing can be physically unreachable although its
    // room is valid. Keep the same activity and room; first try another
    // equivalent free anchor, then an actually walkable standing point.
    const alternatives=delayed?i.spotsOnFloor(p.spot.floor).filter(s=>s.cell===cell&&s.use===p.spot.use&&s!==p.spot&&this.taken.free(s,id)):[];
    let alternate:{node:number;spot:Spot;score:number}|undefined;
    for(let k=0;k<nodes.length&&k<1000;k++){
      const [a,b]=nodes[k],from=world(a,b),d=Math.hypot(from[0]-p.spot.x,from[2]-p.spot.z);
      if(d<.39&&this.traffic.free(id,from,[p.spot.x,p.spot.y,p.spot.z])&&
         (p.spot.seated||p.spot.use==='sleep'||i.clearStanding((from[0]+p.spot.x)/2,(from[2]+p.spot.z)/2,y))){
        return [...unpack(k),[p.spot.x,p.spot.y,p.spot.z]];
      }
      for(const spot of alternatives){
        if(Math.hypot(spot.x-from[0],spot.z-from[2])>.39||!this.traffic.free(id,from,[spot.x,spot.y,spot.z])||!(spot.seated||spot.use==='sleep'||i.clearStanding((from[0]+spot.x)/2,(from[2]+spot.z)/2,y)))continue;
        const score=Math.hypot(spot.x-p.spot.x,spot.z-p.spot.z);
        if(!alternate||score<alternate.score)alternate={node:k,spot,score};
      }
      if((delayed||!p.spot.seated&&p.spot.use==='stand'&&k>0)&&d<nearDist&&i.clearStanding(from[0],from[2],from[1])){
        const spot={...p.spot,x:from[0],y:from[1],z:from[2],use:'stand' as const,seated:false};if(this.taken.free(spot,id)&&this.traffic.at(id,...from)){nearby=k;nearDist=d;}
      }
      for(const [da,db] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]]){
        const x=a+da,z=b+db,key=x+':'+z;if(seen.has(key))continue;
        const to=world(x,z);
        if(i.cellAt(to[0],to[2])!==cell||!i.clearStanding(to[0],to[2],y)||!i.clearStanding((from[0]+to[0])/2,(from[2]+to[2])/2,y)||!this.traffic.free(id,from,to))continue;
        // A blocked incoming edge is not a blocked destination: another
        // neighbour can reach the same point around a cabinet or body.
        seen.add(key);nodes.push([x,z,k]);
      }
    }
    // A standing destination sometimes occupies an isolated sliver behind
    // generated furniture. Settle in the same room at an accessible anchor.
    if(!p.journey.phase&&alternate){
      const spot=alternate.spot;this.taken.reserve(id,spot);p.spot=spot;return [...unpack(alternate.node),[spot.x,spot.y,spot.z]];
    }
    if(!p.journey.phase&&nearby!==undefined&&nearDist<(delayed?4:1.25)){
      const out=unpack(nearby),q=out.at(-1)??this.point(p);
      const spot={...p.spot,x:q[0],y:q[1],z:q[2],use:'stand' as const,seated:false};this.taken.reserve(id,spot);p.spot=spot;return out.length?out:[q];
    }
    return null;
  }
  /** A late walking cursor may be alongside its route but unable to
   * merge into the narrow landing. Find a real collision-free short path
   * within this same floor cell to an ordinary route sample. No route
   * fraction can jump across an actual doorway or stair. */
  private routeDetour(id:number,p:Person,route:IndoorPoint[],target:number,reverse:boolean):{path:IndoorPoint[];fraction:number;offset:number}|null {
    const i=this.inside!,c=p.cursor!,cell=i.cellAt(p.x,p.z),y=p.y;
    if(cell<0||cell===i.stairs||Math.abs(y-i.b.y-Math.round((y-i.b.y)/FLOOR)*FLOOR)>.14)return null;
    const length=Math.max(.001,routeLength(route)),dir=reverse?-1:1;
    const candidates:{point:IndoorPoint;fraction:number;offset:number}[]=[];
    // Sample only the ordinary flat portion, ending at the first leaf,
    // stair or cell boundary. The current waypoint itself is also a valid
    // rejoin destination if no forward shortcut is available.
    for(let a=0;a<=1.6;a+=.16){
      const f=c.fraction+dir*a/length;
      if(f<0||f>1||(reverse?f<target-.000001:f>target+.000001))break;
      const q=sampleRoute(route,f,reverse),[x,h,z]=q.point;
      if(i.cellAt(x,z)!==cell||Math.abs(h-y)>.08)break;
      if(q.leaf&&a>0)break;
      for(const offset of q.leaf?[0]:[0,c.offset,.48,-.48,.72,-.72]){
        if(a<.0001&&Math.abs(offset)>=Math.abs(c.offset)-.06)continue;
        const px=x+Math.cos(q.heading)*offset,pz=z-Math.sin(q.heading)*offset;
        if(i.cellAt(px,pz)===cell&&i.clearStanding(px,pz,y)&&this.traffic.at(id,px,y,pz))candidates.push({point:[px,y,pz],fraction:f,offset});
      }
      if(q.leaf)break;
    }
    if(!candidates.length)return null;
    const ox=p.x,oz=p.z,step=.22,nodes:[number,number,number][]=[[0,0,-1]],seen=new Set(['0:0']);
    const world=(a:number,b:number):IndoorPoint=>[ox+a*step,y,oz+b*step];
    const clear=(from:IndoorPoint,to:IndoorPoint)=>{
      const d=Math.hypot(to[0]-from[0],to[2]-from[2]),n=Math.max(1,Math.ceil(d/.12));
      if(!this.traffic.free(id,from,to))return false;
      for(let k=1;k<=n;k++){const t=k/n,x=from[0]+(to[0]-from[0])*t,z=from[2]+(to[2]-from[2])*t;if(i.cellAt(x,z)!==cell||!i.clearStanding(x,z,y))return false;}
      return true;
    };
    for(let k=0;k<nodes.length&&k<180;k++){
      const[a,b]=nodes[k],from=world(a,b);
      for(let j=candidates.length-1;j>=0;j--){
        const q=candidates[j];if(Math.hypot(q.point[0]-from[0],q.point[2]-from[2])>.5||!clear(from,q.point))continue;
        const path:IndoorPoint[]=[];let n=k;while(n>0){const[a,b,previous]=nodes[n];path.unshift(world(a,b));n=previous;}path.push(q.point);
        return{path,fraction:q.fraction,offset:q.offset};
      }
      for(const[da,db]of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]]){
        const x=a+da,z=b+db,key=x+':'+z;if(seen.has(key))continue;
        if(clear(from,world(x,z))){seen.add(key);nodes.push([x,z,k]);}
      }
    }
    return null;
  }

  /** A stable right-of-way token for an opposing walker. A resident already
   * occupying a door wins over someone waiting for the doorway. Otherwise
   * the same pair always chooses the same winner; no per-frame coin flip. */
  private yieldPair(id:number,other:number,leaf?:Leaf):void {
    const p=this.people.get(id),q=this.people.get(other),a=p?.cursor,b=q?.cursor;
    if(!p||!q||!a||!b||(!q.local&&!q.journey.phase))return;
    const ap=sampleRoute(a.route,a.fraction,p.journey.phase>1);
    const bp=sampleRoute(b.route,b.fraction,q.journey.phase>1);
    const opposed=Math.cos(ap.heading-bp.heading)<-.15;
    // A trailing resident simply queues. Crossing/approaching traffic yields
    // only when both want the same space, never to every nearby bystander.
    if(!opposed&&!(b.blocked===id&&Math.cos(ap.heading-bp.heading)<.5))return;
    const owner=leaf?this.doorOwners.get(leaf):undefined;
    const winner=owner===id||owner===other?owner:Math.min(id,other);
    const loser=winner===id?other:id;
    const l=this.people.get(loser)!,lc=l.cursor!;
    const ls=sampleRoute(lc.route,lc.fraction,l.journey.phase>1);
    let leader=winner;
    for(let depth=0;depth<8;depth++){
      const next=this.people.get(leader)?.cursor?.yield?.id;
      if(next===undefined)break;
      if(next===loser)return;
      leader=next;
    }
    if(!lc.yield)lc.yield={id:winner,start:this.atTick,heading:ls.heading,side:1};
  }

  /** A returning walker may meet the people who were following them.
   * Extend the same right-of-way request down that queue so a narrow stair
   * cannot deadlock with the leader unable to retreat and a follower
   * trying to advance. This changes intent only, never any position. */
  private yieldFollower(id:number,other:number):void {
    const p=this.people.get(id),q=this.people.get(other),y=p?.cursor?.yield,b=q?.cursor;
    if(!p||!q||!y||!b||other===y.id||(!q.journey.phase&&!q.local))return;
    const h=sampleRoute(b.route,b.fraction,q.journey.phase>1).heading;
    if(Math.cos(h-y.heading)<.15&&b.blocked!==id)return;
    // A following walker inherits the original winner, not a fresh
    // right-of-way pair. Don't overwrite an older unrelated request or
    // allow a dependency loop.
    let leader=id;
    for(let depth=0;depth<128;depth++){
      if(leader===other)return;
      const chain=this.people.get(leader)?.cursor?.yield?.chain;
      if(chain===undefined)break;
      leader=chain;
    }
    if(!b.yield||b.yield.id>y.id)b.yield={id:y.id,chain:id,start:this.atTick,heading:h,side:1};
  }

  /** Walk back along the very same route to a passing place. A yielding
   * resident moves at ordinary step speed and occupies real space throughout;
   * doors, floor heights and stair rails cannot be skipped by a timeout. */
  private yieldStep(id:number,p:Person,route:IndoorPoint[],reverse:boolean,tick:number,budget:number):ReturnType<typeof sampleRoute>|null {
    const i=this.inside!,c=p.cursor!,y=c.yield;if(!y)return null;
    const other=this.people.get(y.id),otherCursor=other?.cursor;
    const release=()=>{
      c.yield=undefined;c.blocked=undefined;
    };
    if(!other||!otherCursor||(!other.local&&!other.journey.phase)){release();return null;}
    if(y.chain!==undefined&&this.people.get(y.chain)?.cursor?.yield?.id!==y.id){release();return null;}
    const sep=Math.hypot(other.x-p.x,other.y-p.y,other.z-p.z);
    const along=(other.x-p.x)*Math.sin(y.heading)+(other.z-p.z)*Math.cos(y.heading);
    // The walker has actually passed the waiting body, not merely moved
    // farther away while that body retreated.
    if(y.chain===undefined&&((along<-.76&&sep>.86)||sep>5.5||tick-y.start>300)){release();return null;}
    const sample=sampleRoute(route,c.fraction,reverse),from=this.point(p);
    if(budget<.001)return {...sample,point:from,waiting:false};
    const cell=i.cellAt(p.x,p.z),floor=Math.round((p.y-i.b.y)/FLOOR);
    const flat=cell>=0&&cell!==i.stairs&&Math.abs(p.y-i.b.y-floor*FLOOR)<.16;
    const inDoor=sample.leaf&&Math.hypot(p.x-sample.leaf.x,p.z-sample.leaf.z)<.85;
    const sideStep=Math.min(.18,budget);
    const relying=y.chain!==undefined?this.people.get(y.chain)?.cursor:otherCursor;
    if(y.pocket&&relying?.blocked!==id)return {...sample,point:from,waiting:false};
    if(flat&&!inDoor&&!y.pocket){
      for(const side of [y.side,-y.side]){
        const off=c.offset+side*sideStep;
        if(Math.abs(off)>.9)continue;
        // Sidestep on valid floor beside the current route sample. Stay
        // on the same side until it is genuinely impossible.
        const x=p.x+Math.cos(sample.heading)*side*sideStep,z=p.z-Math.sin(sample.heading)*side*sideStep;
        if(i.cellAt(x,z)!==cell||!i.clearStanding(x,z,p.y)||!this.traffic.free(id,from,[x,p.y,z]))continue;
        this.traffic.move(id,x,p.y,z);c.offset=off;y.side=side;y.pocket=Math.abs(off)>.64;
        return {...sample,point:this.point(p),heading:Math.atan2(x-from[0],z-from[2]),waiting:false};
      }
    }
    y.pocket=false;
    const length=Math.max(.001,routeLength(route));
    const f=Math.max(0,Math.min(1,c.fraction+(reverse?1:-1)*Math.min(.18,budget)/length));
    const back=sampleRoute(route,f,!reverse),q=back.point;
    // Preserve an existing valid sideways lane while backing along a flat
    // landing. Requiring the person to rejoin the occupied centreline
    // before every retreat can immobilize an otherwise free side lane.
    if(flat&&Math.abs(c.offset)>.025&&Math.abs(q[1]-p.y)<.14){
      const x=q[0]+Math.cos(sample.heading)*c.offset,z=q[2]-Math.sin(sample.heading)*c.offset;
      const d=Math.hypot(x-p.x,z-p.z);
      if(d<=budget+.03&&i.cellAt(x,z)===cell&&i.clearStanding(x,z,p.y)&&i.clearStanding((x+p.x)/2,(z+p.z)/2,p.y)&&this.traffic.free(id,from,[x,p.y,z])){
        c.fraction=f;this.traffic.move(id,x,p.y,z);return {...back,point:this.point(p),waiting:false};
      }
    }
    const distance=Math.hypot(q[0]-p.x,q[1]-p.y,q[2]-p.z);
    if(distance<=budget+.03){
      const blocker=this.traffic.blocker(id,from,q);
      if(blocker===undefined){c.fraction=f;c.offset=0;this.traffic.move(id,...q);return {...back,waiting:false};}
      c.blocked=blocker;this.yieldFollower(id,blocker);
    }
    // If a previous lateral step left us off the centreline, rejoin it
    // gradually rather than jumping sideways to the retreat waypoint.
    if(flat&&distance>.001){
      const t=Math.min(1,sideStep/distance),x=p.x+(q[0]-p.x)*t,z=p.z+(q[2]-p.z)*t;
      if(i.cellAt(x,z)===cell&&i.clearStanding(x,z,p.y)&&this.traffic.free(id,from,[x,p.y,z])){
        this.traffic.move(id,x,p.y,z);c.offset*=1-t;return {...sample,point:this.point(p),heading:Math.atan2(x-from[0],z-from[2]),waiting:false};
      }
    }
    return {...sample,point:this.point(p),waiting:false};
  }
  /** Near a waypoint, steer to one stable side of the walking line. Never
   * choose a random angle every frame or cross a wall to escape a neighbour. */
  private navigate(id:number,p:Person,route:IndoorPoint[],target:number,reverse:boolean,tick:number):{sample:ReturnType<typeof sampleRoute>;moving:boolean;done:boolean}{
    const i=this.inside!,length=Math.max(.001,routeLength(route));
    let c=p.cursor;
    if(!c||c.route!==route){c=p.cursor={route,fraction:target,tick,offset:0};}
    const delta=Math.max(0,Math.min(20,tick-c.tick));c.tick=tick;
    let sample=sampleRoute(route,c.fraction,reverse),moving=false;
    const remaining=reverse?Math.max(0,c.fraction-target):Math.max(0,target-c.fraction);
    // Catch up gently if a doorway or a stationary resident caused a delay.
    const nominal=p.recovery ? .15:p.journey.phase?length*Math.abs((p.journey.phase===1?1:0)-p.journey.from)/Math.max(1,p.journey.end-p.journey.start):.15;
    let budget=Math.min(3.5,delta*Math.max(.13,nominal*1.35));
    if(c.yield){const from=this.point(p),q=this.yieldStep(id,p,route,reverse,tick,budget);if(q)return {sample:q,moving:Math.hypot(p.x-from[0],p.y-from[1],p.z-from[2])>.005,done:false};}
    c.blocked=undefined;
    if(c.detour?.length&&delta>0&&(c.detourFraction!==undefined||!reverse&&!p.journey.phase)){
      const q=c.detour[0],d=Math.hypot(q[0]-p.x,q[1]-p.y,q[2]-p.z),t=d>.001?Math.min(1,budget/d):1;
      const to:IndoorPoint=[p.x+(q[0]-p.x)*t,p.y+(q[1]-p.y)*t,p.z+(q[2]-p.z)*t];
      const heading=d>.005?Math.atan2(q[0]-p.x,q[2]-p.z):p.heading;
      if(this.traffic.free(id,this.point(p),to)){this.traffic.move(id,...to);if(t>=1)c.detour.shift();moving=d>.005;
        const done=!c.detour.length,join=c.detourFraction;
        if(done){c.fraction=join??1;c.offset=0;c.offset=c.detourOffset??0;c.detourFraction=undefined;c.detourOffset=undefined;sample=join===undefined?{point:[p.spot.x,p.spot.y,p.spot.z],heading}:sampleRoute(route,join,reverse);}
        else sample={point:to,heading};return {sample,moving,done:done&&join===undefined};
      }else{c.detour=undefined;c.detourFraction=undefined;c.detourOffset=undefined;c.retry=tick+10;}
    }
    const initialFraction=c.fraction;
    // Keep right-hand passing relative to the direction of travel. A chosen
    // avoidance lane is remembered briefly, not selected anew each frame.
    const preference=1;
    let arc=Math.min(remaining*length,budget);
    for(let n=0;n<20&&budget>.0001;n++){
      const step=Math.min(.23,arc),df=step/length;
      const f=Math.max(0,Math.min(1,c.fraction+(reverse?-df:df)));
      const next=sampleRoute(route,f,reverse),owner=next.leaf?this.doorOwners.get(next.leaf):undefined;
      const blockedDoor=owner!==undefined&&owner!==id;
      const base=next.point,[bx,by,bz]=base,cell=i.cellAt(bx,bz),floor=Math.round((by-i.b.y)/FLOOR);
      if(!reverse&&i.landing>=0&&(i.b.style===1||i.b.style===2)&&i.cellAt(route[0][0],route[0][2])<0&&cell===i.landing&&i.cellAt(p.x,p.z)!==cell&&Math.abs(by-i.b.y-floor*FLOOR)<.15){
        // Incoming home routes all converge on the small stair landing.
        // Leave a passing lane for the bodies already there. Other local
        // and departing routes retain their existing right-of-way logic.
        const x0=i.x0+cell%i.nx*i.sx,z0=i.z0+Math.floor(cell/i.nx)*i.sz;
        if(this.traffic.crowded(id,x0,z0,x0+i.sx,z0+i.sz,by,3,other=>{const q=this.people.get(other);return !!q&&(!!q.local||!!q.journey.phase&&q.route.length>0&&!pausedExit(q.journey)&&!scheduledExit(q.journey,tick));}))break;
      }
      const lane=!next.leaf&&cell>=0&&cell!==i.stairs&&Math.abs(by-i.b.y-floor*FLOOR)<.15&&f>.0001&&f<.9999;
      const natural=lane?((hash(id)%101)/100-.5)*.48*(next.lateral??0):0;
      const held=lane&&tick<(c.laneUntil??0)?c.laneChoice:undefined;
      const offsets=lane?(held===undefined?[natural,0,preference*.48,-preference*.48,preference*.72,-preference*.72]:
        [held,natural,0,preference*.48,-preference*.48,preference*.72,-preference*.72]):[0];
      let accepted=false,blocker:number|undefined=blockedDoor?owner:undefined;
      if(!blockedDoor)for(const wanted of offsets){
        // Lateral adjustments are only on the actual walkable floor. The
        // base route still goes through the exact door and stair waypoints.
        const lateralStep=Math.min(.13,budget*.65);
        const offset=lane?Math.max(c.offset-lateralStep,Math.min(c.offset+lateralStep,wanted)):0;
        const x=bx+Math.cos(next.heading)*offset,z=bz-Math.sin(next.heading)*offset;
        if(Math.abs(offset)>.015&&(!lane||i.cellAt(x,z)!==cell||!i.clearStanding(x,z,by)))continue;
        // Short lateral moves can otherwise cut a furniture corner when
        // both endpoints are valid. A seat is allowed to be the origin,
        // not a reason to ignore obstacles in the middle of a detour.
        if(lane&&Math.abs(offset-c.offset)>.025&&i.cellAt(p.x,p.z)===cell&&
          i.clearStanding(p.x,p.z,p.y)&&!i.clearStanding((x+p.x)/2,(z+p.z)/2,by))continue;
        const from=this.point(p),distance=Math.hypot(x-p.x,by-p.y,z-p.z);
        if(distance>Math.max(.015,budget+.08))continue;
        const hit=this.traffic.blocker(id,from,[x,by,z]);if(hit!==undefined){blocker=hit;continue;}
        if(next.leaf)this.doorOwners.set(next.leaf,id);
        this.traffic.move(id,x,by,z);
        moving||=distance>.005&&!next.waiting;
        c.fraction=f;c.offset=offset;sample=next;
        if(lane&&Math.abs(wanted-natural)>.24){
          if(held===undefined||Math.abs(wanted-held)>.025){c.laneChoice=wanted;c.laneUntil=tick+12;}
        }else if(!lane||held===undefined){c.laneChoice=undefined;c.laneUntil=undefined;}
        budget-=Math.max(step,distance,.012);arc=Math.max(0,arc-step);
        accepted=true;break;
      }
      if(accepted){
        if(arc<.0001&&Math.abs(c.offset-natural)<.025)break;
        continue;
      }
      if(blocker!==undefined){c.blocked=blocker;this.yieldPair(id,blocker,next.leaf||sample.leaf);if(c.yield)break;}
      // The last approach to a reserved chair or free standing anchor can
      // bypass a blocked centre waypoint, but still must physically walk to it.
      if(!reverse&&1-c.fraction<1.6/length&&i.cellAt(p.x,p.z)===p.spot.cell&&Math.abs(p.y-p.spot.y)<.22){
        const d=Math.hypot(p.spot.x-p.x,p.spot.z-p.z),t=d>.001?Math.min(1,budget/d):1;
        const approachHeading=Math.atan2(p.spot.x-p.x,p.spot.z-p.z);
        const x=p.x+(p.spot.x-p.x)*t,z=p.z+(p.spot.z-p.z)*t,y=p.y+(p.spot.y-p.y)*t;
        const fitting=i.clearStanding(x,z,y)||(p.spot.seated&&Math.hypot(x-p.spot.x,z-p.spot.z)<.36);
        if(fitting&&this.traffic.free(id,this.point(p),[x,y,z])){
          this.traffic.move(id,x,y,z);moving=true;sample=sampleRoute(route,c.fraction,reverse);
          sample.heading=approachHeading;
          if(t>=1){c.fraction=1;c.offset=0;sample=sampleRoute(route,1);}
          break;
        }
      }
      // Rejoin the centreline at narrow doors and stair landings before
      // advancing. A lateral detour cannot carry on through a partition.
      if(delta>0&&Math.abs(c.offset)>.015){
        const [x,,z]=sample.point,d=Math.hypot(x-p.x,z-p.z);
        if(d>.001){
          const t=Math.min(1,budget/d),nx=p.x+(x-p.x)*t,nz=p.z+(z-p.z)*t;
          if(i.cellAt(nx,nz)===i.cellAt(p.x,p.z)&&i.clearStanding(nx,nz,p.y)&&this.traffic.free(id,this.point(p),[nx,p.y,nz])){
            this.traffic.move(id,nx,p.y,nz);c.offset*=1-t;moving=true;break;
          }
        }
      }
      // At a blocked approach, yield into genuine free floor space to allow
      // oncoming residents to finish crossing. Never sidestep on a stair.
      const currentCell=i.cellAt(p.x,p.z),y=Math.round((p.y-i.b.y)/FLOOR);
      const nearDoor=sample.leaf&&Math.hypot(p.x-sample.leaf.x,p.z-sample.leaf.z)<.43;
      if(!nearDoor&&currentCell>=0&&currentCell!==i.stairs&&Math.abs(p.y-i.b.y-y*FLOOR)<.15&&delta>0){
        const lateral=Math.min(.12*delta,budget,.16);
        const sign0=c.laneChoice===undefined?preference:Math.sign(c.laneChoice)||preference;
        for(const sign of [sign0,-sign0]){
          const offset=c.offset+sign*lateral;if(Math.abs(offset)>.79)continue;
          const x=p.x+Math.cos(sample.heading)*sign*lateral,z=p.z-Math.sin(sample.heading)*sign*lateral;
          if(i.cellAt(x,z)!==currentCell||!i.clearStanding(x,z,p.y)||!this.traffic.free(id,this.point(p),[x,p.y,z]))continue;
          this.traffic.move(id,x,p.y,z);c.offset=offset;c.laneChoice=sign*.72;c.laneUntil=tick+12;moving=true;break;
        }
      }else if(delta>0&&c.fraction<.001&&!reverse&&currentCell<0){
        // An entrant queued outside takes the remaining approach on foot.
        const [x,y,z]=sample.point,d=Math.hypot(x-p.x,z-p.z);
        if(d>.001){const t=Math.min(1,budget/d),nx=p.x+(x-p.x)*t,nz=p.z+(z-p.z)*t;if(this.traffic.free(id,this.point(p),[nx,y,nz])){this.traffic.move(id,nx,y,nz);moving=true;}}
      }
      break;
    }
    if(Math.abs(c.fraction-initialFraction)<.00001)c.waiting=(c.waiting??0)+delta;else c.waiting=0;
    if(c.waiting>8&&tick>=(c.retry??0)){
      if(!reverse&&!p.journey.phase&&1-c.fraction<2.5/length)c.detour=this.floorDetour(id,p)??undefined;
      if(!c.detour&&c.waiting>24){const q=this.routeDetour(id,p,route,target,reverse);if(q){c.detour=q.path;c.detourFraction=q.fraction;c.detourOffset=q.offset;}}
      c.retry=tick+20;
    }
    const done=(reverse?c.fraction<=.0001:c.fraction>=.9999)&&Math.hypot(p.x-sample.point[0],p.y-sample.point[1],p.z-sample.point[2])<.045;
    return {sample,moving,done};
  }
  private entryQueuePoint(id:number):IndoorPoint|null {
    const i=this.inside!,[dx,dz]=[[0,-1],[1,0],[0,1],[-1,0]][i.b.side],base=this.entrance()[0];
    // Keep the first three waiting bodies in a single file. Overflow
    // unfolds sideways within the real lot's exterior approach; never
    // extend a fabricated queue across the road or another building.
    const columns=2+Math.ceil((dx?i.b.d:i.b.w)*CELL/.57);
    for(let k=0;k<=columns;k++){
      const col=k===0?0:(k%2?-1:1)*Math.ceil(k/2);
      for(let row=1;row<=3;row++){
        const x=base[0]+dx*row*.57-dz*col*.57,z=base[2]+dz*row*.57+dx*col*.57;
        if(x<i.b.x*CELL+.05||x>(i.b.x+i.b.w)*CELL-.05||z<i.b.z*CELL+.05||z>(i.b.z+i.b.d)*CELL-.05)continue;
        if(i.cellAt(x,z)<0&&this.traffic.at(id,x,base[1],z,.50))return [x,base[1],z];
      }
    }
    return null;
  }
  private prepareTraffic():void{
    const i=this.inside;if(!i)return;
    let freshCount=0,hasUnplaced=false;
    for(const p of this.people.values()){if(p.fresh&&!p.unplaced)freshCount++;if(p.unplaced)hasUnplaced=true;}
    // Do not pre-register a hundred new models at identical clock samples.
    // Existing bodies keep their real positions; fresh bodies are accepted
    // exactly once, in sequence, only at individually free positions.
    this.traffic.reset(freshCount||hasUnplaced?new Map([...this.people].filter(([,p])=>!p.unplaced&&!p.fresh)):this.people);
    for(const [id,p] of this.people)if(p.fresh&&!p.unplaced){
      p.fresh=false;
      const c=p.cursor,point=this.point(p),cell=i.cellAt(p.x,p.z);
      const place=(q:IndoorPoint)=>{[p.x,p.y,p.z]=q;this.traffic.register(id,p);};
      if(this.traffic.at(id,...point,.50)){place(point);continue;}
      let placed=false;
      // An ordinary staggered arrival still has the old ordered approach
      // behind the doorway. The bounded broad placement above is only
      // needed when a whole already-active roster is streamed at once.
      if(freshCount===1&&c&&p.journey.phase===1&&c.fraction<.03){
        const [dx,dz]=[[0,-1],[1,0],[0,1],[-1,0]][i.b.side],base=this.entrance()[0];
        for(let n=1;n<=128;n++){
          const x=base[0]+dx*n*.57,z=base[2]+dz*n*.57;
          if(this.traffic.at(id,x,base[1],z)){place([x,base[1],z]);c.fraction=0;c.offset=0;placed=true;break;}
        }
      }
      if(!placed&&!(c&&p.journey.phase===1&&c.fraction<.03)&&cell>=0&&cell!==i.stairs&&cell!==i.landing){
        for(const d of [.55,-.55,.78,-.78]){
          const x=point[0]+Math.cos(p.heading)*d,z=point[2]-Math.sin(p.heading)*d;
          if(i.cellAt(x,z)===cell&&i.clearStanding(x,z,point[1])&&this.traffic.at(id,x,point[1],z,.50)){
            place([x,point[1],z]);if(c)c.offset=d;placed=true;break;
          }
        }
      }
      // Search backwards along the actual route before placing at an
      // arbitrary point. This only affects actors not yet rendered.
      if(c&&!placed){
        const dir=p.journey.phase>1?1:-1,length=Math.max(.001,routeLength(c.route)),start=c.fraction;
        for(let n=1;n<=Math.min(256,Math.ceil(length/.55));n++){
          const f=Math.max(0,Math.min(1,start+dir*n*.55/length)),q=sampleRoute(c.route,f,p.journey.phase>1);
          if(this.traffic.at(id,...q.point,.50)){c.fraction=f;c.offset=0;place(q.point);placed=true;break;}
          if(f===0||f===1)break;
        }
      }
      if(placed)continue;
      if(c&&p.journey.phase===1){
        const q=this.entryQueuePoint(id);
        if(q){c.fraction=0;c.offset=0;place(q);continue;}
      }
      // A fresh departure whose route is full can wait at a genuinely
      // free room position on its own floor. Never move an existing model.
      this.taken.release(id);
      const stand=p.journey.phase>1?this.blockedStandingSpot(id,p.info,p.journey.floor):null;
      p.route=[];p.path=[];p.cursor=undefined;p.local=undefined;p.recovery=undefined;
      p.routeBlocked=true;p.blockedRetry=this.atTick+12;
      if(stand){
        p.spot=stand;p.heading=stand.heading;this.taken.reserve(id,stand);
        place([stand.x,stand.y,stand.z]);
      }else{
        p.unplaced=true;p.noInitialPosition=true;
      }
    }
    // A leaf has one current owner across frames. Release only after its
    // body really clears that leaf or disappears from the core roster.
    for(const [leaf,id] of this.doorOwners){
      const p=this.people.get(id),cur=p?.cursor;
      if(!p||!cur||(!p.journey.phase&&!p.local)||sampleRoute(cur.route,cur.fraction,p.journey.phase>1).leaf!==leaf)this.doorOwners.delete(leaf);
    }
    // Bodies already passing through take precedence over fresh approaches.
    for(const [id,p] of this.people)if(p.cursor&&(p.journey.phase||p.local)){
      const at=sampleRoute(p.cursor.route,p.cursor.fraction,p.journey.phase>1);
      if(at.leaf&&at.doorMode==='cross'&&!this.doorOwners.has(at.leaf))this.doorOwners.set(at.leaf,id);
    }
  }
  update(_dt: number, tick: number, showAll = true, visibleFloors?:[number,number],lights?:Uint32Array): void {
    // At pause the simulation supplies dt=0 and one unchanged tick.
    // A new roster or visibility window still gets its normal update, and
    // a second identical pass settles fresh arrivals/door ownership before
    // reusing the packed instance arrays and the exact door demand.
    const old=this.pausedPicture;
    if(_dt===0){
      const from=visibleFloors?.[0],to=visibleFloors?.[1];
      const same=!!old&&old.stamp===this.stamp&&old.tick===tick&&old.showAll===showAll&&old.from===from&&old.to===to&&old.lights===lights;
      if(same&&old!.settled)return;
      this.pausedPicture={stamp:this.stamp,tick,showAll,from,to,lights,settled:same};
    }else this.pausedPicture=undefined;
    this.count = 0;this.atTick=tick;this.doorDemand.clear();this.refreshChats(tick);
    let crowded=false;for(const p of this.people.values())if(p.journey.phase||p.local){
      // Keep an already delayed cursor continuous when other residents leave;
      // a lone remaining walker must not snap ahead to the simulation clock.
      const cursor=p.cursor,j=p.journey;
      const desired=j.phase?this.journeyTarget(p,tick):Math.max(0,Math.min(1,(tick-p.local!.start)/Math.max(1,p.local!.end-p.local!.start)));
      const behind=cursor&&Math.abs(cursor.fraction-desired)*routeLength(cursor.route)>.8;
      const point=cursor&&sampleRoute(cursor.route,cursor.fraction,j.phase>1).point;
      if(p.recovery||this.people.size>1||behind||point&&Math.hypot(p.x-point[0],p.z-point[2])>.045){crowded=true;break;}
    }
    if(crowded)this.prepareTraffic();
    for (const [id,p] of this.people) {
      if(p.unplaced)continue;
      // A full building may have stationary visitors waiting outdoors.
      // Closing the interior must hide its rooms, not that exterior queue.
      if(!showAll&&!p.journey.phase&&!p.local&&this.inside!.cellAt(p.x,p.z)>=0)continue;
      const oldHeading=p.heading,oldX=p.x,oldZ=p.z;
      let walking=false,waiting=false,opening=false;
      let travelling=false;
      const route=p.journey.phase?p.route:this.fireAlarm?undefined:p.local?.route;
      if(route?.length){
        travelling=true;const reverse=p.journey.phase>1,target=p.journey.phase?this.journeyTarget(p,tick):Math.max(0,Math.min(1,(tick-p.local!.start)/Math.max(1,p.local!.end-p.local!.start)));
        let result:{sample:ReturnType<typeof sampleRoute>;moving:boolean;done:boolean};
        if(crowded)result=this.navigate(id,p,route,target,reverse,tick);
        else{
          // A lone resident with no delayed cursor follows the original exact
          // simulation clock: no cost or gratuitous slowdown.
          const sample=sampleRoute(route,target,reverse);
          p.fresh=false;p.cursor={route,fraction:target,tick,offset:0};[p.x,p.y,p.z]=sample.point;
          // Core roster and render frames may arrive separately: an endpoint
          // is stationary even if the last journey record is still present.
          result={sample,moving:!sample.waiting&&target>0&&target<1,done:reverse?target<=0:target>=1};
        }
        const sample=result.sample;waiting=!!sample.waiting;walking=result.moving;
        // Face the actual displacement during a sidestep or retreat,
        // rather than the nominal path behind the resident. During a true
        // wait, keep the last heading unless opening the door.
        const dx=p.x-oldX,dz=p.z-oldZ;
        if(walking&&Math.hypot(dx,dz)>.015)p.heading=Math.atan2(dx,dz);
        else if(waiting)p.heading=sample.heading;
        if(sample.leaf){this.doorDemand.set(sample.leaf,Math.max(this.doorDemand.get(sample.leaf)??0,sample.opening??0));opening=waiting;}
        if(result.done&&!p.journey.phase){p.local=undefined;p.path=[];p.cursor=undefined;travelling=false;walking=false;}
      }
      if(!travelling){
        const pair=this.talkPairs.get(id),other=pair&&tick-pair.start<288?this.people.get(pair.other):undefined;
        if(other&&this.chatValid(p,other)&&!p.spot.seated)p.heading=Math.atan2(other.x-p.x,other.z-p.z);
        else p.heading=p.spot.heading;
      }
      // Route samples retain exact positions and door timing; only the model
      // rotates gradually toward its route tangent and blends its gait.
      p.heading=turnToward(oldHeading,p.heading,_dt);
      const gait=walking&&!waiting?1:0;
      p.gait=(p.gait??gait)+Math.max(-_dt*4,Math.min(_dt*5,gait-(p.gait??gait)));
      const dx=p.x-oldX,dz=p.z-oldZ;
      const moved=dx===0&&dz===0?0:Math.min(1,Math.hypot(dx,dz));
      p.stride=wrapAngle((p.stride??((p.info>>>12)&4095)/4096*6.2831853)+(_dt>0?moved*strideFactor(!!(p.info&0x40000000),false):0));
      const pair=this.talkPairs.get(id),partner=pair&&tick-pair.start<288?this.people.get(pair.other):undefined,chat=!!(pair&&partner&&!travelling&&this.chatValid(p,partner));
      const speaker=chat&&pair!.first===(Math.floor((tick-pair!.start)/36)%2===0);
      // Seated residents retain the chair orientation; turn only the head.
      const desiredGaze=chat?Math.max(-1.2,Math.min(1.2,angleDelta(p.heading,Math.atan2(partner!.x-p.x,partner!.z-p.z)))):0;
      const gaze=p.gaze??0;p.gaze=gaze+Math.max(-_dt*3,Math.min(_dt*3,desiredGaze-gaze));
      const gazeByte=Math.max(0,Math.min(255,Math.round((p.gaze+1.2)/2.4*255)));
      const i=this.inside!,closed=i.requiresFit(p.act)&&!i.fit(p.spot.cell,p.spot.floor);
      p.pose=opening?HANDS:walking&&!waiting?WALK:travelling||closed||p.routeBlocked||this.fireAlarm?STAND:chat&&!p.spot.seated?TALK:restingPose(p);
      if(!showAll&&this.inside&&!this.inside.b.hurt&&this.inside.cellAt(p.x,p.z)>=0){const [x,z]=this.inside.front();if(Math.hypot(p.x-x,p.z-z)>1.25||Math.abs(p.y-this.inside.b.y)>1.2)continue;}
      if(visibleFloors&&this.inside){const y=Math.floor((p.y-this.inside.b.y+.05)/FLOOR);if(y<visibleFloors[0]||y>visibleFloors[1])continue;}
      const index=this.count++,o=index*7,step=walking&&!waiting?.006:0,turn=Math.round((p.heading/6.2831853)*256)&255;
      this.floats[o]=p.x;this.floats[o+1]=p.z;
      // At rest the endpoint is identical. Retain the exact signed-zero
      // and non-finite fallback, but never compute two trig functions for
      // ordinary stationary world coordinates.
      if(step===0&&p.x!==0&&p.z!==0&&Number.isFinite(p.heading)){
        this.floats[o+2]=p.x;this.floats[o+3]=p.z;
      }else{
        this.floats[o+2]=p.x+Math.sin(p.heading)*step;this.floats[o+3]=p.z+Math.cos(p.heading)*step;
      }
      this.words[o+4]=id;const emotion=p.info>>>24&63;this.words[o+5]=(p.info&0xc0fff000)|((p.act&31|((emotion&7)<3?32:0))<<24)|turn|p.pose<<8;this.floats[o+6]=p.y;
      // Sample the actor's physical room, not the eventual destination: a
      // sleeper, a walker on the stairs, and a person cooking in another
      // flat can be under different lamps in the same powered building.
      const cell=lights?i.cellAt(p.x,p.z):-1;
      const bit=cell<0?-1:Math.floor((p.y-i.b.y+.005)/FLOOR)*i.layer+cell;
      const lit=bit>=0 && lights && (lights[bit>>>5] & (1<<(bit&31)));
      const j=index*4;this.motion[j]=p.heading;this.motion[j+1]=emotion|(chat?(speaker?64:128):0)|(gazeByte<<8)|(lit?65536:0);this.motion[j+2]=packGait(p.gait,p.gait);this.motion[j+3]=p.stride;
    }
  }
}
