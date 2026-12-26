import type { Building } from './buildings';
import type { MeshWriter } from './mesh';
import { clamp, hash, rand } from './math';
import { CELL } from './protocol';

/*
 * Interiors are a pure function of the building: kind, seed and planned modules. Nothing is stored,
 * so every building of any size can be entered and always looks the same.
 */

export const INSET = 0.9;
export const FLOOR = 3;
const DIR = [[0, -1], [1, 0], [0, 1], [-1, 0]] as const;
const WALL = 0.07, OUTER = 0.18, DOOR = 0.52, DOOR_H = 2.15, FRONT_DOOR = 0.68, LANDING = 1.15, FIRST_STEP = 0.25, RADIUS = 0.26;
const STEP_UP = 0.62;

export const enum In { Plain = 12, Planks, Tiles, Pane, Screen, Lamp }

export type RoomKind =
  | 'corridor' | 'stairs' | 'hall' | 'living' | 'kitchen' | 'bedroom' | 'bath' | 'office' | 'meeting' | 'boss' | 'reception' | 'ward' | 'surgery'
  | 'class' | 'canteen' | 'shop' | 'dining' | 'storage' | 'machines' | 'control' | 'cell' | 'bunks' | 'armory' | 'garage' | 'council' | 'barn';

/** What an occupant does at a spot. */
export type Use = 'sleep' | 'sit' | 'work' | 'study' | 'eat' | 'stand' | 'browse';
export interface Spot { use: Use; x: number; y: number; z: number; heading: number; seated: boolean; floor: number; cell: number }
export interface Solid { x0: number; z0: number; x1: number; z1: number }
interface Room { kind: RoomKind; unit: number; cells: number[] }
interface Piece { x0: number; y0: number; z0: number; x1: number; y1: number; z1: number; color: number; mat: number; cell: number }
interface Pane { cell: number; side: number; type: number }
export interface Floor { room: Int16Array; rooms: Room[]; doors: Uint8Array; solids: Solid[]; pieces: Piece[]; panes: Pane[]; spots: Spot[] }

const rgb = (hex: number): number => ((hex & 255) << 16) | (hex & 0xff00) | (hex >> 16);
const C = {
  white: rgb(0xe8e6e0), wood: rgb(0x8a5f3c), dark: rgb(0x4a3426), pine: rgb(0xb98a5a), steel: rgb(0x9aa2a8), black: rgb(0x23262a), green: rgb(0x4f7a45), pot: rgb(0x9c5a3c),
  red: rgb(0xa83a32), blue: rgb(0x3f6a94), sheet: rgb(0xdfe6ea), screen: rgb(0x7fb4d8), lamp: rgb(0xfff2d8), board: rgb(0x2f4a3c), gold: rgb(0xc9a14e), concrete: rgb(0x9a9890),
  yellow: rgb(0xd0a437), olive: rgb(0x5d6844), beige: rgb(0xcdbb9c), cardboard: rgb(0xa88459),
};
const FABRIC = [0x7d4b43, 0x3f5f73, 0x5e6b4c, 0x8a7350, 0x5b4a6b, 0x9a9488].map(rgb);
const PAPER = [0xd8cbb0, 0xc3cdbf, 0xcfd3d8, 0xdcc6b6, 0xc9c2cf, 0xe0dccf].map(rgb);
const GOODS = [0xc94f3d, 0xe0b040, 0x4f8f56, 0x3d78a8, 0xe6e2d6, 0xa65f9c, 0xd98236].map(rgb);

/** Rooms of a floor in the order they are handed out; the number is the width in modules. */
type Program = [RoomKind, number][];
interface Layout { ground: Program; upper: Program; homes?: boolean }
const OFFICES: Program = [['office', 2], ['meeting', 1], ['office', 2], ['kitchen', 1], ['office', 2], ['bath', 1]];
const LAYOUTS: Record<number, Layout> = {
  0: { ground: [['hall', 1], ['living', 1], ['kitchen', 1], ['living', 1]], upper: [['hall', 1], ['bedroom', 1], ['bath', 1], ['bedroom', 1]] },
  1: { ground: [], upper: [], homes: true },
  2: { ground: [], upper: [], homes: true },
  3: { ground: [['shop', 1], ['shop', 1], ['shop', 1], ['storage', 1]], upper: [['storage', 1]] },
  4: { ground: [['dining', 1], ['dining', 1], ['kitchen', 1], ['bath', 1]], upper: [['dining', 1], ['dining', 1], ['storage', 1]] },
  5: { ground: [['reception', 2], ['canteen', 2], ['meeting', 1], ['bath', 1]], upper: OFFICES },
  6: { ground: [['machines', 3], ['storage', 2], ['control', 1], ['bath', 1]], upper: [['office', 2], ['machines', 2], ['canteen', 2], ['bath', 1]] },
  7: { ground: [['barn', 1], ['barn', 1], ['barn', 1], ['storage', 1], ['kitchen', 1], ['bath', 1]], upper: [['storage', 1]] },
  8: { ground: [['hall', 1], ['machines', 1], ['machines', 1], ['control', 1], ['storage', 1], ['bath', 1]], upper: [['hall', 1], ['canteen', 1], ['office', 1], ['bunks', 1], ['bath', 1]] },
  9: { ground: [['machines', 3], ['control', 2], ['storage', 1], ['bath', 1]], upper: [['machines', 2], ['control', 2], ['canteen', 1], ['bath', 1]] },
  10: { ground: [['machines', 3], ['storage', 1], ['reception', 1], ['bath', 1]], upper: [['control', 3], ['machines', 2], ['canteen', 1], ['office', 1], ['bath', 1]] },
  11: { ground: [['reception', 2], ['surgery', 1], ['ward', 2], ['bath', 1]], upper: [['ward', 2], ['surgery', 1], ['ward', 2], ['bath', 1], ['office', 1]] },
  12: { ground: [['class', 2], ['canteen', 2], ['class', 2], ['bath', 1], ['office', 1]], upper: [['class', 2], ['class', 2], ['bath', 1], ['class', 2], ['meeting', 1]] },
  13: { ground: [['garage', 1], ['garage', 1], ['garage', 1], ['storage', 1]], upper: [['hall', 1], ['bunks', 1], ['bunks', 1], ['canteen', 1], ['bath', 1]] },
  14: { ground: [['reception', 1], ['cell', 1], ['cell', 1], ['office', 1], ['armory', 1], ['bath', 1]], upper: [['hall', 1], ['office', 1], ['meeting', 1], ['boss', 1], ['office', 1], ['bath', 1]] },
  15: { ground: [['reception', 2], ['council', 2], ['office', 2], ['bath', 1]], upper: [['boss', 2], ['office', 2], ['meeting', 2], ['bath', 1]] },
  16: { ground: [['reception', 2], ['council', 2], ['council', 2], ['bath', 1]], upper: [['boss', 2], ['meeting', 2], ['office', 2], ['kitchen', 1], ['bath', 1]] },
  17: { ground: [['bunks', 2], ['canteen', 2], ['armory', 1], ['bath', 1]], upper: [['bunks', 2], ['bunks', 2], ['bath', 1], ['office', 1]] },
  18: { ground: [['control', 1]], upper: [['bunks', 1]] },
  19: { ground: [['garage', 2], ['armory', 1], ['control', 2], ['bath', 1]], upper: [['control', 1], ['bunks', 2], ['bath', 1]] },
  20: { ground: [['machines', 2], ['armory', 2], ['control', 1], ['bath', 1]], upper: [['office', 2], ['storage', 2], ['canteen', 1], ['bath', 1]] },
  22: { ground: [['garage', 1], ['storage', 1], ['office', 1], ['storage', 1]], upper: [['hall', 1], ['office', 1], ['canteen', 1], ['bath', 1]] },
};
const FALLBACK: Layout = { ground: OFFICES, upper: OFFICES };
const TILED = new Set<RoomKind>(['bath', 'kitchen', 'surgery', 'ward', 'corridor', 'shop', 'canteen', 'reception', 'cell']);
const BARE = new Set<RoomKind>(['machines', 'storage', 'garage', 'armory', 'barn', 'stairs', 'control']);

/** Height a person can stand at, or null where there is nothing under the feet. */
export type Ground = (x: number, z: number) => number;

export class Interior {
  readonly nx: number;
  readonly nz: number;
  readonly sx: number;
  readonly sz: number;
  readonly x0: number;
  readonly z0: number;
  readonly layer: number;
  readonly entry: number;
  /** Module with the staircase, the module it opens to and that direction; -1 in single storey buildings. */
  stairs = -1;
  landing = -1;
  private stairSide = 0;
  /** Highest floor the staircase reaches. */
  top = 0;
  private corridor = new Set<number>();
  private lobby = new Set<number>();
  private alongX = true;
  private readonly floors: (Floor | undefined)[] = [];

  constructor(readonly b: Building) {
    this.nx = b.w * 2; this.nz = b.d * 2; this.layer = this.nx * this.nz;
    this.sx = (b.w * CELL - 2 * INSET) / this.nx; this.sz = (b.d * CELL - 2 * INSET) / this.nz;
    this.x0 = b.x * CELL + INSET; this.z0 = b.z * CELL + INSET;
    this.entry = this.layout();
  }

  static of(b: Building): Interior | null {
    if (b.progress < 1 || b.floors < 1) return null;
    let i = cache.get(b);
    if (!i) cache.set(b, (i = new Interior(b)));
    return i.entry < 0 ? null : i;
  }

  planned(c: number, y: number): boolean { return c >= 0 && y >= 0 && y < this.b.floors && (this.b.modules[y * this.layer + c] & 129) !== 0; }
  present(c: number, y: number): boolean { return c >= 0 && y >= 0 && y < this.b.floors && (this.b.modules[y * this.layer + c] & 1) !== 0; }
  next(c: number, side: number): number {
    const x = (c % this.nx) + DIR[side][0], z = Math.floor(c / this.nx) + DIR[side][1];
    return x < 0 || z < 0 || x >= this.nx || z >= this.nz ? -1 : z * this.nx + x;
  }
  centre(c: number): [number, number] { return [this.x0 + ((c % this.nx) + 0.5) * this.sx, this.z0 + (Math.floor(c / this.nx) + 0.5) * this.sz]; }
  cellAt(x: number, z: number): number {
    const cx = Math.floor((x - this.x0) / this.sx), cz = Math.floor((z - this.z0) / this.sz);
    return cx < 0 || cz < 0 || cx >= this.nx || cz >= this.nz ? -1 : cz * this.nx + cx;
  }
  /** Middle of the front door. */
  front(): [number, number] {
    const [x, z] = this.centre(this.entry), [dx, dz] = DIR[this.b.side];
    return [x + (dx * this.sx) / 2, z + (dz * this.sz) / 2];
  }

  // ---- plan ---------------------------------------------------------------------------------------

  private layout(): number {
    const { nx, nz, b } = this;
    let ax = nx, az = nz, bx = -1, bz = -1;
    for (let c = 0; c < this.layer; c++) if (this.planned(c, 0)) {
      const x = c % nx, z = Math.floor(c / nx);
      ax = Math.min(ax, x); bx = Math.max(bx, x); az = Math.min(az, z); bz = Math.max(bz, z);
    }
    if (bx < 0) return -1;
    this.alongX = bx - ax >= bz - az;
    const [lo, hi, from, to] = this.alongX ? [az, bz, ax, bx] : [ax, bx, az, bz];
    const cell = (i: number, line: number): number => (this.alongX ? line * nx + i : i * nx + line);
    let line = -1;
    if (hi - lo >= 2) {
      let best = -1;
      for (let l = lo; l <= hi; l++) {
        let score = -Math.abs(l - (lo + hi + 1) / 2) * 0.1 - (l === lo || l === hi ? 0.5 : 0);
        for (let i = from; i <= to; i++) if (this.planned(cell(i, l), 0)) score++;
        if (score > best) { best = score; line = l; }
      }
      for (let i = from; i <= to; i++) this.corridor.add(cell(i, line));
    }
    // The door is the outermost module nearest to the middle of the front, or the end of the corridor.
    const acrossX = b.side % 2 === 0, n = acrossX ? nx : nz, depth = acrossX ? nz : nx;
    const middle = line >= 0 && acrossX !== this.alongX ? line : (acrossX ? ax + bx + 1 : az + bz + 1) / 2;
    let entry = -1, near = 1e9;
    for (let j = 0; j < n; j++) for (let k = 0; k < depth; k++) {
      const d = b.side === 0 || b.side === 3 ? k : depth - 1 - k;
      const c = acrossX ? d * nx + j : j * nx + d;
      if (!this.planned(c, 0)) continue;
      if (Math.abs(j - middle) < near) { near = Math.abs(j - middle); entry = c; }
      break;
    }
    if (line >= 0) for (let c = entry; c >= 0 && !this.corridor.has(c) && this.planned(c, 0); c = this.next(c, (b.side + 2) % 4)) this.lobby.add(c);
    if (b.floors > 1) this.placeStairs(entry);
    return entry;
  }

  private placeStairs(entry: number): void {
    const [ex, ez] = this.centre(entry);
    let best = -1;
    for (let c = 0; c < this.layer; c++) {
      if (c === entry || this.corridor.has(c) || this.lobby.has(c)) continue;
      for (let s = 0; s < 4; s++) {
        const n = this.next(c, s);
        if (n < 0 || (this.corridor.size && !this.corridor.has(n)) || (!this.corridor.size && n !== entry)) continue;
        let top = -1;
        while (this.planned(c, top + 1) && this.planned(n, top + 1)) top++;
        const [x, z] = this.centre(c);
        const score = top * 1000 + Math.hypot(x - ex, z - ez);
        if (top > 0 && score > best) { best = score; this.stairs = c; this.landing = n; this.stairSide = s; this.top = top; }
      }
    }
  }

  floor(y: number): Floor {
    let f = this.floors[y];
    if (!f) this.floors[y] = f = this.plan(y);
    return f;
  }

  private plan(y: number): Floor {
    const { b, layer } = this;
    const f: Floor = { room: new Int16Array(layer).fill(-1), rooms: [], doors: new Uint8Array(layer), solids: [], pieces: [], panes: [], spots: [] };
    const layout = LAYOUTS[b.kind] ?? LAYOUTS[b.style] ?? FALLBACK;
    const program = y ? layout.upper : layout.ground;
    const add = (kind: RoomKind, unit: number, cells: number[]): void => {
      cells = cells.filter((c) => this.planned(c, y) && f.room[c] < 0);
      if (!cells.length) return;
      for (const c of cells) f.room[c] = f.rooms.length;
      f.rooms.push({ kind, unit, cells });
    };
    if (this.stairs >= 0) add('stairs', -2, [this.stairs]);
    if (this.corridor.size) {
      add('corridor', -1, [...this.corridor, ...(y ? [] : this.lobby)]);
      this.fillSides(y, program, !!layout.homes, add, f);
    } else {
      // Small buildings: rooms spread from the door or the landing.
      const seen = [y && this.landing >= 0 ? this.landing : this.entry];
      for (let k = 0; k < seen.length; k++) for (let s = 0; s < 4; s++) {
        const n = this.next(seen[k], s);
        if (n >= 0 && n !== this.stairs && this.planned(n, y) && !seen.includes(n)) seen.push(n);
      }
      for (let k = 0; k < seen.length;) {
        const kind = program[k % program.length][0];
        const cells = [seen[k++]];
        while (k < seen.length && program[k % program.length][0] === kind && cells.some((c) => [0, 1, 2, 3].some((s) => this.next(c, s) === seen[k]))) cells.push(seen[k++]);
        add(kind, k, cells);
      }
    }
    for (let c = 0; c < layer; c++) if (this.planned(c, y) && f.room[c] < 0) add('storage', 900 + c, [c]);
    this.connect(f, y);
    for (let c = 0; c < layer; c++) if (this.present(c, y)) { this.walls(f, c, y); this.furnish(f, c, y); }
    return f;
  }

  private fillSides(y: number, program: Program, homes: boolean, add: (kind: RoomKind, unit: number, cells: number[]) => void, f: Floor): void {
    const [n, lines, line] = this.alongX ? [this.nx, this.nz, Math.floor([...this.corridor][0] / this.nx)] : [this.nz, this.nx, [...this.corridor][0] % this.nx];
    const cell = (i: number, l: number): number => (this.alongX ? l * this.nx + i : i * this.nx + l);
    let k = homes ? 0 : hash(this.b.seed + y * 31) % (y ? program.length : 1), unit = 0;
    for (const dir of [-1, 1]) {
      const depth = dir < 0 ? line : lines - 1 - line;
      const column = (i: number): number[] => Array.from({ length: depth }, (_, d) => cell(i, line + dir * (d + 1))).filter((c) => this.planned(c, y) && f.room[c] < 0);
      for (let i = 0; i < n;) {
        if (!column(i).length) { i++; continue; }
        unit++;
        if (homes) {
          const [a, c] = [column(i), i + 1 < n ? column(i + 1) : []];
          const small = a.length + c.length < 3;
          add(small ? 'bedroom' : 'living', unit, a.slice(0, 1));
          add('kitchen', unit, c.slice(0, 1));
          add('bedroom', unit, a.slice(1));
          add(c.length > 1 ? 'bath' : 'bedroom', unit, c.slice(1));
          i += 2;
          continue;
        }
        const [kind, width] = program[k++ % program.length];
        const cells: number[] = [];
        let w = 0;
        while (w < width && i + w < n && column(i + w).length) cells.push(...column(i + w++));
        i += w;
        // Wash rooms stay small even where the wing is deep.
        if (kind === 'bath' && cells.length > 1) { add('bath', unit, cells.slice(0, 1)); add('storage', unit, cells.slice(1)); }
        else add(kind, unit, cells);
      }
    }
  }

  /** Gives every room a door towards the entrance, first the natural one, then any that works. */
  private connect(f: Floor, y: number): void {
    const start = f.room[y && this.landing >= 0 ? this.landing : this.corridor.size ? [...this.corridor].find((c) => f.room[c] >= 0) ?? this.entry : this.entry];
    const seen = new Set<number>([start]);
    const stairs = f.rooms.findIndex((r) => r.kind === 'stairs');
    const grow = (strict: boolean): boolean => {
      for (const r of seen) for (const c of f.rooms[r].cells) for (let s = 0; s < 4; s++) {
        const n = this.next(c, s), to = n < 0 ? -1 : f.room[n];
        if (to < 0 || to === stairs || seen.has(to)) continue;
        const a = f.rooms[r], q = f.rooms[to];
        if (strict && a.unit !== q.unit && !(a.unit === -1 && !(q.unit > 0 && [...seen].some((v) => f.rooms[v].unit === q.unit)))) continue;
        f.doors[c] |= 1 << s; f.doors[n] |= 1 << ((s + 2) % 4);
        seen.add(to);
        return true;
      }
      return false;
    };
    if (start >= 0) while (grow(true) || grow(false));
  }

  // ---- walls --------------------------------------------------------------------------------------

  /** Box in the frame of a wall: u along it from the middle, v away from it. */
  private put(f: Floor, c: number, y: number, side: number, u0: number, u1: number, v0: number, v1: number, h0: number, h1: number, color: number, mat = In.Plain as number, solid = false): void {
    const [cx, cz] = this.centre(c), [dx, dz] = DIR[side], half = (dx ? this.sx : this.sz) / 2, base = this.b.y + y * FLOOR;
    const p = (u: number, v: number): [number, number] => [cx + dx * (half - v) - dz * u, cz + dz * (half - v) + dx * u];
    const [ax, az] = p(u0, v0), [bx, bz] = p(u1, v1);
    const box = { x0: Math.min(ax, bx), z0: Math.min(az, bz), x1: Math.max(ax, bx), z1: Math.max(az, bz) };
    f.pieces.push({ ...box, y0: base + h0, y1: base + h1, color, mat, cell: c });
    if (solid) f.solids.push(box);
  }

  /** 0 open, 1 inner wall, 2 inner wall with a door, 3 outer wall, 4 front door. */
  private edge(f: Floor, c: number, y: number, side: number): number {
    const n = this.next(c, side);
    if (!this.planned(n, y)) return y === 0 && c === this.entry && side === this.b.side ? 4 : 3;
    if (f.room[n] === f.room[c]) return 0;
    if (c === this.stairs && n === this.landing || c === this.landing && n === this.stairs) return y <= this.top ? 0 : 1;
    return f.doors[c] >> side & 1 ? 2 : 1;
  }

  windowType(y: number, side: number): number {
    const s = this.b.style;
    return s === 5 ? 1 : (s === 3 || s === 4) && y === 0 && side === this.b.side ? 2 : 0;
  }

  private walls(f: Floor, c: number, y: number): void {
    const kind = f.rooms[f.room[c]].kind;
    const paint = BARE.has(kind) ? C.concrete : TILED.has(kind) ? C.white : PAPER[hash(this.b.seed + f.room[c] * 7 + y * 131) % PAPER.length];
    for (let s = 0; s < 4; s++) {
      const e = this.edge(f, c, y, s), half = (s % 2 ? this.sz : this.sx) / 2;
      const wall = (u0: number, u1: number, h0: number, h1: number, t: number, solid: boolean): void => this.put(f, c, y, s, u0, u1, e > 2 ? 0.02 : 0, t, h0, h1, paint, In.Plain, solid);
      if (e === 0) continue;
      if (e === 1) wall(-half, half, 0, FLOOR, WALL, true);
      else if (e === 3) {
        const type = this.windowType(y, s), w = half * [0.52, 0.94, 0.88][type], [lo, hi] = [[0.9, 2.46], [0.15, 2.79], [0.36, 2.28]][type];
        wall(-half, half, 0, lo, OUTER, true); wall(-half, half, hi, FLOOR, OUTER, false);
        wall(-half, -w, lo, hi, OUTER, false); wall(w, half, lo, hi, OUTER, false);
        f.panes.push({ cell: c, side: s, type });
        if (type === 0) {
          this.put(f, c, y, s, -w - 0.08, w + 0.08, OUTER, OUTER + 0.1, lo - 0.05, lo, C.white);
          if (kind === 'living' || kind === 'bedroom' || kind === 'boss') {
            const cloth = FABRIC[hash(this.b.seed + f.room[c]) % FABRIC.length];
            for (const k of [-1, 1]) this.put(f, c, y, s, k * (w + 0.12), k * (w - 0.16), OUTER + 0.01, OUTER + 0.07, 0.3, 2.62, cloth);
          } else this.put(f, c, y, s, -w * 0.7, w * 0.7, OUTER, OUTER + 0.09, 0.15, 0.7, C.white);
        }
      } else {
        const d = e === 4 ? FRONT_DOOR : DOOR, h = e === 4 ? 2.3 : DOOR_H, t = e === 4 ? OUTER : WALL;
        wall(-half, -d, 0, FLOOR, t, true); wall(d, half, 0, FLOOR, t, true); wall(-d, d, h, FLOOR, t, false);
        for (const k of [-1, 1]) this.put(f, c, y, s, k * d, k * (d + 0.07), t, t + 0.02, 0, h + 0.07, C.dark);
        // The leaf stands open along the wall; one side of the opening owns it.
        if (e === 4 || s < 2) this.put(f, c, y, s, d, d + 0.05, t, t + d * 1.7, 0.02, h - 0.05, e === 4 ? C.dark : C.wood);
      }
    }
    const [cx, cz] = this.centre(c), base = this.b.y + y * FLOOR;
    if (c === this.stairs && y <= this.top) this.steps(f, y);
    else {
      const mat = TILED.has(kind) ? In.Tiles : BARE.has(kind) ? In.Plain : In.Planks;
      f.pieces.push({ x0: cx - this.sx / 2, x1: cx + this.sx / 2, z0: cz - this.sz / 2, z1: cz + this.sz / 2, y0: base - 0.02, y1: base + 0.02, color: BARE.has(kind) ? C.concrete : TILED.has(kind) ? C.beige : C.pine, mat, cell: c });
    }
    if ((c !== this.stairs || y >= this.top) && (this.present(c, y + 1) || !this.planned(c, y + 1))) {
      f.pieces.push({ x0: cx - this.sx / 2, x1: cx + this.sx / 2, z0: cz - this.sz / 2, z1: cz + this.sz / 2, y0: base + 2.88, y1: base + 2.96, color: C.white, mat: In.Plain, cell: c });
      f.pieces.push({ x0: cx - 0.3, x1: cx + 0.3, z0: cz - 0.3, z1: cz + 0.3, y0: base + 2.8, y1: base + 2.88, color: C.lamp, mat: In.Lamp, cell: c });
    }
  }

  private run(): number { return this.stairSide % 2 ? this.sx : this.sz; }
  /** Two flights around a middle rail: up on the left, turn at the back, up on the right. */
  private steps(f: Floor, y: number): void {
    const s = this.stairSide, c = this.stairs, run = this.run(), half = (s % 2 ? this.sz : this.sx) / 2 - WALL, n = 8, flight = run - LANDING - FIRST_STEP;
    if (y < this.top) {
      for (let k = 0; k < n; k++) {
        const v0 = FIRST_STEP + (k * flight) / n, v1 = v0 + flight / n + 0.02, h = ((k + 1) * 1.5) / n;
        this.put(f, c, y, s, -half, -0.05, v0, v1, Math.max(0, h - 0.26), h, C.concrete);
        this.put(f, c, y, s, 0.05, half, v0, v1, 3 - h - 0.26 + 1.5 / n, 3 - h + 1.5 / n, C.concrete);
      }
      this.put(f, c, y, s, -half, half, run - LANDING, run - WALL, 1.3, 1.5, C.concrete);
      this.put(f, c, y, s, 0, half, 0, FIRST_STEP + 0.02, 2.8, 3.02, C.concrete);
      this.put(f, c, y, s, -0.04, 0.04, FIRST_STEP, run - LANDING, 0, 3, C.steel, In.Plain, true);
    }
    if (y === 0) this.put(f, c, y, s, -half, half, 0, run, -0.02, 0.02, C.concrete);
    if (y === this.top) this.put(f, c, y, s, -half, 0, 0, 0.06, 0, 1.05, C.steel);
  }

  // ---- furniture ----------------------------------------------------------------------------------

  private furnish(f: Floor, c: number, y: number): void {
    const room = f.rooms[f.room[c]], kind = room.kind, i = room.cells.indexOf(c), seed = hash(this.b.seed * 3 + c * 17 + y * 1013);
    const r = (k: number): number => rand(seed + k);
    const edges = [0, 1, 2, 3].map((s) => this.edge(f, c, y, s));
    const closed = [0, 1, 2, 3].filter((s) => edges[s] === 1 || edges[s] === 3).sort((a, b) => edges[a] - edges[b] || ((a + seed) % 4) - ((b + seed) % 4));
    const [cx, cz] = this.centre(c), base = this.b.y + y * FLOOR + 0.02;
    const at = (s: number): number => (edges[s] === 3 ? OUTER + 0.12 : WALL);
    const len = (s: number): number => (s % 2 ? this.sz : this.sx) / 2;
    const put = (s: number, u0: number, u1: number, v0: number, v1: number, h0: number, h1: number, color: number, solid = false, mat = In.Plain as number): void =>
      this.put(f, c, y, s, u0, u1, at(s) + v0, at(s) + v1, h0, h1, color, mat, solid);
    /** Spot in the frame of a wall; `turn` 0 looks into the room, 2 at the wall. */
    const spot = (use: Use, s: number, u: number, v: number, turn: number, seated: boolean, lift = 0): void => {
      const [dx, dz] = DIR[s], h = len((s + 1) % 4) - at(s) - v;
      const d = DIR[(s + 2 + turn) % 4];
      f.spots.push({ use, x: cx + dx * h - dz * u, z: cz + dz * h + dx * u, y: base + lift, heading: Math.atan2(d[0], d[1]), seated, floor: y, cell: c });
    };
    const [a, b2] = [closed[0] ?? -1, closed[1] ?? -1];
    const each = (list: number[], fn: (s: number, k: number) => void): void => list.forEach((s, k) => s >= 0 && fn(s, k));

    // The whole width in front of the stairs stays free.
    const flights = c === this.landing;
    const plant = (): void => { if (a >= 0 && !flights) { const e = len(a) - 0.4; put(a, e - 0.17, e + 0.17, 0.05, 0.39, 0, 0.35, C.pot, true); put(a, e - 0.26, e + 0.26, -0.02, 0.5, 0.45, 1.25, C.green); put(a, e - 0.03, e + 0.03, 0.2, 0.26, 0.3, 0.6, C.dark); } };
    const picture = (s: number): void => { if (s >= 0 && edges[s] === 1) { put(s, -0.4, 0.4, 0, 0.03, 1.45, 2.05, C.dark); put(s, -0.34, 0.34, 0.03, 0.04, 1.51, 1.99, FABRIC[seed % 6]); } };
    const bed = (s: number, cloth: number, high = 0): void => {
      put(s, -1, 1, 0, 0.95, high + 0.12, high + 0.36, C.wood, !high); put(s, -0.97, 0.97, 0.04, 0.91, high + 0.36, high + 0.5, C.sheet);
      put(s, -0.45, 0.98, 0.02, 0.94, high + 0.46, high + 0.54, cloth); put(s, -0.92, -0.55, 0.18, 0.78, high + 0.5, high + 0.6, C.white);
      const [dx, dz] = DIR[s], h = len((s + 1) % 4) - at(s) - 0.47;
      f.spots.push({ use: 'sleep', x: cx + dx * h, z: cz + dz * h, y: base + high + 0.42, heading: Math.atan2(-dz, dx), seated: false, floor: y, cell: c });
    };
    const chair = (s: number, u: number, v: number, turn: number, use: Use, color = C.wood): void => {
      put(s, u - 0.2, u + 0.2, v - 0.2, v + 0.2, 0.4, 0.46, color);
      const back = turn === 0 ? v - 0.2 : v + 0.16;
      put(s, u - 0.2, u + 0.2, back, back + 0.04, 0.46, 0.92, color);
      for (const [p, q] of [[-0.18, -0.18], [0.14, -0.18], [-0.18, 0.14], [0.14, 0.14]]) put(s, u + p, u + p + 0.04, v + q, v + q + 0.04, 0, 0.4, C.dark);
      spot(use, s, u, v, turn, true);
    };
    const desk = (s: number, use: Use = 'work', screens = 1): void => {
      put(s, -0.75, 0.75, 0, 0.62, 0.7, 0.75, C.pine, true); put(s, -0.72, -0.4, 0.05, 0.58, 0, 0.7, C.white); put(s, 0.66, 0.72, 0.05, 0.58, 0, 0.7, C.white);
      for (let k = 0; k < screens; k++) { const u = (k - (screens - 1) / 2) * 0.62; put(s, u - 0.27, u + 0.27, 0.13, 0.16, 0.88, 1.24, C.black); put(s, u - 0.25, u + 0.25, 0.16, 0.165, 0.9, 1.22, C.screen, false, In.Screen); put(s, u - 0.04, u + 0.04, 0.1, 0.18, 0.75, 0.9, C.black); }
      put(s, -0.22, 0.22, 0.32, 0.46, 0.75, 0.77, C.black);
      chair(s, 0, 0.88, 2, use, C.black);
    };
    const shelf = (s: number, colors: number[], half = 1): void => {
      put(s, -half, -half + 0.04, 0, 0.42, 0, 1.9, C.steel); put(s, half - 0.04, half, 0, 0.42, 0, 1.9, C.steel);
      put(s, -half, half, 0, 0.02, 0, 1.9, C.steel, false);
      put(s, -half, half, 0, 0.42, 0, 0.12, C.steel, true);
      for (let q = 0; q < 4; q++) {
        put(s, -half, half, 0, 0.42, q * 0.48 + 0.1, q * 0.48 + 0.13, C.steel);
        for (let u = -half + 0.08, k = 0; u < half - 0.25; k++) { const w = 0.14 + r(q * 20 + k) * 0.22; if (r(q * 31 + k + 5) > 0.12) put(s, u, u + w, 0.06, 0.38, q * 0.48 + 0.13, q * 0.48 + 0.24 + r(q + k * 3) * 0.2, colors[Math.floor(r(q * 7 + k) * colors.length)]); u += w + 0.03; }
      }
    };
    const locker = (s: number, u: number, color = C.blue): void => { put(s, u - 0.24, u + 0.24, 0, 0.45, 0, 1.85, color, true); put(s, u - 0.21, u + 0.21, 0.45, 0.46, 0.05, 1.8, C.steel); put(s, u + 0.13, u + 0.16, 0.46, 0.49, 0.85, 1.05, C.black); };
    /** A table in each free corner, clear of the walkways between doors. */
    const tables = (use: Use, color: number, count: number): void => {
      if (flights) return;
      const q = 0.5 + (Math.min(this.sx, this.sz) / 2 - 0.5 - OUTER) / 2;
      for (let k = 0; k < count; k++) {
        const u = k & 1 ? q : -q, v = (k & 2 ? 1 : -1) * q + this.sz / 2;
        const top = (u0: number, u1: number, v0: number, v1: number, h0: number, h1: number, col: number, solid = false): void => this.put(f, c, y, 0, u + u0, u + u1, v + v0, v + v1, h0, h1, col, In.Plain, solid);
        top(-0.36, 0.36, -0.28, 0.28, 0.7, 0.75, color, true); top(-0.04, 0.04, -0.04, 0.04, 0, 0.7, C.dark);
        if (use === 'eat') { top(-0.2, -0.02, -0.09, 0.09, 0.75, 0.77, C.white); top(0.1, 0.17, -0.03, 0.04, 0.75, 0.88, GOODS[k]); } else if (use === 'study') top(-0.15, 0.1, -0.12, 0.08, 0.75, 0.77, C.white);
        const seat = (sv: number, look: number): void => {
          top(-0.19, 0.19, sv - 0.19, sv + 0.19, 0.4, 0.46, C.wood); top(-0.19, 0.19, sv - look * 0.19 - 0.02, sv - look * 0.19 + 0.02, 0.46, 0.9, C.wood); top(-0.03, 0.03, sv - 0.03, sv + 0.03, 0, 0.4, C.dark);
          f.spots.push({ use, x: cx - DIR[0][1] * u, z: cz - this.sz / 2 + v + sv, y: base, heading: look > 0 ? 0 : Math.PI, seated: true, floor: y, cell: c });
        };
        seat(-0.44, 1);
        if (use !== 'study') seat(0.44, -1);
      }
    };
    const machine = (s: number, color: number): void => {
      put(s, -1.05, 1.05, 0, 0.95, 0, 1.25, color, true); put(s, -0.8, 0.1, 0.15, 0.8, 1.25, 1.75, C.steel); put(s, 0.3, 0.55, 0.3, 0.55, 1.25, 2.88, C.steel);
      put(s, -0.75, -0.25, 0.95, 0.97, 0.75, 1.05, C.screen, false, In.Screen); put(s, 0.2, 0.9, 0.95, 0.98, 0.2, 0.65, C.black); put(s, -1.05, 1.05, 0.95, 0.96, 1.1, 1.2, C.yellow);
      spot('work', s, -0.4, 1.25, 2, false);
    };
    const crates = (s: number): void => { put(s, -0.95, -0.2, 0.02, 0.75, 0, 0.7, C.cardboard, true); put(s, -0.85, -0.3, 0.08, 0.62, 0.7, 1.2, C.pine); put(s, 0, 0.8, 0.02, 0.8, 0, 0.8, C.pine, true); };
    const counter = (s: number, color: number): void => { put(s, -0.95, 0.95, 0.45, 0.95, 0, 1.02, color, true); put(s, -1, 1, 0.4, 1, 1.02, 1.07, C.dark); put(s, -0.2, 0.25, 0.6, 0.64, 1.07, 1.38, C.black); spot('work', s, 0, 0.22, 0, false); };
    const bunk = (s: number): void => { bed(s, C.olive); bed(s, C.olive, 1.05); for (const u of [-1, 0.95]) for (const v of [0, 0.9]) put(s, u, u + 0.05, v, v + 0.05, 0, 1.75, C.steel); };

    switch (kind) {
      case 'corridor': case 'hall':
        if (a >= 0 && i % 2 === 0) { put(a, -0.7, 0.7, 0.05, 0.42, 0.38, 0.45, C.wood, true); for (const u of [-0.6, 0.55]) put(a, u, u + 0.05, 0.1, 0.38, 0, 0.38, C.black); spot('sit', a, -0.3, 0.25, 0, true); }
        else plant();
        if (kind === 'hall' && b2 >= 0) { put(b2, -0.6, 0.6, 0, 0.05, 1.55, 1.65, C.wood); put(b2, -0.45, -0.15, 0.03, 0.18, 0.9, 1.6, FABRIC[seed % 6]); put(b2, 0.05, 0.38, 0.03, 0.18, 0.85, 1.6, FABRIC[(seed + 2) % 6]); put(b2, -0.5, 0.5, 0.02, 0.32, 0, 0.35, C.dark, true); }
        else picture(a);
        spot('stand', closed[0] ?? 0, 0.3, 1.2, 0, false);
        break;
      case 'living': {
        const cloth = FABRIC[seed % 6];
        if (a >= 0) { put(a, -0.95, 0.95, 0.02, 0.85, 0.08, 0.42, cloth, true); put(a, -0.95, 0.95, 0.02, 0.24, 0.42, 0.85, cloth); for (const u of [-0.95, 0.77]) put(a, u, u + 0.18, 0.02, 0.85, 0.42, 0.62, cloth); spot('sit', a, -0.4, 0.5, 0, true); spot('sit', a, 0.4, 0.5, 0, true); picture(a); }
        if (b2 >= 0) { put(b2, -0.8, 0.8, 0, 0.4, 0, 0.45, C.wood, true); put(b2, -0.55, 0.55, 0.14, 0.18, 0.5, 1.15, C.black); put(b2, -0.52, 0.52, 0.18, 0.185, 0.53, 1.12, C.screen, false, In.Screen); }
        this.put(f, c, y, 0, -0.75, 0.75, this.sz / 2 - 0.55, this.sz / 2 + 0.55, 0.02, 0.035, FABRIC[(seed + 3) % 6]);
        if (closed[2] !== undefined) { const s = closed[2]; put(s, -0.6, 0.6, 0, 0.3, 0, 1.8, C.wood, true); for (let q = 0; q < 3; q++) for (let k = 0; k < 6; k++) put(s, -0.52 + k * 0.17, -0.38 + k * 0.17, 0.3, 0.31, 0.2 + q * 0.55, 0.55 + q * 0.55, GOODS[(k + q + seed) % 7]); }
        else plant();
        break;
      }
      case 'kitchen': {
        if (a >= 0) {
          const e = len(a) - at(a) - 0.05;
          put(a, -e + 0.6, e, 0, 0.6, 0, 0.86, C.white, true); put(a, -e + 0.6, e, 0, 0.63, 0.86, 0.9, C.dark); put(a, -e, -e + 0.58, 0, 0.62, 0, 1.85, C.steel, true); put(a, -e + 0.48, -e + 0.52, 0.62, 0.65, 0.9, 1.4, C.black);
          put(a, 0.35, 0.95, 0.03, 0.6, 0.9, 0.915, C.black); put(a, 0.4, 0.9, 0.6, 0.605, 0.25, 0.65, C.black); for (const [u, v] of [[0.5, 0.18], [0.8, 0.18], [0.5, 0.45], [0.8, 0.45]]) put(a, u - 0.09, u + 0.09, v - 0.09, v + 0.09, 0.915, 0.92, C.red);
          put(a, -0.55, -0.1, 0.12, 0.5, 0.9, 0.905, C.steel); put(a, -0.34, -0.31, 0.06, 0.09, 0.9, 1.15, C.steel); put(a, -0.34, -0.31, 0.06, 0.24, 1.12, 1.15, C.steel);
          if (edges[a] === 1) put(a, -e + 0.6, e, 0, 0.32, 1.5, 2.15, C.white);
          spot('work', a, 0.6, 0.95, 2, false);
        }
        if (this.b.kind !== 4) tables('eat', C.pine, 1); else if (b2 >= 0) { put(b2, -0.9, 0.9, 0, 0.7, 0, 0.92, C.steel, true); spot('work', b2, 0, 1, 2, false); }
        break;
      }
      case 'bedroom':
        if (a >= 0) { bed(a, FABRIC[seed % 6]); put(a, -1.45, -1.05, 0, 0.4, 0, 0.45, C.wood, true); put(a, -1.3, -1.2, 0.12, 0.22, 0.45, 0.72, C.lamp, false, In.Lamp); }
        if (b2 >= 0) { put(b2, -0.65, 0.65, 0, 0.5, 0, 2.05, C.wood, true); put(b2, -0.01, 0.01, 0.5, 0.51, 0.05, 2, C.dark); for (const u of [-0.1, 0.06]) put(b2, u, u + 0.03, 0.51, 0.54, 0.95, 1.15, C.gold); }
        if (closed[2] !== undefined) (i + seed) % 2 && this.b.kind ? bed(closed[2], FABRIC[(seed + 1) % 6]) : desk(closed[2], 'sit');
        break;
      case 'bath':
        if (a >= 0) { put(a, -0.85, 0.85, 0, 0.72, 0, 0.55, C.white, true); put(a, -0.77, 0.77, 0.08, 0.64, 0.55, 0.555, C.sheet); put(a, 0.7, 0.74, 0.3, 0.42, 0.55, 0.85, C.steel); }
        if (b2 >= 0) { put(b2, -0.7, -0.3, 0, 0.2, 0.4, 0.85, C.white); put(b2, -0.7, -0.3, 0.15, 0.65, 0, 0.42, C.white, true); put(b2, 0.2, 0.8, 0, 0.45, 0.75, 0.88, C.white, true); put(b2, 0.45, 0.55, 0.05, 0.3, 0, 0.75, C.white); put(b2, 0.25, 0.75, 0, 0.02, 1.2, 1.9, C.sheet); spot('stand', b2, 0.5, 0.8, 2, false); }
        break;
      case 'office':
        each([a, b2, closed[2] ?? -1], (s, k) => (k < 2 ? desk(s) : shelf(s, FABRIC, 0.8)));
        if (!closed.length) tables('work', C.pine, 4);
        else plant();
        break;
      case 'meeting':
        tables('sit', C.dark, 4);
        if (a >= 0) { put(a, -1, 1, 0, 0.04, 0.95, 2.05, C.steel); put(a, -0.95, 0.95, 0.04, 0.05, 1, 2, C.white); spot('work', a, 0.6, 0.6, 0, false); }
        break;
      case 'boss':
        this.put(f, c, y, 0, -this.sx / 2 + 0.3, this.sx / 2 - 0.3, 0.3, this.sz - 0.3, 0.02, 0.035, C.red);
        if (a >= 0 && i === 0) {
          put(a, -0.95, 0.95, 0.52, 0.9, 0, 0.78, C.dark, true); put(a, -1, 1, 0.48, 0.95, 0.78, 0.83, C.wood); put(a, -0.3, 0.3, 0.04, 0.12, 0.45, 1.35, C.black); put(a, -0.3, 0.3, 0.04, 0.5, 0.4, 0.48, C.black);
          put(a, 0.3, 0.75, 0.66, 0.7, 0.83, 1.15, C.black); spot('work', a, 0, 0.24, 0, true);
          put(a, -1.25, -1.21, 0.1, 0.14, 0, 2.3, C.gold); put(a, -1.21, -0.75, 0.11, 0.13, 1.5, 2.25, C.blue); put(a, -1.21, -0.75, 0.11, 0.131, 1.5, 1.8, C.yellow); picture(a);
        } else { if (a >= 0) shelf(a, FABRIC); if (b2 >= 0) { put(b2, -0.9, 0.9, 0.02, 0.8, 0.1, 0.42, C.dark, true); put(b2, -0.9, 0.9, 0.02, 0.22, 0.42, 0.9, C.dark); spot('sit', b2, 0, 0.45, 0, true); } }
        plant();
        break;
      case 'reception':
        if (a >= 0 && i === 0) counter(a, C.white);
        else if (a >= 0) { for (const u of [-0.6, 0, 0.6]) chair(a, u, 0.3, 0, 'sit', C.blue); }
        if (b2 >= 0) { put(b2, -0.6, 0.6, 0, 0.03, 1.1, 1.9, C.pine); for (let k = 0; k < 5; k++) put(b2, -0.5 + k * 0.21, -0.34 + k * 0.21, 0.03, 0.04, 1.25 + r(k) * 0.3, 1.5 + r(k) * 0.3, GOODS[k]); }
        plant();
        break;
      case 'ward':
        each([a, b2], (s) => { bed(s, C.sheet); put(s, 1.1, 1.14, 0.1, 0.14, 0, 1.9, C.steel); put(s, 1.04, 1.2, 0.08, 0.16, 1.55, 1.85, C.screen); put(s, -1.42, -1.06, 0, 0.36, 0, 0.7, C.white, true); });
        spot('work', closed[0] ?? 0, 0.3, 1.3, 2, false);
        break;
      case 'surgery':
        if (a >= 0) { put(a, -0.95, 0.95, 0.3, 0.95, 0.75, 0.88, C.sheet, true); put(a, -0.2, 0.2, 0.45, 0.8, 0, 0.75, C.steel); put(a, -0.35, 0.35, 0.3, 0.95, 2.1, 2.2, C.lamp, false, In.Lamp); put(a, -0.03, 0.03, 0.6, 0.66, 2.2, 2.88, C.steel); spot('work', a, 0.2, 1.25, 2, false); spot('sleep', a, 0, 0.62, 1, false, 0.85); }
        if (b2 >= 0) { put(b2, -0.8, 0.8, 0, 0.45, 0, 0.9, C.steel, true); put(b2, -0.6, 0, 0.1, 0.35, 0.9, 1.3, C.white); put(b2, -0.55, -0.05, 0.35, 0.355, 0.95, 1.25, C.screen, false, In.Screen); }
        break;
      case 'class':
        if (a >= 0 && i === 0) { put(a, -1.2, 1.2, 0, 0.04, 0.95, 2.15, C.wood); put(a, -1.13, 1.13, 0.04, 0.05, 1.02, 2.08, C.board); put(a, -0.7, 0.1, 0.05, 0.052, 1.5, 1.53, C.white); put(a, -0.7, -0.2, 0.05, 0.052, 1.75, 1.78, C.white); spot('work', a, 0.5, 0.6, 0, false); }
        else if (b2 >= 0) shelf(b2, GOODS, 0.8);
        tables('study', C.pine, 4);
        break;
      case 'canteen': case 'dining':
        if (a >= 0 && i === 0) { counter(a, C.wood); put(a, -0.8, 0.8, 0, 0.25, 1.4, 1.45, C.wood); for (let k = 0; k < 9; k++) put(a, -0.72 + k * 0.17, -0.64 + k * 0.17, 0.06, 0.14, 1.45, 1.7, GOODS[k % 7]); tables('eat', C.dark, a === 2 ? 2 : 4); }
        else { tables('eat', C.dark, 4); picture(a); }
        break;
      case 'shop':
        if (i === 0) { if (a >= 0) { counter(a, C.steel); put(a, -0.9, -0.3, 0.5, 0.9, 1.07, 1.085, C.black); } }
        else each(closed.slice(0, 3), (s) => { shelf(s, GOODS, 1.1); spot('browse', s, r(3) - 0.5, 0.85, 2, false); });
        if (b2 >= 0 && i === 0) { shelf(b2, GOODS, 1); spot('browse', b2, 0, 0.85, 2, false); }
        break;
      case 'storage':
        each([a, b2], (s, k) => (k ? crates(s) : shelf(s, [C.cardboard, C.pine, C.blue], 1.1)));
        spot('work', closed[0] ?? 0, 0, 0.95, 2, false);
        break;
      case 'machines':
        each(closed.slice(0, 2), (s, k) => machine(s, [C.green, C.blue, C.yellow][(i + k) % 3]));
        if (!closed.length) tables('work', C.steel, 2);
        this.put(f, c, y, 0, -this.sx / 2, this.sx / 2, this.sz / 2 - 0.9, this.sz / 2 - 0.72, 2.55, 2.73, C.steel);
        break;
      case 'control':
        each(closed.slice(0, 3), (s) => { put(s, -1.05, 1.05, 0, 0.03, 1.35, 2.35, C.black); for (let k = 0; k < 3; k++) put(s, -0.98 + k * 0.68, -0.38 + k * 0.68, 0.03, 0.035, 1.42, 2.28, [C.screen, C.green, C.yellow][(k + i) % 3], false, In.Screen); desk(s, 'work', 2); });
        break;
      case 'cell':
        if (a >= 0) bed(a, C.steel);
        if (b2 >= 0) { put(b2, -0.2, 0.2, 0.05, 0.55, 0, 0.42, C.steel, true); put(b2, 0.5, 0.85, 0, 0.35, 0.75, 0.85, C.steel); }
        for (let s = 0; s < 4; s++) if (edges[s] === 2) for (let u = -DOOR; u < DOOR - 0.45; u += 0.12) put(s, u, u + 0.025, 0.02, 0.045, 0, DOOR_H, C.black);
        break;
      case 'bunks':
        each([a, b2], (s, k) => (k ? [-0.6, -0.1, 0.4].forEach((u) => locker(s, u, C.olive)) : bunk(s)));
        if (closed[2] !== undefined) bunk(closed[2]);
        break;
      case 'armory':
        if (a >= 0) { put(a, -1, 1, 0, 0.1, 0.3, 1.9, C.wood); for (let k = 0; k < 8; k++) { const u = -0.88 + k * 0.24; put(a, u, u + 0.05, 0.1, 0.18, 0.45, 1.55, C.black); put(a, u - 0.03, u + 0.08, 0.1, 0.17, 0.45, 0.75, C.dark); } spot('work', a, 0, 0.7, 2, false); }
        if (b2 >= 0) { put(b2, -1, 0, 0.02, 0.7, 0, 0.45, C.olive, true); put(b2, -0.95, -0.1, 0.05, 0.6, 0.45, 0.9, C.olive); put(b2, 0.2, 0.95, 0.02, 0.7, 0, 0.5, C.olive, true); }
        break;
      case 'garage':
        if (a >= 0) { put(a, -1, 1, 0, 0.6, 0.82, 0.9, C.wood, true); for (const u of [-0.95, 0.85]) put(a, u, u + 0.1, 0.05, 0.55, 0, 0.82, C.steel); put(a, -0.9, 0.9, 0, 0.03, 1.2, 1.9, C.steel); for (let k = 0; k < 6; k++) put(a, -0.75 + k * 0.27, -0.68 + k * 0.27, 0.03, 0.06, 1.35, 1.6 + r(k) * 0.2, k % 2 ? C.red : C.black); put(a, -0.6, -0.2, 0.15, 0.45, 0.9, 1.12, C.red); spot('work', a, 0, 0.95, 2, false); }
        if (b2 >= 0) for (const u of [-0.75, -0.2, 0.35]) locker(b2, u, C.red);
        break;
      case 'council':
        if (a >= 0 && i === 0) { put(a, -0.4, 0.4, 0.8, 1.1, 0, 1.15, C.dark, true); spot('work', a, 0, 0.45, 0, false); put(a, -1.1, -1.06, 0.1, 0.14, 0, 2.3, C.gold); put(a, -1.06, -0.6, 0.11, 0.13, 1.5, 2.25, C.blue); put(a, -1.06, -0.6, 0.11, 0.131, 1.5, 1.8, C.yellow); }
        else tables('sit', C.dark, 4);
        break;
      case 'barn':
        if (a >= 0) { put(a, -1, 1, 0.02, 0.9, 0, 0.6, C.yellow, true); put(a, -0.8, 0.5, 0.05, 0.8, 0.6, 1.15, C.yellow); spot('work', a, 0, 1.25, 2, false); }
        if (b2 >= 0) { put(b2, -0.9, 0.9, 0.1, 0.5, 0.2, 0.5, C.wood, true); crates(b2); }
        break;
    }
  }

  // ---- moving about ---------------------------------------------------------------------------------

  /** Height of the floor or the stairs under a point close to `y`, or null. */
  private support(x: number, z: number, y: number): number | null {
    const c = this.cellAt(x, z), rel = y - this.b.y;
    if (c < 0) return null;
    if (c === this.stairs && this.top > 0) {
      const [cx, cz] = this.centre(c), [dx, dz] = DIR[this.stairSide], run = this.run();
      const v = run / 2 - (x - cx) * dx - (z - cz) * dz, u = (z - cz) * dx - (x - cx) * dz;
      const h = 1.5 * clamp((v - FIRST_STEP) / (run - LANDING - FIRST_STEP), 0, 1);
      let best: number | null = null;
      for (let k = 0; k < this.top; k++) {
        const s = k * FLOOR + (u < 0 ? h : FLOOR - h);
        if (Math.abs(s - rel) < STEP_UP && (best === null || Math.abs(s - rel) < Math.abs(best - rel)) && this.present(c, k)) best = s;
      }
      return best === null ? null : this.b.y + best;
    }
    const k = Math.round(rel / FLOOR);
    return Math.abs(k * FLOOR - rel) < STEP_UP * 1.6 && this.present(c, k) ? this.b.y + k * FLOOR : null;
  }

  /** Where a person moving to (x, z) from height `y` ends up standing; null when something is in the way. */
  static step(near: Interior[], x: number, z: number, y: number, ground: Ground): number | null {
    let floor: number | null = null, over = false;
    for (const i of near) {
      const c = i.cellAt(x, z), rel = y - i.b.y;
      const level = clamp(Math.floor((rel + 0.35) / FLOOR), 0, i.b.floors - 1);
      for (const s of i.floor(level).solids) if (x > s.x0 - RADIUS && x < s.x1 + RADIUS && z > s.z0 - RADIUS && z < s.z1 + RADIUS) return null;
      if (c < 0 || !i.planned(c, 0)) continue;
      // Rubble where the ground floor used to be.
      if (rel < 1 && !i.present(c, 0)) continue;
      over = true;
      floor = i.support(x, z, y);
    }
    if (over) return floor;
    const g = ground(x, z);
    return g > -0.9 && g - y < 1.3 && y - g < 1.6 ? g : null;
  }

  /** Waypoints between two spots, through doors and up the stairs; empty when there is no way. */
  route(from: { cell: number; floor: number }, to: { cell: number; floor: number }): [number, number, number][] {
    const start = from.floor * this.layer + from.cell, goal = to.floor * this.layer + to.cell;
    const back = new Map<number, number>([[start, -1]]), queue = [start];
    for (let k = 0; k < queue.length && !back.has(goal); k++) {
      const at = queue[k], c = at % this.layer, y = Math.floor(at / this.layer), f = this.floor(y);
      const visit = (n: number): void => { if (!back.has(n)) { back.set(n, at); queue.push(n); } };
      for (let s = 0; s < 4; s++) {
        const n = this.next(c, s), e = this.edge(f, c, y, s);
        if ((e === 0 || e === 2) && n !== this.stairs && c !== this.stairs && this.present(n, y)) visit(y * this.layer + n);
      }
      if (c === this.landing) for (const d of [-1, 1]) if (y + d >= 0 && y + d <= this.top && this.present(this.stairs, Math.min(y, y + d))) visit((y + d) * this.layer + c);
    }
    if (!back.has(goal)) return [];
    const nodes: number[] = [];
    for (let n = goal; n !== -1; n = back.get(n)!) nodes.unshift(n);
    const out: [number, number, number][] = [];
    const base = (n: number): number => this.b.y + Math.floor(n / this.layer) * FLOOR;
    nodes.forEach((n, k) => {
      const p = nodes[k - 1], [x, z] = this.centre(n % this.layer);
      if (k && Math.floor(p / this.layer) !== Math.floor(n / this.layer)) {
        const up = n > p, low = Math.min(base(n), base(p)), way = this.flights().map(([a, h, b]): [number, number, number] => [a, low + h, b]);
        out.push(...(up ? way : way.reverse()));
      } else if (k) { const [px, pz] = this.centre(p % this.layer); out.push([(x + px) / 2, base(n), (z + pz) / 2]); }
      out.push([x, base(n), z]);
    });
    return out;
  }
  private flights(): [number, number, number][] {
    const [cx, cz] = this.centre(this.stairs), [dx, dz] = DIR[this.stairSide], run = this.run(), q = 0.7;
    const p = (u: number, v: number, h: number): [number, number, number] => [cx + dx * (run / 2 - v) - dz * u, h, cz + dz * (run / 2 - v) + dx * u];
    return [p(-q, 0, 0), p(-q, FIRST_STEP, 0), p(-q, run - LANDING, 1.5), p(-q, run - LANDING / 2, 1.5), p(q, run - LANDING / 2, 1.5), p(q, run - LANDING, 1.5), p(q, FIRST_STEP, 3), p(q, 0, 3)];
  }

  /** Every place someone can be at, on all floors that can be reached. */
  spots(): Spot[] {
    if (!this.all) { this.all = []; for (let y = 0; y <= (this.stairs >= 0 ? this.top : 0); y++) this.all.push(...this.floor(y).spots); }
    return this.all;
  }
  private all: Spot[] | null = null;

  // ---- mesh ---------------------------------------------------------------------------------------

  write(m: MeshWriter, from: number, to: number): void {
    const { b, layer } = this;
    m.slot = b.slot; m.flags = 0;
    for (let y = Math.max(0, from); y <= Math.min(b.floors - 1, to); y++) {
      const f = this.floor(y);
      for (const p of f.pieces) {
        m.lamp = this.centre(p.cell);
        m.box(p.x0, p.y0, p.z0, p.x1, p.y1, p.z1, p.color, p.mat, p.y0 > b.y + y * FLOOR + 0.3);
      }
      m.lamp = null;
      const lo = b.y + y * FLOOR, hi = lo + FLOOR;
      for (const { cell, side, type } of f.panes) {
        const state = (b.glass[y * layer + cell] >> (side * 2)) & 3;
        if (!state) continue;
        const [cx, cz] = this.centre(cell), [dx, dz] = DIR[side], x = cell % this.nx, z = Math.floor(cell / this.nx);
        const px = cx + dx * (this.sx / 2 - 0.05), pz = cz + dz * (this.sz / 2 - 0.05), k = dx ? z : x;
        const ax = dx ? px : cx - this.sx / 2, bx = dx ? px : cx + this.sx / 2, az = dz ? pz : cz - this.sz / 2, bz = dz ? pz : cz + this.sz / 2;
        m.flags = state | type << 2;
        m.quad([ax, lo, az], [bx, lo, bz], [bx, hi, bz], [ax, hi, az], [dx, 0, dz], C.white, In.Pane, [k, y, k + 1, y + 1]);
        m.flags = 0;
      }
    }
  }
}

const cache = new WeakMap<Building, Interior>();
