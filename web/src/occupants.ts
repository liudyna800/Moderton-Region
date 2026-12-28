import { FLOOR, Interior, type Leaf, type Spot, type Use } from './interior';
import type { Building } from './buildings';
import { hash } from './math';
import { OCCUPANT_WORDS } from './protocol';
import { journeyFraction, sampleRoute, type Journey, type IndoorPoint } from './indoor-motion';

const enum Act { Home, Sleep, Work, Eat, Shop, Leisure, Study, Heal, Shelter, Repair, Build, Visit, Leave }
const WANTS: Record<number, Use[]> = {
  [Act.Home]: ['sit', 'eat', 'work'], [Act.Sleep]: ['sleep', 'sit'], [Act.Work]: ['work', 'stand'], [Act.Eat]: ['eat', 'sit'], [Act.Shop]: ['browse', 'eat', 'stand'],
  [Act.Leisure]: ['eat', 'sit', 'browse'], [Act.Study]: ['study', 'sit'], [Act.Heal]: ['sleep', 'sit'], [Act.Shelter]: ['stand', 'sit'], [Act.Repair]: ['stand', 'work'], [Act.Visit]: ['sit', 'eat', 'stand'],
};
const WALK = 1, SLEEP = 5, SIT = 7, STAND = 0;

export interface Person { x: number; y: number; z: number; heading: number; pose: number; info: number; act: number; spot: Spot; path: IndoorPoint[]; journey: Journey; route: IndoorPoint[]; seen: number }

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
  private readonly taken = new Map<Spot, number>();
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
      if (p.journey.phase || p.path.length || p.act === Act.Sleep || p.act === Act.Leave || p.act === Act.Shelter || p.act === Act.Heal) continue;
      const room = i.room(p.spot.cell, p.spot.floor);
      if (!room) continue;
      const key = `${p.spot.floor}:${room.id}`;
      rooms.set(key, [...(rooms.get(key) ?? []), id]);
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
      if (!want) for (const p of this.people.values()) if (p.path.length && near(p.x, p.z, p.y, 1.15)) { want = 1; break; }
      l.open += Math.max(-dt * 1.6, Math.min(dt * 3.2, want - l.open));
    }
  }

  clear(): void { this.people.clear(); this.taken.clear(); this.slot = -1; this.inside = null; this.count = 0; }

  /** The real simulation owns the roster and transition clock; the camera never spawns a substitute crowd. */
  sync(b: Building | undefined, list: Uint32Array, tick: number, immediate=true): void {
    const inside = b ? Interior.of(b) : null;
    if (!b || !inside) return this.clear();
    const moved = this.slot !== b.slot, changed = this.inside !== inside;
    if (moved) this.clear();
    this.slot = b.slot; this.inside = inside;
    this.stamp++;
    // Release assignments before placing new arrivals, so departed people do not reserve furniture.
    const ids = new Set<number>(); for(let k=0;k<list.length;k+=OCCUPANT_WORDS) ids.add(list[k]);
    for(const [id,p] of this.people) if(!ids.has(id)){this.people.delete(id);if(this.taken.get(p.spot)===id)this.taken.delete(p.spot);}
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
        if(j.phase) p.route=this.doorRoute(spot);
      } else {
        const was=p.journey.phase;
        if(changed) {
          const same=inside.spots().filter(s=>s.cell===p!.spot.cell&&s.floor===p!.spot.floor&&s.use===p!.spot.use).sort((a,b)=>Math.hypot(a.x-p!.spot.x,a.z-p!.spot.z)-Math.hypot(b.x-p!.spot.x,b.z-p!.spot.z))[0];
          if(same){p.spot=same;this.taken.set(same,id);}
          else if(!j.phase){const next=this.choose(id,act,0,info,j.floor);if(next)this.send(p,next);}
        }
        if(j.phase) {
          if(!was || !p.route.length || changed) {
            const route=!was && j.phase!==1 && p.path.length ? this.doorRouteAt(p) : this.doorRoute(p.spot);
            if(route.length) p.route=route;
          }
          p.path=p.route.length ? [p.route[j.phase===1?p.route.length-1:0]] : [];
        } else if(was===1) {
          // The previous frame ends at the same assigned spot in the room.
          p.path=[]; p.route=[]; [p.x,p.y,p.z]=[p.spot.x,p.spot.y,p.spot.z];
        } else if(p.act!==act) {
          const next=this.choose(id,act,0,info,j.floor);
          if(next && next!==p.spot)this.send(p,next);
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
  private doorRouteAt(p:Person):IndoorPoint[] {
    const i=this.inside!,cell=i.cellAt(p.x,p.z),floor=Math.max(0,Math.min(i.top,Math.round((p.y-i.b.y)/FLOOR)));
    if(cell<0)return this.doorRoute(p.spot);
    const [x,z]=i.front(),path=i.route({cell:i.entry,floor:0},{cell,floor});
    return path.length?[[x,i.b.y,z],...path,[p.x,p.y,p.z]]:this.doorRoute(p.spot);
  }
  private doorRoute(spot:Spot):IndoorPoint[] {
    const i=this.inside!, [x,z]=i.front(), path=i.route({cell:i.entry,floor:0},spot);
    if(!path.length)return [];
    return [[x,i.b.y,z],...path,[spot.x,spot.y,spot.z]];
  }

  /** Walks somebody to another place, never through walls or ceilings. */
  private send(p: Person, to: Spot): void {
    const way = this.inside!.route(p.spot, to);
    if (!way.length && (p.spot.cell !== to.cell || p.spot.floor !== to.floor)) return;
    p.path = [...way, [to.x, to.y, to.z]];
    p.spot = to;
  }

  private choose(id: number, act: number, salt: number, info = this.people.get(id)?.info ?? 0, floor = 0): Spot | null {
    const i = this.inside!, flats = i.flats(), key = info & 4095;
    let all = i.spots();
    if (key && flats.length) {
      const [y, unit] = flats[(key - 1) % flats.length], own = all.filter((s) => s.floor === y && i.room(s.cell, y)?.unit === unit);
      if (own.length) all = own;
    } else {
      const desired = all.filter(s=>s.floor===floor);
      if(desired.length) all=desired;
    }
    if (act === Act.Work || act === Act.Study) {
      // After a hit people move to rooms that have been cleared and closed up.
      const good = all.filter((s) => i.fit(s.cell, s.floor));
      if (good.length) all = good;
    }
    for (const [s, who] of this.taken) if (who === id) this.taken.delete(s);
    for (const use of [...(WANTS[act] ?? []), null]) {
      const list = use ? all.filter((s) => s.use === use) : all;
      const h = hash(id + salt * 977);
      if(list.length){const s=list[h%list.length];return s;}
    }
    return null;
  }

  update(dt: number, tick: number, showAll = true): void {
    this.count = 0;
    for (const [id, p] of this.people) {
      // Hidden people are still in the simulation; only their invisible render work is skipped.
      if(!showAll&&!p.journey.phase){if(p.path.length){p.path=[];[p.x,p.y,p.z]=[p.spot.x,p.spot.y,p.spot.z];}continue;}
      if(p.journey.phase && p.route.length) {
        const sample=sampleRoute(p.route,journeyFraction(p.journey,tick));
        [p.x,p.y,p.z]=sample.point; p.heading=sample.heading+(p.journey.phase===1?0:Math.PI);
      }
      let left = p.journey.phase ? 0 : dt * (p.act === Act.Shelter ? 2 : 1.35);
      while (left > 0 && p.path.length) {
        const [x, y, z] = p.path[0], d = Math.hypot(x - p.x, y - p.y, z - p.z);
        if (Math.hypot(x - p.x, z - p.z) > 0.01) p.heading = Math.atan2(x - p.x, z - p.z);
        if (d <= left) { [p.x, p.y, p.z] = p.path.shift()!; left -= d; }
        else { const t = left / d; p.x += (x - p.x) * t; p.y += (y - p.y) * t; p.z += (z - p.z) * t; left = 0; }
      }
      const walking = !!p.journey.phase || p.path.length > 0;
      if (!walking) p.heading = p.spot.heading;
      p.pose = walking ? WALK : p.spot.use === 'sleep' ? SLEEP : p.spot.seated ? SIT : STAND;
      if (!showAll && !p.journey.phase) continue;
      const o = this.count++ * 7, step = walking ? 0.006 : 0, turn = Math.round((p.heading / 6.2831853) * 256) & 255;
      this.floats[o] = p.x; this.floats[o + 1] = p.z; this.floats[o + 2] = p.x + Math.sin(p.heading) * step; this.floats[o + 3] = p.z + Math.cos(p.heading) * step;
      this.words[o + 4] = id; this.words[o + 5] = (p.info & ~0xfff) | turn | p.pose << 8; this.floats[o + 6] = p.y;
    }
  }
}
