import type { Building } from './buildings';
import type { MeshWriter } from './mesh';
import { clamp, hash, rand } from './math';
import { CELL } from './protocol';
import { bowedPlate, brokenSlab, carries, deflection, slabOpening, tornPlate, toss, type Box, type Move } from './wreck';

/*
 * Interiors are a pure function of the building: kind, seed and planned modules. Nothing is stored,
 * so every building of any size can be entered and always looks the same.
 */

export const INSET = 2.5;
export const FLOOR = 3;
const DIR = [[0, -1], [1, 0], [0, 1], [-1, 0]] as const;
const WALL = 0.07, OUTER = 0.18, DOOR = 0.52, DOOR_H = 2.15, FRONT_DOOR = 0.68, LANDING = 1.15, FIRST_STEP = 0.25, RADIUS = 0.26;
const STEP_UP = 0.62;

export const enum In { Plain = 12, Planks, Tiles, Pane, Screen, Lamp, Soft }

export type RoomKind =
  | 'corridor' | 'stairs' | 'hall' | 'living' | 'kitchen' | 'bedroom' | 'bath' | 'office' | 'meeting' | 'boss' | 'reception' | 'ward' | 'surgery'
  | 'class' | 'canteen' | 'shop' | 'dining' | 'storage' | 'machines' | 'control' | 'cell' | 'bunks' | 'armory' | 'garage' | 'council' | 'barn';

/** What an occupant does at a spot. */
export type Use = 'sleep' | 'sit' | 'work' | 'study' | 'eat' | 'stand' | 'browse' | 'cook' | 'wash' | 'bathe' | 'clean' | 'dishes' | 'read' | 'relax' | 'laundry' | 'plants';
export interface Spot { use: Use; x: number; y: number; z: number; heading: number; seated: boolean; floor: number; cell: number }
export interface Solid { x0: number; z0: number; x1: number; z1: number }
interface Room { kind: RoomKind; unit: number; cells: number[] }
interface Piece { x0: number; y0: number; z0: number; x1: number; y1: number; z1: number; color: number; mat: number; cell: number; /** Zero for the building itself. */ item: number; /** Window frame of this side, plus one. */ frame?: number }
interface Pane { cell: number; side: number; type: number }
/** Torn partition of a side, or the floor with side -1. */
interface Tear { cell: number; side: number; color: number }
/** Door leaf on its hinge; `unit` is the flat behind it, 0 for an ordinary room. */
export interface Leaf { cell: number; side: number; floor: number; x: number; z: number; half: number; height: number; depth: number; front: boolean; unit: number; open: number }
export interface Floor { room: Int16Array; rooms: Room[]; doors: Uint8Array; solids: Solid[]; pieces: Piece[]; panes: Pane[]; tears: Tear[]; spots: Spot[]; leaves: Leaf[] }

const rgb = (hex: number): number => ((hex & 255) << 16) | (hex & 0xff00) | (hex >> 16);
const C = {
  white: rgb(0xe8e6e0), wood: rgb(0x8a5f3c), dark: rgb(0x4a3426), pine: rgb(0xb98a5a), steel: rgb(0x9aa2a8), black: rgb(0x23262a), green: rgb(0x4f7a45), pot: rgb(0x9c5a3c),
  red: rgb(0xa83a32), blue: rgb(0x3f6a94), sheet: rgb(0xdfe6ea), screen: rgb(0x7fb4d8), lamp: rgb(0xfff2d8), board: rgb(0x2f4a3c), gold: rgb(0xc9a14e), concrete: rgb(0x9a9890),
  yellow: rgb(0xd0a437), olive: rgb(0x5d6844), beige: rgb(0xcdbb9c), cardboard: rgb(0xa88459), iron: rgb(0x3a3d42),
};
const FABRIC = [0x7d4b43, 0x3f5f73, 0x5e6b4c, 0x8a7350, 0x5b4a6b, 0x9a9488].map(rgb);
const PAPER = [0xd8cbb0, 0xc3cdbf, 0xcfd3d8, 0xdcc6b6, 0xc9c2cf, 0xe0dccf].map(rgb);
const GOODS = [0xc94f3d, 0xe0b040, 0x4f8f56, 0x3d78a8, 0xe6e2d6, 0xa65f9c, 0xd98236].map(rgb);

/** Civilian housing finish profiles, used by both genuine interiors and the
 * cheap view through windows. The underlying room plan, doors and stairs
 * stay unchanged. Colours are stable for a building regardless of damage. */
interface HomeDecor { paper: readonly number[]; fabric: readonly number[]; wood: number; pine: number; accent: number; detail: number }
const HOUSE_PLAN:readonly (readonly number[])[]=[[0,1,1,1],[0,1,1,2],[0,2,1,2],[1,2,2,3],[1,2,2,5],[1,2,2,9],[2,2,2,12],[1,3,3,5],[1,3,2,7],[2,2,2,16],[2,2,2,18],[2,2,2,14]];
const HOUSE_DECOR: Record<number, HomeDecor> = Object.fromEntries([
  // cottage, duplex, townhome, brick walk-up, 5-, 9-, 12-storey panel blocks
  [[0,3],[2,3],0x856445,0xc59d70,0x66834f,0],
  [[0,5],[0,3],0x855740,0xc5a47f,0xa36e57,1],
  [[3,5],[1,5],0x79634c,0xba9c77,0x56798c,2],
  [[0,3],[0,4],0x80533a,0xba875d,0xa15b44,3],
  [[0,1],[3,5],0x856344,0xc2a076,0x797d52,4],
  [[1,2],[1,2],0x6e6050,0xb6a78c,0x5b8188,5],
  [[2,5],[1,4],0x67666b,0xac9a87,0x586d9b,6],
  [[1,3],[2,3],0x776045,0xc4a476,0x567d56,7],
  // contemporary courtyard, tower, point tower and premium complex
  [[2,5],[1,5],0x68686c,0xc4b7a4,0x457586,8],
  [[2,4],[4,5],0x5e5964,0xc4b2aa,0x887795,9],
  [[1,5],[2,5],0x555e62,0xb7b9ad,0x638777,10],
  [[4,5],[4,0],0x66565e,0xcebdad,0xa17a5d,11],
].map(([paper,fabric,wood,pine,accent,detail],i)=>[30+i,{paper,fabric,wood:rgb(wood as number),pine:rgb(pine as number),accent:rgb(accent as number),detail}]) as [number,HomeDecor][]);

/** Rooms of a floor in the order they are handed out; the number is the width in modules. */
type Program = [RoomKind, number][];
interface Layout { ground: Program; upper: Program; homes?: boolean }
const OFFICES: Program = [['office', 2], ['meeting', 1], ['office', 2], ['kitchen', 1], ['office', 2], ['bath', 1]];
const LAYOUTS: Record<number, Layout> = {
  0: { ground: [['hall', 1], ['living', 1], ['kitchen', 1], ['bath', 1]], upper: [['hall', 1], ['bedroom', 1], ['bath', 1], ['bedroom', 1]] },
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
  25: { ground: [['reception',1],['hall',2],['office',1]], upper: OFFICES },
  26: { ground: [['storage',3],['garage',2],['office',1]], upper: OFFICES },
  27: { ground: [['garage',4],['storage',2],['machines',2]], upper: OFFICES },
  28: { ground: [['garage',3],['reception',2],['office',1]], upper: OFFICES },
};
const FALLBACK: Layout = { ground: OFFICES, upper: OFFICES };
const TILED = new Set<RoomKind>(['bath', 'kitchen', 'surgery', 'ward', 'corridor', 'shop', 'canteen', 'reception', 'cell']);
const BARE = new Set<RoomKind>(['machines', 'storage', 'garage', 'armory', 'barn', 'stairs', 'control']);

const CURTAINED = new Set<RoomKind>(['living', 'bedroom', 'boss']);
/** Rooms with a light ceiling of square tiles; a blast brings it down, plastered concrete stays. */
const SUSPENDED = new Set<RoomKind>(['office', 'meeting', 'reception', 'class', 'canteen', 'shop', 'ward', 'council', 'corridor']);
const REAL = 7;
/** Furniture seen from the street: 1 sofa or bed, 2 desk, 3 shelves, 4 machine. */
const LOOK: Partial<Record<RoomKind, number>> = {
  living: 1, bedroom: 1, ward: 1, bunks: 1, cell: 1, office: 2, meeting: 2, boss: 2, reception: 2, class: 2, canteen: 2, dining: 2, council: 2, control: 2,
  kitchen: 3, shop: 3, storage: 3, armory: 3, machines: 4, garage: 4,
};

/** Height a person can stand at, or null where there is nothing under the feet. */
export type Ground = (x: number, z: number) => number;

/** Marks a thing that is not in the room at the moment. */
const GONE: Move = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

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
  private readonly outlines: (Floor | undefined)[] = [];
  // Per-instance caches are valid for an immutable renderer Building snapshot.
  private readonly neighbours: Int32Array;
  private edgeBits?: Uint8Array;
  private damagedBits?: Uint8Array;
  private exposedBits?: Uint8Array;

  constructor(readonly b: Building) {
    this.nx = b.w * 2; this.nz = b.d * 2; this.layer = this.nx * this.nz;
    this.sx = (b.w * CELL - 2 * INSET) / this.nx; this.sz = (b.d * CELL - 2 * INSET) / this.nz;
    this.x0 = b.x * CELL + INSET; this.z0 = b.z * CELL + INSET;
    this.neighbours = new Int32Array(this.layer * 4);
    for (let c=0; c<this.layer; c++) for(let side=0;side<4;side++) {
      const x=c%this.nx+DIR[side][0], z=Math.floor(c/this.nx)+DIR[side][1];
      this.neighbours[c*4+side] = x<0 || z<0 || x>=this.nx || z>=this.nz ? -1 : z*this.nx+x;
    }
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
    if (c>=0 && c<this.layer) return this.neighbours[c*4+side];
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

  private readonly classFronts=new Map<number,{cell:number;side:number}>();
  /** Select one board wall for a whole classroom before placing any furniture.
   * Prefer the end of the longer axis, solid partitions, never windows or doors. */
  classroomFront(c:number,y:number):{cell:number;side:number}|null {
    const f=this.outline(y),rid=f.room[c],room=f.rooms[rid];if(!room||room.kind!=='class')return null;
    const key=y*this.layer+room.cells[0],known=this.classFronts.get(key);if(known)return known;
    const centres=room.cells.map(c=>this.centre(c));
    const mx=centres.reduce((n,p)=>n+p[0],0)/centres.length,mz=centres.reduce((n,p)=>n+p[1],0)/centres.length;
    const wx=Math.max(...centres.map(p=>p[0]))-Math.min(...centres.map(p=>p[0]))+this.sx;
    const wz=Math.max(...centres.map(p=>p[1]))-Math.min(...centres.map(p=>p[1]))+this.sz;
    let best:{cell:number;side:number}|null=null,score=-Infinity;
    for(const j of room.cells)if(this.present(j,y))for(let side=0;side<4;side++){
      if(this.edge(f,j,y,side)!==1||this.wallDamage(j,y,side)==='fall')continue;
      const [dx,dz]=DIR[side],[x,z]=this.centre(j);
      const projection=(x-mx)*dx+(z-mz)*dz;
      const lateral=Math.abs((x-mx)*dz-(z-mz)*dx);
      // A board belongs at the end of the classroom, not midway along its side.
      const value=projection*3+(dx?wx:wz)*.65-lateral*.55;
      if(value>score){score=value;best={cell:j,side};}
    }
    // Rare narrow plans have no uninterrupted partition. A freestanding board
    // by a solid exterior bay still uses the same classroom orientation.
    if(!best){const j=room.cells.find(j=>this.present(j,y));if(j===undefined)return null;
      const side=[0,1,2,3].find(s=>this.edge(f,j,y,s)===3)??0;best={cell:j,side};}
    this.classFronts.set(key,best);return best;
  }

  private plan(y: number): Floor {
    const f = this.outline(y);
    for (let c = 0; c < this.layer; c++) if (this.present(c, y)) {
      this.walls(f, c, y); this.tuck(f, c, y);
      const solid = f.solids.length;
      this.furnish(f, c, y);
      // What lies about on the floor can be climbed over.
      if (this.mess(c, y) > 1 || this.holed(c,y)) f.solids.length = solid;
    }
    return f;
  }

  // ---- damage -------------------------------------------------------------------------------------

  private scar(c: number, y: number): number { return this.present(c, y) ? this.b.scars[y * this.layer + c] : 0; }
  /** 0 tidy to 3 everything thrown about. */
  mess(c: number, y: number): number { return this.scar(c, y) & 3; }
  /** Only walls on the original perimeter can be breached. */
  breached(c: number, y: number, side: number): boolean {
    const n = this.next(c, side);
    return !this.planned(n, y) && (this.scar(c, y) >> (2 + side) & 1) === 1;
  }
  blown(c: number, y: number, side: number): boolean {
    const pane = (this.b.glass[y * this.layer + c] >> (side * 2)) & 3;
    return pane !== 3 && this.mess(c, y) === 3 && (pane === 2 || this.charred(c, y));
  }
  /** Share of the rubbish that has been carried away. */
  private swept(c: number, y: number): number { const w = this.b.works; return w ? (w[y * this.layer + c] & 128 ? 1 : 0) : this.b.cleared ?? 0; }
  /** Rooms with walls all round and no broken window can be furnished again; cracked panes do not matter. */
  private furnishable(f: Floor, y: number): boolean[] {
    const good = f.rooms.map(() => true);
    for (let c = 0; c < this.layer; c++) if (f.room[c] >= 0) {
      const k = y * this.layer + c;
      if (!this.present(c, y) || this.scar(c, y) > 3 && (this.scar(c, y) & 252) !== 0 || this.slab(c, y) > 0 ||
        [0, 1, 2, 3].some((s) => this.lost(c, y, s) || !this.planned(this.next(c, s), y) && ((this.b.glass[k] >> (s * 2)) & 3) === 2)) good[f.room[c]] = false;
    }
    return good;
  }
  charred(c: number, y: number): boolean {
    const k = y * this.layer + c;
    return !((this.b.works?.[k] ?? 0) & 7) && this.mess(c, y) === 3 && ((this.b.scars[k] & 60) !== 0 || (this.b.modules[k] & 6) !== 0);
  }
  // One state per horizontal span, including stepped and flat roofs.
  // A column transfers load vertically; sound adjacent spans can bridge one gap.
  private spans?: Uint8Array;
  slab(c: number, y: number): number {
    if (c < 0 || y < 1 || y > this.b.floors || (c === this.stairs && y <= this.top)) return 0;
    if (!this.spans) {
      const spans = this.spans = new Uint8Array((this.b.floors+1)*this.layer);
      const bearing = new Float32Array(this.layer).fill(1);
      const local = new Float32Array(this.layer);
      for (let level=0;level<this.b.floors;level++) {
        for (let j=0;j<this.layer;j++) {
          const idx=level*this.layer+j, v=this.b.modules[idx], s=this.b.scars[idx];
          const wear=(v>>1)&3, width=(v>>3)&15;
          const capacity=width===15 ? 0 : 1-wear*.18-((s & 64) ? .23 : 0)-((s & 60) ? .16 : 0);
          local[j]=this.present(j,level) ? Math.max(0,capacity)*bearing[j] : 0;
        }
        for (let j=0;j<this.layer;j++) {
          if (!this.present(j,level)) { bearing[j]=1; continue; }
          let sides=0;
          for (let s=0;s<4;s++) sides+=local[this.next(j,s)]||0;
          const strength=Math.min(1,local[j]+sides*.13);
          bearing[j]=Math.min(1,strength*1.36);
          const index=(level+1)*this.layer+j;
          const roof=!this.planned(j,level+1);
          const stress=1-strength+(roof ? .09 : 0);
          // Floors sag here; whole bays that give way are taken out by the core.
          if (stress>.45) spans[index]=1;
        }
      }
    }
    const index=y*this.layer+c, span=this.spans[index];
    if(span&4) return span&3;
    // Cache the final edge decision, not just the supporting span stress.
    const state=(this.present(c,y)||this.present(c,y-1))&&this.edgeMask(c,y)?3:span;
    this.spans[index]=state|4;
    return state;
  }
  /** Sides on which the floor of level `y` has broken away from this module. */
  private edgeMask(c: number, y: number): number {
    const cache = this.edgeBits ??= new Uint8Array((this.b.floors+1)*this.layer);
    const key=y*this.layer+c, known=cache[key];
    if(known) return known-1;
    let bits=0;
    for(let s=0;s<4;s++) {
      const n=this.next(c,s);
      if((this.planned(n,y)||this.planned(n,y-1))&&!this.present(n,y)&&!this.present(n,y-1)) bits|=1<<s;
    }
    cache[key]=bits+1;
    return bits;
  }
  private edges(c: number, y: number): boolean[] {
    const bits=this.edgeMask(c,y);
    return [!!(bits&1),!!(bits&2),!!(bits&4),!!(bits&8)];
  }
  private lost(c: number, y: number, side: number): boolean { const n=this.next(c,side); return this.planned(n,y) && !this.present(n,y); }
  private holed(c:number,y:number):boolean { return this.slab(c,y)===2; }

  /** Height of whatever catches a thing dropped at this point: the floor, its sagging middle or a storey below the broken edge. */
  land(c: number, y: number, x: number, z: number): number {
    const [cx, cz] = this.centre(c);
    for (; y > 0; y--) {
      if (!this.present(c, y) && !this.present(c, y - 1)) continue;
      const slab = this.slab(c, y), top = this.b.y + y * FLOOR;
      if (slab === 1) return top - .29 * deflection((x - cx) * 2 / this.sx, (z - cz) * 2 / this.sz);
      if (slab !== 3 || carries(this.sx, this.sz, this.edges(c, y), hash(this.b.seed + c * 31 + y), x - cx, z - cz)) return top;
    }
    return this.b.y;
  }

  /** The lamp on a ceiling that has not come down. */
  private fixture(c: number, y: number): boolean {
    return this.mess(c, y) < 2 && !this.slab(c, y + 1) && (c !== this.stairs || y >= this.top) && (this.present(c, y + 1) || !this.planned(c, y + 1));
  }
  /** Electricians hang a bulb on a wire until the ceiling is repaired. */
  private bulb(c: number, y: number): boolean { return this.present(c, y) && !this.fixture(c, y) && ((this.b.works?.[y * this.layer + c] ?? 0) & 8) !== 0; }

  private lights = new Map<number, { lamp: [number, number]; flags: number }>();
  /** The lamp a room gets its light from; a dark one is lit through its open sides by the nearest neighbour. */
  private lighting(c: number, y: number): { lamp: [number, number]; flags: number } {
    const key = y * this.layer + c, known = this.lights.get(key);
    if (known) return known;
    const f = this.outline(y), back = new Set([c]), damaged = this.wrecked(c, y);
    let from = -1, ring = [c];
    for (let far = 0; far < 4 && from < 0 && ring.length; far++) {
      from = ring.find((k) => !this.wrecked(k, y) || this.fixture(k, y) || this.bulb(k, y)) ?? -1;
      ring = ring.flatMap((k) => [0, 1, 2, 3].filter((s) => {
        const n = this.next(k, s);
        return n >= 0 && !back.has(n) && this.present(n, y) && (this.edge(f, k, y, s) !== 1 || ['tear', 'fall'].includes(this.wallDamage(k, y, s))) && !!back.add(n);
      }).map((s) => this.next(k, s)));
    }
    const found = { lamp: this.centre(from < 0 ? c : from) as [number, number], flags: damaged ? (from < 0 ? 8 : 72) : 0 };
    this.lights.set(key, found);
    return found;
  }

  /** No lamp of its own and none next door: its windows stay dark. */
  unlit(c: number, y: number): boolean { return this.present(c, y) && this.lighting(c, y).flags === 8; }

  // Both rooms must agree about a shared partition.
  wallDamage(c:number,y:number,side:number): 'intact'|'bow'|'tear'|'fall' {
    const n=this.next(c,side), external=!this.planned(n,y);
    const failed=(j:number)=>((this.b.modules[y*this.layer+j]>>3)&15)===15;
    if (external) {
      if (!this.breached(c,y,side)) return 'intact';
      if (failed(c)) return 'fall';
      const width=(this.b.modules[y*this.layer+c]>>3)&15;
      return width<12 && rand(this.b.seed+c*73+y*373+side*11)<.36 ? 'bow':'tear';
    }
    if (!this.present(n,y)) return rand(this.b.seed+c*211+y*89+side*13)<.5 ? 'tear' : 'fall';
    if (this.holed(c,y) && this.holed(n,y) || failed(c) && failed(n)) return 'fall';
    if (!((this.scar(c,y)|this.scar(n,y))&64) && !this.holed(c,y) && !this.holed(n,y)) return 'intact';
    const roll=rand(this.b.seed+Math.min(c,n)*137+y*97+side%2);
    return roll<.39 ? 'bow' : roll<.77 ? 'tear':'fall';
  }
  private wrecked(c: number, y: number): boolean {
    if(!this.present(c,y)) return false;
    const cache=this.damagedBits ??= new Uint8Array(this.b.floors*this.layer), key=y*this.layer+c;
    if(cache[key]) return cache[key]===2;
    const scar=this.scar(c,y);
    let damaged=(scar&2)!==0 || scar>3 || this.slab(c,y)>0 || this.slab(c,y+1)>0;
    if(!damaged) for(let s=0;s<4;s++) if(this.breached(c,y,s)||this.lost(c,y,s)){damaged=true;break;}
    cache[key]=damaged?2:1;
    return damaged;
  }
  /** Whether the real room has to be drawn although nobody is close: it can be seen through holes and empty frames. */
  exposed(c: number, y: number): boolean {
    if (!this.present(c, y)) return false;
    const cache=this.exposedBits ??= new Uint8Array(this.b.floors*this.layer), key=y*this.layer+c;
    if(cache[key]) return cache[key]===2;
    let exposed=this.wrecked(c,y);
    if(!exposed){
      const f=this.outline(y);
      for(let s=0;s<4;s++){
        const n=this.next(c,s);
        if(n>=0&&this.wrecked(n,y)&&(this.edge(f,c,y,s)!==1||(this.scar(n,y)&64)!==0)){exposed=true;break;}
      }
    }
    cache[key]=exposed?2:1;
    return exposed;
  }

  /** Outer walls by the staircase have no windows: the flights would cross them. */
  blank(c: number, y: number): boolean { return c === this.stairs && y <= this.top; }

  /** What the facade shows behind a window, packed for the shader; cheap, needs no furniture. */
  behind(c: number, y: number, side: number): number {
    const f = this.outline(y), room = f.room[c], kind = f.rooms[room]?.kind;
    if (!kind) return 0;
    const cloth = this.windowType(y, side) === 0 && CURTAINED.has(kind) ? 1 + this.clothIndex(room) : 0;
    const paint = BARE.has(kind) ? 6 : TILED.has(kind) ? 7 : this.paper(room, y);
    return (BARE.has(kind) ? 2 : TILED.has(kind) ? 1 : 0) | paint << 2 | cloth << 5 | Math.min(15, side % 2 ? this.nz : this.nx) << 8 | (this.exposed(c, y) ? REAL : LOOK[kind] ?? 0) << 12;
  }
  private decor(): HomeDecor | undefined {
    const b=this.b,p=HOUSE_PLAN[b.kind-30];
    // Preserve old custom catalogue entries, even if their numeric ID is new.
    return p&&b.style===p[0]&&b.w===p[1]&&b.d===p[2]&&b.floors<=p[3]?HOUSE_DECOR[b.kind]:undefined;
  }
  private clothIndex(room: number): number {
    const h=hash(this.b.seed+room),d=this.decor();
    return d ? d.fabric[h%d.fabric.length] : h%FABRIC.length;
  }
  private paper(room: number, y: number): number {
    const h=hash(this.b.seed+room*7+y*131),d=this.decor();
    return d ? d.paper[h%d.paper.length] : h%PAPER.length;
  }

  /** Rooms and doors of a floor, without walls and furniture. */
  private outline(y: number): Floor {
    const known = this.outlines[y];
    if (known) return known;
    const { b, layer } = this;
    const f: Floor = { room: new Int16Array(layer).fill(-1), rooms: [], doors: new Uint8Array(layer), solids: [], pieces: [], panes: [], tears: [], spots: [], leaves: [] };
    const layout = LAYOUTS[b.style] ?? LAYOUTS[b.kind] ?? FALLBACK;
    const program:Program = this.b.style===0&&this.b.floors===1?[['living',1],['bedroom',1],['kitchen',1],['bath',1]]:
      this.decor()&&b.style===0?(y?[['bedroom',1],['bath',1],['bedroom',1]]:[['living',1],['kitchen',1],['bath',1],['bedroom',1]]):y ? layout.upper : layout.ground;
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
    return (this.outlines[y] = f);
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
    f.pieces.push({ ...box, y0: base + h0, y1: base + h1, color, mat, cell: c, item: 0 });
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

  /** Whether the original room plan puts any partition or exterior wall here.
   * Shared open-plan spans must not acquire a wall at a different visual LOD. */
  plannedWall(c: number, y: number, side: number): boolean {
    return this.planned(c, y) && this.edge(this.outline(y), c, y, side) !== 0;
  }

  windowType(y: number, side: number): number {
    const s = this.b.style;
    return s === 5 ? 1 : (s === 3 || s === 4) && y === 0 && side === this.b.side ? 2 : 0;
  }

  /** Glass from floor to ceiling instead of masonry. */
  glazed(y: number, side: number): boolean { return this.windowType(y, side) === 1; }

  /** Window of an outer wall as a part of its half-width and half-height, null where there is none. */
  opening(c: number, y: number, side: number): { x: number; y0: number; y1: number } | null {
    if (this.blank(c, y) || y === 0 && c === this.entry && side === this.b.side) return null;
    const [x, lo, hi] = [[0.52, 0.9, 2.46], [0.94, 0.15, 2.79], [0.88, 0.36, 2.28]][this.windowType(y, side)];
    return { x, y0: 2 * lo / FLOOR - 1, y1: 2 * hi / FLOOR - 1 };
  }

  private makeLeaf(f: Floor,c: number,y: number,s: number,front: boolean): Leaf {
    const [cx,cz]=this.centre(c),[dx,dz]=DIR[s],n=this.next(c,s),a=f.rooms[f.room[c]].unit,q=front?-1:f.rooms[f.room[n]]?.unit??-1;
    const unit=this.homes()&&a!==q?Math.max(a,q,0):0;
    return {cell:c,side:s,floor:y,x:cx+dx*(dx?this.sx:this.sz)/2,z:cz+dz*(dx?this.sx:this.sz)/2,
      half:front?FRONT_DOOR:DOOR,height:front?2.3:DOOR_H,depth:front?OUTER:WALL,front,unit,open:0};
  }

  private walls(f: Floor, c: number, y: number): void {
    const kind = f.rooms[f.room[c]].kind;
    const paint = BARE.has(kind) ? C.concrete : TILED.has(kind) ? C.white : PAPER[this.paper(f.room[c], y)];
    for (let s = 0; s < 4; s++) {
      const e = this.edge(f, c, y, s), half = (s % 2 ? this.sz : this.sx) / 2;
      const wall = (u0: number, u1: number, h0: number, h1: number, t: number, solid: boolean): void => this.put(f, c, y, s, Math.min(u0, u1) - 0.006, Math.max(u0, u1) + 0.006, e > 2 ? 0.02 : 0, t, h0, h1, paint, In.Plain, solid);
      if (e === 0) continue;
      const damage = this.wallDamage(c,y,s);
      if (damage !== 'intact') {
        if (damage === 'bow') {
          // Keep the bent panel solid. Five slices follow its bowed footprint.
          const [mx,mz]=this.centre(c), [dx,dz]=DIR[s];
          const offset=(dx ? this.sx : this.sz)/2;
          for (let j=-2;j<=2;j++) {
            const u=j*half*.4, depth=offset-(e>2 ? .5 : s<2 ? .32 : -.32)*deflection(j*.4,0);
            const x=mx+dx*depth-dz*u, z=mz+dz*depth+dx*u;
            const rx=dx ? .15 : half*.2, rz=dz ? .15 : half*.2;
            f.solids.push({x0:x-rx,x1:x+rx,z0:z-rz,z1:z+rz});
          }
        }
        if (e<3) f.tears.push({cell:c,side:s,color:paint});
        continue;
      }
      if (e === 1) wall(-half, half, 0, FLOOR, WALL, true);
      else if (e === 3 && this.blank(c, y)) wall(-half, half, 0, FLOOR, WALL, true);
      else if (e === 3) {
        const type = this.windowType(y, s), w = half * [0.52, 0.94, 0.88][type], [lo, hi] = [[0.9, 2.46], [0.15, 2.79], [0.36, 2.28]][type];
        wall(-half, half, 0, lo, OUTER, true); wall(-half, half, hi, FLOOR, OUTER, false);
        wall(-half, -w, lo, hi, OUTER, false); wall(w, half, lo, hi, OUTER, false);
        if (this.blown(c, y, s)) continue;
        f.panes.push({ cell: c, side: s, type });
        const frame = type === 1 ? C.steel : C.white, first = f.pieces.length;
        for (const k of [-1, 1]) this.put(f, c, y, s, k * (w - 0.05), k * w, 0.06, 0.12, lo + 0.05, hi - 0.05, frame);
        for (const h of [lo, hi - 0.05]) this.put(f, c, y, s, -w, w, 0.06, 0.12, h, h + 0.05, frame);
        if (type !== 2) this.put(f, c, y, s, -0.025, 0.025, 0.06, 0.12, lo + 0.05, hi - 0.05, frame);
        for (let k = first; k < f.pieces.length; k++) f.pieces[k].frame = s + 1;
        if (type === 0) {
          this.put(f, c, y, s, -w - 0.08, w + 0.08, OUTER, OUTER + 0.1, lo - 0.05, lo, C.white);
          if (CURTAINED.has(kind)) {
            const cloth = FABRIC[this.clothIndex(f.room[c])];
            for (const k of [-1, 1]) for (let q = 0; q < 4; q++) this.put(f, c, y, s, k * (w + 0.12 - q * 0.07), k * (w + 0.05 - q * 0.07), OUTER + 0.01, OUTER + (q % 2 ? 0.05 : 0.08), 1, 2.6, cloth);
            this.put(f, c, y, s, -w - 0.2, w + 0.2, OUTER + 0.02, OUTER + 0.05, 2.6, 2.63, C.steel);
          } else this.put(f, c, y, s, -w * 0.7, w * 0.7, OUTER, OUTER + 0.09, 0.15, 0.7, C.white);
        }
      } else {
        const d = e === 4 ? FRONT_DOOR : DOOR, h = e === 4 ? 2.3 : DOOR_H, t = e === 4 ? OUTER : WALL;
        wall(-half, -d, 0, FLOOR, t, true); wall(d, half, 0, FLOOR, t, true); wall(-d, d, h, FLOOR, t, false);
        // Lining of the opening and the trim around it.
        const trim = e === 4 ? C.dark : C.wood;
        for (const k of [-1, 1]) { this.put(f, c, y, s, k * (d - 0.03), k * (d + 0.02), e === 4 ? 0.02 : 0, t, 0, h, trim); this.put(f, c, y, s, k * (d - 0.03), k * (d + 0.06), t - 0.02, t + 0.015, 0, h, trim); }
        this.put(f, c, y, s, -d, d, e === 4 ? 0.02 : 0, t, h - 0.03, h + 0.02, trim); this.put(f, c, y, s, -d - 0.06, d + 0.06, t - 0.02, t + 0.015, h - 0.031, h + 0.06, trim);
        // One side of the opening owns the leaf; `writeLeaves` draws it as far open as it is.
        if (e === 4 || s < 2) f.leaves.push(this.makeLeaf(f,c,y,s,e===4));
      }
    }
    const [cx, cz] = this.centre(c), base = this.b.y + y * FLOOR;
    const light = SUSPENDED.has(kind);
    if (c === this.stairs && y <= this.top) this.steps(f, y);
    else if (this.slab(c, y)) f.tears.push({ cell: c, side: -1, color: C.concrete });
    else {
      const mat = TILED.has(kind) ? In.Tiles : BARE.has(kind) ? In.Plain : In.Planks;
      f.pieces.push({ x0: cx - this.sx / 2, x1: cx + this.sx / 2, z0: cz - this.sz / 2, z1: cz + this.sz / 2, y0: base - 0.02, y1: base + 0.02, color: BARE.has(kind) ? C.concrete : TILED.has(kind) ? C.beige : C.pine, mat, cell: c, item: 0 });
    }
    if (!this.present(c,y+1) && this.slab(c,y+1)) f.tears.push({cell:c,side:-2,color:C.concrete});
    if (!this.slab(c, y + 1) && (c !== this.stairs || y >= this.top) && (this.present(c, y + 1) || !this.planned(c, y + 1))) {
      f.pieces.push({ x0: cx - this.sx / 2, x1: cx + this.sx / 2, z0: cz - this.sz / 2, z1: cz + this.sz / 2, y0: base + (light && this.mess(c, y) > 1 ? 2.95 : 2.88), y1: base + 2.96, color: light && this.mess(c, y) > 1 ? C.concrete : C.white, mat: light && this.mess(c, y) < 2 ? In.Tiles : In.Plain, cell: c, item: 0 });
      if (this.mess(c, y) < 2) f.pieces.push({ x0: cx - 0.3, x1: cx + 0.3, z0: cz - 0.3, z1: cz + 0.3, y0: base + 2.8, y1: base + 2.88, color: C.lamp, mat: In.Lamp, cell: c, item: 0 });
    }
  }

  /** Keeps floors and wall ends behind the outer shell. */
  private tuck(f: Floor, c: number, y: number): void {
    const [cx, cz] = this.centre(c), hx = this.sx / 2 - 0.02, hz = this.sz / 2 - 0.02;
    for (let s = 0; s < 4; s++) if (this.edge(f, c, y, s) >= 3) for (const p of f.pieces) if (p.cell === c) {
      if (s === 0) p.z0 = Math.max(p.z0, cz - hz); else if (s === 2) p.z1 = Math.min(p.z1, cz + hz);
      else if (s === 1) p.x1 = Math.min(p.x1, cx + hx); else p.x0 = Math.max(p.x0, cx - hx);
    }
  }

  private run(): number { return this.stairSide % 2 ? this.sx : this.sz; }
  /** A staircase joins two actual room tiles, not just two planned ones. */
  private stairFlight(y:number):boolean {
    return y>=0&&y<this.top&&this.present(this.stairs,y)&&this.present(this.stairs,y+1);
  }
  /** Two flights around a middle rail: up on the left, turn at the back, up on the right. */
  private steps(f: Floor, y: number): void {
    const s = this.stairSide, c = this.stairs, run = this.run(), half = (s % 2 ? this.sz : this.sx) / 2 - WALL, n = 8, flight = run - LANDING - FIRST_STEP;
    if (this.stairFlight(y)) {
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
    const decor=this.decor();
    const finish=(color:number):number=>!decor?color:color===C.wood?decor.wood:color===C.pine?decor.pine:color;
    const edges = [0, 1, 2, 3].map((s) => this.edge(f, c, y, s));
    const order = [0, 1, 2, 3].sort((a, b) => ((a + seed) % 4) - ((b + seed) % 4));
    // Tall things belong to inner walls, low ones may also stand under a window.
    const inner = order.filter((s) => edges[s] === 1), outer = order.filter((s) => edges[s] === 3), walls = [...inner, ...outer];
    const [cx, cz] = this.centre(c), base = this.b.y + y * FLOOR + 0.02;
    const at = (s: number): number => (edges[s] === 3 ? OUTER + 0.13 : WALL + 0.01);
    const len = (s: number): number => (s % 2 ? this.sz : this.sx) / 2;
    const put = (s: number, u0: number, u1: number, v0: number, v1: number, h0: number, h1: number, color: number, solid = false, mat = In.Plain as number): void =>
      this.put(f, c, y, s, u0, u1, at(s) + v0, at(s) + v1, h0, h1, finish(color), mat, solid);
    const soft = (s: number, u0: number, u1: number, v0: number, v1: number, h0: number, h1: number, color: number, solid = false): void => put(s, u0, u1, v0, v1, h0, h1, color, solid, In.Soft);
    /** Spot in the frame of a wall; `turn` 0 looks into the room, 2 at the wall. */
    const spot = (use: Use, s: number, u: number, v: number, turn: number, seated: boolean, lift = 0): void => {
      const [dx, dz] = DIR[s], h = len((s + 1) % 4) - at(s) - v;
      const d = DIR[(s + 2 + turn) % 4];
      f.spots.push({ use, x: cx + dx * h - dz * u, z: cz + dz * h + dx * u, y: base + lift, heading: Math.atan2(d[0], d[1]), seated, floor: y, cell: c });
    };

    // Ways through the room that have to stay clear: from the middle to every opening.
    const lanes: Solid[] = [{ x0: cx - 0.33, z0: cz - 0.33, x1: cx + 0.33, z1: cz + 0.33 }];
    for (let s = 0; s < 4; s++) if (edges[s] !== 1 && edges[s] !== 3) {
      const [dx, dz] = DIR[s], stairs = this.next(c, s) === this.stairs, w = stairs ? 9 : 0.4, from = stairs ? 0.35 : 0;
      const box = { x0: cx + (dx ? Math.min(dx * from, dx * this.sx / 2) : -Math.min(w, this.sx / 2)), x1: cx + (dx ? Math.max(dx * from, dx * this.sx / 2) : Math.min(w, this.sx / 2)),
        z0: cz + (dz ? Math.min(dz * from, dz * this.sz / 2) : -Math.min(w, this.sz / 2)), z1: cz + (dz ? Math.max(dz * from, dz * this.sz / 2) : Math.min(w, this.sz / 2)) };
      lanes.push(box);
    }
    const shell = f.pieces.filter((p) => p.cell === c && p.y1 > base + 0.03);
    let made = 0;
    /** Adds a piece of furniture as a whole, or not at all when it would touch something. */
    const fit = (draw: () => void): boolean => {
      const [p, q, k] = [f.pieces.length, f.solids.length, f.spots.length], e = 0.012;
      draw();
      const mine = f.pieces.slice(p), others = [...shell, ...f.pieces.slice(0, p).filter((o) => o.cell === c && o.item)];
      const clash = mine.some((m) => m.x0 < cx - this.sx / 2 || m.x1 > cx + this.sx / 2 || m.z0 < cz - this.sz / 2 || m.z1 > cz + this.sz / 2 ||
        others.some((o) => m.x0 < o.x1 - e && m.x1 > o.x0 + e && m.z0 < o.z1 - e && m.z1 > o.z0 + e && m.y0 < o.y1 - e && m.y1 > o.y0 + e)) ||
        f.solids.slice(q).some((m) => lanes.some((o) => m.x0 < o.x1 && m.x1 > o.x0 && m.z0 < o.z1 && m.z1 > o.z0));
      if (clash) { f.pieces.length = p; f.solids.length = q; f.spots.length = k; return false; }
      const id = c * 64 + ++made;
      for (const m of mine) m.item = id;
      return true;
    };
    /** Tries the walls in turn, each at a few positions, until the thing fits. */
    const place = (sides: number[], draw: (s: number, u: number) => void, shifts = [0, 0.3, -0.3, 0.6, -0.6]): boolean => {
      for (const s of sides) for (const u of shifts) if (fit(() => draw(s, u))) return true;
      return false;
    };
    const all = (sides: number[], draw: (s: number, u: number) => void): void => { for (const s of sides) place([s], draw); };

    // Extra civilian retail/medical furniture reuses actual collision and
    // fitting lanes. Keep legacy distressed room fixtures byte-for-byte;
    // their repair/damage programme continues to use the existing inventory.
    const civic=this.b.integrity>=.99&&this.fit(c,y)&&!this.b.scars.some(v=>v>1)&&this.b.style===this.b.kind;
    const publicRooms=civic&&this.b.kind>=12&&this.b.kind<=16;
    const publicNotice=(s:number,u:number):void=>{
      // Low-profile wall-mounted notice board. Fit rejects doors, existing
      // furniture, and wall collisions; no new floor obstruction.
      put(s,u-.62,u+.62,0,.035,1.18,1.91,C.wood);
      put(s,u-.58,u+.58,.035,.045,1.22,1.87,this.b.kind===13?C.red:this.b.kind===12?C.board:C.blue);
      for(let k=0;k<3;k++){
        const x=u-.52+k*.37;
        put(s,x,x+.30,.045,.055,1.30,1.76,C.white);
        for(let q=0;q<3;q++)put(s,x+.04,x+.24,.055,.061,1.39+q*.105,1.405+q*.105,q===2?C.blue:C.steel);
      }
    };
    const produce = (s:number,u:number):void=>{
      // Low two-compartment display under windows, with an open customer side.
      put(s,u-.95,u+.95,.02,.62,0,.61,C.wood,true);
      put(s,u-.94,u+.94,.02,.62,.61,.65,C.dark);
      for(const k of [-.93,0,.89])put(s,u+k,u+k+.04,.02,.62,.65,.77,C.pine);
      put(s,u-.89,u+.89,.58,.62,.65,.77,C.pine);
      for(let k=0;k<8;k++){
        const p=u-.83+(k%4)*.215+(k>3?.94:0);
        put(s,p,p+.16,.10,.29,.65,.75,k<4?C.red:C.green);
        put(s,p,p+.16,.33,.52,.65,.78,k<4?C.yellow:C.green);
      }
      spot('browse',s,u,.96,2,false);
    };
    const wallMenu=(s:number,u:number):void=>{
      put(s,u-.84,u+.84,.0,.025,1.52,2.15,C.wood);
      put(s,u-.79,u+.79,.025,.03,1.57,2.10,C.board);
      for(let k=0;k<4;k++){
        const h=1.66+k*.115;
        put(s,u-.63,u+.35-(k%2)*.2,.03,.035,h,h+.024,C.white);
        put(s,u+.47,u+.66,.03,.035,h,h+.024,C.yellow);
      }
    };
    const hospitalInfo=(s:number,u:number):void=>{
      put(s,u-.49,u+.49,0,.03,1.36,2.06,C.blue);
      put(s,u-.44,u+.44,.03,.034,1.41,2.01,C.white);
      for(let k=0;k<4;k++){
        const h=1.46+k*.13;
        put(s,u-.36,u+.36-(k%2)*.14,.034,.038,h,h+.035,C.blue);
      }
    };
    const plant = (): void => {
      const far = Math.min(this.sx, this.sz) / 2 - OUTER - 0.32;
      place(walls, (s, u) => { put(s, u - 0.15, u + 0.15, 0.08, 0.38, 0, 0.32, C.pot, true); put(s, u - 0.02, u + 0.02, 0.21, 0.25, 0.32, 0.6, C.dark); soft(s, u - 0.24, u + 0.24, 0, 0.47, 0.55, 1.0, C.green); soft(s, u - 0.16, u + 0.16, 0.07, 0.39, 0.95, 1.3, C.green); spot('plants',s,u,0.83,2,false); }, [far, -far]);
    };
    const picture = (): boolean => place(inner, (s, u) => { put(s, u - 0.42, u + 0.42, 0, 0.03, 1.4, 2, C.dark); put(s, u - 0.37, u + 0.37, 0.03, 0.035, 1.45, 1.95, PAPER[(seed + 3) % 6]); put(s, u - 0.25, u + 0.1, 0.035, 0.038, 1.5, 1.75, FABRIC[seed % 6]); put(s, u - 0.05, u + 0.28, 0.038, 0.041, 1.6, 1.88, FABRIC[(seed + 1) % 6]); });
    const bed = (s: number, u: number, cloth: number, frame = C.wood, high = 0, double = false): void => {
      const w = double ? .53 : .45;
      for (const p of [-1, 0.94]) for (const q of [0.02, 2 * w - 0.04]) put(s, u + p, u + p + 0.06, q, q + 0.06, high ? high : 0, high + 0.3, frame);
      put(s, u - 1, u + 1, 0.02, 2 * w + 0.02, high + 0.2, high + 0.3, frame, !high);
      put(s, u - 1.03, u - 0.98, 0, 2 * w + 0.04, high + 0.15, high + 0.82, frame); put(s, u + 0.98, u + 1.02, 0, 2 * w + 0.04, high + 0.15, high + 0.5, frame);
      soft(s, u - 0.97, u + 0.97, 0.04, 2 * w, high + 0.3, high + 0.46, C.sheet);
      soft(s, u - 0.42, u + 0.96, 0.03, 2 * w + 0.01, high + 0.43, high + 0.51, cloth);
      if(double) for(const v of [.09,.62]) soft(s,u-.9,u-.55,v,v+.34,high+.45,high+.56,C.white);
      else soft(s, u - 0.9, u - 0.55, 0.17, 0.77, high + 0.45, high + 0.56, C.white);
      const [dx, dz] = DIR[s];
      for(const v of double?[w-.265,w+.265]:[w]) {
        const h=len((s+1)%4)-at(s)-v;
        f.spots.push({ use: 'sleep', x: cx + dx * h - dz * u, z: cz + dz * h + dx * u, y: base + high + 0.4, heading: Math.atan2(-dz, dx), seated: false, floor: y, cell: c });
      }
    };
    const chair = (s: number, u: number, v: number, turn: number, use: Use, color = C.wood): void => {
      soft(s, u - 0.2, u + 0.2, v - 0.2, v + 0.2, 0.41, 0.47, color);
      const back = turn === 0 ? v - 0.2 : v + 0.17;
      put(s, u - 0.18, u + 0.18, back, back + 0.03, 0.62, 0.92, color);
      for (const p of [-0.18, 0.15]) { put(s, u + p, u + p + 0.03, back, back + 0.03, 0.47, 0.62, C.dark); for (const q of [-0.18, 0.15]) put(s, u + p, u + p + 0.03, v + q, v + q + 0.03, 0, 0.41, C.dark); }
      spot(use, s, u, v, turn, true);
    };
    const monitor = (s: number, u: number, v: number, h: number): void => { put(s, u - 0.25, u + 0.25, v, v + 0.03, h + 0.12, h + 0.45, C.black); put(s, u - 0.235, u + 0.235, v + 0.03, v + 0.034, h + 0.135, h + 0.435, C.screen, false, In.Screen); put(s, u - 0.025, u + 0.025, v - 0.01, v + 0.02, h, h + 0.14, C.black); put(s, u - 0.1, u + 0.1, v - 0.05, v + 0.07, h, h + 0.012, C.black); };
    const desk = (s: number, u: number, use: Use = 'work', screens = 1): void => {
      put(s, u - 0.7, u + 0.7, 0, 0.6, 0.71, 0.75, C.pine, true); put(s, u - 0.68, u - 0.32, 0.03, 0.56, 0.04, 0.71, C.white); for (const h of [0.26, 0.48]) put(s, u - 0.66, u - 0.34, 0.56, 0.565, h, h + 0.19, C.beige); put(s, u + 0.64, u + 0.68, 0.03, 0.56, 0, 0.71, C.white);
      for (let k = 0; k < screens; k++) monitor(s, u + (k - (screens - 1) / 2) * 0.54, 0.14, 0.75);
      put(s, u - 0.2, u + 0.2, 0.34, 0.46, 0.75, 0.765, C.black);
      chair(s, u + 0.08, 0.86, 2, use, C.blue);if(this.b.style<=2)spot('read',s,u+.08,.86,2,true);
    };
    const shelf = (s: number, u: number, colors: number[], half = 0.9): void => {
      for (const p of [-half, half - 0.04]) put(s, u + p, u + p + 0.04, 0, 0.4, 0, 1.92, C.steel);
      put(s, u - half + 0.04, u + half - 0.04, 0, 0.02, 0.1, 1.92, C.white); put(s, u - half + 0.04, u + half - 0.04, 0.02, 0.4, 0, 0.1, C.steel, true);
      for (let q = 0; q < 4; q++) {
        const h = 0.1 + q * 0.46;
        put(s, u - half + 0.04, u + half - 0.04, 0.02, 0.4, h, h + 0.03, C.steel);
        for (let v = -half + 0.08, k = 0; ; k++) { const w = 0.12 + r(q * 20 + k) * 0.16; if (v + w > half - 0.06) break; if (r(q * 31 + k + 5) > 0.1) put(s, u + v, u + v + w, 0.08, 0.36, h + 0.03, h + 0.15 + r(q + k * 3) * 0.2, colors[Math.floor(r(q * 7 + k) * colors.length)]); v += w + 0.025; }
      }
    };
    const locker = (s: number, u: number, color: number): void => { put(s, u - 0.22, u + 0.22, 0, 0.42, 0.05, 1.85, color, true); put(s, u - 0.19, u + 0.19, 0.42, 0.43, 0.09, 1.81, C.steel); for (const h of [1.55, 1.62, 1.69]) put(s, u - 0.1, u + 0.1, 0.43, 0.432, h, h + 0.02, C.black); put(s, u + 0.12, u + 0.14, 0.43, 0.45, 0.85, 1, C.black); };
    const cabinet = (s: number, u: number): void => { put(s, u - 0.6, u + 0.6, 0, 0.52, 0.06, 2.05, C.wood, true); put(s, u - 0.57, u + 0.57, 0.02, 0.48, 0, 0.06, C.dark); for (const k of [0, 1]) { put(s, u - 0.58 + k * 0.59, u - 0.01 + k * 0.59, 0.52, 0.535, 0.1, 2.01, C.pine); put(s, u - 0.07 + k * 0.11, u - 0.05 + k * 0.11, 0.535, 0.555, 0.95, 1.15, C.steel); } };
    const books = (s: number, u: number): void => {
      for (const p of [-0.55, 0.51]) put(s, u + p, u + p + 0.04, 0, 0.3, 0, 1.8, C.wood);
      put(s, u - 0.51, u + 0.51, 0, 0.02, 0, 1.8, C.dark); put(s, u - 0.51, u + 0.51, 0.02, 0.3, 1.76, 1.8, C.wood); put(s, u - 0.51, u + 0.51, 0.02, 0.3, 0, 0.08, C.wood, true);
      for (let q = 0; q < 4; q++) { const h = 0.08 + q * 0.42; if (q) put(s, u - 0.51, u + 0.51, 0.02, 0.3, h - 0.03, h, C.wood); for (let v = -0.49, k = 0; v < 0.38; k++) { const w = 0.03 + r(q * 40 + k) * 0.04; if (r(q * 9 + k) > 0.15) put(s, u + v, u + v + w, 0.06, 0.25, h, h + 0.22 + r(k * 5 + q) * 0.1, GOODS[(k + q + seed) % 7]); v += w + 0.004; } }
    };
    const sofa = (s: number, u: number, cloth: number, half = 0.92): void => {
      put(s, u - half, u + half, 0.04, 0.82, 0.06, 0.24, C.dark, true);
      for (const k of [-1, 0]) soft(s, u + k * (half - 0.17), u + (k + 1) * (half - 0.17), 0.24, 0.84, 0.24, 0.44, cloth);
      for (const k of [-1, 0]) soft(s, u + k * (half - 0.17), u + (k + 1) * (half - 0.17), 0.05, 0.27, 0.4, 0.84, cloth);
      for (const k of [-half, half - 0.17]) soft(s, u + k, u + k + 0.17, 0.04, 0.84, 0.22, 0.6, cloth);
      spot('sit', s, u - 0.38, 0.5, 0, true); spot('sit', s, u + 0.38, 0.5, 0, true);
      if(this.b.style<=2){spot('read',s,u-.38,.5,0,true);spot('relax',s,u+.38,.5,0,true);}
      if(decor&&kind==='living'){
        // A correctly oriented convertible sofa provides a guest bed.
        // The real cushions support the body, and the reservation overlaps
        // the ordinary seating area so nobody sits on a sleeping resident.
        const [dx,dz]=DIR[s], h=len((s+1)%4)-at(s)-.52;
        f.spots.push({use:'sleep',x:cx+dx*h-dz*u,z:cz+dz*h+dx*u,y:base+.40,heading:Math.atan2(-dz,dx),seated:false,floor:y,cell:c});
      }
    };
    /** A table in each free corner, clear of the walkways between doors. */
    const tables = (use: Use, color: number, count: number): void => {
      const q = 0.44 + (Math.min(this.sx, this.sz) / 2 - 0.44 - OUTER) / 2;
      for (let k = 0; k < count; k++) fit(() => {
        const u = k & 1 ? q : -q, v = (k & 2 ? 1 : -1) * q + this.sz / 2;
        const top = (u0: number, u1: number, v0: number, v1: number, h0: number, h1: number, col: number, solid = false, mat = In.Plain as number): void => this.put(f, c, y, 0, u + u0, u + u1, v + v0, v + v1, h0, h1, col, mat, solid);
        top(-0.32, 0.32, -0.25, 0.25, 0.71, 0.75, color, true); top(-0.035, 0.035, -0.035, 0.035, 0.03, 0.71, C.dark); top(-0.18, 0.18, -0.18, 0.18, 0, 0.03, C.dark);
        if (use === 'eat') { top(-0.2, -0.02, -0.09, 0.09, 0.75, 0.765, C.white); top(0.1, 0.16, -0.03, 0.03, 0.75, 0.87, GOODS[k]); } else if (use === 'study') { top(-0.15, 0.08, -0.12, 0.06, 0.75, 0.77, C.white); top(0.13, 0.15, -0.1, 0.06, 0.75, 0.76, C.blue); }
        const seat = (sv: number, look: number): void => {
          top(-0.18, 0.18, sv - 0.15, sv + 0.15, 0.41, 0.46, C.wood, false, In.Soft); const back = sv - look * 0.14;
          top(-0.17, 0.17, back - 0.012, back + 0.012, 0.6, 0.88, C.wood); for (const p of [-0.16, 0.13]) { top(p, p + 0.03, back - 0.015, back + 0.015, 0.46, 0.6, C.dark); for (const e of [-0.14, 0.11]) top(p, p + 0.03, sv + e, sv + e + 0.03, 0, 0.41, C.dark); }
          f.spots.push({ use, x: cx + u, z: cz - this.sz / 2 + v + sv, y: base, heading: look > 0 ? 0 : Math.PI, seated: true, floor: y, cell: c });
        };
        seat(-0.36, 1);
        if (use !== 'study') seat(0.36, -1);
      });
    };
    const classroom=():void=>{
      const front=this.classroomFront(c,y);if(!front)return;
      const s=front.side,[dx,dz]=DIR[s],half=len((s+1)%4),across=len(s),head=Math.atan2(dx,dz);
      const isFront=front.cell===c;
      if(isFront){
        // This board and the teacher's anchor are planned together. Do not
        // let generic furniture placement choose a different orientation.
        if(edges[s]===1) fit(()=>{board(s,0,C.board);put(s,-.7,.1,.035,.037,1.65,1.67,C.white);put(s,-.7,-.2,.035,.037,1.45,1.47,C.white);});
        else fit(()=>{
          // Freestanding board: opaque face and feet clear of the window.
          put(s,-.9,.9,.55,.61,1.03,1.92,C.wood);
          put(s,-.85,.85,.61,.625,1.08,1.87,C.board);
          for(const u of [-.65,.65]){put(s,u-.035,u+.035,.58,.66,.02,1.03,C.steel);put(s,u-.22,u+.22,.54,.77,0,.05,C.steel,true);}
          spot('work',s,0,1.12,0,false);
        });
      }
      // Two parallel rows. Each desk, chair and pupil anchor is in the
      // very same local frame as the chosen board (not the cell's north).
      const uq=.44+(across-.44-OUTER)/2,vq=.44+(half-.44-OUTER)/2;
      for(const row of isFront?[1]:[-1,1])for(const u of [-uq,uq]){
        const v=half+row*vq-.15,seatV=v+.47;
        fit(()=>{
          const part=(u0:number,u1:number,v0:number,v1:number,h0:number,h1:number,color:number,solid=false,mat=In.Plain as number):void=>
            this.put(f,c,y,s,u+u0,u+u1,v+v0,v+v1,h0,h1,color,mat,solid);
          // School desk has an open knee space and four actual legs.
          part(-.36,.36,-.25,.25,.72,.76,C.pine,true);
          for(const a of [-.32,.28])for(const b of [-.21,.17])part(a,a+.04,b,b+.04,0,.72,C.dark);
          part(-.18,.07,-.11,.09,.76,.778,C.white);
          part(.13,.15,-.1,.08,.76,.772,C.blue);
          // Backrest is at the rear of the seat, never on the pupil's face.
          const sv=seatV-v;
          part(-.19,.19,sv-.19,sv+.19,.41,.46,C.wood,false,In.Soft);
          part(-.18,.18,sv+.16,sv+.195,.65,.88,C.wood);
          for(const a of [-.16,.13]){part(a,a+.03,sv+.16,sv+.195,.46,.65,C.dark);for(const b of [-.16,.13])part(a,a+.03,sv+b,sv+b+.03,0,.41,C.dark);}
          const reach=half-seatV;
          f.spots.push({use:'study',x:cx+dx*reach-dz*u,z:cz+dz*reach+dx*u,y:base,heading:head,seated:true,floor:y,cell:c});
        });
      }
    };
    const machine = (s: number, u: number, color: number): void => {
      put(s, u - 0.95, u + 0.95, 0, 0.85, 0, 0.12, C.black, true); put(s, u - 0.92, u + 0.92, 0.03, 0.8, 0.12, 0.95, color); const h = edges[s] === 1 ? 1.6 : 1.2; put(s, u - 0.75, u + 0.1, 0.12, 0.7, 0.95, h, C.steel); put(s, u + 0.35, u + 0.55, 0.3, 0.5, 0.95, 2.86, C.steel);
      put(s, u - 0.92, u + 0.92, 0.8, 0.81, 0.8, 0.86, C.yellow); put(s, u - 0.6, u - 0.05, 0.7, 0.72, h - 0.2, h - 0.05, C.screen, false, In.Screen); for (let k = 0; k < 5; k++) put(s, u + 0.2, u + 0.8, 0.8, 0.81, 0.25 + k * 0.09, 0.29 + k * 0.09, C.black);
      spot('work', s, u - 0.35, 1.12, 2, false);
    };
    const crates = (s: number, u: number): void => {
      const crate = (p: number, q: number, h: number, size: number, col: number, solid: boolean): void => { put(s, u + p, u + p + size, q, q + size, h, h + size * 0.8, col, solid); for (const e of [0.12, 0.6]) put(s, u + p, u + p + size, q + size, q + size + 0.012, h + size * e, h + size * (e + 0.1), C.wood); };
      crate(-0.75, 0.03, 0, 0.66, C.pine, true); crate(0.02, 0.03, 0, 0.7, C.cardboard, true); crate(-0.68, 0.06, 0.53, 0.5, C.cardboard, false);
    };
    // Civilian logistics furniture, in the existing wall frames. Its base
    // is the registered obstacle; the whole group is fit-tested before
    // insertion. Shelves are open, boxes rest on pallets, and the aisle
    // is kept clear by the same room/door lane reservations as other rooms.
    const logisticsRack = (s: number, u: number): void => {
      const half=.98, deep=.62, steel=rgb(0x42586c), rail=rgb(0xd68039);
      put(s,u-half,u+half,.03,deep,0,.09,steel,true);
      for(const p of [-half,half-.06]) for(const q of [.03,deep-.06])
        put(s,u+p,u+p+.06,q,q+.06,.09,2.18,steel);
      for(const h of [.14,.83,1.52]) {
        put(s,u-half+.06,u+half-.06,.04,deep-.02,h,h+.055,rail);
        // Two broad cartons per tier rather than dozens of tiny products.
        for(const k of [0,1]) {
          const a=u-half+.16+k*.92, w=.58+r(k+Math.round(h*100))*.15;
          put(s,a,a+w,.12,deep-.11,h+.055,h+.47,C.cardboard);
          put(s,a+.05,a+w-.05,deep-.11,deep-.105,h+.23,h+.31,C.beige);
        }
      }
      spot('work',s,u,1.02,2,false);
    };
    const logisticsPallet = (s: number,u:number):void=>{
      const half=.77, d=.68;
      put(s,u-half,u+half,.035,d,0,.10,C.wood,true);
      for(const h of [.10,.46]) for(const k of [0,1]){
        const a=u-half+.08+k*.75;
        put(s,a,a+.62,.10,d-.08,h,h+.35,k?C.cardboard:C.beige);
        put(s,a+.08,a+.50,d-.08,d-.074,h+.12,h+.19,C.white);
      }
      spot('work',s,u,1.04,2,false);
    };
    const logisticsStation = (s:number,u:number):void=>{
      put(s,u-.88,u+.88,.04,.66,.78,.85,C.steel,true);
      for(const p of [-.83,.75]) for(const q of [.08,.55]) put(s,u+p,u+p+.07,q,q+.07,0,.78,C.iron);
      put(s,u-.80,u+.80,.08,.59,.17,.24,C.steel);
      put(s,u-.66,u-.08,.13,.52,.85,1.18,C.cardboard);
      put(s,u+.3,u+.61,.17,.47,.85,.92,C.black);
      put(s,u+.33,u+.58,.19,.24,.92,1.13,C.screen,false,In.Screen);
      spot('work',s,u,1.07,2,false);
    };
    const counter = (s: number, u: number, color: number): void => {
      put(s, u - 0.8, u + 0.8, 0.5, 0.86, 0.08, 0.98, color, true); put(s, u - 0.77, u + 0.77, 0.53, 0.82, 0, 0.08, C.black); put(s, u - 0.85, u + 0.85, 0.45, 0.9, 0.98, 1.02, C.dark);
      put(s, u + 0.3, u + 0.62, 0.55, 0.8, 1.02, 1.1, C.black); put(s, u + 0.32, u + 0.6, 0.72, 0.74, 1.1, 1.32, C.black); put(s, u + 0.34, u + 0.58, 0.715, 0.72, 1.12, 1.3, C.screen, false, In.Screen); spot('work', s, u, 0.2, 0, false);
    };
    const rug = (color: number, w: number, d: number): void => { fit(() => this.put(f, c, y, 0, -w, w, this.sz / 2 - d, this.sz / 2 + d, 0.021, 0.032, color)); };
    const flag = (s: number, u: number): void => { put(s, u - 0.015, u + 0.015, 0.12, 0.15, 0, 2.2, C.gold); put(s, u - 0.1, u + 0.1, 0.04, 0.24, 0, 0.03, C.gold); put(s, u + 0.015, u + 0.4, 0.125, 0.14, 1.8, 2.15, C.blue); put(s, u + 0.015, u + 0.4, 0.125, 0.14, 1.45, 1.8, C.yellow); };
    const board = (s: number, u: number, color: number): void => { put(s, u - 1.05, u + 1.05, 0, 0.03, 0.95, 2.05, C.wood); put(s, u - 1, u + 1, 0.03, 0.035, 1, 2, color); put(s, u - 1, u + 1, 0.035, 0.09, 0.95, 0.98, C.wood); spot('work', s, u + 0.5, 0.6, 0, false); };
    const waiting = (s: number, u: number): void => { for (const k of [-0.48, 0, 0.48]) chair(s, u + k, 0.26, 0, 'sit', C.blue); };
    const washer=():void=>{place(walls,(s,u)=>{
      put(s,u-.28,u+.28,0,.46,.03,.77,C.white,true);put(s,u-.22,u+.22,.46,.48,.12,.57,C.steel);put(s,u-.16,u+.16,.48,.49,.19,.51,C.black);put(s,u-.21,u+.21,.46,.48,.61,.7,C.white);spot('laundry',s,u,.83,2,false);
    },[.65,-.65,0]);};
    const cloth = FABRIC[decor ? decor.fabric[seed%decor.fabric.length] : seed%6];
    const homeFinish=this.b.kind===this.b.style&&[0,1,2,5].includes(this.b.kind)&&this.b.integrity>=.99
      &&this.fit(c,y)&&this.b.scars.every(v=>v===0)&&this.b.modules.every(v=>v===1||v===0);
    const memoryBoard=():void=>{
      // A fitted wall display; no footprint or change to activity spots.
      place(inner,(s,u)=>{
        put(s,u-.39,u+.39,.01,.04,1.36,1.98,C.wood);
        put(s,u-.34,u+.34,.04,.06,1.41,1.93,C.sheet);
        for(let k=0;k<3;k++){
          const x=u-.27+k*.18,h=1.55+(k%2)*.12;
          put(s,x,x+.13,.06,.07,h,h+.18,GOODS[(seed+k)%GOODS.length]);
        }
      },[.6,-.6,0]);
    };
    const officeFiles=():void=>{
      place(inner,(s,u)=>{
        put(s,u-.63,u+.63,.02,.30,1.38,1.43,C.pine);
        for(let q=0;q<5;q++){
          const a=u-.53+q*.21;
          put(s,a,a+.17,.055,.25,1.43,1.74,GOODS[(seed+q)%GOODS.length]);
          put(s,a+.025,a+.145,.25,.262,1.55,1.60,C.white);
        }
      },[.55,-.55,0]);
    };

    switch (kind) {
      case 'corridor': case 'hall':
        if(kind==='hall'&&this.b.style===25&&this.b.kind===25&&this.b.integrity>.99&&this.b.scars.every(v=>v===0)){
          // Quiet, dignified waiting area in the existing funeral hall.
          place(walls,(s,u)=>sofa(s,u,rgb(0x73776c),.76));
          plant();picture();
          spot('stand',walls[0]??0,.3,1.2,0,false);
          break;
        }
        if (i % 2 === 0) place(walls, (s, u) => { put(s, u - 0.65, u + 0.65, 0.05, 0.4, 0.4, 0.45, C.wood, true); for (const p of [-0.58, 0.54]) put(s, u + p, u + p + 0.04, 0.08, 0.37, 0, 0.4, C.black); spot('sit', s, u - 0.3, 0.25, 0, true); });
        if (kind === 'hall') place(inner, (s, u) => { put(s, u - 0.5, u + 0.5, 0, 0.03, 1.5, 1.62, C.wood); put(s, u - 0.4, u - 0.12, 0.03, 0.15, 0.85, 1.55, cloth); put(s, u + 0.05, u + 0.35, 0.03, 0.15, 0.8, 1.55, FABRIC[(seed + 2) % 6]); put(s, u - 0.45, u + 0.45, 0.02, 0.3, 0, 0.35, C.dark, true); });
        else picture();
        if (i % 3 === 1) plant();
        if(homeFinish&&i%2===0)memoryBoard();
        spot('stand', walls[0] ?? 0, 0.3, 1.2, 0, false);
        break;
      case 'living':
        if(!decor||!place(walls,(s,u)=>sofa(s,u,cloth,1.04)))place(walls, (s, u) => sofa(s, u, cloth));
        place(walls, (s, u) => { put(s, u - 0.75, u + 0.75, 0, 0.38, 0.08, 0.45, C.wood, true); for (const k of [-0.74, -0.24, 0.26]) put(s, u + k, u + k + 0.48, 0.38, 0.39, 0.11, 0.42, C.pine); put(s, u - 0.5, u + 0.5, 0.14, 0.17, 0.53, 1.1, C.black); put(s, u - 0.48, u + 0.48, 0.17, 0.174, 0.55, 1.08, C.screen, false, In.Screen); put(s, u - 0.15, u + 0.15, 0.1, 0.22, 0.45, 0.53, C.black); });
        place(inner, books); plant(); rug(FABRIC[(seed + 3) % 6], 0.75, 0.55); picture();
        if(homeFinish)memoryBoard();
        if(decor&&this.b.kind<=31)place(walls,(s,u)=>bed(s,u,cloth),[.35,-.35,0]);
        break;
      case 'kitchen': {
        const run = (s: number, u: number): void => {
          const e = 0.85;
          put(s, u - e, u + e, 0.02, 0.56, 0.08, 0.86, C.white, true); put(s, u - e, u + e, 0.02, 0.5, 0, 0.08, C.black); put(s, u - e, u + e, 0, 0.6, 0.86, 0.9, C.dark);
          for (let k = 0; k < 2; k++) { put(s, u - e + 0.02 + k * 0.56, u - e + 0.55 + k * 0.56, 0.56, 0.575, 0.11, 0.83, C.sheet); put(s, u - e + 0.42 + k * 0.1, u - e + 0.44 + k * 0.1, 0.575, 0.595, 0.6, 0.78, C.steel); }
          put(s, u + 0.3, u + 0.82, 0.56, 0.575, 0.2, 0.72, C.black); put(s, u + 0.36, u + 0.76, 0.575, 0.6, 0.74, 0.76, C.steel); put(s, u + 0.29, u + 0.83, 0.05, 0.56, 0.9, 0.91, C.black);
          for (const p of [0.42, 0.7]) for (const q of [0.18, 0.43]) put(s, u + p - 0.08, u + p + 0.08, q - 0.08, q + 0.08, 0.91, 0.914, C.iron);
          put(s, u - 0.55, u - 0.1, 0.12, 0.48, 0.9, 0.904, C.steel); put(s, u - 0.34, u - 0.31, 0.05, 0.08, 0.9, 1.12, C.steel); put(s, u - 0.34, u - 0.31, 0.05, 0.22, 1.1, 1.12, C.steel);
          if (edges[s] === 1) for (let k = 0; k < 3; k++) { put(s, u - e + k * 0.567, u - e + 0.557 + k * 0.567, 0, 0.3, 1.5, 2.12, C.white); put(s, u - e + 0.45 + k * 0.567, u - e + 0.47 + k * 0.567, 0.3, 0.32, 1.54, 1.68, C.steel); }
          spot('work', s, u + 0.5, 0.96, 2, false); spot('cook',s,u+0.54,0.96,2,false); spot('dishes',s,u-0.33,0.96,2,false); spot('wash',s,u-0.33,0.96,2,false);
        };
        place(walls, run);
        place(inner.concat(outer), (s, u) => { put(s, u - 0.29, u + 0.29, 0, 0.56, 0.03, edges[s] === 1 ? 1.85 : 0.85, C.white, true); put(s, u - 0.28, u + 0.28, 0.56, 0.585, 0.05, edges[s] === 1 ? 1.83 : 0.83, C.sheet); put(s, u + 0.2, u + 0.22, 0.585, 0.61, 0.5, 0.8, C.steel); }, [1.05, -1.05, 0.8, -0.8, 0]);
        if (this.b.style===0||this.b.style===1||this.b.style===2) washer();
        if (this.b.kind !== 4) tables('eat', C.pine, 4); else place(walls, (s, u) => { put(s, u - 0.7, u + 0.7, 0, 0.6, 0.84, 0.88, C.steel, true); put(s, u - 0.68, u + 0.68, 0.03, 0.57, 0.25, 0.28, C.steel); for (const p of [-0.68, 0.64]) for (const q of [0.03, 0.53]) put(s, u + p, u + p + 0.04, q, q + 0.04, 0, 0.84, C.steel); spot('work', s, u, 0.9, 2, false); });
        break;
      }
      case 'bedroom':
        if(!decor || !place(walls,(s,u)=>bed(s,u,cloth,C.wood,0,true),[0,.3,-.3,.5,-.5]))
          place(walls, (s, u) => bed(s, u, cloth), [0, 0.3, -0.3, 0.5, -0.5]);
        if(decor){
          // Prioritise a real second bed when the plan permits it; never
          // place a second sleeper on the first anchor or occupy a doorway.
          const extra=(this.b.kind===31&&place(walls,(s,u)=>bed(s,u,FABRIC[(seed+1)%6],C.wood,0,true),[0,.3,-.3,.5,-.5]))||
            place(walls,(s,u)=>bed(s,u,FABRIC[(seed+1)%6]),[0,.3,-.3,.5,-.5]);
          place(inner,cabinet);
          if(!extra)place(walls,(s,u)=>desk(s,u,'sit'));
        }else{
          place(inner,cabinet);
          if ((i + seed) % 2 && this.b.kind) place(walls, (s, u) => bed(s, u, FABRIC[(seed + 1) % 6])); else place(walls, (s, u) => desk(s, u, 'sit'));
        }
        place(walls, (s, u) => { put(s, u - 0.2, u + 0.2, 0, 0.38, 0.05, 0.45, C.wood, true); put(s, u - 0.17, u + 0.17, 0.38, 0.39, 0.25, 0.42, C.pine); put(s, u - 0.02, u + 0.02, 0.17, 0.21, 0.45, 0.62, C.steel); put(s, u - 0.09, u + 0.09, 0.1, 0.28, 0.6, 0.76, C.lamp, false, In.Lamp); }, [1.25, -1.25, 0.9, -0.9]);
        rug(FABRIC[(seed + 2) % 6], 0.5, 0.5); picture();
        if(homeFinish)memoryBoard();
        break;
      case 'bath':
        place(walls,(s,u)=>{
          // Walk-in shower: low tray, two side rails, open approach in front.
          put(s,u-.43,u+.43,0,.85,.02,.07,C.white);
          const high=edges[s]===3?1.23:1.96;
          for(const p of [-.43,.40]){put(s,u+p,u+p+.03,0,.83,.07,.14,C.white);put(s,u+p,u+p+.03,.02,.05,.14,high,C.steel);put(s,u+p,u+p+.03,.79,.82,.14,high,C.steel);}
          put(s,u-.43,u+.43,.02,.05,high-.04,high,C.steel);
          put(s,u-.02,u+.02,.04,.08,.9,high+.04,C.steel);put(s,u-.02,u+.02,.06,.28,high+.02,high+.06,C.steel);
          put(s,u-.105,u+.105,.19,.37,high-.01,high+.02,C.steel);put(s,u-.09,u+.09,.08,.11,.94,1.02,C.steel);
          spot('bathe',s,u,.42,2,false,.05);
        },[0,.55,-.55,.8,-.8]);
        place(walls, (s, u) => { soft(s, u - 0.2, u + 0.2, 0, 0.18, 0.4, 0.8, C.white); put(s, u - 0.12, u + 0.12, 0.15, 0.45, 0, 0.3, C.white, true); soft(s, u - 0.19, u + 0.19, 0.16, 0.6, 0.3, 0.42, C.white); }, [0, 0.5, -0.5, 0.9, -0.9]);
        place(walls, (s, u) => { put(s, u - 0.28, u + 0.28, 0, 0.42, 0.74, 0.86, C.white, true); put(s, u - 0.2, u + 0.2, 0.08, 0.36, 0.86, 0.864, C.steel); put(s, u - 0.05, u + 0.05, 0.05, 0.2, 0, 0.74, C.white); put(s, u - 0.015, u + 0.015, 0.03, 0.14, 0.86, 1, C.steel); if(edges[s]===1) put(s, u - 0.26, u + 0.26, 0, 0.015, 1.2, 1.85, C.sheet); spot('wash', s, u, 0.8, 2, false); }, [0, 0.5, -0.5, 0.9, -0.9]);
        if (this.b.style<=2) washer();
        break;
      case 'office':
        if (!walls.length) tables('work', C.pine, 4);
        for (const s of outer.concat(inner).slice(0, 2)) place([s], (q, u) => desk(q, u));
        place(inner, books); plant(); picture();
        if(homeFinish&&this.b.style===5)officeFiles();
        break;
      case 'meeting': place(inner, (s, u) => board(s, u, C.white)); tables('sit', C.dark, 4); plant(); break;
      case 'boss':
        if (i === 0) {
          place(walls, (s, u) => { put(s, u - 0.8, u + 0.8, 0.55, 0.9, 0.05, 0.74, C.dark, true); put(s, u - 0.86, u + 0.86, 0.5, 0.97, 0.74, 0.79, C.wood); soft(s, u - 0.26, u + 0.26, 0.02, 0.44, 0.38, 0.48, C.black); soft(s, u - 0.26, u + 0.26, 0, 0.1, 0.48, 1.2, C.black); put(s, u - 0.03, u + 0.03, 0.2, 0.26, 0, 0.38, C.steel); put(s, u + 0.25, u + 0.65, 0.84, 0.86, 0.79, 1.05, C.black); put(s, u - 0.5, u - 0.2, 0.62, 0.84, 0.79, 0.8, C.white); spot('work', s, u, 0.27, 0, true); });
          place(walls, flag, [1.2, -1.2, 0.9, -0.9]);
        } else { place(walls, (s, u) => sofa(s, u, C.dark)); tables('sit', C.dark, 2); }
        place(inner, books); rug(C.red, 0.9, 0.7); plant(); picture();
        break;
      case 'reception':
        if (i === 0) place(walls, (s, u) => counter(s, u, C.white)); else place(walls, waiting);
        place(inner, (s, u) => { put(s, u - 0.55, u + 0.55, 0, 0.025, 1.1, 1.85, C.pine); for (let k = 0; k < 4; k++) put(s, u - 0.47 + k * 0.25, u - 0.29 + k * 0.25, 0.025, 0.03, 1.22 + r(k) * 0.1, 1.5 + r(k + 9) * 0.25, k % 2 ? C.white : GOODS[k]); });
        if(civic&&this.b.kind===11){place(inner,hospitalInfo);if(i===0)place(outer,waiting);}
        if(civic&&this.b.kind===28){
          // A brochure display near a showroom window, below the glass.
          place(outer,(q,u)=>{
            put(q,u-.65,u+.65,.03,.40,0,.68,C.blue,true);
            put(q,u-.67,u+.67,.02,.44,.68,.73,C.steel);
            for(let k=0;k<3;k++)put(q,u-.54+k*.4,u-.25+k*.4,.08,.33,.73,.76,GOODS[k+1]);
            spot('browse',q,u,.83,2,false);
          });
        }
        if(publicRooms){place(inner,publicNotice,[1.05,-1.05,.8,-.8,0]);if(i===0)place(outer,waiting);}
        plant(); break;
      case 'ward':
        for (const s of walls.slice(0, 3)) if (place([s], (q, u) => bed(q, u, C.sheet, C.white), [0, 0.35, -0.35])) place([s], (q, u) => { put(q, u - 0.01, u + 0.01, 0.2, 0.22, 0.04, 1.75, C.steel); put(q, u - 0.14, u + 0.14, 0.1, 0.32, 0, 0.04, C.steel); put(q, u - 0.1, u + 0.1, 0.2, 0.22, 1.73, 1.75, C.steel); soft(q, u - 0.1, u - 0.01, 0.17, 0.25, 1.45, 1.72, C.screen); }, [1.3, -1.3, 1.15, -1.15]);
        spot('work', walls[0] ?? 0, 0.3, 1.3, 2, false);
        break;
      case 'surgery':
        place(walls, (s, u) => { soft(s, u - 0.9, u + 0.9, 0.3, 0.88, 0.78, 0.9, C.sheet, true); put(s, u - 0.9, u + 0.9, 0.32, 0.86, 0.72, 0.78, C.steel); put(s, u - 0.12, u + 0.12, 0.48, 0.7, 0, 0.72, C.steel); put(s, u - 0.3, u + 0.3, 0.32, 0.86, 2.15, 2.22, C.lamp, false, In.Lamp); put(s, u - 0.02, u + 0.02, 0.57, 0.61, 2.22, 2.87, C.steel); spot('work', s, u + 0.2, 1.12, 2, false); spot('sleep', s, u, 0.6, 1, false, 0.8); });
        place(walls, (s, u) => { put(s, u - 0.6, u + 0.6, 0, 0.42, 0.08, 0.86, C.white, true); put(s, u - 0.62, u + 0.62, 0, 0.44, 0.86, 0.9, C.steel); monitor(s, u - 0.25, 0.14, 0.9); for (let k = 0; k < 4; k++) put(s, u + 0.12 + k * 0.1, u + 0.18 + k * 0.1, 0.12, 0.2, 0.9, 1.02, GOODS[k]); });
        break;
      case 'class':
        classroom();
        if(publicRooms&&this.b.kind===12)place(inner,publicNotice,[1.05,-1.05,.8,-.8,0]);
        break;
      case 'canteen': case 'dining':
        if (i === 0) { place(walls, (s, u) => counter(s, u, C.wood)); place(inner, (s, u) => { put(s, u - 0.7, u + 0.7, 0, 0.2, 1.55, 1.58, C.wood); for (let k = 0; k < 9; k++) { put(s, u - 0.64 + k * 0.15, u - 0.57 + k * 0.15, 0.06, 0.13, 1.58, 1.76, GOODS[k % 7]); put(s, u - 0.62 + k * 0.15, u - 0.59 + k * 0.15, 0.08, 0.11, 1.76, 1.84, C.dark); } }); }
        tables('eat', civic&&this.b.kind===4?C.pine:C.dark, 4); if(civic&&this.b.kind===4)place(inner,wallMenu);else picture(); plant();
        break;
      case 'shop':
        if (i === 0) place(outer.concat(inner), (s, u) => counter(s, u, C.steel));
        for (const s of inner) place([s], (q, u) => { shelf(q, u, GOODS); spot('browse', q, u + r(3) * 0.6 - 0.3, 0.8, 2, false); });
        // Produce and chilled goods have distinct low displays, preserving
        // the glass above them and all central paths.
        if(civic&&this.b.kind===3)place(outer,produce);
        // A low freezer under the window.
        place(outer, (s, u) => { put(s, u - 0.7, u + 0.7, 0, 0.55, 0.06, 0.75, C.white, true); put(s, u - 0.66, u + 0.66, 0.04, 0.51, 0.75, 0.77, C.sheet); put(s, u - 0.7, u + 0.7, 0.55, 0.56, 0.3, 0.42, C.blue); spot('browse', s, u, 0.88, 2, false); });
        break;
      case 'storage':
        if((this.b.kind===26 && this.b.style===26)||(this.b.kind===22&&this.b.style===22&&this.b.integrity>.99&&this.b.scars.every(v=>v===0))||(civic&&this.b.kind===27)){
          all(inner,logisticsRack); all(outer,logisticsPallet);
          break;
        }
        for (const s of inner) place([s], (q, u) => shelf(q, u, [C.cardboard, C.pine, C.blue, C.cardboard])); all(outer, crates);
        spot('work', walls[0] ?? 0, 0, 0.95, 2, false);
        break;
      case 'machines':
        if(this.b.kind===6 && this.b.style===6 && this.b.integrity>.95 && this.b.scars.every(v=>v===0)){
          // Civilian assembly, inspection and packing workstations. Each is
          // fitted as a single collision-aware unit and leaves the marked
          // passage through the cell open. No process or task logic changes.
          const station=(s:number,u:number):void=>{
            const color=[C.blue,C.green,C.yellow][(i+y)%3];
            put(s,u-.95,u+.95,.03,.68,0,.1,C.iron,true);
            put(s,u-.92,u+.92,.04,.25,.1,.7,color);
            put(s,u-.92,u-.72,.25,.66,.1,.7,color);
            put(s,u+.72,u+.92,.25,.66,.1,.7,color);
            put(s,u-.96,u+.96,.025,.71,.7,.76,C.steel);
            if(edges[s]===1){
              put(s,u-.87,u+.87,.05,.1,.76,1.48,C.iron);
              put(s,u-.83,u-.17,.1,.115,.91,1.29,C.screen,false,In.Screen);
              for(let k=0;k<3;k++)put(s,u+.08+k*.22,u+.22+k*.22,.1,.14,1.01,1.08,[C.green,C.yellow,C.red][k]);
              put(s,u-.83,u+.83,.1,.29,1.32,1.38,C.steel);
            }
            // Small sorting trays and cardboard cartons on the bench.
            for(let k=0;k<3;k++){
              const a=u-.76+k*.55;
              put(s,a,a+.36,.32,.59,.76,.82,k===2?C.cardboard:color);
              if(k===2)put(s,a+.03,a+.33,.35,.56,.82,.9,C.pine);
            }
            spot('work',s,u,1.05,2,false);
          };
          for(const s of walls.slice(0,2))place([s],station);
          if(!f.spots.some(p=>p.cell===c&&p.use==='work'))tables('work',C.steel,4);
          break;
        }
        for (const s of inner.concat(outer).slice(0, 2)) place([s], (q, u) => machine(q, u, [C.green, C.blue, C.yellow][(i + s) % 3]));
        if (!walls.length) tables('work', C.steel, 4);
        all(walls, crates);
        break;
      case 'control':
        for (const s of inner) place([s], (q, u) => { put(q, u - 0.98, u + 0.98, 0, 0.03, 1.35, 2.3, C.black); for (let k = 0; k < 3; k++) { put(q, u - 0.94 + k * 0.64, u - 0.34 + k * 0.64, 0.03, 0.034, 1.4, 2.25, C.board); for (let e = 0; e < 5; e++) put(q, u - 0.9 + k * 0.64, u - 0.86 + k * 0.64 + r(k * 9 + e) * 0.44, 0.034, 0.037, 1.48 + e * 0.15, 1.54 + e * 0.15, [C.screen, C.green, C.yellow][(k + e) % 3], false, In.Screen); } });
        for (const s of walls) place([s], (q, u) => desk(q, u, 'work', 2));
        break;
      case 'cell':
        place(walls, (s, u) => bed(s, u, C.steel, C.steel));
        place(walls, (s, u) => { put(s, u - 0.12, u + 0.12, 0.05, 0.4, 0, 0.3, C.steel, true); soft(s, u - 0.18, u + 0.18, 0.05, 0.5, 0.3, 0.41, C.steel); }, [0, 0.6, -0.6, 1, -1]);
        break;
      case 'bunks':
        for (const s of walls.slice(0, 2)) place([s], (q, u) => { bed(q, u, C.olive, C.steel); if (edges[q] !== 1) return; bed(q, u, C.olive, C.steel, 1.05); for (const p of [-1.03, 0.98]) for (const e of [0, 0.88]) put(q, u + p, u + p + 0.05, e, e + 0.05, 0, 1.6, C.steel); });
        for (const u of [-0.46, 0, 0.46]) place(inner, (s, d) => locker(s, u + d, C.olive));
        break;
      case 'armory':
        place(inner, (s, u) => { put(s, u - 0.9, u + 0.9, 0, 0.04, 0.4, 1.85, C.wood); put(s, u - 0.9, u + 0.9, 0.04, 0.2, 0.4, 0.45, C.wood); put(s, u - 0.9, u + 0.9, 0.04, 0.09, 1.2, 1.24, C.wood); for (let k = 0; k < 7; k++) { const p = u - 0.78 + k * 0.25; put(s, p, p + 0.03, 0.09, 0.13, 0.85, 1.6, C.black); put(s, p - 0.01, p + 0.04, 0.08, 0.16, 0.45, 0.85, C.dark); } spot('work', s, u, 0.7, 2, false); });
        all(walls, (s, u) => { put(s, u - 0.6, u + 0.6, 0.02, 0.6, 0, 0.42, C.olive, true); put(s, u - 0.62, u + 0.62, 0, 0.62, 0.42, 0.48, C.olive); for (const p of [-0.35, 0.3]) put(s, u + p, u + p + 0.05, 0.62, 0.635, 0.3, 0.46, C.steel); });
        break;
      case 'garage':
        if(civic&&(this.b.kind===27||this.b.kind===28)){
          // An inspection or sales bench with shallow storage and a
          // clear standing area. All pieces fit the same real collision unit.
          place(walls,(q,u)=>{
            const sales=this.b.kind===28, color=sales?C.blue:C.iron;
            put(q,u-.83,u+.83,.02,.54,0,.12,color,true);
            put(q,u-.79,u+.79,.065,.51,.12,.75,color);
            put(q,u-.87,u+.87,.02,.58,.75,.82,C.steel);
            for(let k=0;k<3;k++){
              const a=u-.68+.46*k;
              put(q,a,a+.37,.51,.55,.23,.64,C.steel);
              put(q,a+.12,a+.24,.55,.58,.47,.505,C.black);
              put(q,a+.04,a+.32,.14,.37,.82,.86,sales?GOODS[k]:C.pine);
            }
            if(edges[q]===1){
              put(q,u-.64,u+.64,.04,.08,.82,1.43,C.black);
              put(q,u-.58,u-.04,.08,.10,.92,1.34,C.screen,false,In.Screen);
              for(let k=0;k<3;k++)put(q,u+.1+k*.14,u+.18+k*.14,.08,.11,1.04,1.10,GOODS[k]);
            }
            spot('work',q,u,.95,2,false);
          });
          if(this.b.kind===28)place(inner,waiting);
          else place(inner,logisticsRack);
          if(!f.spots.some(p=>p.cell===c&&p.use==='work'))tables('work',C.steel,4);
          break;
        }
        if((this.b.kind===26 && this.b.style===26)||(this.b.kind===22&&this.b.style===22&&this.b.integrity>.99&&this.b.scars.every(v=>v===0))){
          place(walls,logisticsStation);
          place(inner,logisticsRack);
          place(outer,logisticsPallet);
          break;
        }
        place(walls, (s, u) => { put(s, u - 0.85, u + 0.85, 0, 0.58, 0.82, 0.88, C.wood, true); for (const p of [-0.82, 0.76]) for (const q of [0.03, 0.49]) put(s, u + p, u + p + 0.06, q, q + 0.06, 0, 0.82, C.steel); put(s, u - 0.82, u + 0.82, 0.05, 0.53, 0.2, 0.24, C.steel); put(s, u - 0.6, u - 0.2, 0.15, 0.4, 0.88, 1.06, C.red); if (edges[s] === 1) { put(s, u - 0.8, u + 0.8, 0, 0.02, 1.15, 1.85, C.steel); for (let k = 0; k < 6; k++) put(s, u - 0.68 + k * 0.25, u - 0.64 + k * 0.25, 0.02, 0.05, 1.3, 1.55 + r(k) * 0.2, k % 2 ? C.red : C.black); } spot('work', s, u, 0.9, 2, false); });
        for (const u of [-0.46, 0, 0.46]) place(inner, (s, d) => locker(s, u + d, C.red));
        all(outer, crates);
        break;
      case 'council':
        if (i === 0) { place(walls, (s, u) => { put(s, u - 0.32, u + 0.32, 0.65, 0.95, 0, 1.08, C.dark, true); put(s, u - 0.36, u + 0.36, 0.6, 1, 1.08, 1.12, C.wood); spot('work', s, u, 0.35, 0, false); }); place(walls, flag, [1.2, -1.2, 0.9, -0.9]); }
        tables('sit', C.dark, 4);
        if(publicRooms)place(inner,publicNotice,[1.05,-1.05,.8,-.8,0]);
        break;
      case 'barn':
        // Agricultural sorting bench, produce boxes and tied straw stacks.
        // Everything is fitted as a single unit against a real wall, with
        // a standing work anchor clear of the circulation lanes.
        for (const s of walls) place([s], (q,u)=>{
          const variant=(seed+q)%3;
          if(variant===0){
            for(const k of [-.78,.02]){
              soft(q,u+k,u+k+.76,.03,.55,0,.42,C.yellow,true);
              for(const a of [.18,.58])put(q,u+k+a,u+k+a+.035,.028,.554,.414,.423,C.beige);
            }
            soft(q,u-.38,u+.36,.05,.53,.42,.82,C.gold);
            for(const a of [-.19,.18])put(q,u+a,u+a+.035,.048,.534,.815,.825,C.beige);
          }else if(variant===1){
            crates(q,u);
          }else{
            put(q,u-.8,u+.8,.03,.64,.78,.83,C.pine,true);
            for(const a of [-.76,.7])for(const v of [.06,.56])put(q,u+a,u+a+.06,v,v+.06,0,.78,C.steel,true);
            put(q,u-.7,u+.7,.06,.16,.2,.25,C.wood);
            for(const a of [-.5,.05,.43]){
              put(q,u+a,u+a+.28,.12,.42,.83,.92,C.wood);
              put(q,u+a+.025,u+a+.255,.145,.395,.92,1.03,a<0?C.green:C.yellow);
            }
          }
          spot('work',q,u,1.15,2,false);
        });
        break;
    }
    // A mounted feature per main room makes the interiors recognisable
    // across housing types without creating new collisions, task spots or LODs.
    // All composite pieces pass the existing whole-item fitting/door checks.
    if(decor && i===0 && ['living','bedroom','hall','corridor'].includes(kind)){
      place(inner,(s,u)=>{
        const d=decor.detail, h=d>=8?1.40:1.34;
        if(kind==='corridor'||kind==='hall'){
          // Narrow mail/key notice rail on the wall, no protruding floor unit.
          put(s,u-.44,u+.44,.015,.045,h,h+.30,decor.wood);
          for(let k=0;k<3;k++){const x=u-.37+k*.25;put(s,x,x+.17,.045,.060,h+.06,h+.23,decor.accent);}
        }else if(d<4||d===7){
          // Timber display shelf and personal decor in cottages/brick homes.
          put(s,u-.57,u+.57,.018,.24,h,h+.045,decor.pine);
          for(let k=0;k<3;k++){const x=u-.48+k*.30;put(s,x,x+.16,.04,.19,h+.045,h+.18+(k===d%3?.12:0),k===d%3?decor.accent:C.sheet);}
        }else{
          // Simple prints in panel blocks; wide paired frames in modern ЖК.
          const n=d>=8?2:1, w=d>=8?.36:.45;
          for(let k=0;k<n;k++){
            const x=u+(k-(n-1)/2)*(2*w+.09);
            put(s,x-w,x+w,.012,.042,h,h+.52,decor.wood);
            put(s,x-w+.035,x+w-.035,.042,.052,h+.035,h+.485,C.sheet);
            put(s,x-w+.07,x+w-.10,.052,.058,h+.10,h+.34,decor.accent);
          }
        }
      },[0,.72,-.72,1.08,-1.08]);
    }
    // Farm storage rooms may have crates on every outer wall. Their old
    // fixed wall-side worker could stand inside a crate; the reserved centre
    // aisle remains clear even when all those crates are accepted.
    if(this.b.style===7&&kind==='storage')for(const p of f.spots){
      if(p.cell===c&&p.use==='work'&&f.solids.some(o=>p.x>o.x0-RADIUS&&p.x<o.x1+RADIUS&&p.z>o.z0-RADIUS&&p.z<o.z1+RADIUS)){p.x=cx;p.z=cz;}
    }
    if (!f.spots.some((s) => s.cell === c)) spot('stand', walls[0] ?? 0, 0.2, 1.3, 0, false);
    if(this.b.style<=2 && c!==this.stairs){
      // Stand on clear circulation space for housekeeping; existing chairs serve
      // reading / relaxing rather than forcing another decorative object into the room.
      f.spots.push({use:'clean',x:cx,z:cz,y:base,heading:seed%628*.01,seated:false,floor:y,cell:c});
    }
  }

  // ---- people and rooms ------------------------------------------------------------------------------

  private homes(): boolean { return !!(LAYOUTS[this.b.style] ?? LAYOUTS[this.b.kind])?.homes; }
  private units: [number, number][] | null = null;
  private readonly unitsByFloor: (number[] | undefined)[] = [];
  private floorUnits(y: number): number[] {
    if (!this.homes() || y < 0 || y >= this.b.floors || y > (this.stairs >= 0 ? this.top : 0)) return [];
    return this.unitsByFloor[y] ??= [...new Set(this.outline(y).rooms.map(r => r.unit))].filter(u => u > 0 && u < 900);
  }
  /** Actual planned flats, floor by floor; a small house is a single home. */
  flats(): [number, number][] {
    if (!this.units) {
      this.units = [];
      if (this.homes()) for (let y = 0; y <= (this.stairs >= 0 ? this.top : 0); y++) for (const u of this.floorUnits(y)) this.units.push([y, u]);
    }
    return this.units;
  }
  /** Native flat IDs use a fixed w*d slots per storey, but not every
   * procedural floor has that many apartments. Resolve the nominal slot
   * inside its authoritative roster storey, never modulo the entire visible
   * building (which could map an upper resident into another flat/floor). */
  flatUnit(flat: number, floor?: number): [number, number] | null {
    if (!Number.isInteger(flat) || flat <= 0 || !this.homes()) return null;
    if (this.b.style === 0) return this.flats()[0] ?? null;
    const per = Math.max(1, this.b.w * this.b.d);
    const index = flat - 1, y = floor ?? Math.floor(index / per);
    if (!Number.isInteger(y)) return null;
    const units = this.floorUnits(y);
    return units.length ? [y, units[(index % per) % units.length]] : null;
  }
  room(c: number, y: number): { id: number; kind: RoomKind; unit: number; cells: number[] } | null {
    if (c < 0 || y < 0 || y >= this.b.floors) return null;
    const f = this.outline(y), id = f.room[c];
    return id < 0 ? null : { id, ...f.rooms[id] };
  }
  private readonly destinations = new Map<string, { rooms: {floor:number; cells:number[]; end:number}[]; count:number }>();
  /** The destination room is a property of the resident's activity, not the camera.
   * Only outlines are used, so the distant view never creates furniture or bodies. */
  activityRoom(id: number, act: number, flat: number, floor: number): {floor:number; cells:number[]} | null {
    const key = flat+":"+floor+":"+act;
    let saved = this.destinations.get(key);
    if (!saved) {
      const own=this.flatUnit(flat,floor);
      if (flat && this.b.style >= 1 && this.b.style <= 2 && !own) return null;
      const top=this.stairs>=0?this.top:0;
      const levels=own?[own[0]]:this.b.style===0&&flat?Array.from({length:top+1},(_,y)=>y):[clamp(floor,0,top)];
      const wanted:Partial<Record<number,RoomKind[]>>={
        0:['living','bedroom','hall','kitchen'],1:['bedroom','bunks','ward'],2:['office','boss','control','machines','shop','kitchen','garage','class','barn','reception','storage'],3:['kitchen','dining','canteen','living'],4:['shop','dining','storage'],5:['dining','living','canteen','meeting','shop'],6:['class','office'],7:['ward','bedroom','surgery'],8:['hall','corridor','reception','storage'],9:['office','machines','garage','storage'],10:['hall','storage'],11:['living','dining','bedroom','hall'],
        12:['kitchen'],13:['bath','kitchen'],14:['bath'],15:['living','kitchen','bedroom','bath','hall'],16:['kitchen','bath'],17:['living','bedroom','office','class'],18:['living','bedroom','hall'],19:['bath','kitchen'],20:['living','hall','corridor'],21:['hall','corridor'],22:['living','bedroom','hall'],23:['hall','corridor']
      };
      const fitRoom=(c:number,y:number)=>!this.requiresFit(act)||this.fit(c,y);
      const usableRoom=(r:Room,y:number)=>r.cells.some(c=>this.present(c,y))&&r.cells.every(c=>fitRoom(c,y));
      let all=levels.map(y=>({floor:y,rooms:this.outline(y).rooms.filter(r=>(!own||r.unit===own[1])&&usableRoom(r,y))}));
      if(!all.some(a=>a.rooms.length))all=levels.map(y=>({floor:y,rooms:this.outline(y).rooms.filter(r=>(!own||r.unit<=0)&&usableRoom(r,y))}));
      const preferences=act===8?[]:act===2&&this.b.style===12?['class','office','canteen','reception'] as RoomKind[]:act===2&&this.b.kind===6&&this.b.style===6&&floor===0?['machines','control','storage','office'] as RoomKind[]:wanted[act]??[];
      if(act===8){
        const usable=all.map(a=>({floor:a.floor,rooms:a.rooms.filter(r=>r.kind!=='stairs'&&r.kind!=='corridor'&&r.cells.some(c=>c!==this.stairs&&this.present(c,a.floor)))}));
        if(usable.some(a=>a.rooms.length))all=usable;
      }
      // Use all rooms of the first available kind, not a different random room per window.
      let candidates=all;
      for(const kind of preferences){const match=all.map(a=>({floor:a.floor,rooms:a.rooms.filter(r=>r.kind===kind)}));if(match.some(a=>a.rooms.length)){candidates=match;break;}}
      // The candidate sequence is immutable for this Interior. Flatten it
      // once, retaining its original floor/room order and weighted ranges.
      const rooms:{floor:number;cells:number[];end:number}[]=[];
      let count=0;
      for(const a of candidates)for(const r of a.rooms){
        const weight=act===8?r.cells.length:1;
        if(weight){count+=weight;rooms.push({floor:a.floor,cells:r.cells,end:count});}
      }
      saved={rooms,count};this.destinations.set(key,saved);
    }
    const {rooms,count}=saved;
    if(!count)return null;
    const n=hash(id)%count;
    // All ordinary activities except the weighted circulation selection
    // have one ticket per room, so the hash is already the room index.
    let k=n;
    if(act===8){
      let lo=0,hi=rooms.length;
      while(lo<hi){const m=(lo+hi)>>>1;if(n<rooms[m].end)hi=m;else lo=m+1;}
      k=lo;
    }
    const r=rooms[k];return {floor:r.floor,cells:r.cells};
  }
  private readonly circulationCache=new Map<number,number[]>();
  /** Public circulation lights on a floor used by awake people. */
  circulation(y:number):number[] {
    if(y<0||y>=this.b.floors)return [];
    let cells=this.circulationCache.get(y);if(!cells){cells=this.outline(y).rooms.filter(r=>['corridor','stairs','hall','reception'].includes(r.kind)).flatMap(r=>r.cells);this.circulationCache.set(y,cells);}return cells;
  }
  /** Ordinary domestic activity also needs habitable rooms; repair teams
   * and departing residents still use actual walkable damaged areas. */
  private habitabilityChanges?:boolean;
  requiresFit(act:number):boolean {
    // Keep ordinary healthy-home selection exactly as before; cache the
    // local defect check once for the immutable building snapshot.
    if(act===2||act===6)return true;
    if(!this.homes()||act===9||act===10||act===23)return false;
    return this.navigationDefects();
  }
  navigationDefects():boolean {
    return this.habitabilityChanges??=(this.b.modules.some(v=>v!==0&&v!==1)
      ||this.b.scars.some(v=>v>1)||this.b.glass.some(v=>(v&3)===2||((v>>2)&3)===2||((v>>4)&3)===2||((v>>6)&3)===2));
  }
  /** Walls all round, no broken window, rubbish cleared away: people can work here. */
  private fits = new Map<number, boolean[]>();
  fit(c: number, y: number): boolean {
    let good = this.fits.get(y);
    if (!good) {
      const f=this.outline(y);
      good=this.furnishable(f,y);
      // Each immutable room's suitability is the same for all residents
      // sharing it. Cache the final result, not just its first predicate.
      for(const [id,r] of f.rooms.entries())good[id]=!!good[id]&&r.cells.every(k=>this.mess(k,y)<2&&this.slab(k,y+1)===0);
      this.fits.set(y,good);
    }
    const r = this.room(c, y);
    return !!r && !!good[r.id];
  }
  leaves(from: number, to: number): Leaf[] {
    const out: Leaf[] = [];
    for (let y = Math.max(0, from); y <= Math.min(this.b.floors - 1, to); y++) out.push(...this.floor(y).leaves);
    return out;
  }
  private entranceLeaf: Leaf | null | undefined;
  /** Door geometry for an active near shell. Its ground-floor placeholder
   * is suppressed for the whole building, even when the active interior
   * floor window starts upstairs. Keep just the real hinged front leaf,
   * not every door and fitting downstairs. The immutable floor owns it. */
  visibleLeaves(from: number, to: number): Leaf[] {
    const leaves = this.leaves(from, to);
    if (this.b.open && from > 0) {
      if (this.entranceLeaf === undefined) this.entranceLeaf = this.floor(0).leaves.find(l => l.front) ?? null;
      if (this.entranceLeaf) leaves.push(this.entranceLeaf);
    }
    return leaves;
  }
  /** What a shut door leaves no way through. */
  static bar(l: Leaf): Solid {
    const along = l.side % 2 ? 0.08 : l.half, across = l.side % 2 ? l.half : 0.08;
    return { x0: l.x - along, x1: l.x + along, z0: l.z - across, z1: l.z + across };
  }
  writeLeaves(m: MeshWriter, leaves: Leaf[]): void {
    m.slot = this.b.slot;
    for (const l of leaves) {
      const [dx, dz] = DIR[l.side], w = 2 * l.half - 0.08, a = l.open * 1.62, s = Math.sin(a), c = Math.cos(a), base = this.b.y + l.floor * FLOOR;
      // From the hinge: along the leaf and across it, turning into the room.
      const ux = -dz, uz = dx, hx = l.x - dx * l.depth * 0.5 + ux * (l.half - 0.04), hz = l.z - dz * l.depth * 0.5 + uz * (l.half - 0.04);
      const ax = -ux * c - dx * s, az = -uz * c - dz * s, bx = -dx * c + ux * s, bz = -dz * c + uz * s;
      m.move = [ax, 0, bx, hx, 0, 1, 0, base, az, 0, bz, hz];
      const color = l.front ? C.dark : l.unit ? C.wood : C.pine, beyond = this.next(l.cell, l.side);
      for (const k of [-1, 1]) {
        // Each face takes the light of the room it looks into.
        ({ lamp: m.lamp, flags: m.flags } = this.lighting(k > 0 || beyond < 0 || !this.present(beyond, l.floor) ? l.cell : beyond, l.floor));
        const box = (x0: number, y0: number, x1: number, y1: number, d0: number, d1: number, tint: number): void => m.box(x0, y0, Math.min(k * d0, k * d1), x1, y1, Math.max(k * d0, k * d1), tint, In.Plain);
        box(0, 0.02, w, l.height - 0.03, 0, 0.022, color);
        box(0.12, 0.2, w - 0.12, 0.92, 0.022, 0.03, color); box(0.12, 1.12, w - 0.12, l.height - 0.18, 0.022, 0.03, color);
        box(w - 0.14, 1.0, w - 0.03, 1.025, 0.045, 0.065, C.steel);
        if (l.unit || l.front) box(w - 0.07, 1.1, w - 0.035, 1.15, 0.022, 0.034, C.gold);
      }
    }
    m.move = null; m.lamp = null; m.flags = 0;
  }

  // ---- moving about ---------------------------------------------------------------------------------

  /** Check the point against the same surviving polygon used for the
   * visible slab. The missing strip is not a walkable invisible floor. */
  private onFloor(c:number,y:number,x:number,z:number):boolean {
    if(!this.present(c,y))return false;
    const slab=this.slab(c,y);
    if(slab!==2&&slab!==3)return true;
    const [cx,cz]=this.centre(c),seed=hash(this.b.seed+c*31+y);
    return slab===3?carries(this.sx,this.sz,this.edges(c,y),seed,x-cx,z-cz)
      :!slabOpening(seed,this.sx,this.sz,x-cx,z-cz);
  }
  /** Height of the floor or the stairs under a point close to `y`, or null. */
  support(x: number, z: number, y: number): number | null {
    const c = this.cellAt(x, z), rel = y - this.b.y;
    if (c < 0) return null;
    if (c === this.stairs && this.top > 0) {
      const [cx, cz] = this.centre(c), [dx, dz] = DIR[this.stairSide], run = this.run();
      const v = run / 2 - (x - cx) * dx - (z - cz) * dz, u = (z - cz) * dx - (x - cx) * dz;
      const h = 1.5 * clamp((v - FIRST_STEP) / (run - LANDING - FIRST_STEP), 0, 1);
      let best: number | null = null;
      for (let k = 0; k < this.top; k++) {
        const s = k * FLOOR + (u < 0 ? h : FLOOR - h);
        if (Math.abs(s - rel) < STEP_UP && (best === null || Math.abs(s - rel) < Math.abs(best - rel)) && this.stairFlight(k)) best = s;
      }
      return best === null ? null : this.b.y + best;
    }
    const k = Math.round(rel / FLOOR), [mx, mz] = this.centre(c);
    if (this.present(c,k) && this.slab(c,k)) {
      let level=k;
      while (this.holed(c,level) && slabOpening(hash(this.b.seed+c*31+level),this.sx,this.sz,x-mx,z-mz)) level--;
      if(this.slab(c,level)===3&&!this.onFloor(c,level,x,z))return null;
      const sag=this.slab(c,level)===1 ? .29*deflection((x-mx)*2/this.sx,(z-mz)*2/this.sz) : 0;
      return this.b.y + level*FLOOR - sag;
    }
    return Math.abs(k * FLOOR - rel) < STEP_UP * 1.6 && this.present(c, k) ? this.b.y + k * FLOOR : null;
  }

  /** Where a person moving to (x, z) from height `y` ends up standing; null when something is in the way. */
  static step(near: Interior[], x: number, z: number, y: number, ground: Ground, barred: Solid[] = []): number | null {
    let floor: number | null = null, over = false;
    for (const i of near) {
      const c = i.cellAt(x, z), rel = y - i.b.y;
      const level = clamp(Math.floor((rel + 0.35) / FLOOR), 0, i.b.floors - 1);
      for (const s of i.floor(level).solids) if (x > s.x0 - RADIUS && x < s.x1 + RADIUS && z > s.z0 - RADIUS && z < s.z1 + RADIUS) return null;
      for (const s of barred) if (x > s.x0 - RADIUS && x < s.x1 + RADIUS && z > s.z0 - RADIUS && z < s.z1 + RADIUS) return null;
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

  private readonly routes=new Map<string,[number,number,number][]>();
  // Continue one breadth-first search per recent origin instead of
  // rescanning the same corridors for each new spot or unsuccessful retry.
  // The search queue and neighbour order are identical to the original BFS.
  private readonly routeSearches=new Map<number,{back:Int32Array;queue:number[];scanned:number}>();
  /** Waypoints between two spots, through doors and up the stairs; empty when there is no way. */
  route(from: { cell: number; floor: number }, to: { cell: number; floor: number }): [number, number, number][] {
    const start = from.floor * this.layer + from.cell, goal = to.floor * this.layer + to.cell;
    const routeKey=start+":"+goal,known=this.routes.get(routeKey);if(known)return known;
    // A planned but missing room or stair landing is not a walkable node.
    const walkable=(c:number,y:number)=>c>=0&&c<this.layer&&this.present(c,y)&&!this.holed(c,y);
    if(!walkable(from.cell,from.floor)||!walkable(to.cell,to.floor))return [];
    let search=this.routeSearches.get(start);
    if(!search){
      const back=new Int32Array(this.layer*this.b.floors).fill(-2);
      back[start]=-1;search={back,queue:[start],scanned:0};
      if(this.routeSearches.size>=16)this.routeSearches.delete(this.routeSearches.keys().next().value!);
      this.routeSearches.set(start,search);
    }else{
      // Keep commonly reused entry/landing searches while bounding memory.
      this.routeSearches.delete(start);this.routeSearches.set(start,search);
    }
    const {back,queue}=search;
    while(search.scanned<queue.length&&back[goal]===-2){
      const at=queue[search.scanned++],c=at%this.layer,y=Math.floor(at/this.layer),f=this.outline(y);
      const visit=(n:number):void=>{if(back[n]===-2&&walkable(n%this.layer,Math.floor(n/this.layer))){back[n]=at;queue.push(n);}};
      for(let s=0;s<4;s++){
        const n=this.next(c,s),e=this.edge(f,c,y,s);
        if((e===0||(e===2&&this.wallDamage(c,y,s)!=='bow')||this.wallDamage(c,y,s)==='fall')&&n!==this.stairs&&c!==this.stairs&&this.present(n,y))visit(y*this.layer+n);
      }
      if(c===this.landing)for(const d of [-1,1])if(y+d>=0&&y+d<=this.top&&this.stairFlight(Math.min(y,y+d)))visit((y+d)*this.layer+c);
    }
    if(back[goal]===-2){
      if(this.routes.size>4096)this.routes.clear();
      this.routes.set(routeKey,[]);return [];
    }
    const nodes:number[]=[];
    for(let n=goal;n!==-1;n=back[n])nodes.push(n);
    nodes.reverse();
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
    if(this.routes.size>4096)this.routes.clear();
    this.routes.set(routeKey,out);return out;
  }
  /** Replan from the position already occupied by a displayed resident.
   * A staircase position can only join an existing flight and landing. */
  routeAt(point:[number,number,number],to:{cell:number;floor:number}):[number,number,number][] {
    const [x,y,z]=point,c=this.cellAt(x,z),floor=Math.round((y-this.b.y)/FLOOR);
    const supported=this.support(x,z,y);
    if(c<0||supported===null||Math.abs(supported-y)>.95)return [];
    if(c!==this.stairs){const way=this.route({cell:c,floor},to);return way.length?[point,...way]:[];}
    type P=[number,number,number];
    const [lx,lz]=this.centre(this.landing),rel=(y-this.b.y)/FLOOR;
    let best:P[]|null=null,distance=Infinity;
    for(let k=Math.max(0,Math.floor(rel)-1);k<=Math.min(this.top-1,Math.floor(rel));k++){
      if(!this.stairFlight(k))continue;
      const h=this.b.y+k*FLOOR;
      const flight:P[]=[[lx,h,lz],...this.flights().map(([a,v,b]):P=>[a,h+v,b]),[lx,h+FLOOR,lz]];
      let segment=0,nearest=point,gap=Infinity;
      for(let j=1;j<flight.length;j++){
        const a=flight[j-1],b=flight[j],v=b.map((n,i)=>n-a[i]),len=v.reduce((sum,n)=>sum+n*n,0);
        const t=clamp(v.reduce((sum,n,i)=>sum+n*(point[i]-a[i]),0)/Math.max(.001,len),0,1);
        const q=a.map((n,i)=>n+t*v[i]) as P,d=Math.hypot(q[0]-x,q[1]-y,q[2]-z);
        if(d<gap){nearest=q;gap=d;segment=j;}
      }
      if(gap>.85)continue;
      for(const up of [false,true]){
        const way=this.route({cell:this.landing,floor:k+(up?1:0)},to);
        if(!way.length)continue;
        const path=[point,nearest,...(up?flight.slice(segment):flight.slice(0,segment).reverse()),...way];
        let length=0;for(let j=1;j<path.length;j++)length+=Math.hypot(path[j][0]-path[j-1][0],path[j][1]-path[j-1][1],path[j][2]-path[j-1][2]);
        if(length<distance){distance=length;best=path;}
      }
    }
    return best??[];
  }
  private flights(): [number, number, number][] {
    const [cx, cz] = this.centre(this.stairs), [dx, dz] = DIR[this.stairSide], run = this.run(), q = 0.7;
    const p = (u: number, v: number, h: number): [number, number, number] => [cx + dx * (run / 2 - v) - dz * u, h, cz + dz * (run / 2 - v) + dx * u];
    return [p(-q, 0, 0), p(-q, FIRST_STEP, 0), p(-q, run - LANDING, 1.5), p(-q, run - LANDING / 2, 1.5), p(q, run - LANDING / 2, 1.5), p(q, run - LANDING, 1.5), p(q, FIRST_STEP, 3), p(q, 0, 3)];
  }

  private readonly spotFloors=new Map<number,Spot[]>();
  spotsOnFloor(y:number):Spot[]{
    if(y<0||y>this.top&&y!==0)return [];
    let known=this.spotFloors.get(y);
    if(!known){const all=this.floor(y).spots.filter(p=>this.present(p.cell,y)&&!this.holed(p.cell,y)&&this.onFloor(p.cell,y,p.x,p.z));const calm=all.filter(p=>this.mess(p.cell,y)<2);known=calm.length?calm:all;this.spotFloors.set(y,known);}
    return known;
  }
  private readonly localSolids=new Map<number,Solid[]>();
  private solidsAt(c:number,y:number):Solid[]{
    const key=y*this.layer+c,known=this.localSolids.get(key);if(known)return known;
    const [cx,cz]=this.centre(c),r=RADIUS;
    const local=this.floor(y).solids.filter(s=>s.x1>cx-this.sx/2-r&&s.x0<cx+this.sx/2+r&&s.z1>cz-this.sz/2-r&&s.z0<cz+this.sz/2+r);
    this.localSolids.set(key,local);return local;
  }
  /** Cheap local collision check for animation lanes, using the same real furniture. */
  clearStanding(x:number,z:number,y:number):boolean{
    const c=this.cellAt(x,z),floor=Math.round((y-this.b.y)/FLOOR);
    if(c<0||c===this.stairs||this.holed(c,floor)||!this.onFloor(c,floor,x,z))return false;
    return !this.solidsAt(c,floor).some(s=>x>s.x0-RADIUS&&x<s.x1+RADIUS&&z>s.z0-RADIUS&&z<s.z1+RADIUS);
  }
  private readonly standing=new Map<number,Spot[]>();
  /** Real free floor area, independent of the small number of furniture anchors.
   * Keep the main crossing of the room and stair mouths clear when possible. */
  standingSpots(c:number,y:number):Spot[]{
    const key=y*this.layer+c,known=this.standing.get(key);if(known)return known;
    const out:Spot[]=[];this.standing.set(key,out);
    if(c===this.stairs||!this.present(c,y)||this.holed(c,y))return out;
    const [cx,cz]=this.centre(c),base=this.b.y+y*FLOOR;
    const solids=this.solidsAt(c,y);
    const nx=Math.max(1,Math.floor((this.sx-.72)/.62)+1),nz=Math.max(1,Math.floor((this.sz-.72)/.62)+1);
    for(let a=0;a<nx;a++)for(let b=0;b<nz;b++){
      const x=cx+(a-(nx-1)/2)*.62,z=cz+(b-(nz-1)/2)*.62;
      const ox=x-cx,oz=z-cz,f=this.outline(y);
      if(Math.hypot(ox,oz)<.53)continue;
      if([0,1,2,3].some(side=>{const [dx,dz]=DIR[side],e=this.edge(f,c,y,side);return (e===0||e===2||e===4)&&ox*dx+oz*dz>0&&Math.abs(ox*dz-oz*dx)<.4;}))continue;
      if(solids.some(s=>x>s.x0-RADIUS&&x<s.x1+RADIUS&&z>s.z0-RADIUS&&z<s.z1+RADIUS))continue;
      const h=this.support(x,z,base);
      if(h===null||Math.abs(h-base)>.25)continue;
      out.push({use:'stand',x,z,y:h+.02,heading:0,seated:false,floor:y,cell:c});
    }
    // Prefer positions outside the routes connecting the room's doors.
    out.sort((a,b)=>Math.min(Math.abs(b.x-cx),Math.abs(b.z-cz))-Math.min(Math.abs(a.x-cx),Math.abs(a.z-cz)));
    return out;
  }
  /** Every place someone can be at, on all floors that can be reached. */
  spots(): Spot[] {
    if (!this.all) { this.all = []; for (let y = 0; y <= (this.stairs >= 0 ? this.top : 0); y++) this.all.push(...this.floor(y).spots.filter(p=>!this.holed(p.cell,y)&&this.onFloor(p.cell,y,p.x,p.z)));
      const calm = this.all.filter((s) => this.mess(s.cell, s.floor) < 2);
      if (calm.length) this.all = calm; }
    return this.all;
  }
  private all: Spot[] | null = null;

  // ---- wreckage -------------------------------------------------------------------------------------

  private bounds(c: number): { x0: number; z0: number; x1: number; z1: number } {
    const [x, z] = this.centre(c), hx = this.sx / 2 - 0.22, hz = this.sz / 2 - 0.22;
    return { x0: x - hx, z0: z - hz, x1: x + hx, z1: z + hz };
  }

  /** Bounding box of a complete transformed prop, not of one constituent
   * piece. Keep the same placement for every part of a chair or cabinet. */
  private movedBox(b:Box,t:Move):Box {
    const out={x0:Infinity,y0:Infinity,z0:Infinity,x1:-Infinity,y1:-Infinity,z1:-Infinity};
    for(const x of [b.x0,b.x1])for(const y of [b.y0,b.y1])for(const z of [b.z0,b.z1]){
      const a=t[0]*x+t[1]*y+t[2]*z+t[3],h=t[4]*x+t[5]*y+t[6]*z+t[7],q=t[8]*x+t[9]*y+t[10]*z+t[11];
      out.x0=Math.min(out.x0,a);out.x1=Math.max(out.x1,a);
      out.y0=Math.min(out.y0,h);out.y1=Math.max(out.y1,h);
      out.z0=Math.min(out.z0,q);out.z1=Math.max(out.z1,q);
    }
    return out;
  }

  /** Place a loose visual prop only on a surviving room surface within its
   * own cell, or on the ground of that lot. The transformed footprint is
   * checked after rotation/tilt; a missing edge must not become an invisible
   * shelf. Small offsets are deterministic and never cross into another room. */
  private seatLoose(box:Box,c:number,y:number,move:Move|null,margin=.22):Move|null {
    const t=move?[...move]:[1,0,0,0,0,1,0,0,0,0,1,0],o=this.movedBox(box,t),[cx,cz]=this.centre(c);
    const room={x0:cx-this.sx/2+margin,x1:cx+this.sx/2-margin,z0:cz-this.sz/2+margin,z1:cz+this.sz/2-margin};
    const minX=room.x0-o.x0,maxX=room.x1-o.x1,minZ=room.z0-o.z0,maxZ=room.z1-o.z1;
    if(minX>maxX||minZ>maxZ)return null;
    const x=clamp(0,minX,maxX),z=clamp(0,minZ,maxZ);
    // An intact horizontal room needs only the ordinary room bounds.
    if(y===0||this.present(c,y)&&c!==this.stairs&&!this.slab(c,y)){
      t[3]+=x;t[11]+=z;t[7]+=this.b.y+y*FLOOR+.025-o.y0;
      return t;
    }
    // Prefer the original position, then the closest alternatives inside
    // this room. The small fixed grid bounds work even on a crowded map.
    const xs=Array.from(new Set([x,minX,maxX,(minX+maxX)/2]));
    const zs=Array.from(new Set([z,minZ,maxZ,(minZ+maxZ)/2]));
    const offsets=xs.flatMap(dx=>zs.map(dz=>[dx,dz] as const)).sort((a,b)=>a[0]*a[0]+a[1]*a[1]-b[0]*b[0]-b[1]*b[1]);
    for(let level=y;level>=0;level--){
      if(level>0&&(!this.present(c,level)||c===this.stairs))continue;
      for(const [dx,dz] of offsets){
        let h=-Infinity,valid=true;
        for(const px of [o.x0,(o.x0+o.x1)/2,o.x1])for(const pz of [o.z0,(o.z0+o.z1)/2,o.z1]){
          const xx=px+dx,zz=pz+dz;
          if(level>0&&!this.onFloor(c,level,xx,zz)){valid=false;break;}
          const top=this.b.y+level*FLOOR;
          // A lower display surface must be reachable through the same
          // opening, not hidden under another surviving slab.
          if(level<y&&this.land(c,y,xx,zz)>top+.03){valid=false;break;}
          const point=this.slab(c,level)===1?top-.29*deflection(2*(xx-cx)/this.sx,2*(zz-cz)/this.sz):top;
          h=Math.max(h,point);
        }
        if(!valid)continue;
        t[3]+=dx;t[11]+=dz;t[7]+=h+.025-o.y0;
        return t;
      }
    }
    return null;
  }

  /** Where displaced pieces of furniture and window frames are shown. */
  private scatter(f: Floor, y: number): Map<number, Move> {
    const boxes = new Map<number, Box & { cell: number }>(), out = new Map<number, Move>(), floor = this.b.y + y * FLOOR + 0.03;
    const works = this.b.works, tidy = f.rooms.map(() => false), good = works ? this.furnishable(f, y) : tidy;
    if (works) for (let c = 0; c < this.layer; c++) if (f.room[c] >= 0 && works[y * this.layer + c] & 64) tidy[f.room[c]] = true;
    for (const p of f.pieces) {
      // The builders emptied this room and will furnish it when its walls stand.
      if (p.item && tidy[f.room[p.cell]] && !good[f.room[p.cell]]) { out.set(p.item, GONE); continue; }
      const key = p.item || (p.frame ? -(p.cell * 8 + p.frame) : 0);
      if (!key || !this.mess(p.cell, y)) continue;
      const o = boxes.get(key);
      if (!o) boxes.set(key, { x0: p.x0, y0: p.y0, z0: p.z0, x1: p.x1, y1: p.y1, z1: p.z1, cell: p.cell });
      else { o.x0 = Math.min(o.x0, p.x0); o.y0 = Math.min(o.y0, p.y0); o.z0 = Math.min(o.z0, p.z0); o.x1 = Math.max(o.x1, p.x1); o.y1 = Math.max(o.y1, p.y1); o.z1 = Math.max(o.z1, p.z1); }
    }
    for (const [key, o] of boxes) {
      const level = this.mess(o.cell, y), seed = hash(this.b.seed + key * 7919 + y * 101), r = (k: number): number => rand(seed + k), s = (k: number): number => r(k) * 2 - 1;
      const room = this.bounds(o.cell);
      // Builders put the furniture back before they touch the walls. What hung on a broken wall comes back with the wall.
      const put = key > 0 && ((works?.[y * this.layer + o.cell] ?? 0) & 64) !== 0;
      if (put && o.y0 > floor + 0.9 && this.unheld(o, y)) { out.set(key, GONE); continue; }
      if (put) continue;
      if (key < 0) {
        const side = -key % 8 - 1;
        if (level < 2 || ((this.b.glass[y * this.layer + o.cell] >> (side * 2)) & 3) !== 2) continue;
        if (r(1) < (level === 3 ? 0.65 : 0.25)) { out.set(key, toss(o, room, floor, s(2) * 0.8, 1.45, s(3), s(4))); continue; }
        // Bent, but still hanging in the opening: skewed and pushed into the room.
        const [dx, dz] = DIR[side], roll = s(5) * 0.13, lean = 0.08 + r(6) * 0.2, cx = (o.x0 + o.x1) / 2, cz = (o.z0 + o.z1) / 2, low = o.y0;
        out.set(key, [1, -dx * lean + dz * roll, 0, (dx * lean - dz * roll) * low, dz * roll, 1, dx * roll, -roll * (dz * cx + dx * cz), 0, -dz * lean + dx * roll, 1, (dz * lean - dx * roll) * low]);
        continue;
      }
      const hung = o.y0 > floor + 0.9, tall = o.y1 - o.y0 > 0.3, reach = [0, 0.18, 0.7, 2.5][level];
      if (level === 1 && !(hung && this.unheld(o, y))) { if (!hung) out.set(key, toss(o, room, o.y0, s(1) * 0.2, 0, s(2) * reach, s(3) * reach)); continue; }
      const falls = level === 3 && tall || hung && this.unheld(o, y) || Math.min(o.x1 - o.x0, o.z1 - o.z0) < 2 && (hung || (tall && r(4) < (level === 3 ? 0.8 : 0.45))), tip = falls ? (r(5) < 0.5 ? 1 : -1) * (1.35 + r(6) * 0.35) : tall ? s(6) * 0.06 : 0;
      out.set(key, toss(o, room, floor, s(1) * (level === 3 ? 3 : 1.1), tip, s(2) * reach, s(3) * reach));
    }
    // A room can have an uneven exposed edge even when the furniture had
    // no separate condition mark. Validate the whole loose item after
    // scatter, including window frames, without moving intact wall decor.
    const complete=new Map<number,Box&{cell:number}>();
    for(const p of f.pieces){
      const key=p.item||(p.frame?-(p.cell*8+p.frame):0);
      if(!key||out.get(key)===GONE||!out.has(key)&&!this.wrecked(p.cell,y))continue;
      const a=complete.get(key);
      if(!a)complete.set(key,{...p});
      else {a.x0=Math.min(a.x0,p.x0);a.y0=Math.min(a.y0,p.y0);a.z0=Math.min(a.z0,p.z0);a.x1=Math.max(a.x1,p.x1);a.y1=Math.max(a.y1,p.y1);a.z1=Math.max(a.z1,p.z1);}
    }
    for(const [key,box] of complete){
      let t=out.get(key)??null;
      const bottom=t?this.movedBox(box,t).y0:box.y0;
      const detached=box.y0>floor+.4&&this.unheld(box,y);
      if(bottom>floor+.4&&!detached)continue; // intact hanging fixture
      if(detached&&bottom>floor+.4)t=toss(box,this.bounds(box.cell),floor,rand(hash(this.b.seed+key*71+y))*6.28,1.2,0,0);
      if(!t&&!this.slab(box.cell,y))continue; // ordinary unchanged item
      const placed=this.seatLoose(box,box.cell,y,t,t ? .22 : .02);
      out.set(key,placed??GONE);
    }
    return out;
  }

  /** Nothing to hang this on: the nearest wall is torn, bent or gone. */
  private unheld(o: Box & { cell: number }, y: number): boolean {
    const [cx, cz] = this.centre(o.cell);
    const gap = [o.z0 - (cz - this.sz / 2), cx + this.sx / 2 - o.x1, cz + this.sz / 2 - o.z1, o.x0 - (cx - this.sx / 2)], side = gap.indexOf(Math.min(...gap));
    return gap[side] < 0.6 && this.wallDamage(o.cell, y, side) !== 'intact';
  }

  /** Plaster, bricks and papers on the floor, and what is left of a light ceiling. */
  private litter(m: MeshWriter, f: Floor, c: number, y: number): void {
    const level = this.mess(c, y), room = this.bounds(c), floor = this.b.y + y * FLOOR + 0.025, seed = hash(this.b.seed + c * 193 + y * 977), kind = f.rooms[f.room[c]].kind;
    const r = (k: number): number => rand(seed + k);
    if (c === this.stairs || this.holed(c, y)) return;
    ({ lamp: m.lamp, flags: m.flags } = this.lighting(c, y));
    const open = [0, 1, 2, 3].filter((s) => this.breached(c, y, s)), many = [0, 4, 9, 14][level] + open.length * 9;
    for (let k = 0; k < many; k++) {
      if (r(1000 + k) < this.swept(c, y)) continue;
      const big = k < open.length * 9, w = big ? 0.1 + r(k * 9) * 0.32 : 0.05 + r(k * 9) * 0.16, h = big ? w * 0.6 : 0.012;
      if (w * 2 < m.small) continue;
      let x = room.x0 + r(k * 9 + 1) * (room.x1 - room.x0), z = room.z0 + r(k * 9 + 2) * (room.z1 - room.z0);
      if (big) { const [dx, dz] = DIR[open[k % open.length]], near = r(k * 9 + 3) ** 2 * 1.6; if (dx) x = dx > 0 ? room.x1 - near : room.x0 + near; else z = dz > 0 ? room.z1 - near : room.z0 + near; }
      const box={ x0:x-w,y0:0,z0:z-w*.7,x1:x+w,y1:h,z1:z+w*.7 };
      m.move=this.seatLoose(box,c,y,toss(box,room,floor,r(k*9+4)*6.28,big?(r(k*9+5)-.5)*1.2:0,0,0));
      if(!m.move)continue;
      m.box(x - w, 0, z - w * 0.7, x + w, big && this.glazed(y, open[k % open.length]) ? 0.015 : h, z + w * 0.7, big && this.glazed(y, open[k % open.length]) ? rgb(0xa9c4c9) : big ? (k % 3 ? C.concrete : rgb(0x9a5a44)) : k % 2 ? C.white : C.cardboard, In.Plain, true);
    }
    if (SUSPENDED.has(kind) && level > 1 && !this.slab(c,y+1) && (this.present(c,y+1)||!this.planned(c,y+1))) {
      const top = floor + 2.84, nx = Math.max(3, Math.round(this.sx / 0.9)), nz = Math.max(3, Math.round(this.sz / 0.9)), w = this.sx / nx, d = this.sz / nz, [cx, cz] = this.centre(c);
      for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
        const k = 500 + (j * nx + i) * 5, x0 = cx - this.sx / 2 + i * w + 0.02, z0 = cz - this.sz / 2 + j * d + 0.02, x1 = x0 + w - 0.04, z1 = z0 + d - 0.04, stays = level === 3 ? 0.15 : 0.5;
        const box: Box = { x0, y0: top, z0, x1, y1: top + 0.03, z1 };
        m.move = null;
        if (r(k) > stays) {
          if (r(k + 1) < 0.2) { const a = 0.7 + r(k + 2) * 0.6, q = Math.cos(a), s = Math.sin(a); m.move = [1, 0, 0, 0, 0, q, -s, top - top * q + z0 * s, 0, s, q, z0 - top * s - z0 * q]; }
          // Fallen tiles are swept up, but the ceiling stays open until it is repaired.
          else if (r(k + 1) < 0.65 && r(k + 9) >= this.swept(c, y)) {
            m.move=this.seatLoose(box,c,y,toss(box,room,floor,r(k+2)*6.28,(r(k+3)-.5)*.7,r(k+4)-.5,r(k+2)-.5));
            if(!m.move)continue;
          }
          else continue;
        }
        m.box(x0, top, z0, x1, top + 0.03, z1, C.white, In.Plain, true);
      }
    }
    m.move = null; m.flags = 0;
  }

  /** Persistent chunks on the first intact surface below the failed panel. */
  private fragments(m:MeshWriter,c:number,y:number,seed:number,color:number,count=8):void {
    if (m.light) return;
    while (this.holed(c,y)) y--;
    const room=this.bounds(c);
    for(let j=0;j<count;j++){
      if (rand(seed + j * 7 + 20) < this.swept(c, y)) continue;
      const k=seed+j*7, x=room.x0+rand(k)*(room.x1-room.x0), z=room.z0+rand(k+1)*(room.z1-room.z0);
      const a=.12+rand(k+2)*.5, b=a*.62, h=.07+.15*rand(k+3);
      const box={x0:x-a,x1:x+a,y0:0,y1:h,z0:z-b,z1:z+b};
      m.move=this.seatLoose(box,c,y,toss(box,room,this.b.y+y*FLOOR+.025,rand(k+4)*6.28,rand(k+5)*.85,0,0));
      if(!m.move)continue;
      m.box(x-a,0,z-b,x+a,h,z+b,j%3 ? C.concrete : color,In.Plain,true);
      if(j%3===0) m.box(x-a,h,z-.016,x+a,h+.022,z+.016,C.iron,In.Plain,true);
    }
    m.move=null;
  }

  /** The blocked passage already has a solid collision panel. Its rendering
   * still needs the authored jamb and closed leaf on both sides, rather than
   * depicting the centre of a plain reinforced wall in their place. Never
   * put a leaf in a missing room or an originally doorless partition. */
  private jammedLeaf(c:number,y:number,s:number):Leaf|null {
    const floor=this.outline(y);
    return this.present(c,y)&&this.present(this.next(c,s),y)&&this.edge(floor,c,y,s)===2
      ?this.makeLeaf(floor,c,y,s,false):null;
  }

  private tear(m: MeshWriter, t: Tear, y: number): void {
    const { cell: c, side } = t, [cx, cz] = this.centre(c), base = this.b.y + y * FLOOR, { lamp, flags } = this.lighting(c, y), core = { color: C.concrete, mat: In.Plain as number, iron: C.iron, ironMat: In.Plain as number };
    m.flags = flags || 8; m.lamp = lamp;
    if (side < 0) {
      const level=y+(side===-2?1:0), seed=hash(this.b.seed+c*31+level);
      const flat={color:C.concrete,mat:In.Plain as number,lamp};
      const up={...flat,normal:[0,1,0] as [number,number,number]}, down={...flat,normal:[0,-1,0] as [number,number,number]};
      const fractured=this.holed(c,level);
      const at=(u:number,h:number,v:number):[number,number,number]=>{
        const sag=fractured ? deflection(2*u/this.sx,2*h/this.sz)*(.44+.27*Math.sin(5*u+2*h)) : 0;
        return [cx+u,this.b.y+level*FLOOR+.02-v-sag,cz+h];
      };
      if (this.slab(c,level)===3) brokenSlab(m,cx,this.b.y+level*FLOOR,cz,this.sx,this.sz,this.edges(c,level),seed,C.concrete,In.Plain,C.iron);
      else if (!fractured) bowedPlate(m,at,this.sx,this.sz,.16,.29,seed,up,down);
      else {
        tornPlate(m,at,this.sx,this.sz,.16,seed,up,down,core);
        this.fragments(m,c,level-1,seed,C.concrete);
      }
    } else {
      const [dx, dz] = DIR[side], half = (dx ? this.sx : this.sz) / 2, w = dx ? this.sz : this.sx, id = Math.min(c, this.next(c, side)) * 4 + (side % 2), flip = side > 1 ? -1 : 1;
      const mode=this.wallDamage(c,y,side), seed=hash(this.b.seed+id*131+y*17);
      if (mode==='bow') {
        if (side<2) {
          const leaf=this.jammedLeaf(c,y,side);
          const at=(u:number,h:number,v:number):[number,number,number]=>[cx+dx*(half-WALL+v)-dz*u,base+1.5+h,cz+dz*(half-WALL+v)+dx*u];
          // Keep the original closed woodwork planar. Only the surrounding
          // wall curves; fade its displacement to zero at the frame. The
          // low 2cm threshold avoids zero-area cut strips at the floor.
          const opening=leaf?{x:leaf.half*2/w,y0:.04/FLOOR-1,y1:2*leaf.height/FLOOR-1}:undefined;
          const surface=leaf?(u:number,h:number,v:number):[number,number,number]=>{
            const gap=Math.max(0,Math.abs(u)-leaf.half,h+1.5-leaf.height,.02-h-1.5);
            return at(u,h,v+.32*deflection(2*u/w,2*h/FLOOR)*(1-Math.min(1,gap/.6)));
          }:at;
          bowedPlate(m,surface,w,FLOOR,2*WALL,-.32,seed,{color:t.color,mat:In.Plain,lamp,normal:[-dx,0,-dz]},
            {color:C.concrete,mat:In.Plain,lamp,normal:[dx,0,dz]},opening);
          if(leaf){
            const jamb=(u:number,v:number,lo:number,hi:number)=>{
              const a=at(u,lo-1.5,-.015),b=at(v,hi-1.5,2*WALL+.015);
              m.box(Math.min(a[0],b[0]),a[1],Math.min(a[2],b[2]),Math.max(a[0],b[0]),b[1],Math.max(a[2],b[2]),C.wood,In.Plain);
            };
            m.lamp=lamp;
            for(const sign of [-1,1])jamb(sign*(leaf.half-.04),sign*(leaf.half+.024),.02,leaf.height);
            jamb(-leaf.half-.024,leaf.half+.024,leaf.height-.035,leaf.height+.04);
            // This leaf is static: keep the existing blocked path/collision,
            // not a second animated door that pretends it can open.
            this.writeLeaves(m,[leaf]);
          }
        }
      } else if (mode==='fall') this.fragments(m,c,y,seed,t.color);
      else {
      this.fragments(m,c,y,seed,t.color,3);
      tornPlate(m, (u, h, v) => { const o = half - WALL + v; u *= flip; return [cx + dx * o - dz * u, base + 1.5 + h, cz + dz * o + dx * u]; }, w, FLOOR, WALL, hash(this.b.seed + id * 131 + y * 17), { color: t.color, mat: In.Plain, lamp, normal: [-dx, 0, -dz] }, null, core);
      }
    }
    m.flags = 0;
  }

  // ---- mesh ---------------------------------------------------------------------------------------

  /** `exposed` keeps only the rooms that can be seen from outside through the damage. */
  write(m: MeshWriter, from: number, to: number, exposed = false): void {
    const { b, layer } = this;
    m.slot = b.slot; m.flags = 0;
    for (let y = Math.max(0, from); y <= Math.min(b.floors - 1, to); y++) {
      const seen = Array.from({ length: layer }, (_, c) => !exposed || this.exposed(c, y));
      if (!seen.includes(true)) continue;
      const f = this.floor(y), moves = this.scatter(f, y);
      for (const p of f.pieces) {
        if (!seen[p.cell] || m.small && Math.max(p.x1 - p.x0, p.y1 - p.y0, p.z1 - p.z0) < m.small) continue;
        ({ lamp: m.lamp, flags: m.flags } = this.lighting(p.cell, y));
        if (this.charred(p.cell, y)) m.flags |= p.item ? 32 : 16;
        m.move = moves.get(p.item || (p.frame ? -(p.cell * 8 + p.frame) : 0)) ?? null;
        if (m.move === GONE) continue;
        if (p.mat === In.Soft && !m.small) m.soft(p.x0, p.y0, p.z0, p.x1, p.y1, p.z1, p.color, p.mat);
        else if (!p.item && !m.move && (m.flags & 8) !== 0) {
          // Hide white plaster end caps behind the torn outer skin.
          const [cx, cz] = this.centre(p.cell);
          const inset = (side: number) => this.breached(p.cell, y, side) ? .09 : -.01;
          const x0 = Math.max(p.x0, cx - this.sx / 2 + inset(3)), x1 = Math.min(p.x1, cx + this.sx / 2 - inset(1));
          const z0 = Math.max(p.z0, cz - this.sz / 2 + inset(0)), z1 = Math.min(p.z1, cz + this.sz / 2 - inset(2));
          if (x1 > x0 && z1 > z0) m.box(x0, p.y0, z0, x1, p.y1, z1, p.color, p.mat, p.y0 > b.y + y * FLOOR + .3);
        } else m.box(p.x0, p.y0, p.z0, p.x1, p.y1, p.z1, p.color, p.mat, p.y0 > b.y + y * FLOOR + 0.3);
      }
      m.move = null; m.flags = 0;
      if (!m.light) for (let c = 0; c < layer; c++) if (seen[c] && this.wrecked(c, y)) this.litter(m, f, c, y);
      if (!m.light) for (let c = 0; c < layer; c++) if (seen[c] && this.bulb(c, y)) {
        const [x, z] = this.centre(c), h = b.y + y * FLOOR;
        ({ lamp: m.lamp, flags: m.flags } = this.lighting(c, y));
        m.box(x - 0.008, h + 2.34, z - 0.008, x + 0.008, h + 2.96, z + 0.008, C.dark, In.Plain);
        m.box(x - 0.03, h + 2.26, z - 0.03, x + 0.03, h + 2.35, z + 0.03, C.dark, In.Plain);
        m.soft(x - 0.055, h + 2.12, z - 0.055, x + 0.055, h + 2.26, z + 0.055, C.lamp, In.Lamp);
      }
      m.flags = 0;
      for (const t of f.tears) if (seen[t.cell]) this.tear(m, t, y);
      m.lamp = null;
      const lo = b.y + y * FLOOR, hi = lo + FLOOR;
      for (const { cell, side, type } of f.panes) {
        if (!seen[cell]) continue;
        const state = (b.glass[y * layer + cell] >> (side * 2)) & 3;
        if (!state) continue;
        const [cx, cz] = this.centre(cell), [dx, dz] = DIR[side], x = cell % this.nx, z = Math.floor(cell / this.nx);
        const px = cx + dx * (this.sx / 2 - 0.05), pz = cz + dz * (this.sz / 2 - 0.05), k = dx ? z : x;
        const ax = dx ? px : cx - this.sx / 2, bx = dx ? px : cx + this.sx / 2, az = dz ? pz : cz - this.sz / 2, bz = dz ? pz : cz + this.sz / 2;
        m.flags = state | type << 2 | (this.unlit(cell, y) ? 64 : 0);
        m.quad([ax, lo, az], [bx, lo, bz], [bx, hi, bz], [ax, hi, az], [dx, 0, dz], C.white, In.Pane, [k, y, k + 1, y + 1]);
        m.flags = 0;
      }
    }
  }
}

const cache = new WeakMap<Building, Interior>();
