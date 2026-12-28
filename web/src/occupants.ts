import { FLOOR, Interior, type Leaf, type Spot, type Use } from './interior';
import type { Building } from './buildings';
import { hash } from './math';

const enum Act { Home, Sleep, Work, Eat, Shop, Leisure, Study, Heal, Shelter, Repair, Build, Visit, Leave }
const WANTS: Record<number, Use[]> = {
  [Act.Home]: ['sit', 'eat', 'work'], [Act.Sleep]: ['sleep', 'sit'], [Act.Work]: ['work', 'stand'], [Act.Eat]: ['eat', 'sit'], [Act.Shop]: ['browse', 'eat', 'stand'],
  [Act.Leisure]: ['eat', 'sit', 'browse'], [Act.Study]: ['study', 'sit'], [Act.Heal]: ['sleep', 'sit'], [Act.Shelter]: ['stand', 'sit'], [Act.Repair]: ['stand', 'work'], [Act.Visit]: ['sit', 'eat', 'stand'],
};
const WALK = 1, SLEEP = 5, SIT = 7, STAND = 0;

export interface Person { x: number; y: number; z: number; heading: number; pose: number; info: number; act: number; spot: Spot; path: [number, number, number][]; next: number; seen: number }

/** People inside the building the camera is in: the core says who and why, this finds them a place and walks them there. */
export class Occupants {
  readonly people = new Map<number, Person>();
  /** Instance data for the renderer: x, z, x, z, id, info, y. */
  readonly words = new Uint32Array(400 * 7);
  private readonly floats = new Float32Array(this.words.buffer);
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
      if (p.path.length || p.act === Act.Sleep || p.act === Act.Leave || p.act === Act.Shelter || p.act === Act.Heal) continue;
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
    for (const p of this.people.values()) if (i && p.act !== Act.Sleep && Math.round((p.y - i.b.y) / FLOOR) === l.floor && i.room(i.cellAt(p.x, p.z), l.floor)?.unit === l.unit) return true;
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

  sync(b: Building | undefined, list: Uint32Array, clock: number): void {
    const inside = b ? Interior.of(b) : null;
    if (!b || !inside) return this.clear();
    const moved = this.slot !== b.slot, changed = this.inside !== inside;
    if (moved) this.clear();
    this.slot = b.slot; this.inside = inside;
    if (changed && !moved) {
      // The building was hit or repaired: same rooms, but some places are gone.
      this.taken.clear();
      const left = new Set(inside.spots());
      for (const [id, p] of this.people) {
        const old = p.spot, same = [...left].find((s) => s.cell === old.cell && s.floor === old.floor && s.use === old.use);
        if (same) { p.spot = same; this.taken.set(same, id); continue; }
        const spot = this.choose(id, p.act, 0);
        if (spot) this.send(p, spot);
      }
    }
    this.stamp++;
    for (let k = 0; k < list.length; k += 3) {
      const id = list[k], act = list[k + 1], info = list[k + 2];
      let p = this.people.get(id);
      if (!p) {
        const spot = this.choose(id, act, 0, info);
        if (!spot) continue;
        p = { x: spot.x, y: spot.y, z: spot.z, heading: spot.heading, pose: STAND, info, act, spot, path: [], next: clock + 15 + (hash(id) % 60), seen: 0 };
        if (!moved) {
          const [x, z] = inside.front();
          p.x = x; p.z = z; p.y = b.y;
          p.path = [...inside.route({ cell: inside.entry, floor: 0 }, spot), [spot.x, spot.y, spot.z]];
        }
        this.people.set(id, p);
      } else if (p.act !== act || (clock > p.next && act !== Act.Sleep && act !== Act.Heal && act !== Act.Leave && !p.path.length)) {
        p.act = act; p.next = clock + 20 + (hash(id + Math.floor(clock)) % 70);
        if (act === Act.Leave) {
          const [x, z] = inside.front(), out = { cell: inside.entry, floor: 0 }, way = inside.route(p.spot, out);
          if (way.length || p.spot.cell === out.cell && p.spot.floor === 0) p.path = [...way, [x, b.y, z]];
        } else {
          const spot = this.choose(id, act, Math.floor(clock));
          if (spot && spot !== p.spot) this.send(p, spot);
        }
      }
      p.info = info; p.seen = this.stamp;
    }
    for (const [id, p] of this.people) if (p.seen !== this.stamp) { this.people.delete(id); if (this.taken.get(p.spot) === id) this.taken.delete(p.spot); }
  }

  /** Walks somebody to another place, never through walls or ceilings. */
  private send(p: Person, to: Spot): void {
    const way = this.inside!.route(p.spot, to);
    if (!way.length && (p.spot.cell !== to.cell || p.spot.floor !== to.floor)) return;
    p.path = [...way, [to.x, to.y, to.z]];
    p.spot = to;
  }

  private choose(id: number, act: number, salt: number, info = this.people.get(id)?.info ?? 0): Spot | null {
    const i = this.inside!, flats = i.flats(), key = info & 4095;
    let all = i.spots();
    if (key && flats.length) {
      const [y, unit] = flats[(key - 1) % flats.length], own = all.filter((s) => s.floor === y && i.room(s.cell, y)?.unit === unit);
      if (own.length) all = own;
    } else if (act === Act.Work || act === Act.Study) {
      // After a hit people move to rooms that have been cleared and closed up.
      const good = all.filter((s) => i.fit(s.cell, s.floor));
      if (good.length) all = good;
    }
    for (const [s, who] of this.taken) if (who === id) this.taken.delete(s);
    for (const use of [...(WANTS[act] ?? []), null]) {
      const list = use ? all.filter((s) => s.use === use) : all;
      const h = hash(id + salt * 977);
      for (let k = 0; k < list.length; k++) { const s = list[(h + k) % list.length]; if (!this.taken.has(s)) { this.taken.set(s, id); return s; } }
    }
    return all.length ? all[hash(id) % all.length] : null;
  }

  update(dt: number): void {
    this.count = 0;
    for (const [id, p] of this.people) {
      let left = dt * (p.act === Act.Leave ? 2.4 : p.act === Act.Shelter ? 2 : 1.35);
      while (left > 0 && p.path.length) {
        const [x, y, z] = p.path[0], d = Math.hypot(x - p.x, y - p.y, z - p.z);
        if (Math.hypot(x - p.x, z - p.z) > 0.01) p.heading = Math.atan2(x - p.x, z - p.z);
        if (d <= left) { [p.x, p.y, p.z] = p.path.shift()!; left -= d; }
        else { const t = left / d; p.x += (x - p.x) * t; p.y += (y - p.y) * t; p.z += (z - p.z) * t; left = 0; }
      }
      const walking = p.path.length > 0;
      if (!walking) p.heading = p.spot.heading;
      p.pose = walking ? WALK : p.spot.use === 'sleep' ? SLEEP : p.spot.seated ? SIT : STAND;
      if ((this.count + 1) * 7 > this.words.length) continue;
      const o = this.count++ * 7, step = walking ? 0.006 : 0, turn = Math.round((p.heading / 6.2831853) * 256) & 255;
      this.floats[o] = p.x; this.floats[o + 1] = p.z; this.floats[o + 2] = p.x + Math.sin(p.heading) * step; this.floats[o + 3] = p.z + Math.cos(p.heading) * step;
      this.words[o + 4] = id; this.words[o + 5] = (p.info & ~0xfff) | turn | p.pose << 8; this.floats[o + 6] = p.y;
    }
  }
}
