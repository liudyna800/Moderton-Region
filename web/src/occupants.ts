import { FLOOR, Interior, type Leaf, type Spot, type Use } from './interior';
import type { Building } from './buildings';
import type { MeshWriter } from './mesh';
import { hash } from './math';
import { OCCUPANT_WORDS } from './protocol';
import { journeyFraction, sampleRoute, withDoorStops, routeLength, type Journey, type IndoorPoint } from './indoor-motion';

const enum Act { Home, Sleep, Work, Eat, Shop, Leisure, Study, Heal, Shelter, Repair, Build, Visit, Cook, Wash, Bathe, Clean, Dishes, Read, Relax, Laundry, Plants, Walk, Leave }
const WANTS: Record<number, Use[]> = {
  [Act.Home]: ['sit', 'eat', 'work'], [Act.Sleep]: ['sleep', 'sit'], [Act.Work]: ['work', 'stand'], [Act.Eat]: ['eat', 'sit'], [Act.Shop]: ['browse', 'eat', 'stand'],
  [Act.Cook]: ['cook','work'], [Act.Wash]: ['wash','dishes'], [Act.Bathe]: ['bathe','wash'], [Act.Clean]: ['clean','stand'], [Act.Dishes]: ['dishes','wash'], [Act.Read]: ['read','sit','study'], [Act.Relax]: ['relax','sit'], [Act.Laundry]: ['laundry','wash'], [Act.Plants]: ['plants','clean'],
  [Act.Leisure]: ['eat', 'sit', 'browse'], [Act.Study]: ['study', 'sit'], [Act.Heal]: ['sleep', 'sit'], [Act.Shelter]: ['stand', 'sit'], [Act.Repair]: ['stand', 'work'], [Act.Visit]: ['sit', 'eat', 'stand'],
};
const WALK = 1, SLEEP = 5, SIT = 7, STAND = 0, HANDS = 14, CLEANING = 15;
// Two spare packed-animation IDs reuse the same instanced models and mesh.
function restingPose(p:Person):number {
  if(p.act===Act.Sleep&&p.spot.use==='sleep')return SLEEP;
  if([Act.Clean,Act.Plants,Act.Laundry].includes(p.act))return CLEANING;
  if([Act.Cook,Act.Wash,Act.Bathe,Act.Dishes].includes(p.act))return HANDS;
  if(p.spot.seated)return SIT;
  return STAND;
}

export interface Person { x: number; y: number; z: number; heading: number; pose: number; info: number; act: number; spot: Spot; path: IndoorPoint[]; journey: Journey; route: IndoorPoint[]; local?:{route:IndoorPoint[];start:number;end:number}; seen: number }

/** People inside the building the camera is in: the core says who and why, this finds them a place and walks them there. */
export class Occupants {
  readonly people = new Map<number, Person>();
  /** Instance data for the renderer: x, z, x, z, id, info, y. */
  words = new Uint32Array(7 * 32);
  private floats = new Float32Array(this.words.buffer);
  count = 0;
  private slot = -1;
  private inside: Interior | null = null;
  private stamp = 0;
  private atTick=0;
  private doors:Leaf[]=[];
  private readonly doorDemand=new Map<Leaf,number>();
  private readonly taken = new Map<string, number>();
  private key(s:Spot):string{return s.floor+":"+Math.round(s.x*12)+":"+Math.round(s.z*12);}
  /** Building the people are in, -1 when it is empty or has no rooms. */
  get place(): number { return this.slot; }

  /** Lit modules of three floors, 64 bits each: a lamp burns only where somebody is awake. */
  lit(from: number, out: Uint32Array, at: number): void {
    out.fill(0, at, at + 6);
    const i = this.inside;
    if (!i) return;
    const on = (c: number, y: number): void => { if (c >= 0 && c < 64 && y >= from && y < from + 3) out[at + (y - from) * 2 + (c >> 5)] |= 1 << (c & 31); };
    const floors = new Set<number>();
    for (const p of this.people.values()) {
      if (p.act === Act.Sleep && !p.path.length) continue;
      const y = Math.round((p.y - i.b.y) / FLOOR), r = i.room(i.cellAt(p.x, p.z), y);
      r?.cells.forEach((c) => on(c, y));
      floors.add(y);
    }
    // Halls and stairs stay lit on floors where somebody is up.
    for (const y of floors) for (let c = 0; c < i.layer; c++) if (['corridor', 'stairs', 'hall', 'reception'].includes(i.room(c, y)?.kind ?? '')) on(c, y);
  }

  /** Neighbours in one room who have something to tell each other. */
  chats(clock: number): [number, number, number][] {
    const i = this.inside, rooms = new Map<string, number[]>(), out: [number, number, number][] = [];
    if (!i) return out;
    for (const [id, p] of this.people) {
      if (p.journey.phase || p.path.length || [Act.Sleep,Act.Leave,Act.Shelter,Act.Heal,Act.Wash,Act.Bathe,Act.Clean,Act.Cook,Act.Dishes,Act.Laundry].includes(p.act)) continue;
      const room = i.room(p.spot.cell, p.spot.floor);
      if (!room) continue;
      const key = `${p.spot.floor}:${room.id}`;
      const ids=rooms.get(key);if(ids)ids.push(id);else rooms.set(key,[id]);
    }
    const turn = Math.floor(clock / 34);
    for (const ids of rooms.values()) if (ids.length > 1 && hash(ids[0] + turn) % 3) { const a = hash(turn + ids[1]) % ids.length; const b = ids[(a + 1) % ids.length], p = this.people.get(ids[a])!, q = this.people.get(b)!; if (Math.hypot(p.x-q.x,p.z-q.z) < 5.0) out.push([ids[a], b, turn * 34]); }
    return out;
  }

  /** Whether somebody of the flat is at home and awake to open the door. */
  answers(l: Leaf): boolean {
    const i = this.inside;
    for (const p of this.people.values()) if (i && !p.journey.phase && p.act !== Act.Sleep && Math.round((p.y - i.b.y) / FLOOR) === l.floor && i.room(i.cellAt(p.x, p.z), l.floor)?.unit === l.unit) return true;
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

  clear(): void { this.people.clear(); this.taken.clear(); this.slot = -1; this.inside = null; this.count = 0; this.doors=[];this.doorDemand.clear(); }

  /** The real simulation owns the roster and transition clock; the camera never spawns a substitute crowd. */
  sync(b: Building | undefined, list: Uint32Array, tick: number, immediate=true): void {
    const inside = b ? Interior.of(b) : null;
    if (!b || !inside) return this.clear();
    const moved = this.slot !== b.slot, changed = this.inside !== inside;
    if (moved) this.clear();
    this.slot = b.slot; this.inside = inside;
    this.stamp++;this.atTick=tick;
    if(changed||moved)this.doors=inside.leaves(0,inside.top);
    // Release assignments before placing new arrivals, so departed people do not reserve furniture.
    const ids = new Set<number>(); for(let k=0;k<list.length;k+=OCCUPANT_WORDS) ids.add(list[k]);
    for(const [id,p] of this.people) if(!ids.has(id)){this.people.delete(id);if(this.taken.get(this.key(p.spot))===id)this.taken.delete(this.key(p.spot));}
    if(changed) this.taken.clear();
    const floats = new Float32Array(list.buffer,list.byteOffset,list.length);
    for(let k=0;k<list.length;k+=OCCUPANT_WORDS) {
      const id=list[k], act=list[k+1], info=list[k+2];
      const j:Journey={phase:list[k+4],start:list[k+5],end:list[k+6],from:floats[k+7],floor:list[k+8]};
      let p=this.people.get(id);
      if(!p) {
        const spot=this.choose(id,act,0,info,j.floor) ?? this.waitingSpot(id);
        p={x:spot.x,y:spot.y,z:spot.z,heading:spot.heading,pose:STAND,info,act,spot,path:[],journey:j,route:[],seen:this.stamp};
        this.people.set(id,p);
        this.taken.set(this.key(spot),id);
        if(j.phase) p.route=this.doorRoute(spot);
      } else {
        const was=p.journey.phase;
        if(p.local&&tick>=p.local.end){p.local=undefined;p.path=[];[p.x,p.y,p.z]=[p.spot.x,p.spot.y,p.spot.z];}
        if(changed) {
          const same=inside.spots().filter(s=>s.cell===p!.spot.cell&&s.floor===p!.spot.floor&&s.use===p!.spot.use).sort((a,b)=>Math.hypot(a.x-p!.spot.x,a.z-p!.spot.z)-Math.hypot(b.x-p!.spot.x,b.z-p!.spot.z))[0];
          if(same){p.spot=same;this.taken.set(this.key(same),id);if(p.local){p.local=undefined;p.path=[];this.send(p,same,id);}}
          else if(!j.phase){const next=this.choose(id,act,0,info,j.floor);if(next)this.send(p,next,id);}
        }
        if(j.phase) {
          if(!was || !p.route.length || changed) {
            const route=!was && j.phase!==1 && p.path.length ? this.doorRouteAt(p) : this.doorRoute(p.spot);
            if(route.length) p.route=route;
            p.local=undefined;
          }
          p.path=p.route.length ? [p.route[j.phase===1?p.route.length-1:0]] : [];
        } else if(was===1) {
          // The previous frame ends at the same assigned spot in the room.
          p.path=[]; p.route=[]; p.local=undefined; [p.x,p.y,p.z]=[p.spot.x,p.spot.y,p.spot.z];
          if(p.act!==act){const next=this.choose(id,act,0,info,j.floor);if(next&&next!==p.spot)this.send(p,next,id);}
        } else if(p.act!==act) {
          const next=this.choose(id,act,0,info,j.floor);
          if(next && next!==p.spot)this.send(p,next,id);
        }
      }
      p.act=act;p.info=info;p.journey=j;p.seen=this.stamp;
      if(j.phase && !p.route.length)p.route=this.doorRoute(p.spot);
      if(j.phase && p.route.length)p.path=[p.route[j.phase===1?p.route.length-1:0]];
    }
    if(this.people.size*7>this.words.length){this.words=new Uint32Array(Math.max(this.people.size*7,this.words.length*2));this.floats=new Float32Array(this.words.buffer);}
    if(immediate)this.update(0,tick,true);
  }

  private waitingSpot(id:number):Spot {
    const i=this.inside!, [x,z]=i.centre(i.entry), a=(hash(id)&255)/255*Math.PI*2;
    return {use:'stand',x:x+Math.sin(a)*0.35,y:i.b.y,z:z+Math.cos(a)*0.35,heading:a,seated:false,floor:0,cell:i.entry};
  }
  private throughDoor(path:IndoorPoint[]):IndoorPoint[] {return withDoorStops(path,this.doors,this.inside!.b.y);}
  private entrance():IndoorPoint[] {
    const i=this.inside!,[x,z]=i.front(),[dx,dz]=[[0,-1],[1,0],[0,1],[-1,0]][i.b.side];
    return [[x+dx*.7,i.b.y,z+dz*.7],[x,i.b.y,z]];
  }
  private doorRouteAt(p:Person):IndoorPoint[] {
    const i=this.inside!,cell=i.cellAt(p.x,p.z),floor=Math.max(0,Math.min(i.top,Math.round((p.y-i.b.y)/FLOOR)));
    if(cell<0)return this.doorRoute(p.spot);
    const path=i.route({cell:i.entry,floor:0},{cell,floor});
    return path.length?this.throughDoor([...this.entrance(),...path,[p.x,p.y,p.z]]):this.doorRoute(p.spot);
  }
  private doorRoute(spot:Spot):IndoorPoint[] {
    const i=this.inside!, path=i.route({cell:i.entry,floor:0},spot);
    if(!path.length)return [];
    return this.throughDoor([...this.entrance(),...path,[spot.x,spot.y,spot.z]]);
  }

  /** Walks somebody to another place, never through walls or ceilings. */
  private send(p: Person, to: Spot,id:number): void {
    const i=this.inside!,cell=i.cellAt(p.x,p.z),floor=Math.max(0,Math.min(i.top,Math.round((p.y-i.b.y)/FLOOR)));
    const from=cell>=0?{cell,floor}:p.spot,way=i.route(from,to);
    if(!way.length&&(from.cell!==to.cell||from.floor!==to.floor))return;
    const route=this.throughDoor([[p.x,p.y,p.z],...way,[to.x,to.y,to.z]]);
    if(this.taken.get(this.key(p.spot))===id)this.taken.delete(this.key(p.spot));
    this.taken.set(this.key(to),id);p.spot=to;
    p.local={route,start:this.atTick,end:this.atTick+Math.max(1,routeLength(route)/.15)};
    p.path=[[to.x,to.y,to.z]];
  }

  private choose(id: number, act: number, salt: number, info = this.people.get(id)?.info ?? 0, floor = 0): Spot | null {
    const i = this.inside!, flats = i.flats(), key = info & 4095;
    let all = i.spots();
    if (key && flats.length) {
      const [y, unit] = flats[(key - 1) % flats.length], own = all.filter((s) => s.floor === y && i.room(s.cell, y)?.unit === unit);
      if (own.length) all = own;
    } else if(i.b.style!==0 || !key) {
      const desired = all.filter(s=>s.floor===floor);
      if(desired.length) all=desired;
    }
    if (act === Act.Work || act === Act.Study) {
      // After a hit people move to rooms that have been cleared and closed up.
      const good = all.filter((s) => i.fit(s.cell, s.floor));
      if (good.length) all = good;
    }
    const h=hash(id+salt*977);
    const usable=(s:Spot)=>!this.taken.has(this.key(s))||this.taken.get(this.key(s))===id;
    for(const use of [...(WANTS[act]??[]),null]){
      let list=use?all.filter(s=>s.use===use):all;
      // Reading and relaxing use real chairs, while a resident waiting for a
      // busy kitchen/bath takes a free standing place instead of another body.
      list=list.filter(usable);
      if(list.length)return list[h%list.length];
    }
    if(all.length){
      const s=all[h%all.length], [cx,cz]=i.centre(s.cell);
      for(let n=0;n<12;n++){const a=(h%628)*.01+n*Math.PI/6,r=.28+(n%3)*.23;
        const x=cx+Math.sin(a)*r,z=cz+Math.cos(a)*r,y=i.b.y+s.floor*FLOOR;
        const wait:Spot={use:'stand',x,z,y,heading:a,seated:false,floor:s.floor,cell:s.cell};
        if(usable(wait)&&Interior.step([i],x,z,y,()=>i.b.y)!==null)return wait;
      }
      return {use:'stand',x:cx,z:cz,y:i.b.y+s.floor*FLOOR,heading:h%628*.01,seated:false,floor:s.floor,cell:s.cell};
    }
    return null;
  }

  /** A few props only for visible, stationary people; batched with moving doors.
   * They are not scene objects and do not add an extra draw call. */
  writeTaskProps(m:MeshWriter,from:number,to:number,eye:[number,number,number],clock:number):void {
    if(!this.inside)return;
    const color=(hex:number)=>((hex&255)<<16)|(hex&0xff00)|(hex>>16);
    m.slot=this.inside.b.slot;
    for(const p of this.people.values()){
      if(p.journey.phase||p.path.length||p.spot.floor<from||p.spot.floor>to||Math.hypot(p.x-eye[0],p.y-eye[1],p.z-eye[2])>14)continue;
      const a=p.heading,c=Math.cos(a),s=Math.sin(a),wave=Math.sin(clock*4+(p.info>>>12&4095)*.17);
      if(![Act.Clean,Act.Cook,Act.Wash,Act.Dishes,Act.Bathe,Act.Read,Act.Plants,Act.Laundry].includes(p.act))continue;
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

  update(_dt: number, tick: number, showAll = true): void {
    this.count = 0;this.atTick=tick;this.doorDemand.clear();
    for (const [id,p] of this.people) {
      if(!showAll&&!p.journey.phase)continue;
      let walking=false,waiting=false,opening=false;
      if(p.journey.phase&&p.route.length){
        const sample=sampleRoute(p.route,journeyFraction(p.journey,tick),p.journey.phase!==1);
        [p.x,p.y,p.z]=sample.point;p.heading=sample.heading;walking=true;waiting=!!sample.waiting;
        if(sample.leaf){this.doorDemand.set(sample.leaf,Math.max(this.doorDemand.get(sample.leaf)??0,sample.opening??0));opening=waiting;}
      }else if(p.local){
        const t=Math.max(0,Math.min(1,(tick-p.local.start)/Math.max(1,p.local.end-p.local.start)));
        const sample=sampleRoute(p.local.route,t);[p.x,p.y,p.z]=sample.point;p.heading=sample.heading;
        if(sample.leaf){this.doorDemand.set(sample.leaf,Math.max(this.doorDemand.get(sample.leaf)??0,sample.opening??0));waiting=!!sample.waiting;opening=waiting;}
        if(t>=1){p.local=undefined;p.path=[];}else walking=true;
      }
      if(!walking)p.heading=p.spot.heading;
      p.pose=opening?HANDS:walking&&!waiting?WALK:walking?STAND:restingPose(p);
      const o=this.count++*7,step=walking&&!waiting?.006:0,turn=Math.round((p.heading/6.2831853)*256)&255;
      this.floats[o]=p.x;this.floats[o+1]=p.z;this.floats[o+2]=p.x+Math.sin(p.heading)*step;this.floats[o+3]=p.z+Math.cos(p.heading)*step;
      this.words[o+4]=id;this.words[o+5]=(p.info&0xc0fff000)|((p.act&63)<<24)|turn|p.pose<<8;this.floats[o+6]=p.y;
    }
  }
}
