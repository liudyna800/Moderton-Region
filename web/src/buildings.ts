import { CELL } from './protocol';
import { clamp, hash, rand } from './math';
import { FLOOR, INSET, Interior } from './interior';
import type { MeshWriter } from './mesh';
import { writeFarmLandscape } from './farm-landscape';
import { writeParking } from './parking-landscape';
import { housingFinishFor, writeHousingAccents } from './housing-facades';
import { bowedPlate, heap, tornPlate } from './wreck';


export interface Building {
  /** Share of the rubble already taken away, and of the rooms put in order. */
  cleared?: number;
  tidy?: number;
  /** Repair of every module: 1 cleaned, 2-5 courses of brick laid; 64 furnished, 128 swept. */
  works?: Uint8Array;
  /** How full a landfill or a cemetery is, 0-31. */
  level?: number;
  slot: number; handle: number; kind: number; style: number;
  x: number; z: number; w: number; d: number; floors: number; side: number; seed: number;
  /** Original catalogue storey count when the renderer shortens the display. */
  catalogueFloors?: number;
  parkingEntrance?: number;
  y: number; progress: number; integrity: number;
  /** One byte per module: bit 0 present, bits 1-2 wear, bits 3-6 opening width (15 = fallen facade), bit 7 destroyed. */
  modules: Uint8Array;
  /** Two bits per side N, E, S, W: whole, cracked, broken, boarded. */
  glass: Uint8Array;
  /** Torn walls and disorder, a byte per module: bits 0-1 mess, 2-5 outer walls N, E, S, W, 6 partitions, 7 floor. */
  scars: Uint8Array;
  /** Vertices of the last build: near and far. */
  mesh?: { near: Uint8Array; far: Uint8Array; nearClip?:Float32Array; farClip?:Float32Array };
  /** Rooms seen through the damage, ready to be drawn. */
  wreck?: { vao: WebGLVertexArrayObject; vbo: WebGLBuffer; count: number; spans?: Float32Array };
  /** What has to be built again; the old picture stays until then. */
  shellDue?: boolean;
  roomsDue?: boolean;
  /** When the last picture was ordered: a site that changes all the time must not hold up the others. */
  asked?: number;
  /** Has rooms to show through the damage. */
  hurt?: boolean;
  /** How much is left out because it is too far away to be seen: 0 nothing, 3 all but the big things. */
  detail?: number;
  /** The front door stands open because the camera is close and the rooms are drawn. */
  open?: boolean;
}

/** Facade flags of a sooty wall with a broken pane into a dark room. */
const OPENING = 1 << 26 | 1 << 25 | 2;
/** Keeps the bays of the ground floor by the entrance apart from the storeys above. */
const FRONT = 1 << 7;

export const enum Mat { Wall, Roof, Tiles, Interior, Concrete, Stripes, Metal, Curtain, Shopfront, Sign, Wood, Glow, Render = 19, Paving, Fracture, RoofMetal }

const rgb = (hex: number): number => ((hex & 255) << 16) | (hex & 0xff00) | (hex >> 16);
const HOUSE = [0xe8d8bd, 0xd9b99b, 0xc9d6d2, 0xe6e2da, 0xd6c3a5, 0xb9c4b2, 0xdcb7a6, 0xc4cbd6].map(rgb);
const TILE = [0x8f3f32, 0x6b4a3c, 0x54606b, 0xa1583c, 0x4b5548].map(rgb);
const PANEL = [0xcfc8ba, 0xbfc7cc, 0xd8c6a8, 0xc8b7a6, 0xb7c0b0, 0xd5cfc6].map(rgb);
const TOWER = [0xb8c0c8, 0xd2cdc4, 0x9fa9b3, 0xc8bca9].map(rgb);
const AWNING = [0xb8433a, 0x2f7d6b, 0x2d5f9a, 0xd08a2e, 0x7a4a8c].map(rgb);
const CONCRETE = rgb(0xa8a59d), STEEL = rgb(0x8b949c), WHITE = rgb(0xe9e9e4), RED = rgb(0xc23b32);
const BASE: Record<number, number> = {
  3: rgb(0xd9d2c3), 4: rgb(0xcfae8c), 5: rgb(0x7f99ad), 6: rgb(0x9a9f9a), 7: rgb(0x9c4236), 8: rgb(0x7d776d), 9: rgb(0xb5aa98),
  10: rgb(0xd4d7d6), 11: rgb(0xeceeec), 12: rgb(0xd7b36c), 13: rgb(0xb5483d), 14: rgb(0x8fa3ba), 15: rgb(0xe3d7bd), 16: rgb(0xf0ebdf),
  25: rgb(0xb9b2a6), 26: rgb(0x8798a3), 27: rgb(0x777e87), 28: rgb(0xc4d5dd),
  17: rgb(0x7c8464), 18: rgb(0x6c7556), 19: rgb(0x6f785a), 20: rgb(0x6d7276), 22: rgb(0xc9a14e),
};

export function wallColor(style: number, seed: number): number {
  const h = hash(seed);
  if (style === 0) return HOUSE[h % HOUSE.length];
  if (style === 1) return PANEL[h % PANEL.length];
  if (style === 2) return TOWER[h % TOWER.length];
  return BASE[style] ?? CONCRETE;
}

/** Writes the rooms that can be seen through the damage. */
export function writeWreck(m: MeshWriter, b: Building, detail: number): void {
  m.light = detail > 1;
  m.coarse = false;
  m.small = [0, 0.15, 0.6, 1.2][detail];
  Interior.of(b)?.write(m, 0, b.floors - 1, true);
  m.light = false;
  m.small = 0;
}

/** Writes one building. `far` keeps the same shape, built from as few faces as possible: equal bays and storeys share one, holes are plain dark openings. */
export function writeBuilding(m: MeshWriter, b: Building, far: boolean): void {
  m.slot = b.slot;
  m.flags = 0;
  m.coarse = far;
  const nx = b.w * 2, nz = b.d * 2;
  const sx = (b.w * CELL - 2 * INSET) / nx, sz = (b.d * CELL - 2 * INSET) / nz;
  const x0 = b.x * CELL + INSET, z0 = b.z * CELL + INSET, x1 = x0 + sx * nx, z1 = z0 + sz * nz;
  const theme=housingFinishFor(b);
  const y0 = b.y, h = hash(b.seed), wall = theme?.wall??wallColor(b.style, b.seed);
  const built = b.progress >= 1;
  if (b.style === 29) {
    if (built) writeParking(m,b,far);
    return;
  }
  const floors = built ? b.floors : Math.min(b.floors, Math.ceil(b.progress * b.floors));
  const layer = nx * nz;
  const at = (x: number, y: number, z: number): number =>
    x < 0 || z < 0 || y < 0 || x >= nx || z >= nz || y >= floors ? 0 : b.modules[y * layer + z * nx + x];
  const has = (x: number, y: number, z: number): boolean => (at(x, y, z) & 1) === 1;
  const solid = (b.style === 0 || b.integrity > 0.55) && built;

  const wallMat = !built ? Mat.Concrete : b.style === 5 ? Mat.Curtain : Mat.Wall;
  const inside = Interior.of(b);
  const front = b.style === 3 || b.style === 4 || b.style === 28;

  const torn = b.scars.some((v) => v > 1);
  /** Outer side wall of a corner room, seen through its window: 0 none, else pane state + 1 (5 broken through), + 5 at the far end of the axis. */
  const corner = (x: number, y: number, z: number, side: number): number => {
    const c = z * nx + x;
    for (const end of [0, 1]) {
      const s = side % 2 ? end * 2 : end ? 1 : 3, [dx, dz] = [[0, -1], [1, 0], [0, 1], [-1, 0]][s];
      if (at(x + dx, y, z + dz) & 129 || inside?.blank(c, y) || y === 0 && s === b.side && inside?.entry === c) continue;
      const hole = inside?.breached(c, y, s) || inside?.blown(c, y, s);
      return end * 5 + 1 + (hole ? 4 : (b.glass[y * layer + c] >> (s * 2)) & 3);
    }
    return 0;
  };
  const bay = (side: number, line: number, j: number, y: number): number => {
    const alongX = side % 2 === 0, [dx, dz] = [[0, -1], [1, 0], [0, 1], [-1, 0]][side];
    const x = alongX ? j : line, z = alongX ? line : j;
    const v = at(x, y, z);
    // A missing neighbour in the plan is the only place a facade can exist.
    const beside = at(x + dx, y, z + dz) & 129;
    if (!(v & 1) || beside && !(far && beside === 128)) return -1;
    // Distant backing is an approximation of an existing wall only, never a
    // new opaque partition splitting an originally open room or stair landing.
    if (far && beside === 128 && inside && !inside.plannedWall(z * nx + x, y, side)) return -1;
    // Rooms are not drawn from afar: an empty dark opening instead.
    if (far && (beside || inside?.breached(z * nx + x, y, side))) return OPENING;
    if ((b.scars[y * layer + z * nx + x] & (4 << side)) && (v >> 3 & 15) === 15) return far ? OPENING : 256 + j * 512 + 128;
    if (inside?.breached(z * nx + x, y, side)) return 128 + j * 512;
    if (y === 0 && side === b.side && inside?.entry === z * nx + x) return 32;
    const c = z * nx + x;
    if (inside?.blank(c, y)) return 64;
    const blown = inside?.blown(c, y, side);
    const clean = !!((b.works?.[y * layer + c] ?? 0) & 7), soot = !clean && (inside?.charred(c, y) || (y > 0 && inside?.charred(c, y - 1)));
    // Both meshes use the same window materials and room palette. Keep the far
    // merge key sensitive to appearance (including the facing shopfront).
    let info = inside?.behind(c, y, side) ?? 0;
    // The distant shell has no exposed room mesh to discard into.
    if (far && (info >> 12 & 7) === 7) info &= 4095;
    const turn = corner(x, y, z, side);
    return (far && front && y === 0 && side === b.side ? FRONT : 0) | (blown ? 1 << 24 : 0) | (turn & 7) << 27 | (turn >> 3) << 23 | (soot ? 1 << 25 : 0) | (torn && inside?.unlit(c, y) ? 1 << 26 : 0) | info << 8 | (clean ? 0 : (v >> 1) & 3) << 2 | ((b.glass[y * layer + z * nx + x] >> (side * 2)) & 3);
  };
  const cover = (j: number, y: number, z: number, up: boolean): number => {
    if (inside?.slab(z * nx + j, up ? y + 1 : y)) return far && up && has(j, y, z) && !has(j, y + 1, z) ? 3 : 0;
    if (!has(j, y, z) || (up ? has(j, y + 1, z) : y === 0 || has(j, y - 1, z))) return 0;
    return (up ? at(j, y + 1, z) : at(j, y - 1, z)) & 128 ? 2 : 1;
  };
  /** Facade of the bays `k` to `e` and the storeys `y` to `end`. */
  const panel = (side: number, line: number, k: number, e: number, y: number, end: number, v: number): void => {
    const lo = y0 + y * FLOOR, hi = y0 + end * FLOOR, [dx, dz] = [[0, -1], [1, 0], [0, 1], [-1, 0]][side];
    m.flags = (v & 15) | ((v >>> 20) & 112); m.info = (v >>> 8) & 65535;
    const opening=v===OPENING;
    const face=opening?Mat.Concrete:v&64?Mat.Render:front&&y===0&&side===b.side&&built?Mat.Shopfront:wallMat;
    const pigment=opening?rgb(0x625d57):wall; if(opening){m.flags=0;m.info=0;}
    // The spare high bits of the material carry the corner state.
    const mat = face | (v >>> 27 & 7) << 5;
    const n: [number, number, number] = [dx, 0, dz];
    const [v0, v1] = v & 64 ? [y * FLOOR, hi - y0] : [y, end];
    const uv: [number, number, number, number] = [k, v0, e, v1];
    if (side === 2) { const z = z0 + (line + 1) * sz; m.quad([x0 + k * sx, lo, z], [x0 + e * sx, lo, z], [x0 + e * sx, hi, z], [x0 + k * sx, hi, z], n, pigment, mat, uv); }
    if (side === 0) { const z = z0 + line * sz; m.quad([x0 + e * sx, lo, z], [x0 + k * sx, lo, z], [x0 + k * sx, hi, z], [x0 + e * sx, hi, z], n, pigment, mat, [e, v0, k, v1]); }
    if (side === 1) { const x = x0 + (line + 1) * sx; m.quad([x, lo, z0 + e * sz], [x, lo, z0 + k * sz], [x, hi, z0 + k * sz], [x, hi, z0 + e * sz], n, pigment, mat, [e, v0, k, v1]); }
    if (side === 3) { const x = x0 + line * sx; m.quad([x, lo, z0 + k * sz], [x, lo, z0 + e * sz], [x, hi, z0 + e * sz], [x, hi, z0 + k * sz], n, pigment, mat, uv); }
    m.flags = 0; m.info = 0;
  };
  /** A roof, floor or ceiling over the bays `x` to `e` and the rows `z` to `end`. */
  const plate = (x: number, e: number, z: number, end: number, y: number, up: boolean, v: number): void => {
    const a = x0 + x * sx, c = x0 + e * sx, p = z0 + z * sz, q = z0 + end * sz, h = y0 + (up ? y + 1 : y) * FLOOR;
    const mat = v === 3 ? Mat.Concrete : v === 2 ? Mat.Interior : up && built ? Mat.Roof : Mat.Concrete;
    if (up) m.quad([a, h, q], [c, h, q], [c, h, p], [a, h, p], [0, 1, 0], v === 3 ? rgb(0x3a3632) : wall, mat, [a, p, c, q]);
    else m.quad([a, h, p], [c, h, p], [c, h, q], [a, h, q], [0, -1, 0], wall, mat, [a, p, c, q]);
  };
  if (far) {
    for (let side = 0; side < 4; side++) for (let line = 0; line < (side % 2 ? nx : nz); line++)
      patches(side % 2 ? nz : nx, floors, (k, y) => bay(side, line, k, y) + 1, (k, e, y, end, v) => {
        if (v - 1 === 32 && inside) doorway(m, inside, wall, y0, true);
        else panel(side, line, k, e, y, end, v - 1);
      });
    for (let y = 0; y < floors; y++) for (const up of [true, false])
      patches(nx, nz, (x, z) => cover(x, y, z, up), (x, e, z, end, v) => plate(x, e, z, end, y, up, v));
  } else for (let y = 0; y < floors; y++) {
    const lo = y0 + y * FLOOR, hi = lo + FLOOR;
    for (let side = 0; side < 4; side++) {
      const alongX = side % 2 === 0;
      const lines = alongX ? nz : nx, len = alongX ? nx : nz;
      const [dx, dz] = [[0, -1], [1, 0], [0, 1], [-1, 0]][side];
      for (let line = 0; line < lines; line++) {
        let k = 0;
        while (k < len) {
          const v = bay(side, line, k, y);
          let e = k + 1;
          while (e < len && bay(side, line, e, y) === v) e++;
          const laid = v >= 0 && v & 128 && inside ? (b.works?.[y * layer + (alongX ? line * nx + k : k * nx + line)] ?? 0) & 7 : 0;
          if (inside && v >= 0 && v & 128 && inside.glazed(y, side)) {
            const c = alongX ? line * nx + k : k * nx + line, [px, pz] = inside.centre(c), o = (alongX ? sz : sx) / 2;
            curtainWall(m, (u, h, d) => [px + dx * (o - d) - dz * u, lo + h, pz + dz * (o - d) + dx * u], (alongX ? sx : sz) / 2, hash(b.seed + (y * layer + c) * 4 + side), laid, wall);
          } else if (laid > 1 && inside) {
            // New masonry grows course by course around the window opening.
            const c = alongX ? line * nx + k : k * nx + line, [px, pz] = inside.centre(c), o = (alongX ? sz : sx) / 2, w = (alongX ? sx : sz) / 2;
            const hole = inside.opening(c, y, side), rows = Math.round((laid - 1) * 12 / 5);
            const course = (u0: number, u1: number, h0: number, row: number): void => {
              const ax = px + dx * (o - 0.26) - dz * u0, az = pz + dz * (o - 0.26) + dx * u0, bx = px + dx * o - dz * u1, bz = pz + dz * o + dx * u1;
              const tint = [0xa05a41, 0x94513b, 0xab6549][(row + c) % 3];
              m.box(Math.min(ax, bx), h0, Math.min(az, bz), Math.max(ax, bx), h0 + 0.235, Math.max(az, bz), rgb(tint), Mat.Concrete, true);
            };
            for (let row = 0; row < rows; row++) {
              const h0 = lo + row * 0.25;
              if (hole && h0 + 0.2 > lo + (1 + hole.y0) * FLOOR / 2 && h0 < lo + (1 + hole.y1) * FLOOR / 2) { course(-w, -hole.x * w, h0, row); course(hole.x * w, w, h0, row); }
              else course(-w, w, h0, row);
            }
          } else if (v >= 0 && (v & 384) === 384) {
            // The panel fell away. Leave the slab edge and a pile at the foot
            // of the facade, even after the moving debris has settled.
            const x = alongX ? k : line, z = alongX ? line : k;
            const px = x0 + (x + .5) * sx + dx * sx / 2, pz = z0 + (z + .5) * sz + dz * sz / 2;
            const span = alongX ? sx : sz, seed = hash(b.seed + (y * layer + z * nx + x) * 4 + side);
            const halfX = alongX ? span / 2 : .12, halfZ = alongX ? .12 : span / 2;
            m.box(px-halfX, hi-.14, pz-halfZ, px+halfX, hi, pz+halfZ, rgb(0x625b54), Mat.Concrete, true);
            for (let j = 0; j < Math.ceil(9*(1-(b.cleared??0))); j++) {
              const n = seed + j * 5, u = (rand(n) - .5) * span, out = .32 + rand(n+1) * 1.65;
              const size = .09 + rand(n+2) * .24, cx = px + dx*out - dz*u, cz = pz + dz*out + dx*u;
              const angle = rand(n+3) * 6.28, c = Math.cos(angle), s = Math.sin(angle);
              m.move = [c,0,s,cx, 0,1,0,y0, -s,0,c,cz];
              m.box(-size,-.13,-size*.62,size,size*(1.75-out*.6),size*.62,rand(n+4)<.4 ? wall : rgb(0x766f66),Mat.Concrete);
            }
            m.move = null;
          } else if (inside && v >= 0 && v & 128) {
            // Broken masonry instead of a flat cut; the paint of the room shows on its inner side.
            const x = alongX ? k : line, z = alongX ? line : k, w = alongX ? sx : sz, [px, pz] = inside.centre(z * nx + x), o = (alongX ? sz : sx) / 2, lamp: [number, number] = [px, pz];
            if (inside.wallDamage(z*nx+x,y,side)==='bow') {
              bowedPlate(m,(u,h,d)=>[px+dx*(o-d)-dz*u,lo+FLOOR/2+h,pz+dz*(o-d)+dx*u],
                w,FLOOR,.2,.5,hash(b.seed+y*layer+z*nx+x+side),
                {color:wall,mat:Mat.Fracture,normal:[dx,0,dz],lamp:null},
                {color:rgb(0xa49b8e),mat:12,normal:[-dx,0,-dz],lamp},
                inside.opening(z*nx+x,y,side));
            } else tornPlate(m, (u, h, d) => [px + dx * (o - d) - dz * u, lo + FLOOR / 2 + h, pz + dz * (o - d) + dx * u], w, FLOOR, 0.24, hash(b.seed + (y * layer + z * nx + x) * 4 + side),
              { color: wall, mat: Mat.Fracture, normal: [dx, 0, dz], lamp: null }, { color: rgb(0xcfc8b8), mat: 12, normal: [-dx, 0, -dz], lamp }, { color: rgb(0x766b60), mat: Mat.Concrete, iron: rgb(0x614334), ironMat: Mat.Metal }, (at(x, y, z) >> 3) & 15);
          } else if (v === 32) doorway(m, inside!, wall, y0);
          else if (v >= 0) panel(side, line, k, e, y, y + 1, v);
          k = e;
        }
      }
    }
    for (let z = 0; z < nz; z++) {
      for (const up of [true, false]) {
        let x = 0;
        while (x < nx) {
          const v = cover(x, y, z, up);
          let e = x + 1;
          while (e < nx && cover(e, y, z, up) === v) e++;
          if (v) plate(x, e, z, z + 1, y, up, v);
          x = e;
        }
      }
    }
  }

  if (!far && built) for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) for (let y = 0; y < floors; y++) {
    if (!(at(x, y, z) & 128) || (y > 0 && !has(x, y - 1, z))) continue;
    let n = 1;
    while (at(x, y + n, z) & 128) n++;
    if (b.works ? !(b.works[y * layer + z * nx + x] & 128) : rand(b.seed+y*layer+z*nx+x)>=(b.cleared??0)) heap(m, x0 + (x + 0.5) * sx, y0 + y * FLOOR, z0 + (z + 0.5) * sz, sx, sz, y ? Math.min(n, 3) : n, hash(b.seed + z * nx + x + y * 977), wall, Mat.Concrete, inside ? (px, pz) => inside.land(z * nx + x, y, px, pz) : undefined);
  }
  if (!far && inside && b.works) {
    // Scaffolding reaches the highest hole that is being closed.
    for (let side = 0; side < 4; side++) for (let k = 0; k < (side % 2 ? nz : nx); k++) {
      const c = side === 0 ? k : side === 2 ? (nz - 1) * nx + k : side === 1 ? k * nx + nx - 1 : k * nx;
      let top = -1;
      for (let y = 0; y < floors; y++) if (b.works[y * layer + c] & 7 && inside.breached(c, y, side)) top = y;
      if (top < 0) continue;
      const [dx, dz] = [[0, -1], [1, 0], [0, 1], [-1, 0]][side], [px, pz] = inside.centre(c), o = (side % 2 ? sx : sz) / 2, w = (side % 2 ? sz : sx) / 2 - 0.1;
      const bar = (u0: number, u1: number, d0: number, d1: number, h0: number, h1: number, color: number, mat: Mat): void => {
        const ax = px + dx * (o + d0) - dz * u0, az = pz + dz * (o + d0) + dx * u0, bx = px + dx * (o + d1) - dz * u1, bz = pz + dz * (o + d1) + dx * u1;
        m.box(Math.min(ax, bx), y0 + h0, Math.min(az, bz), Math.max(ax, bx), y0 + h1, Math.max(az, bz), color, mat, true);
      };
      const high = (top + 1) * FLOOR + 0.6;
      for (const u of [-w, w - 0.06]) for (const d of [0.35, 1.25]) bar(u, u + 0.06, d, d + 0.06, 0, high, STEEL, Mat.Metal);
      for (let y = top ? 1 : 0; y <= top; y++) {
        bar(-w, w, 0.33, 1.32, y * FLOOR + 0.3, y * FLOOR + 0.36, rgb(0xa8814f), Mat.Wood);
        bar(-w, w, 1.25, 1.3, y * FLOOR + 1.3, y * FLOOR + 1.35, STEEL, Mat.Metal);
      }
    }
  }
  if (!built) {
    if (b.floors > 0) {
      // Scaffolding and a crane for tall sites.
      const top = y0 + (floors + 1) * FLOOR;
      for (const [x, z] of [[x0 - 0.4, z0 - 0.4], [x1 + 0.4, z0 - 0.4], [x0 - 0.4, z1 + 0.4], [x1 + 0.4, z1 + 0.4]]) m.box(x - 0.08, y0, z - 0.08, x + 0.08, top, z + 0.08, STEEL, Mat.Metal);
      if (b.floors > 3 || b.kind === 22 || b.w >= 3) crane(m, x0 - 1, y0, z0 - 1, b.floors * FLOOR + 10, h);
    }
    return;
  }
  const top = y0 + floors * FLOOR;
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
  const roofDamage = inside && b.scars.some((s,i)=>s>1 && !!inside.slab(i%layer,floors));
  const roofed = (x:number,z:number):boolean => {
    const i=clamp(Math.floor((x-x0)/sx),0,nx-1), j=clamp(Math.floor((z-z0)/sz),0,nz-1);
    return has(i,floors-1,j) && !inside?.slab(j*nx+i,floors);
  };
  // Roof fixtures occupy a rectangle, not just their origin point.
  const roofedArea = (ax:number,az:number,bx:number,bz:number):boolean => {
    if(ax<x0||az<z0||bx>x1||bz>z1||bx<=ax||bz<=az)return false;
    const firstX=Math.floor((ax-x0)/sx), lastX=Math.ceil((bx-x0-1e-5)/sx)-1;
    const firstZ=Math.floor((az-z0)/sz), lastZ=Math.ceil((bz-z0-1e-5)/sz)-1;
    for(let j=firstZ;j<=lastZ;j++)for(let i=firstX;i<=lastX;i++)
      if(!has(i,floors-1,j)||inside?.slab(j*nx+i,floors))return false;
    return true;
  };
  // Keep the undamaged parts of a pitched roof on either side of the ridge.
  function pitchedRoof(endX:number,endZ:number,rise:number,color:number):void {
    // The rectangular pooled mesh is legal only when every actual roof
    // bay in its footprint is present. A missing module may have no finish
    // flags, and a barn's missing corner must not erase its other bays.
    if (roofedArea(x0,z0,endX,endZ)) {
      m.gable(x0,top,z0,endX,endZ,rise,color,wall,Mat.Tiles);
      return;
    }
    const alongX=endX-x0>=endZ-z0;
    const half=(alongX ? endZ-z0 : endX-x0)/2;
    const height=(x:number,z:number)=>rise*(1-Math.abs((alongX ? z-z0 : x-x0)/half-1));
    const cols=Math.round((endX-x0)/sx), rows=Math.round((endZ-z0)/sz);
    for(let z=0;z<rows;z++) for(let x=0;x<cols;x++){
      const state=inside?.slab(z*nx+x,floors)??0;
      if(!has(x,floors-1,z)) continue;
      const cuts=state===2 ? 6 : 2;
      for(let i=0;i<cuts;i++) for(let j=0;j<cuts;j++){
        const seed=hash(b.seed+z*107+x*983+i*7+j);
        if(state===2 && i>0 && i<cuts-1 && j>0 && j<cuts-1 && rand(seed)<.94) continue;
        const point=(u:number,v:number):[number,number,number]=>{
          const a=x0+(x+u/cuts)*sx, p=z0+(z+v/cuts)*sz;
          const sag=state*.38*Math.sin(Math.PI*u/cuts)*Math.sin(Math.PI*v/cuts);
          return [a,top+height(a,p)-sag,p];
        };
        const a=point(i,j+1), c=point(i+1,j+1), d=point(i+1,j), e=point(i,j);
        const nxSlope=(a[1]-c[1])*cuts/sx, nzSlope=(a[1]-e[1])*(-cuts/sz);
        const len=Math.hypot(nxSlope,1,nzSlope);
        m.quad(a,c,d,e,[nxSlope/len,1/len,nzSlope/len],state===2 ? CONCRETE : color,Mat.Tiles,[a[0],a[2],d[0],d[2]]);
        if ((alongX && !x && !i) || (!alongX && !z && !j))
          m.quad(e,alongX?a:d,alongX?[a[0],top,a[2]]:[d[0],top,d[2]],[e[0],top,e[2]],alongX?[-1,0,0]:[0,0,-1],wall,Mat.Concrete,[0,0,1,1]);
        if ((alongX && x===cols-1 && i===cuts-1) || (!alongX && z===rows-1 && j===cuts-1))
          m.quad(c,alongX?d:a,alongX?[d[0],top,d[2]]:[a[0],top,a[2]],[c[0],top,c[2]],alongX?[1,0,0]:[0,0,1],wall,Mat.Concrete,[0,0,1,1]);
      }
    }
  }
  // Entrance.
  const [ex, ez] = [[0, -1], [1, 0], [0, 1], [-1, 0]][b.side];
  const porch = (width: number, height: number): void => {
    if (!inside) return;
    const [px, pz] = inside.front();
    // The entrance canopy is attached to the front facade, not simply
    // the room's cell. Do not emit a detached decorative canopy when that
    // authored wall face no longer exists. Keep all room geometry intact.
    if (!roofless(px - ex, pz - ez) || inside.wallDamage(inside.entry,0,b.side)==='fall') return;
    const hx = b.side % 2 === 0 ? width / 2 : 0.08, hz = b.side % 2 === 0 ? 0.08 : width / 2;
    m.box(px - hx * (b.side % 2 === 0 ? 1.4 : 1) + (ex < 0 ? -1.1 : 0), y0 + height + 0.15, pz - hz * (b.side % 2 ? 1.4 : 1) + (ez < 0 ? -1.1 : 0),
      px + hx * (b.side % 2 === 0 ? 1.4 : 1) + (ex > 0 ? 1.1 : 0), y0 + height + 0.3, pz + hz * (b.side % 2 ? 1.4 : 1) + (ez > 0 ? 1.1 : 0), CONCRETE, Mat.Concrete, true);
  };
  const roofless = (x: number, z: number): boolean => has(clamp(Math.floor((x - x0) / sx), 0, nx - 1), 0, clamp(Math.floor((z - z0) / sz), 0, nz - 1));
  const units = (n: number): void => {
    for (let k = 0; k < n; k++) {
      const x = x0 + 1.5 + rand(b.seed + k * 7) * (x1 - x0 - 4), z = z0 + 1.5 + rand(b.seed + k * 13) * (z1 - z0 - 4);
      if (roofedArea(x,z,x+1.4,z+1.1)) m.box(x, top, z, x + 1.4, top + 0.9, z + 1.1, STEEL, Mat.Metal);
    }
  };

  if (inside) {
    // Paved strip around the walls and the path from the pavement to the door.
    const [px, pz] = inside.front(), out = 1.1, half = 0.95, stone = rgb(0xa39d92);
    const pave = (ax: number, az: number, bx: number, bz: number, h: number): void => {
      if (far) m.quad([ax, y0 + h, bz], [bx, y0 + h, bz], [bx, y0 + h, az], [ax, y0 + h, az], [0, 1, 0], stone, Mat.Paving, [0, 0, bx - ax, bz - az]);
      else m.box(ax, y0 - 0.3, az, bx, y0 + h, bz, stone, Mat.Paving);
    };
    if (b.integrity > 0.3 && b.style !== 7) for (const [ax, az, bx, bz] of [[x0 - out, z0 - out, x1 + out, z0], [x0 - out, z1, x1 + out, z1 + out], [x0 - out, z0, x0, z1], [x1, z0, x1 + out, z1]])
      pave(ax, az, bx, bz, 0.05);
    const edge = [b.z * CELL, (b.x + b.w) * CELL, (b.z + b.d) * CELL, b.x * CELL][b.side];
    if (ez) pave(px - half, Math.min(pz, edge), px + half, Math.max(pz, edge), 0.09);
    else pave(Math.min(px, edge), pz - half, Math.max(px, edge), pz + half, 0.09);
  }
  // Healthy civilian storefronts use an entrance-centred canopy and an
  // identifying sign. All decoration above 2.4 m, inside the existing lot:
  // leave the actual front door, footway, window grid and collision plan alone.
  function civicEntrance(): boolean {
    if(!inside||!solid||b.integrity<.99||torn||!([3,4,11,12,13,14,15,16,27,28].includes(b.kind)&&b.style===b.kind))return false;
    const [px,pz]=inside.front(),tx=ez,tz=-ex,span=ex?sz:sx;
    // Shorter civic canopy stays between the existing columns.
    const width=Math.min(b.kind===15||b.kind===16?1.65:2.2,span*.5-.12);
    const accents:Record<number,number>={3:0x286c4a,4:0x83472e,11:0x31648a,12:0x376b79,13:0xa3342d,14:0x25548b,15:0x365d56,16:0x414f70,27:0x545f6c,28:0x244f86};
    const palette=b.kind===3?[0x286c4a,0x356b60,0x526b33]:b.kind===4?[0x83472e,0x864f62,0x856431]:b.kind===11?[0x31648a,0x2c6d80,0x405e85]:[accents[b.kind]];
    const accent=rgb(palette[h%palette.length]);
    const light=rgb(0xf6f3e8),trim=rgb(0x374954);
    if(b.kind>=12&&b.kind<=16){
      // An institution-specific plinth and colored wall band, below every
      // real window. Only exposed, present façade modules get the trim;
      // skip the full entry bay and never alter any door/stair geometry.
      for(let z=0;z<nz;z++)for(let x=0;x<nx;x++)if(has(x,0,z))for(let side=0;side<4;side++){
        const [dx,dz]=[[0,-1],[1,0],[0,1],[-1,0]][side];
        if(has(x+dx,0,z+dz)||(side===b.side&&inside.entry===z*nx+x))continue;
        const w=(dx?sz:sx)*.5-.006, o=(dx?sx:sz)*.5+.09;
        const X=x0+(x+.5)*sx+dx*o,Z=z0+(z+.5)*sz+dz*o;
        const pt=(u:number,h:number):[number,number,number]=>[X+dz*u,y0+h,Z-dx*u];
        m.quad(pt(-w,.08),pt(w,.08),pt(w,.35),pt(-w,.35),[dx,0,dz],trim,Mat.Concrete,[0,0,w*2,.27]);
        m.quad(pt(-w,.35),pt(w,.35),pt(w,.50),pt(-w,.50),[dx,0,dz],accent,Mat.Metal,[0,0,w*2,.15]);
      }
    }
    const block=(a:number,c:number,d:number,e:number,l:number,u:number,col:number,mat:Mat):void=>{
      const x=px+tx*a+ex*d,z=pz+tz*a+ez*d,X=px+tx*c+ex*e,Z=pz+tz*c+ez*e;
      m.box(Math.min(x,X),y0+l,Math.min(z,Z),Math.max(x,X),y0+u,Math.max(z,Z),col,mat,true);
    };
    const face=(a:number,c:number,l:number,u:number,d:number,col:number,mat:Mat):void=>{
      const pt=(x:number,y:number):[number,number,number]=>[px+tx*x+ex*d,y0+y,pz+tz*x+ez*d];
      m.quad(pt(a,l),pt(c,l),pt(c,u),pt(a,u),[ex,0,ez],col,mat,[0,0,c-a,u-l]);
    };
    // A thin metal canopy, painted fascia, two visible wall brackets *above*
    // head height, and a recessed illuminated sign. No poles in walking space.
    block(-width,width,.02,1.14,2.42,2.55,trim,Mat.Metal);
    block(-width,width,1.14,1.24,2.42,2.62,accent,Mat.Metal);
    // A thin illuminated edge reads as a recognisable entrance at city LOD.
    face(-width+.12,width-.12,2.46,2.51,1.32,light,Mat.Sign);
    if(!far)for(const a of [-width+.23,width-.53])face(a,a+.30,2.53,2.59,1.32,trim,Mat.Metal);
    block(-width+.06,width-.06,.035,.24,2.62,3.18,accent,Mat.Metal);
    block(-width+.06,width-.06,.035,.25,3.18,3.24,trim,Mat.Metal);
    if(!far)for(const x of [-width+.18,width-.26])block(x,x+.08,.035,.8,2.28,2.42,trim,Mat.Metal);
    // Every letter is a small set of merged strips instead of a textured
    // billboard, enabling the same silhouette and emblem at distant LOD.
    // Keep the raised sign face clear of its backing at low mobile depth precision.
    const glyph:Record<string,string[]> = {
      М:['10001','11011','10101','10101','10001','10001','10001'],
      А:['01110','10001','10001','11111','10001','10001','10001'],
      Р:['11110','10001','10001','11110','10000','10000','10000'],
      К:['10001','10010','10100','11000','10100','10010','10001'],
      Е:['11111','10000','10000','11110','10000','10000','11111'],
      Т:['11111','00100','00100','00100','00100','00100','00100'],
      Ф:['00100','01110','10101','10101','01110','00100','00100'],
      Д:['01110','01010','01010','01010','01010','11111','10001'],
      Ц:['10010','10010','10010','10010','10010','11111','00001'],
      Н:['10001','10001','10001','11111','10001','10001','10001'],
      Ш:['10101','10101','10101','10101','10101','10101','11111'],
      О:['01110','10001','10001','10001','10001','10001','01110'],
      Л:['00111','01001','01001','01001','01001','10001','10001'],
      П:['11111','10001','10001','10001','10001','10001','10001'],
      Ж:['10101','10101','01110','00100','01110','10101','10101'],
      Я:['01111','10001','10001','01111','00101','01001','10001'],
      И:['10001','10011','10011','10101','11001','11001','10001'],
      Э:['01110','00001','00001','01111','00001','00001','01110'],
      С:['01111','10000','10000','10000','10000','10000','01111'],
      В:['11110','10001','10001','11110','10001','10001','11110'],
      З:['11110','00001','00001','01110','00001','00001','11110']
    };
    const labels:Record<number,string>={3:'МАРКЕТ',4:'КАФЕ',11:'МЕДЦЕНТР',12:'ШКОЛА',13:'ПОЖАРНАЯ',14:'ПОЛИЦИЯ',15:'МЭРИЯ',16:'СОВЕТ',27:'АВТОЗАВОД',28:'АВТОСАЛОН'};
    const label=labels[b.kind];
    const pixel=Math.min(.068,(width*2-.75)/(label.length*6-1));
    let start=-(label.length*6-1)*pixel/2+.17;
    for(const char of label){
      const rows=glyph[char];if(!rows){start+=pixel*6;continue;}
      for(let row=0;row<7;row++)for(let k=0;k<5;){
        if(rows[row][k]!=='1'){k++;continue;}
        let end=k+1;while(end<5&&rows[row][end]==='1')end++;
        face(start+k*pixel,start+end*pixel,2.9+(3-row)*pixel-pixel*.5,2.9+(3-row)*pixel+pixel*.5,.325,light,Mat.Sign);k=end;
      }
      start+=pixel*6;
    }
    const u=-width+.18;
    // Compact pictograms read before the detail resolves from far away.
    if(b.kind===3){ // market basket + handle
      face(u,u+.35,2.73,2.95,.326,light,Mat.Sign);
      face(u+.06,u+.29,2.95,3.02,.326,light,Mat.Sign);
    }else if(b.kind===4){ // cup and handle
      face(u,u+.26,2.75,2.96,.326,light,Mat.Sign);
      face(u+.26,u+.35,2.80,2.91,.326,light,Mat.Sign);
      face(u-.025,u+.30,2.71,2.735,.326,light,Mat.Sign);
    }else if(b.kind===27||b.kind===28){ // car silhouette, not a false door
      face(u,u+.35,2.76,2.94,.326,light,Mat.Sign);
      face(u+.07,u+.28,2.94,3.02,.326,light,Mat.Sign);
      face(u+.045,u+.12,2.71,2.76,.326,light,Mat.Sign);
      face(u+.23,u+.305,2.71,2.76,.326,light,Mat.Sign);
    }else if(b.kind===11){ // hospital's blue directional plaque with a plus
      face(u+.12,u+.23,2.72,3.08,.326,light,Mat.Sign);
      face(u,u+.12,2.84,2.95,.326,light,Mat.Sign);
      face(u+.23,u+.35,2.84,2.95,.326,light,Mat.Sign);
    }else if(b.kind===12){ // pictogram: open book
      face(u,u+.15,2.76,3.02,.326,light,Mat.Sign);
      face(u+.20,u+.35,2.76,3.02,.326,light,Mat.Sign);
      face(u+.15,u+.20,2.78,2.82,.326,light,Mat.Sign);
    }else if(b.kind===13){ // station number plaque; stripes identify the public service
      face(u,u+.35,2.75,2.82,.326,light,Mat.Sign);
      face(u,u+.35,2.87,2.94,.326,light,Mat.Sign);
      face(u,u+.35,2.99,3.06,.326,light,Mat.Sign);
    }else if(b.kind===14){ // simple geometric civil-service emblem
      face(u,u+.35,2.77,3.01,.326,light,Mat.Sign);
      face(u+.08,u+.27,2.72,2.77,.326,light,Mat.Sign);
    }else{ // miniature classical civic colonnade
      face(u,u+.35,2.99,3.06,.326,light,Mat.Sign);
      face(u,u+.35,2.72,2.78,.326,light,Mat.Sign);
      for(const p of [0,.14,.28])face(u+p,u+p+.06,2.78,2.99,.326,light,Mat.Sign);
    }
    if(b.kind===15||b.kind===16){
      // Join the existing order of columns to an actual attached
      // entablature over them. Between floor/window bands, outside the
      // façade, covering the column capitals without changing passage.
      const H=y0+Math.min(b.floors,2)*FLOOR;
      const lo=ex?(ex>0?x1:x0):ez>0?z1:z0;
      const a=Math.min(lo,lo+(ex||ez)*.86),d=Math.max(lo,lo+(ex||ez)*.86);
      if(ex){
        m.box(a,H-.01,z0,d,H+.25,z1,rgb(0xe8e1d5),Mat.Concrete,true);
        m.box(a,H+.25,z0,d,H+.34,z1,accent,Mat.Metal,true);
      }else{
        m.box(x0,H-.01,a,x1,H+.25,d,rgb(0xe8e1d5),Mat.Concrete,true);
        m.box(x0,H+.25,a,x1,H+.34,d,accent,Mat.Metal,true);
      }
    }
    return true;
  }
  // Civilian residential and office skins. The old shell is the only
  // structural wall; these mounted details leave openings and roof slabs alone.
  // Only completed buildings receive these decorations. An unrelated
  // room or window state must not suppress the trim on sound exterior
  // faces; absent modules and newly exposed inner faces never get trim.
  const homeFinish=built&&b.kind===b.style&&[0,1,2,5].includes(b.kind);
  if(homeFinish&&inside){
    const dark=rgb([0x5d625a,0x606d76,0x5c717d,0x46616b][b.style===5?3:b.style]);
    const accent=rgb([0x9b7551,0x6a8995,0x798f97,0x6b909e][b.style===5?3:b.style]);
    const [px,pz]=inside.front();
    const exterior=(x:number,y:number,z:number,side:number):boolean=>{
      if(!has(x,y,z))return false;
      const [dx,dz]=[[0,-1],[1,0],[0,1],[-1,0]][side];
      const c=z*nx+x;
      return !(at(x+dx,y,z+dz)&129)&&!inside.breached(c,y,side);
    };
    // Offices and homes may have intentional atrium/setback voids. Follow the
    // real exposed bay edges, rather than drawing across missing modules.
    if(b.kind===5||b.modules.some(v=>!(v&129))){
      for(let y=0;y<floors;y++)for(let z=0;z<nz;z++)for(let x=0;x<nx;x++){
        if(!has(x,y,z))continue;
        for(let side=0;side<4;side++){
          const [dx,dz]=[[0,-1],[1,0],[0,1],[-1,0]][side];
          if(!exterior(x,y,z,side))continue;
          const a=(side%2?z0+z*sz:x0+x*sx), c=a+(side%2?sz:sx);
          const edge=dx?x0+(x+(dx>0?1:0))*sx+dx*.06:z0+(z+(dz>0?1:0))*sz+dz*.06;
          const band=(u:number,v:number,l:number,h:number,col:number):void=>{
            if(v<=u)return;
            if(side===0)m.quad([v,l,edge],[u,l,edge],[u,h,edge],[v,h,edge],[0,0,-1],col,Mat.Metal,[0,0,v-u,h-l]);
            else if(side===2)m.quad([u,l,edge],[v,l,edge],[v,h,edge],[u,h,edge],[0,0,1],col,Mat.Metal,[0,0,v-u,h-l]);
            else if(side===1)m.quad([edge,l,v],[edge,l,u],[edge,h,u],[edge,h,v],[1,0,0],col,Mat.Metal,[0,0,v-u,h-l]);
            else m.quad([edge,l,u],[edge,l,v],[edge,h,v],[edge,h,u],[-1,0,0],col,Mat.Metal,[0,0,v-u,h-l]);
          };
          const base=y0+y*FLOOR;
          band(a+.025,c-.025,base+2.69,base+2.84,y===(b.catalogueFloors??floors)-1?accent:dark);
          if(y===0){
            if(side===b.side&&inside.entry===z*nx+x){
              const mid=side%2?pz:px;
              band(a+.025,mid-.8,base+.06,base+.33,dark);
              band(mid+.8,c-.025,base+.06,base+.33,dark);
            }else band(a+.025,c-.025,base+.06,base+.33,dark);
          }
        }
      }
    }else
    // Four thin exterior panels with seam clearance at the corners.
    for(let side=0;side<4;side++){
      const along=side%2===0, start=along?x0:z0, end=along?x1:z1;
      const edge=side===0?z0:side===2?z1:side===1?x1:x0, sign=side===0||side===3?-1:1;
      const panel=(a:number,c:number,lo:number,hi:number,col:number,offset=.06):void=>{
        if(c<=a)return;
        const d=edge+sign*offset;
        if(side===0)m.quad([c,lo,d],[a,lo,d],[a,hi,d],[c,hi,d],[0,0,-1],col,Mat.Metal,[0,0,c-a,hi-lo]);
        else if(side===2)m.quad([a,lo,d],[c,lo,d],[c,hi,d],[a,hi,d],[0,0,1],col,Mat.Metal,[0,0,c-a,hi-lo]);
        else if(side===1)m.quad([d,lo,c],[d,lo,a],[d,hi,a],[d,hi,c],[1,0,0],col,Mat.Metal,[0,0,c-a,hi-lo]);
        else m.quad([d,lo,a],[d,lo,c],[d,hi,c],[d,hi,a],[-1,0,0],col,Mat.Metal,[0,0,c-a,hi-lo]);
      };
      const len=along?nx:nz,spacing=along?sx:sz;
      const eligible=(k:number,y:number)=>exterior(along?k:side===1?nx-1:0,y,along?side===2?nz-1:0:k,side);
      // Match the old continuous rectangle exactly on every complete
      // run; split only where that original exterior face is unavailable.
      const runs=(y:number,emit:(first:number,last:number)=>void):void=>{
        for(let k=0;k<len;){
          if(!eligible(k,y)){k++;continue;}
          let e=k+1;while(e<len&&eligible(e,y))e++;
          emit(k,e);k=e;
        }
      };
      runs(0,(first,last)=>{
        const a=start+first*spacing+.03,c=start+last*spacing-.03;
        const middle=along?px:pz;
        if(side===b.side&&middle>=a&&middle<=c){
          panel(a,Math.min(c,middle-.8),y0+.06,y0+.33,dark);
          panel(Math.max(a,middle+.8),c,y0+.06,y0+.33,dark);
        }else panel(a,c,y0+.06,y0+.33,dark);
      });
      // Upper slab trims stay on the remaining original wall runs.
      for(let f=0;f<floors;f++) {
        const y=y0+f*FLOOR, roof=f===(b.catalogueFloors??floors)-1;
        runs(f,(first,last)=>panel(start+first*spacing+.03,start+last*spacing-.03,y+2.69,y+2.84,roof?accent:dark));
      }
      if(!far&&b.style===0){
        // A decorative corner jamb follows only its remaining vertical
        // wall run; never span an absent storey.
        for(const [k,a] of [[0,start+.02],[len-1,end-.12]]){
          for(let f=0;f<floors;){
            if(!eligible(k,f)){f++;continue;}
            let last=f+1;while(last<floors&&eligible(k,last))last++;
            panel(a,a+.1,y0+f*FLOOR+(f===0?.35:.025),y0+last*FLOOR-(last===floors?.34:.025),accent,.075);
            f=last;
          }
        }
      }
    }
    // Lobby lights and the entrance number are above head height and fixed
    // to the facade, independent of the leaf's real open/closed state.
    const tx=ez,tz=-ex;
    const mounted=(a:number,c:number,d:number,e:number,lo:number,hi:number,col:number,mat:Mat):void=>{
      const x=px+tx*a+ex*d,z=pz+tz*a+ez*d,X=px+tx*c+ex*e,Z=pz+tz*c+ez*e;
      m.box(Math.min(x,X),y0+lo,Math.min(z,Z),Math.max(x,X),y0+hi,Math.max(z,Z),col,mat,true);
    };
    if(inside.entry>=0&&exterior(inside.entry%nx,0,Math.floor(inside.entry/nx),b.side)){
      mounted(-.96,.96,.085,.21,2.35,2.45,dark,Mat.Metal);
      mounted(-.45,.45,.21,.32,2.36,2.43,rgb(0xffe9c5),Mat.Glow);
      if(!far){
        mounted(.78,1.04,.05,.12,2.10,2.26,accent,Mat.Metal);
        mounted(.81,1.01,.12,.15,2.14,2.22,rgb(0xf4efe1),Mat.Glow);
      }
    }
  }
  // Entrance upgrades for ordinary civilian service buildings. No machinery,
  // production, room plan or simulation changes: all attachment points derive
  // from the existing door and intact facade of the rendered building.
  const utilityHealthy = b.integrity >= .99 && !torn && b.kind === b.style;
  function serviceEntrance(accent:number, second:number, badge:number):void {
    if(!inside || !solid || !utilityHealthy) return;
    const [px,pz]=inside.front(), tx=ez,tz=-ex;
    if(!roofless(px-ex,pz-ez)) return;
    const span=ex?sz:sx,w=Math.min(2.12,span*.48);
    const box=(a:number,c:number,d:number,e:number,l:number,u:number,col:number,mat=Mat.Metal)=>{
      const x=px+tx*a+ex*d,z=pz+tz*a+ez*d,X=px+tx*c+ex*e,Z=pz+tz*c+ez*e;
      m.box(Math.min(x,X),y0+l,Math.min(z,Z),Math.max(x,X),y0+u,Math.max(z,Z),col,mat,true);
    };
    // A continuous shallow canopy with metal brackets above head height.
    box(-w,w,.025,1.32,2.48,2.60,second);
    box(-w,w,1.32,1.42,2.48,2.68,accent);
    box(-w+.05,w-.05,.025,.28,2.68,3.14,accent);
    if(!far)for(const a of [-w+.18,w-.25])box(a,a+.07,.025,.94,2.31,2.48,second);
    const panel=(a:number,c:number,l:number,u:number,col:number)=>{
      const pt=(t:number,y:number):[number,number,number]=>[px+tx*t+ex*.36,y0+y,pz+tz*t+ez*.36];
      m.quad(pt(a,l),pt(c,l),pt(c,u),pt(a,u),[ex,0,ez],col,Mat.Sign,[0,0,c-a,u-l]);
    };
    // Bold abstract wayfinding icon and stripes (no equipment diagram).
    panel(-w+.18,-w+.48,2.76,3.06,badge);
    panel(-w+.60,w-.14,2.80,2.87,badge);
    panel(-w+.60,w*.68,2.96,3.03,badge);
    // Painted small ground-level markings either side of the existing path;
    // they are flush with pavement and do not introduce collision obstacles.
    for(const a of [-w,w-.16])box(a,a+.16,1.53,2.38,.055,.066,accent,Mat.Concrete);
  }
  if(theme&&inside)writeHousingAccents(m,b,inside,{x0,z0,sx,sz,nx,nz,floors},theme,far);
  switch (b.style) {
    case 0: {
      if (solid) {
        pitchedRoof(x1,z1,theme?.rise??2.1,theme?.roof??TILE[h % TILE.length]);
        if (roofedArea(x0+1.2,z0+1.4,x0+1.9,z0+2.1)) m.box(x0 + 1.2, top + 0.6, z0 + 1.4, x0 + 1.9, top + 2.9, z0 + 2.1, rgb(0x8c5a48), Mat.Concrete);
      }
      porch(1.1, 2.1);
      break;
    }
    case 1: case 2: {
      parapet(m, b, at, floors, x0, z0, sx, sz, top, theme?.trim??wall);
      if (roofedArea(cx-3,cz-3,cx,cz-.5)) m.box(cx - 3, top, cz - 3, cx, top + 2.4, cz - 0.5, CONCRETE, Mat.Concrete);
      balconies(m, has, b, nx, nz, floors, x0, z0, sx, sz, y0);
      units(3);
      porch(1.8, 2.3);
      break;
    }
    case 28:
    case 3: case 4: {
      if(civicEntrance()){units(2);break;}
      if (solid) {
        const c = AWNING[h % AWNING.length];
        const ax = ex ? (ex > 0 ? x1 : x0 - 1.2) : x0, az = ez ? (ez > 0 ? z1 : z0 - 1.2) : z0;
        m.box(ax, y0 + 2.45, az, ex ? ax + 1.2 : x1, y0 + 2.62, ez ? az + 1.2 : z1, c, Mat.Concrete, true);
        const sxx = ex ? (ex > 0 ? x1 - 0.1 : x0 - 0.12) : x0 + 0.8, szz = ez ? (ez > 0 ? z1 - 0.1 : z0 - 0.12) : z0 + 0.8;
        m.box(sxx, top + 0.1, szz, ex ? sxx + 0.22 : x1 - 0.8, top + 1.1, ez ? szz + 0.22 : z1 - 0.8, c, Mat.Sign);
        units(2);
        if (b.style === 4) m.lathe(x0 + 1.6, top, z0 + 1.6, [[0.35, 0], [0.35, 1.5], [0.55, 1.6], [0, 1.9]], 8, STEEL, Mat.Metal);
      }
      break;
    }
    case 5:
      units(4);
      if (roofedArea(cx-.25,cz-.25,cx+.25,cz+.25)) m.lathe(cx, top, cz, [[0.25, 0], [0.12, 9], [0, 9.2]], 6, STEEL, Mat.Metal);
      porch(2.6, 2.6);
      break;
    case 6: case 20: {
      // The sawtooth is an opaque, closed roof above the structural ceiling.
      // Merge only contiguous surviving roof bays; never use the facade-window
      // material here (its room-opening discard used to erase the roof panels).
      const rise=1.6,metal=rgb(0x808b94),end=rgb(0x899198),length=Math.hypot(sx,rise);
      const n:[number,number,number]=[rise/length,sx/length,0];
      for(let x=0;x<nx;x++){
        const a=x0+x*sx,c=a+sx;
        for(let z=0;z<nz;){
          if(!roofed(a+sx/2,z0+(z+.5)*sz)){z++;continue;}
          let k=z+1;while(k<nz&&roofed(a+sx/2,z0+(k+.5)*sz))k++;
          const p=z0+z*sz,q=z0+k*sz;
          // Upward winding on the sloped panel, real triangular end caps.
          m.quad([a,top+rise,q],[c,top,q],[c,top,p],[a,top+rise,p],n,metal,Mat.RoofMetal,[0,q-p,length,0]);
          m.tri([a,top,q],[c,top,q],[a,top+rise,q],[0,0,1],end,Mat.Metal);
          m.tri([a,top,p],[a,top+rise,p],[c,top,p],[0,0,-1],end,Mat.Metal);
          m.quad([a,top,p],[a,top,q],[a,top+rise,q],[a,top+rise,p],[-1,0,0],end,Mat.Metal,[0,0,q-p,rise]);
          z=k;
        }
      }
      // Ordinary consumer-goods works get a restrained modern cladding
      // treatment. Existing structural bays, windows and the entry stay
      // exactly where the interior/navigation system expects them.
      if(b.kind===6 && b.style===6 && inside){
        const trim=rgb(0x526575), base=rgb(0x48535a), accent=rgb([0x437b88,0x647e55,0x9c6749][h%3]);
        // Thin, surface-mounted panels; split at the door and corners.
        for(let side=0;side<4;side++){
          const along=side%2===0, count=along?nx:nz, size=along?sx:sz;
          const edge=side===0?z0:side===2?z1:side===1?x1:x0, sign=side===0||side===3?-1:1;
          const run=along?x0:z0;
          const strip=(u:number,v:number,lo:number,hi:number,col:number,mat:Mat=Mat.Metal):void=>{
            if(v<=u||hi<=lo)return;
            const a=run+u, c=run+v, d=edge+sign*.012;
            // A mounted skin rather than another shell or overlapping wall.
            if(side===0)m.quad([c,lo,d],[a,lo,d],[a,hi,d],[c,hi,d],[0,0,-1],col,mat,[u,lo-y0,v,hi-y0]);
            if(side===2)m.quad([a,lo,d],[c,lo,d],[c,hi,d],[a,hi,d],[0,0,1],col,mat,[u,lo-y0,v,hi-y0]);
            if(side===1)m.quad([d,lo,c],[d,lo,a],[d,hi,a],[d,hi,c],[1,0,0],col,mat,[u,lo-y0,v,hi-y0]);
            if(side===3)m.quad([d,lo,a],[d,lo,c],[d,hi,c],[d,hi,a],[-1,0,0],col,mat,[u,lo-y0,v,hi-y0]);
          };
          for(let k=0;k<count;k++){
            const c=side===0?k:side===2?(nz-1)*nx+k:side===1?k*nx+nx-1:k*nx;
            const door=side===b.side&&inside.entry===c;
            const u=k*size, v=u+size, mid=(u+v)/2;
            const mounted=(y:number)=>inside.present(c,y)&&inside.wallDamage(c,y,side)==='intact';
            if(mounted(0)){
              if(door){strip(u+.02,mid-.78,y0+.08,y0+.66,base);strip(mid+.78,v-.02,y0+.08,y0+.66,base);}
              else strip(u+.02,v-.02,y0+.08,y0+.66,base);
            }
            for(let y=0;y<floors;y++){
              if(!mounted(y))continue;
              const floor=y0+y*FLOOR;
              // Window head is at 2.46 m; leave the actual opening untouched.
              strip(u+.02,v-.02,floor+2.62,floor+2.88,y===floors-1?accent:trim);
              if(!far && !inside?.blank(c,y)){
                for(const a of [u+.06,v-.16])strip(a,a+.1,floor+.72,floor+2.59,trim);
              }
            }
          }
          // A distinct entrance identifier high enough to clear the door.
          if(side===b.side&&inside.entry>=0&&inside.present(inside.entry,0)&&inside.wallDamage(inside.entry,0,side)==='intact'){
            const [px,pz]=inside.front(), u=(along?px:pz)-run;
            strip(u-.58,u+.58,y0+2.42,y0+2.59,rgb(0xd7e8e4),Mat.Concrete);
            // Two wide identification blocks beside the entrance lintel.
            // Mounted above the actual window/door head; not extra wall geometry.
            for(const a of [-1.28,.84])strip(u+a,u+a+.44,y0+2.44,y0+2.57,accent,Mat.Metal);
          }
        }
        // Existing chimney outlets retain their position and height. Their
        // shafts start on the roof, not inside the occupied factory rooms.
        for (const k of [0,1]){
          const x=x1-2-k*3.4,z=z0+2;
          if(!roofedArea(x-.82,z-.82,x+.82,z+.82))continue;
          const baseY=top+rise*(1-((x-x0)/sx%1));
          m.lathe(x,baseY-.15,z,[[.82,0],[.82,.32],[.68,.52]],10,trim,Mat.Metal);
          m.lathe(x,baseY+.18,z,[[.68,0],[.62,y0+17.8-(baseY+.18)],[.52,y0+18-(baseY+.18)]],10,RED,Mat.Stripes);
          m.lathe(x,y0+17.7,z,[[.72,0],[.72,.24],[.55,.24]],10,trim,Mat.Metal);
        }
      }else if(solid)for (const k of [0, 1]) m.lathe(x1 - 2 - k * 3.4, y0, z0 + 2, [[0.9, 0], [0.7, 18], [0.55, 18]], 10, RED, Mat.Stripes);
      porch(3, 2.7);
      break;
    }
    case 7: {
      const bx = x0 + sx * 2, bz = z0 + sz * 3;
      if (inside && b.w === 3 && b.d === 3 && b.integrity > .4) writeFarmLandscape(m,b,inside,far);
      pitchedRoof(bx,bz,2.6,rgb(0x5b5f63));
      if (b.integrity > 0.4) {
        for (const [x,height] of [[bx+2,7],[bx+5.6,6]]) {
          const p:[number,number][]=[[1.48,0],[1.48,.25],[1.5,.34],[1.48,.42]];
          if(!far)for(const q of [height*.25,height*.5,height*.75])p.push([1.48,q-.065],[1.5,q],[1.48,q+.065]);
          p.push([1.48,height-.12],[1.5,height],[.9,height+1.1],[0,height+1.6]);
          m.lathe(x,y0,z0+2,p,12,STEEL,Mat.Metal);
        }
      }
      break;
    }
    case 8: {
      const px = x1 - 3, pz = z1 - 3;
      for (const [dx, dz] of [[-2, -2], [2, -2], [-2, 2], [2, 2]]) beam(m, [px + dx, y0, pz + dz], [px + dx * 0.25, y0 + 13, pz + dz * 0.25], 0.22, STEEL);
      m.box(px - 1.2, y0 + 13, pz - 0.5, px + 1.2, y0 + 14.4, pz + 0.5, RED, Mat.Metal, true);
      m.lathe(x0 + 3, y0, z1 - 3.4, [[3, 0], [1.2, 2.2], [0, 2.7]], 9, rgb(0x2a2a2c), Mat.Concrete);
      if(b.kind===8)serviceEntrance(rgb(0xb77432),rgb(0x434c50),rgb(0xf4e6c6));
      break;
    }
    case 9: {
      const w = x1 - x0;
      for (const k of [0.62, 0.86]) coolingTower(m, x0 + w * k, y0, z0 + 5.6, 4.6, 17);
      for (const k of [0.1, 0.3]) m.lathe(x0 + w * k, y0, z0 + 4, [[1.6, 0], [1.05, 34], [0.8, 34]], 14, RED, Mat.Stripes);
      m.lathe(x0 + w * 0.2, y0, z0 + 8.6, [[4, 0], [1.6, 2.6], [0, 3.1]], 10, rgb(0x232325), Mat.Concrete);
      if(b.kind===9)serviceEntrance(rgb(0x587e8e),rgb(0x444f58),rgb(0xf1e9d6));
      break;
    }
    case 10: {
      const w = x1 - x0;
      for (const k of [0.2, 0.52]) {
        const alive = b.integrity > 0.6;
        const p: [number, number][] = [[4.6, 0], [4.6, 11]];
        for (let a = 1; a <= 6 && alive; a++) p.push([Math.cos((a / 6) * 1.57) * 4.6, 11 + Math.sin((a / 6) * 1.57) * 4.6]);
        m.lathe(x0 + w * k, y0, z0 + 9.6, p, 24, WHITE, Mat.Concrete);
        if (alive) m.lathe(x0 + w * k, y0 + 10.7, z0 + 9.6, [[4.75, 0], [4.75, 0.7]], 24, rgb(0x3f79b5), Mat.Metal);
      }
      coolingTower(m, x0 + w * 0.85, y0, z0 + 5.4, 4.9, 24);
      coolingTower(m, x0 + w * 0.85, y0, z0 + 15.6, 4.9, 24);
      m.lathe(x0 + w * 0.36, y0, z0 + 4, [[0.8, 0], [0.6, 26], [0.5, 26]], 10, RED, Mat.Stripes);
      if(b.kind===10)serviceEntrance(rgb(0x3e6c96),rgb(0x6c7e8d),rgb(0xe5eced));
      break;
    }
    case 11:
      parapetIf();
      if (roofedArea(x0+1.2,cz+1.9,x0+4.2,cz+2.8)&&roofedArea(x0+2.25,cz+.9,x0+3.15,cz+3.8)) {
        m.box(x0 + 1.2, top, cz + 1.9, x0 + 4.2, top + 0.5, cz + 2.8, RED, Mat.Sign);
        m.box(x0 + 2.25, top, cz + 0.9, x0 + 3.15, top + 0.52, cz + 3.8, RED, Mat.Sign);
      }
      units(3);
      if(!civicEntrance())porch(3, 2.5);
      break;
    case 12:
      parapetIf();
      if(!civicEntrance())porch(2.4, 2.4);
      flag(m, x0 - 0.2, y0, z1 + 0.3, 8, rgb(0x3f79b5));
      break;
    case 13:
      if (solid && roofedArea(x1-3,z0,x1,z0+3)) m.box(x1 - 3, top, z0, x1, top + 5, z0 + 3, wall, Mat.Concrete);
      if(!civicEntrance())for (const k of [0.2, 0.5, 0.8]) if (ez) m.box(x0 + (x1 - x0) * k - 1.5, y0, (ez > 0 ? z1 : z0) - 0.08, x0 + (x1 - x0) * k + 1.5, y0 + 2.7, (ez > 0 ? z1 : z0) + 0.08, WHITE, Mat.Metal);
      break;
    case 14:
      parapetIf();
      if (solid && roofedArea(cx-1.2,cz-.3,cx+1.2,cz+.3)) m.box(cx - 1.2, top, cz - 0.3, cx + 1.2, top + 0.45, cz + 0.3, rgb(0x2b5fd0), Mat.Glow);
      if(!civicEntrance())porch(1.8, 2.3);
      break;
    case 15:
      // Only mount the decorative rooftop pavilion on its full authored footprint.
      if (solid && roofedArea(cx-2,cz-2,cx+2,cz+2)) {
        m.box(cx - 2, top, cz - 2, cx + 2, top + 6, cz + 2, wall, Mat.Concrete);
        m.lathe(cx, top + 6, cz, [[2.6, 0], [0, 4]], 4, rgb(0x4f7d6c), Mat.Tiles);
        m.box(cx - 1, top + 3.4, cz - 2.06, cx + 1, top + 5.4, cz + 2.06, WHITE, Mat.Glow);
      }
      columns(m, b, x0, x1, z0, z1, y0, ex, ez);
      if(!civicEntrance())porch(2.4, 2.6);
      break;
    case 16:
      if (solid && roofedArea(cx-3.6,cz-3.6,cx+3.6,cz+3.6)) {
        m.lathe(cx, top, cz, [[3.6, 0], [3.6, 2.2], [3.3, 2.4], [3.1, 3.6], [2.2, 5], [0.9, 5.8], [0.3, 6], [0.15, 8], [0, 8]], 20, rgb(0x5f8f7f), Mat.Metal);
        flag(m, cx, top + 7, cz, 4, RED);
      }
      columns(m, b, x0, x1, z0, z1, y0, ex, ez);
      civicEntrance();
      break;
    case 17:
      if (solid || roofDamage) pitchedRoof(x1,z1,2.4,rgb(0x4f5941));
      porch(2.4, 2.5);
      break;
    case 18: {
      const px = x1 - 2, pz = z1 - 2;
      if (b.integrity > 0.3) {
        m.box(px - 1.4, y0, pz - 1.8, px + 1.4, y0 + 1, pz + 1.8, wall, Mat.Metal);
        for (const dx of [-0.9, -0.3, 0.3, 0.9]) beam(m, [px + dx, y0 + 1, pz + 1.2], [px + dx, y0 + 3.6, pz - 1.3], 0.24, rgb(0x545c44));
        m.lathe(x0 + 1.6, top, z0 + 1.6, [[0.15, 0], [0.15, 1.2], [0.2, 1.2], [1.4, 2]], 12, STEEL, Mat.Metal);
      }
      break;
    }
    case 19:
      for (let k = 0; k < 3; k++) {
        const px = x0 + 2.4 + k * 4.6;
        beam(m, [px, y0 + 0.4, z1 - 1], [px, y0 + 2.4, z1 - 5.6], 0.2, STEEL);
        m.tri([px - 1.2, y0 + 1.5, z1 - 2.2], [px + 1.2, y0 + 1.5, z1 - 2.2], [px, y0 + 2.7, z1 - 5], [0, 0.95, 0.3], rgb(0x3b3f42), Mat.Metal);
      }
      break;
    case 21: park(m, h % 5, h, cx, cz, x0, z0, x1, z1, y0); break;
    case 23: {
      // Landfill: the drive runs in from the gate, heaps grow on both sides of it with every load.
      const along = b.side % 2 === 0, L = (across: number, deep: number): [number, number] => along ? [cx + across, b.side === 2 ? z1 - deep : z0 + deep] : [b.side === 1 ? x1 - deep : x0 + deep, cz + across];
      const span = (along ? z1 - z0 : x1 - x0), wide = (along ? x1 - x0 : z1 - z0) / 2;
      const slab = (a0: number, d0: number, a1: number, d1: number, y: number, h2: number, c: number, mat: Mat): void => { const [p, q] = L(a0, d0), [r, s] = L(a1, d1); m.box(Math.min(p, r), y0 + y, Math.min(q, s), Math.max(p, r), y0 + y + h2, Math.max(q, s), c, mat); };
      slab(-3.4, 0, 3.4, span * 0.82, 0, 0.06, CONCRETE, Mat.Paving);
      const cleanLayout=b.kind===23&&utilityHealthy;
      if(cleanLayout){
        const asphalt=rgb(0x666a65),line=rgb(0xcab659),curb=rgb(0x989a88);
        // Flush loading-zone markings. The central service lane remains 6.8m
        // clear, including all actual unload points and turning approaches.
        for(const side of [-1,1]){
          const lo=side<0?-wide+.6:4.1,hi=side<0?-4.1:wide-.6;
          for(let d=5;d+5<span-1;d+=8){
            slab(lo,d,hi,d+5,.015,.035,asphalt,Mat.Concrete);
            slab(lo,d,hi,d+.11,.052,.012,line,Mat.Concrete);
            slab(lo,d+4.89,hi,d+5,.052,.012,line,Mat.Concrete);
          }
          const a=side<0?-3.37:3.25;
          slab(a,.3,a+.12,span*.82,.061,.012,line,Mat.Concrete);
        }
        // Low front edge markers outside the lane; no street obstruction.
        for(const side of [-1,1])slab(side<0?-wide+.4:wide-2.4,.2,side<0?-wide+2.4:wide-.4,.38,0,.10,curb,Mat.Concrete);
      }

      const spots = 6 + Math.min(26, b.level ?? 0);
      for (let k = 0; k < spots; k++) {
        const s = hash(h + k * 131), deep = 5 + rand(s) * (span - 8), side = k % 7 === 6 ? 0 : k % 2 ? 1 : -1;
        const [x, z] = cleanLayout ? L((k%2?1:-1)*(8.0+rand(s+1)*Math.max(0,wide-12)), 6+Math.floor(k/2)%3*8+rand(s+3)*2) : side ? L(side * (6.2 + rand(s + 1) * (wide - 8)), deep) : L((rand(s + 1) - 0.5) * 8, span - 2.5);
        const r = cleanLayout ? 1.2 + rand(s+2)*1.5 + (b.level??0)*.02 : 1.6 + rand(s + 2) * 1.7 + (b.level ?? 0) * 0.03, tall = r * (0.45 + rand(s + 3) * 0.25);
        m.lathe(x, y0 - 0.1, z, [[r, 0], [r * 0.82, tall * 0.42], [r * 0.4, tall * 0.85], [0, tall]], 7, [rgb(0x837a6d), rgb(0x756d63), rgb(0x8a6f5e)][s % 3], Mat.Concrete);
      }
      for (const a of [-wide + 0.1, wide - 0.2]) for (let k = 0; k < span; k += 3) slab(a, k, a + 0.08, k + 0.08, 0, 1.9, STEEL, Mat.Metal);
      for (const a of [-wide + 0.1, wide - 0.2]) for (const y of [0.5, 1.2, 1.8]) slab(a + 0.02, 0, a + 0.05, span, y, 0.04, STEEL, Mat.Metal);
      slab(4.2, 0.6, 7.4, 3.2, 0, 2.6, rgb(0xd8d2c4), Mat.Render); slab(4.0, 0.4, 7.6, 3.4, 2.6, 0.15, rgb(0x4d565e), Mat.Metal); slab(5.0, 0.57, 6.6, 0.62, 1.1, 0.9, rgb(0x2c3a44), Mat.Metal);
      break;
    }
    case 24: {
      const along = b.side % 2 === 0, L = (across: number, deep: number): [number, number] => along ? [cx + across, b.side === 2 ? z1 - deep : z0 + deep] : [b.side === 1 ? x1 - deep : x0 + deep, cz + across];
      const span = (along ? z1 - z0 : x1 - x0), wide = (along ? x1 - x0 : z1 - z0) / 2;
      const slab = (a: number, d: number, w: number, l: number, y: number, h2: number, c: number, mat: Mat): void => { const [p, q] = L(a - w / 2, d), [r, s] = L(a + w / 2, d + l); m.box(Math.min(p, r), y0 + y, Math.min(q, s), Math.max(p, r), y0 + y + h2, Math.max(q, s), c, mat); };
      if(b.kind===24&&utilityHealthy){
        // Axial path to the existing hearse stopping point. Cross paths
        // occupy the 1.5m strips between rows, never the plot rectangles.
        slab(0,0,4,span*.9,0,.05,rgb(0xb4a990),Mat.Paving);
        for(let d=5.25;d+1.05<span-2;d+=3.6){
          for(const side of [-1,1]){
            const edge=wide-2.1,near=2.0;
            slab(side*(edge+near)/2,d,edge-near,1.05,0,.05,rgb(0xbdb49f),Mat.Paving);
          }
        }
        for(const side of [-1,1]){
          slab(side*(wide-1.6),0,1.0,span*.9,0,.05,rgb(0x9b9b83),Mat.Paving);
          // Flower border is a low ground-level accent, not a wall path.
          slab(side*(wide-.95),2.8,.35,span-4.5,0,.07,rgb(0x6d8051),Mat.Concrete);
        }
      }else{
        slab(0, 0, 4, span * 0.6, 0, 0.05, rgb(0xb4a990), Mat.Paving); slab(0, span * 0.6, 1.6, span * 0.3, 0, 0.05, rgb(0xb4a990), Mat.Paving);
      }
      const graves = 6 + (b.level ?? 0) * 2;
      for (let k = 0, made = 0; made < graves && k < 120; k++) {
        const col = k % 8, a = (col < 4 ? -1 : 1) * (4 + (col % 4) * 2.4), d = 3 + Math.floor(k / 8) * 3.6;
        if (d > span - 4 || Math.abs(a) > wide - 1) continue;
        made++;
        const s = hash(h + k * 17), stone = [rgb(0x565b61), rgb(0x8c8a84), rgb(0x3d4146)][s % 3];
        slab(a, d, 1.0, 2.1, 0, 0.16, rgb(0x6d6250), Mat.Concrete);
        if(b.kind===24&&utilityHealthy){
          slab(a,d+.10,.85,1.78,.16,.035,rgb(0xa9a28e),Mat.Concrete);
          if(k%3===0)slab(a,d+.20,.58,.38,.20,.10,rgb(0x688251),Mat.Concrete);
        }
        if (s % 4) slab(a, d + 1.95, 0.75, 0.16, 0, 0.75 + rand(s) * 0.4, stone, Mat.Concrete);
        else { slab(a, d + 2.0, 0.1, 0.1, 0, 1.3, stone, Mat.Concrete); slab(a, d + 2.0, 0.6, 0.1, 0.85, 0.1, stone, Mat.Concrete); }
      }
      for (const a of [-wide + 0.4, wide - 0.4]) slab(a, 0, 0.7, span, 0, 1.0, rgb(0x3f5a34), Mat.Render);
      for (const a of [-2.6, 2.6]) slab(a, 0.1, 0.55, 0.55, 0, 2.3, rgb(0x9b9489), Mat.Concrete);
      break;
    }
    case 25:
      if(solid) pitchedRoof(x1,z1,2.1,rgb(0x3f4554));
      columns(m,b,x0,x1,z0,z1,y0,ex,ez);
      if(b.kind===25&&utilityHealthy)serviceEntrance(rgb(0x4b5c56),rgb(0x716f66),rgb(0xe3dcce));else porch(2,2.5);
      break;
    case 27:
      if (solid) pitchedRoof(x1, z1, 1.4, rgb(0x40566a));
      if(!civicEntrance())porch(3.2, 2.5);
      units(3);
      break;
    case 26: {
      if(solid) pitchedRoof(x1,z1,1.6,rgb(0x567488));
      if (b.kind !== 26) {
        // Third-party kinds using this shell retain the original appearance.
        for(let j=0;j<6;j++){
          const x=x0+2+j*4.5;
          m.box(x-1.25,y0,z0-1.6,x+1.25,y0+1.2,z0-.2,rgb(0xb58952),Mat.Wood);
          m.box(x-1.25,y0+1.2,z0-1.6,x+1.25,y0+1.3,z0-.2,STEEL,Mat.Metal);
        }
        break;
      }
      // Municipal materials warehouse. The real existing door remains the
      // only entrance; no decorative fake door or unregistered obstacle.
      // Keep the loading apron flush with ground and orient it to the road
      // so delivery vehicles and walking crews have a clear passage on all
      // four rotations. Canopy and lintel trim never cover the window bays.
      if (!inside || inside.entry < 0) break;
      const [px,pz]=inside.front();
      const at=(u:number,v:number):[number,number]=>[px-ez*u+ex*v,pz+ex*u+ez*v];
      const span=(b.side%2?sz:sx)/2;
      const box=(u0:number,u1:number,v0:number,v1:number,h0:number,h1:number,color:number,mat:Mat):void=>{
        const [a,c]=at(u0,v0), [d,e]=at(u1,v1);
        m.box(Math.min(a,d),y0+h0,Math.min(c,e),Math.max(a,d),y0+h1,Math.max(c,e),color,mat,true);
      };
      const paint=(u0:number,u1:number,v0:number,v1:number,h:number,color:number,mat:Mat):void=>{
        const [a,c]=at(u0,v0), [d,e]=at(u1,v1);
        const minX=Math.min(a,d), maxX=Math.max(a,d), minZ=Math.min(c,e), maxZ=Math.max(c,e);
        m.quad([minX,y0+h,maxZ],[maxX,y0+h,maxZ],[maxX,y0+h,minZ],[minX,y0+h,minZ],[0,1,0],color,mat,[0,0,maxX-minX,maxZ-minZ]);
      };
      const trim=rgb(0x405567), yellow=rgb(0xe8b743), apron=rgb(0x535e65);
      const half=Math.min(1.95,span-.2);
      // Seeded logistics branding, kept on a shallow roofline fascia and
      // clear of every window. Full-width fronts survive the distant LOD.
      const fascia=rgb([0x457586,0x786647,0x55735e][h%3]);
      // Oriented projection of the full facade in the same door-relative frame.
      const ends=b.side%2?[(z0-pz)*ex,(z1-pz)*ex]:[(x0-px)*-ez,(x1-px)*-ez];
      const len=b.side%2?nz:nx,step=b.side%2?sz:sx,start=Math.min(...ends);
      const face=(k:number)=>{
        const index=b.side>=2?len-1-k:k;
        const c=b.side===0?index:b.side===2?(nz-1)*nx+index:b.side===1?index*nx+nx-1:index*nx;
        return inside.present(c,0)&&inside.wallDamage(c,0,b.side)==='intact';
      };
      // Unrelated module visibility changes must not remove the facade
      // skin. Keep only contiguous runs of the original mounting surface.
      for(let k=0;k<len;){
        if(!face(k)){k++;continue;}
        let end=k+1;while(end<len&&face(end))end++;
        box(start+k*step+.08,start+end*step-.08,.015,.10,2.72,2.90,fascia,Mat.Metal);
        k=end;
      }
      if(!inside.present(inside.entry,0)||inside.wallDamage(inside.entry,0,b.side)!=='intact')break;
      // A small colour-coded badge on the canopy front, not a fake bay.
      box(-.52,.52,1.39,1.45,2.64,2.78,fascia,Mat.Metal);
      // Wall-mounted cantilever: no ground posts in the real approach.
      box(-half,half,0,1.36,2.49,2.64,trim,Mat.Metal);
      box(-half,half,1.30,1.38,2.64,2.82,STEEL,Mat.Metal);
      box(-half+.16,half-.16,.02,.10,2.78,2.94,trim,Mat.Metal);
      if(!far) for(const u of [-half+.22,half-.22]) {
        box(u-.07,u+.07,.0,.85,2.42,2.49,STEEL,Mat.Metal);
        box(u-.07,u+.07,0,.10,2.27,2.42,STEEL,Mat.Metal);
      }
      // Dark loading surface just outside the existing paved strip. Yellow
      // staging marks do not occupy a pedestrian/collision volume.
      const reach=Math.min(span-.12,2.45);
      paint(-reach,reach,1.13,2.43,.055,apron,Mat.Concrete);
      // Existing door path is at y+.09; don't paint over that route.
      for(const side of [-1,1]) {
        const a=side<0?-reach:1.05, d=side<0?-1.05:reach;
        if(d<=a+.15) continue;
        paint(a,d,1.24,1.33,.063,yellow,Mat.Concrete);
        paint(a,d,2.22,2.31,.063,yellow,Mat.Concrete);
        const edge=side<0?a:d-.09;
        paint(edge,edge+.09,1.33,2.22,.063,yellow,Mat.Concrete);
      }
      break;
    }
    case 22:
      if (b.integrity > 0.3) crane(m, x1 - 2, y0, z1 - 2, 17, h);
      if(b.kind===22)serviceEntrance(rgb(0xb98530),rgb(0x454d52),rgb(0xfff0bd));
      break;
  }

  function parapetIf(): void {
    parapet(m, b, at, floors, x0, z0, sx, sz, top, wall);
  }
}

type At = (x: number, y: number, z: number) => number;

/** Open public park. The paved 3.45--6.25m annulus matches the park
 * walking radius in people.rs (4.8--5.28m); eight approach paths lead to
 * actual road-cell midpoints on a standard 2x2 lot. All amenities stay
 * either inside the central island or outside the annulus/spokes. */
function park(m: MeshWriter, type: number, h: number, cx: number, cz: number, x0: number, z0: number, x1: number, z1: number, y: number): void {
  const WOOD=rgb(0x8a5939), IRON=rgb(0x36464b), GREEN=rgb(0x648841), GRASS=rgb(0x779e52), SOIL=rgb(0x6f5740), STONE=rgb(0xb2aaa0);
  const pavingThemes=[0xc7bba6,0xd4b6a0,0xb1b9b4,0xc0c3ac,0xd2bcb5];
  const PAVE=rgb(pavingThemes[(type+(h>>>7)%3)%pavingThemes.length]), EDGE=rgb(0x969086), WATER=rgb(0x438fa9), RED=rgb(0xc85d4a), YELLOW=rgb(0xe1b44e), BLUE=rgb(0x4c91b0);
  const hx=(x1-x0)/2+INSET,hz=(z1-z0)/2+INSET;
  const box=(x:number,z:number,w:number,d:number,lo:number,hi:number,c:number,mat=Mat.Concrete):void=>{
    if(w>0&&d>0&&hi>lo)m.box(cx+x-w/2,y+lo,cz+z-d/2,cx+x+w/2,y+hi,cz+z+d/2,c,mat);
  };
  const floor=(a:number,b:number,c:number,d:number,height:number,color:number,mat=Mat.Paving):void=>{
    m.quad([cx+a,y+height,cz+d],[cx+c,y+height,cz+d],[cx+c,y+height,cz+b],[cx+a,y+height,cz+b],[0,1,0],color,mat,[a,b,c,d]);
  };
  const post=(x:number,z:number,r:number,lo:number,hi:number,c:number):void=>{
    m.lathe(cx+x,y+lo,cz+z,[[r,0],[r,hi-lo],[0,hi-lo]],8,c,Mat.Metal);
  };
  const ring=(lo:number,hi:number,height:number,color:number,mat=Mat.Paving):void=>{
    // Fixed polygon across LOD keeps curbs, path and central island joined.
    const n=24;
    for(let k=0;k<n;k++){
      const a=2*Math.PI*k/n,b=2*Math.PI*(k+1)/n;
      const at=(r:number,a:number):[number,number,number]=>[cx+Math.cos(a)*r,y+height,cz+Math.sin(a)*r];
      m.quad(at(lo,a),at(lo,b),at(hi,b),at(hi,a),[0,1,0],color,mat,[0,0,(hi+lo)*Math.PI/n,hi-lo]);
    }
  };
  // Thin ground caps, not coplanar solid boxes. Lawns keep their colour at distance.
  floor(-hx+.12,-hz+.12,hx-.12,hz-.12,.018,GRASS,Mat.Concrete);
  const outer=Math.min(6.25,hx-.18,hz-.18);
  ring(3.30,3.45,.085,EDGE); ring(3.45,outer,.07,PAVE); ring(outer,outer+.15,.085,EDGE);
  // A low, continuous contrasting inlay helps the walking loop remain
  // recognizable overhead without introducing an obstacle.
  ring(5.71,5.84,.077,rgb(0xe0d7c5));
  // Angled approach paths point at every potential road-cell door, not
  // a middle-of-lot point that actually misses the sidewalk connection.
  const gates:[number,number][]=[];
  for(let x=-hx+CELL*.5;x<hx;x+=CELL){gates.push([x,-hz],[x,hz]);}
  for(let z=-hz+CELL*.5;z<hz;z+=CELL){gates.push([-hx,z],[hx,z]);}
  for(const [gx,gz] of gates){
    const len=Math.hypot(gx,gz),dx=gx/len,dz=gz/len,ww=1.0;
    const start=outer-.20,px=-dz*ww,pz=dx*ww;
    // End is inset just 1cm so the path meets the neighboring pavement at
    // the actual road-cell midpoint. Clamp side offsets to the lot.
    const v=(x:number,z:number):[number,number,number]=>[cx+clamp(x,-hx+.01,hx-.01),y+.058,cz+clamp(z,-hz+.01,hz-.01)];
    const ex=Math.abs(gz)===hz?Math.sign(px)*ww:0,ez=Math.abs(gx)===hx?Math.sign(pz)*ww:0;
    m.quad(v(dx*start+px,dz*start+pz),v(gx+ex,gz+ez),v(gx-ex,gz-ez),v(dx*start-px,dz*start-pz),[0,1,0],PAVE,Mat.Paving,[0,0,len-start,2]);
  }
  const bench=(x:number,z:number,along:boolean,back:number):void=>{
    // Slatted seat/back with steel frames. No unsupported backrests.
    if(m.coarse){
      box(x,z,along?2:.52,along?.52:2,.43,.51,WOOD,Mat.Wood);
      box(x+(along?0:back*.27),z+(along?back*.27:0),along?2:.08,along?.08:2,.51,.94,WOOD,Mat.Wood);
    }else{
      for(const off of [-.18,0,.18])box(x+(along?0:off),z+(along?off:0),along?2:.15,along?.15:2,.43,.50,WOOD,Mat.Wood);
      for(const height of [.60,.74,.88])box(x+(along?0:back*.27),z+(along?back*.27:0),along?2:.07,along?.07:2,height,height+.10,WOOD,Mat.Wood);
    }
    for(const k of [-.76,.76]){
      const xx=x+(along?k:0),zz=z+(along?0:k);
      box(xx,zz,along?.09:.46,along?.46:.09,0,.43,IRON,Mat.Metal);
      box(xx+(along?0:back*.27),zz+(along?back*.27:0),.075,.075,.43,.96,IRON,Mat.Metal);
      if(!m.coarse){box(xx,zz,along?.065:.41,along?.41:.065,.67,.73,IRON,Mat.Metal);box(xx,zz,.06,.06,.50,.67,IRON,Mat.Metal);}
    }
  };
  const bin=(x:number,z:number):void=>{
    post(x,z,.23,0,.62,IRON);post(x,z,.25,.62,.69,STONE);
    if(!m.coarse)box(x,z,.28,.18,.69,.76,IRON,Mat.Metal);
  };
  const lamp=(x:number,z:number):void=>{
    post(x,z,.16,0,.22,STONE);post(x,z,.055,.22,2.93,IRON);
    m.lathe(cx+x,y+2.88,cz+z,[[.31,0],[.20,.22],[0,.27]],8,rgb(0xffe9ad),Mat.Glow);
    post(x,z,.28,3.15,3.22,IRON);
  };
  const tree=(x:number,z:number,seed:number):void=>{
    const k=.85+rand(seed)*.28;
    m.lathe(cx+x,y,cz+z,[[.19,0],[.12,2.1*k]],7,rgb(0x785333),Mat.Wood);
    m.lathe(cx+x,y+1.7*k,cz+z,[[.42,0],[1.4*k,.55*k],[1.68*k,1.4*k],[1.1*k,2.55*k],[0,3.0*k]],8,[GREEN,rgb(0x8a9c51),rgb(0x4f8545)][seed%3],Mat.Concrete);
  };
  const flower=(x:number,z:number,seed:number):void=>{
    const palette=[rgb(0xd75a69),rgb(0xe9b93d),rgb(0xf3dfcd),rgb(0x9966aa)];
    m.lathe(cx+x,y+.13,cz+z,[[.22,0],[.28,.15],[.08,.28],[0,.31]],m.coarse?4:6,palette[seed%4],Mat.Concrete);
  };
  // Four quiet plazas between access paths; no seat/bin/lamp intersects
  // the circulating path or its approaches. Corner trees shade flower beds.
  if(hx>=12&&hz>=12)for(const s of [-1,1]){
    for(const axis of [0,1]){
      const x=axis?s*8.7:0,z=axis?0:s*8.7;
      const w=axis?2.25:4.30,d=axis?4.30:2.25;
      floor(x-w/2,z-d/2,x+w/2,z+d/2,.041,PAVE);
      bench(x,z,!axis,s);
      bin(x+(axis?0:1.55),z+(axis?1.55:0));
      lamp(x+(axis?0:-1.55),z+(axis?-1.55:0));
    }
    for(const t of [-1,1]){
      const x=s*(hx-2.25),z=t*(hz-2.25);
      box(x,z,2.65,2.65,0,.12,SOIL);
      tree(x,z,hash(h+s*113+t*73));
      for(const a of [-.86,0,.86])for(const b of [-.86,0,.86]){
        if(!a&&!b)continue;
        if(!m.coarse||a&&b)flower(x+a,z+b,hash(h+Math.round(a*13+b*27)+s*7+t*9));
      }
    }
  }
  // The fenced-off/raised central island is below 3.2m radius in all
  // variants. The loop is identical between themes and can be walked.
  if(type===0){
    m.lathe(cx,y,cz,[[2.80,0],[2.80,.23],[2.70,.23],[2.70,.52],[2.48,.52],[2.48,.30]],20,STONE,Mat.Concrete);
    m.lathe(cx,y,cz,[[2.48,.34],[0,.34]],20,WATER,Mat.Metal);
    m.lathe(cx,y+.31,cz,[[.63,0],[.48,.18],[.27,.93],[.79,1.08],[.87,1.18],[.69,1.22],[.2,1.22],[.13,1.87],[0,1.95]],16,rgb(0xe3ddd1),Mat.Concrete);
    // Clear turquoise jets are solid low-poly ribbons, no animated draw.
    for(let k=0;k<(m.coarse?4:8);k++){
      const a=k*Math.PI*2/(m.coarse?4:8),dx=Math.cos(a),dz=Math.sin(a);
      beam(m,[cx+dx*.3,y+1.47,cz+dz*.3],[cx+dx*1.15,y+1.52,cz+dz*1.15],.035,rgb(0x8bc7d9));
      beam(m,[cx+dx*1.15,y+1.52,cz+dz*1.15],[cx+dx*2.1,y+.38,cz+dz*2.1],.035,rgb(0x8bc7d9));
    }
  }else if(type===1){
    m.lathe(cx,y,cz,[[3.0,.04],[3.0,.10],[0,.10]],20,rgb(0xd8b879),Mat.Concrete);
    for(const x of [-.6,.6])for(const z of [-.9,.3])post(x,z,.07,.1,2.5,RED);
    box(0,-.3,1.35,1.4,1.36,1.48,YELLOW,Mat.Wood);
    for(const x of [-.56,.56]){box(x,-.3,.06,1.4,1.49,1.54,BLUE,Mat.Metal);beam(m,[cx+x,y+.1,cz-1.85],[cx+x,y+1.4,cz-.98],.045,IRON);}
    for(let j=0;j<5;j++){const z=-1.78+j*.18;box(0,z,1.1,.12,.12+j*.26,.17+j*.26,WOOD,Mat.Wood);}
    m.lathe(cx,y+2.50,cz-.3,[[1.15,0],[0,.58]],4,BLUE,Mat.Metal);
    // Slide with actual wide chute and raised rails.
    m.quad([cx+.32,y+1.44,cz+.38],[cx-.32,y+1.44,cz+.38],[cx-.32,y+.22,cz+2.34],[cx+.32,y+.22,cz+2.34],[0,.849,.528],YELLOW,Mat.Metal,[0,0,.64,2.3]);
    for(const x of [-.35,.35])beam(m,[cx+x,y+1.57,cz+.38],[cx+x,y+.35,cz+2.34],.055,RED);
  }else if(type===2){
    // Neighbourhood mini exercise court, marked perimeter + central circle.
    floor(-2.12,-2.12,2.12,2.12,.055,rgb(0x527c73),Mat.Concrete);
    for(const s of [-1,1]){
      floor(-2.03,s*2.0-.045,2.03,s*2.0+.045,.062,rgb(0xf2eee4),Mat.Concrete);
      floor(s*2.0-.045,-2.03,s*2.0+.045,2.03,.063,rgb(0xf2eee4),Mat.Concrete);
      for(const x of [-1.25,-.55])post(x,s*1.3,.065,.055,2.05,IRON);
      box(-.9,s*1.3,.82,.10,2.01,2.10,BLUE,Mat.Metal);
    }
    ring(.65,.73,.062,rgb(0xf2eee4),Mat.Concrete);
    floor(-2.05,-.035,2.05,.035,.066,rgb(0xf2eee4),Mat.Concrete);
    // Two compact workout stations, contained entirely in the island.
    for(const z of [-.85,.85]){post(1.15,z,.06,.055,1.0,IRON);post(1.75,z,.06,.055,1.0,IRON);box(1.45,z,.72,.10,.96,1.04,BLUE,Mat.Metal);}
  }else if(type===3){
    m.lathe(cx,y,cz,[[3.05,0],[3.05,.10],[2.80,.10],[2.68,.03]],24,STONE,Mat.Concrete);
    m.lathe(cx,y,cz,[[2.68,.07],[0,.07]],24,WATER,Mat.Metal);
    for(let k=0;k<(m.coarse?8:16);k++){
      const a=k*2*Math.PI/(m.coarse?8:16),r=2.84,x=Math.cos(a)*r,z=Math.sin(a)*r;
      box(x,z,.25,.30,.10,.22+rand(h+k)*.1,STONE);
      if(k%2===0){post(x*.88,z*.88,.034,.07,.65,GREEN);post(x*.88,z*.88,.05,.65,.82,SOIL);}
    }
    for(const [x,z] of [[-.8,-.5],[1.1,.5],[-.8,1.1]])m.lathe(cx+x,y+.09,cz+z,[[.32,0],[0,0]],8,GREEN,Mat.Concrete);
  }else{
    m.lathe(cx,y,cz,[[3.02,0],[3.02,.24],[2.8,.24],[2.8,.16],[0,.16]],24,STONE,Mat.Concrete);
    for(const r of [1.05,2.15])for(let k=0;k<(m.coarse?9:18);k++){
      const a=k*2*Math.PI/(m.coarse?9:18);flower(Math.cos(a)*r,Math.sin(a)*r,hash(h+Math.round(r*113)+k));
    }
    m.lathe(cx,y+.16,cz,[[.82,0],[.65,.3],[.40,.65],[0,.85]],10,GREEN,Mat.Concrete);
  }
}

function parapet(m: MeshWriter, b: Building, at: At, floors: number, x0: number, z0: number, sx: number, sz: number, top: number, color: number): void {
  const nx = b.w * 2, nz = b.d * 2, t = 0.22, h = 0.55;
  const has = (x: number, z: number): boolean => (at(x, floors - 1, z) & 1) === 1;
  // A hole in the roof keeps its torn edge: only the outline of the house has a parapet.
  const edge = (x: number, z: number): boolean => !(at(x, floors - 1, z) & 129);
  const open = (x: number, z: number): boolean => !has(x, z) || Interior.of(b)?.slab(z*nx+x,floors)===2;
  if (m.coarse) {
    // Merge each straight run into one closed rail. Using the same box
    // winding and UVs as the near mesh also keeps exposed end caps visible
    // on irregular plans, without adding a face at every bay seam.
    for (let side = 0; side < 4; side++) for (let line = 0; line < (side % 2 ? nx : nz); line++) {
      const [dx, dz] = [[0, -1], [1, 0], [0, 1], [-1, 0]][side];
      patches(side % 2 ? nz : nx, 1, (k) => { const [x, z] = side % 2 ? [line, k] : [k, line]; return +(!open(x, z) && edge(x + dx, z + dz)); }, (k, e) => {
        const alongX = side % 2 === 0, outer = alongX ? z0 + (line + (side === 2 ? 1 : 0)) * sz : x0 + (line + (side === 1 ? 1 : 0)) * sx;
        const inner = outer - (alongX ? dz : dx) * t;
        const a = Math.min(outer, inner), c = Math.max(outer, inner);
        if (alongX) m.box(x0 + k * sx, top, a, x0 + e * sx, top + h, c, color, Mat.Concrete);
        else m.box(a, top, z0 + k * sz, c, top + h, z0 + e * sz, color, Mat.Concrete);
      });
    }
    return;
  }
  for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
    if (open(x, z)) continue;
    const a = x0 + x * sx, c = a + sx, p = z0 + z * sz, q = p + sz;
    if (edge(x, z - 1)) m.box(a, top, p, c, top + h, p + t, color, Mat.Concrete);
    if (edge(x, z + 1)) m.box(a, top, q - t, c, top + h, q, color, Mat.Concrete);
    if (edge(x - 1, z)) m.box(a, top, p, a + t, top + h, q, color, Mat.Concrete);
    if (edge(x + 1, z)) m.box(c - t, top, p, c, top + h, q, color, Mat.Concrete);
  }
}

function balconies(m: MeshWriter, has: (x: number, y: number, z: number) => boolean, b: Building, nx: number, nz: number, floors: number, x0: number, z0: number, sx: number, sz: number, y0: number): void {
  const side = b.side, color = b.style === 1 ? rgb(0x9fb0b5) : rgb(0xdadfe2);
  const alongX = side % 2 === 0;
  const refined=(b.kind===b.style&&(b.kind===1||b.kind===2)||housingFinishFor(b)!==undefined);
  for (let y = 1; y < floors; y++) for (let k = 0; k < (alongX ? nx : nz); k += 3) {
    const x = alongX ? k : side === 1 ? nx - 1 : 0, z = alongX ? (side === 2 ? nz - 1 : 0) : k;
    if (!has(x, y, z) || Interior.of(b)?.breached(z * nx + x, y, side) || Interior.of(b)?.blank(z * nx + x, y)) continue;
    const lo = y0 + y * FLOOR + 0.05;
    const a = x0 + x * sx, p = z0 + z * sz;
    const q: [number, number, number, number] = side === 2 ? [a + 0.5, p + sz, a + sx - 0.5, p + sz + 1]
      : side === 0 ? [a + 0.5, p - 1, a + sx - 0.5, p] : side === 1 ? [a + sx, p + 0.5, a + sx + 1, p + sz - 0.5] : [a - 1, p + 0.5, a, p + sz - 0.5];
    if(refined){
      // Preserve the established envelope, but replace the solid balcony
      // cube with an actual slab and three thin perimeter balustrades.
      const [a,p,c,r]=q, floorColor=rgb(0xa8adb0), rail=rgb(0x536b77), glass=rgb(0x9fb8bf);
      m.box(a,lo,p,c,lo+.13,r,floorColor,Mat.Concrete,true);
      const sidePanel=(x:number,z:number,X:number,Z:number):void=>{
        if(!m.coarse){
          m.box(x,lo+.13,z,X,lo+.86,Z,glass,Mat.Metal,true);
          m.box(x,lo+.86,z,X,lo+.95,Z,rail,Mat.Metal,true);
          return;
        }
        // The distant surface keeps the same outer edge and palette, without
        // internal/rear rail faces that are invisible outside the balcony.
        const vertical=X-x<Z-z, negative=vertical?x===a:z===p;
        const face=(l:number,h:number,col:number):void=>{
          if(vertical&&negative)m.quad([x,l,z],[x,l,Z],[x,h,Z],[x,h,z],[-1,0,0],col,Mat.Metal,[0,0,Z-z,h-l]);
          else if(vertical)m.quad([X,l,Z],[X,l,z],[X,h,z],[X,h,Z],[1,0,0],col,Mat.Metal,[0,0,Z-z,h-l]);
          else if(negative)m.quad([X,l,z],[x,l,z],[x,h,z],[X,h,z],[0,0,-1],col,Mat.Metal,[0,0,X-x,h-l]);
          else m.quad([x,l,Z],[X,l,Z],[X,h,Z],[x,h,Z],[0,0,1],col,Mat.Metal,[0,0,X-x,h-l]);
        };
        face(lo+.13,lo+.86,glass);face(lo+.86,lo+.95,rail);
        m.quad([x,lo+.95,Z],[X,lo+.95,Z],[X,lo+.95,z],[x,lo+.95,z],[0,1,0],rail,Mat.Metal,[0,0,X-x,Z-z]);
      };
      if(alongX){
        sidePanel(a,p,a+.07,r);sidePanel(c-.07,p,c,r);
        if(side===0)sidePanel(a+.07,p,c-.07,p+.07);else sidePanel(a+.07,r-.07,c-.07,r);
      }else{
        sidePanel(a,p,c,p+.07);sidePanel(a,r-.07,c,r);
        if(side===1)sidePanel(c-.07,p+.07,c,r-.07);else sidePanel(a,p+.07,a+.07,r-.07);
      }
    }else m.box(q[0], lo, q[1], q[2], lo + 0.95, q[3], color, Mat.Metal, true);
  }
}

function columns(m: MeshWriter, b: Building, x0: number, x1: number, z0: number, z1: number, y0: number, ex: number, ez: number): void {
  const door = Interior.of(b)?.front();
  if (b.integrity < 0.5) return;
  const n = 6, height = Math.min(b.floors, 2) * FLOOR;
  for (let k = 0; k < n; k++) {
    const t = (k + 0.5) / n;
    const x = ez ? x0 + (x1 - x0) * t : ex > 0 ? x1 + 0.45 : x0 - 0.45;
    const z = ez ? (ez > 0 ? z1 + 0.45 : z0 - 0.45) : z0 + (z1 - z0) * t;
    if (door && Math.hypot(x - door[0], z - door[1]) < 1.9) continue;
    m.lathe(x, y0, z, [[0.38, 0], [0.3, 0.3], [0.26, height - 0.4], [0.4, height]], 8, rgb(0xf3eee2), Mat.Concrete);
  }
}

function coolingTower(m: MeshWriter, x: number, y: number, z: number, r: number, h: number): void {
  const p: [number, number][] = [];
  const n = m.coarse ? 4 : 8;
  for (let k = 0; k <= n; k++) {
    const t = k / n;
    p.push([r * (0.62 + 0.38 * Math.pow(Math.abs(t - 0.72) / 0.72, 1.7)), t * h]);
  }
  const top = p[p.length - 1];
  p.push([top[0] - 0.35, h], [top[0] - 0.5, h * 0.7]);
  m.lathe(x, y, z, p, 24, rgb(0xc9c6bd), Mat.Concrete);
}

/** What a blast leaves of a glass facade: the edge of the slabs, bent mullions and shards. New frames go up as the repair proceeds. */
function curtainWall(m: MeshWriter, at: (u: number, h: number, d: number) => [number, number, number], w: number, seed: number, laid: number, wall: number): void {
  const frame = rgb(0x59636b), glass = rgb(0xa9c8cf), r = (k: number): number => rand(seed + k);
  const slab = (u0: number, u1: number, h0: number, h1: number, d0: number, d1: number, color: number, mat: Mat): void => {
    const a = at(u0, h0, d0), b = at(u1, h1, d1);
    m.box(Math.min(a[0], b[0]), a[1], Math.min(a[2], b[2]), Math.max(a[0], b[0]), b[1], Math.max(a[2], b[2]), color, mat, true);
  };
  slab(-w, w, 0, 0.13, 0, 0.2, wall, Mat.Concrete); slab(-w, w, FLOOR - 0.2, FLOOR, 0, 0.2, wall, Mat.Concrete);
  const low = 0.13, high = FLOOR - 0.2;
  if (laid > 1) {
    const top = low + (high - low) * Math.min(1, (laid - 1) / 3);
    for (const u of [-w, -0.03, w - 0.06]) slab(u, u + 0.06, low, top, 0.02, 0.1, frame, Mat.Metal);
    slab(-w, w, low, low + 0.06, 0.02, 0.1, frame, Mat.Metal);
    if (laid > 3) slab(-w, w, high - 0.06, high, 0.02, 0.1, frame, Mat.Metal);
    if (laid > 4) slab(-w + 0.06, -0.03, low + 0.06, high - 0.06, 0.05, 0.07, glass, Mat.Metal);
    return;
  }
  const n: [number, number, number] = (() => { const a = at(0, 1, 0), b = at(0, 1, 1); return [a[0] - b[0], 0, a[2] - b[2]]; })();
  const strip = (u0: number, h0: number, d0: number, u1: number, h1: number, d1: number): void => {
    const l = Math.hypot(u1 - u0, h1 - h0) || 1, a = -(h1 - h0) / l * 0.035, b = (u1 - u0) / l * 0.035;
    m.quad(at(u0 - a, h0 - b, d0), at(u1 - a, h1 - b, d1), at(u1 + a, h1 + b, d1), at(u0 + a, h0 + b, d0), n, frame, Mat.Metal, [0, 0, 1, 1]);
    m.quad(at(u0, h0, d0 - 0.035), at(u1, h1, d1 - 0.035), at(u1, h1, d1 + 0.035), at(u0, h0, d0 + 0.035), n, frame, Mat.Metal, [0, 0, 1, 1]);
  };
  [-w + 0.03, 0, w - 0.03].forEach((u, k) => {
    const torn = r(k * 7) < (k === 1 ? 0.6 : 0.25), reach = torn ? 0.2 + r(k * 7 + 1) * 0.45 : 1, bend = (r(k * 7 + 2) - 0.35) * 0.7, lean = (r(k * 7 + 3) - 0.5) * (k === 1 ? 0.7 : 0.15);
    for (const up of torn ? [true, false] : [true]) {
      let u0 = u, h0 = up ? low : high, d0 = 0.06;
      const span = up ? reach : reach * 0.5;
      for (let j = 1; j <= 4; j++) {
        const t = (j / 4) * span, curve = torn ? t * t * 2 : Math.sin(t * Math.PI);
        const u1 = u + lean * curve, h1 = up ? low + (high - low) * t : high - (high - low) * t, d1 = 0.06 + bend * curve;
        strip(u0, h0, d0, u1, h1, d1); u0 = u1; h0 = h1; d0 = d1;
      }
    }
  });
  strip(-w, low, 0.06, w * (r(31) < 0.5 ? 1 : 0.2), low + 0.03, 0.06);
  // Teeth of glass stay in the frames.
  for (let k = 0; k < 14; k++) {
    const q = 40 + k * 5, edge = k % 4, size = 0.12 + r(q) * 0.42, along = r(q + 1) * 2 - 1, wide = 0.1 + r(q + 2) * 0.22;
    if (edge < 2) { const u = along * (w - 0.25), h = edge ? high : low, tip = edge ? h - size : h + size; m.tri(at(u - wide, h, 0.06), at(u + wide, h, 0.06), at(u + (r(q + 3) - 0.5) * 0.3, tip, 0.06), n, glass, Mat.Metal); }
    else { const u = edge === 2 ? -w + 0.06 : w - 0.06, h = (low + high) / 2 + along * 1.1, tip = edge === 2 ? u + size : u - size; m.tri(at(u, h - wide, 0.06), at(u, h + wide, 0.06), at(tip, h + (r(q + 3) - 0.5) * 0.3, 0.06), n, glass, Mat.Metal); }
  }
}

function crane(m: MeshWriter, x: number, y: number, z: number, h: number, seed: number): void {
  const c = rgb(0xe0a82e);
  m.box(x - 0.4, y, z - 0.4, x + 0.4, y + h, z + 0.4, c, Mat.Metal);
  const along = seed % 2 === 0;
  const point = (offset:number, elevation:number): [number,number,number] =>
    [x + (along ? offset : 0), y + h + elevation, z + (along ? 0 : offset)];
  // Boom stays, operator cab, trolley and suspended hook.
  beam(m, point(0,0), point(0,3.4), .18, c);
  for (const span of [-3.8,7,13.6]) beam(m, point(0,3.4), point(span,.45), .052, STEEL);
  const [cx,cy,cz]=point(1.25,-1.5);
  m.box(cx-.85,cy,cz-.85,cx+.85,cy+1.5,cz+.85,rgb(0x36536a),Mat.Metal);
  const reach=6+seed%7, drop=-h*.35;
  beam(m,point(reach,0),point(reach,drop),.055,STEEL);
  const [hx,hy,hz]=point(reach,drop);
  m.box(hx-.32,hy-.5,hz-.32,hx+.32,hy+.25,hz+.32,c,Mat.Metal);
  m.box(x - (along ? 4 : 0.3), y + h, z - (along ? 0.3 : 4), x + (along ? 14 : 0.3), y + h + 0.6, z + (along ? 0.3 : 14), c, Mat.Metal, true);
  m.box(x - (along ? 4 : 0.7), y + h - 1, z - (along ? 0.7 : 4), x - (along ? 2.4 : -0.7), y + h, z - (along ? -0.7 : 2.4), CONCRETE, Mat.Concrete, true);
}

function flag(m: MeshWriter, x: number, y: number, z: number, h: number, color: number): void {
  m.box(x - 0.06, y, z - 0.06, x + 0.06, y + h, z + 0.06, STEEL, Mat.Metal);
  m.box(x + 0.06, y + h - 1.3, z - 0.03, x + 2.2, y + h - 0.1, z + 0.03, color, Mat.Concrete, true);
}

/** Square bar between two points in the y-z or x-y plane. */
function beam(m: MeshWriter, a: [number, number, number], b: [number, number, number], r: number, color: number): void {
  const n = 6;
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const l = Math.hypot(...d);
  const u: [number, number, number] = Math.abs(d[0]) < l * 0.9 ? [1, 0, 0] : [0, 0, 1];
  const c = (p: number[], q: number[]): number[] => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
  const f = d.map((v) => v / l);
  let s = c(f, u); const sl = Math.hypot(...s); s = s.map((v) => v / sl);
  const t = c(s, f);
  for (let k = 0; k < n; k++) {
    const a0 = (k / n) * 6.2832, a1 = ((k + 1) / n) * 6.2832, am = (a0 + a1) / 2;
    const o = (g: number): [number, number, number] => [0, 1, 2].map((i) => (s[i] * Math.cos(g) + t[i] * Math.sin(g))) as [number, number, number];
    const p = (base: number[], g: number): [number, number, number] => { const v = o(g); return [base[0] + v[0] * r, base[1] + v[1] * r, base[2] + v[2] * r]; };
    m.quad(p(a, a1), p(a, a0), p(b, a0), p(b, a1), o(am), color, Mat.Metal, [0, 0, 1, l]);
  }
}

/** Places on the building where smoke leaves it, as [x, y, z, strength]. */
export function smokeSources(b: Building): [number, number, number, number][] {
  if (b.progress < 1 || b.integrity < 0.5) return [];
  const x0 = b.x * CELL + INSET, z0 = b.z * CELL + INSET, w = b.w * CELL - 2 * INSET;
  if (b.style === 9) return [[x0 + w * 0.1, b.y + 34, z0 + 4, 1], [x0 + w * 0.3, b.y + 34, z0 + 4, 1], [x0 + w * 0.62, b.y + 17, z0 + 5.6, -1.6], [x0 + w * 0.86, b.y + 17, z0 + 5.6, -1.6]];
  if (b.style === 10) return [[x0 + w * 0.85, b.y + 24, z0 + 5.4, -2], [x0 + w * 0.85, b.y + 24, z0 + 15.6, -2]];
  if (b.style === 6 || b.style === 20) return [[x0 + w - 2, b.y + 18, z0 + 2, 0.7]];
  return [];
}

/** Front wall of the entrance module with a hole for the door, and the leaf while nobody is near. */
function doorway(m: MeshWriter, i: Interior, wall: number, y: number, far = false): void {
  const [x, z] = i.front(), s = i.b.side, [dx, dz] = [[0, -1], [1, 0], [0, 1], [-1, 0]][s], half = (s % 2 ? i.sz : i.sx) / 2;
  const n: [number, number, number] = [dx, 0, dz];
  const part = (u0: number, u1: number, h0: number, h1: number, off: number, color: number, mat: number): void => {
    const p = (u: number, h: number): [number, number, number] => [x + dz * u + dx * off, y + h, z - dx * u + dz * off];
    m.quad(p(u0, h0), p(u1, h0), p(u1, h1), p(u0, h1), n, color, mat, [u0, h0, u1, h1]);
  };
  part(-half, -DOOR, 0, FLOOR, 0, wall, Mat.Render); part(DOOR, half, 0, FLOOR, 0, wall, Mat.Render); part(-DOOR, DOOR, DOOR_H, FLOOR, 0, wall, Mat.Render);
  for (const k of [-1, 1]) part(k * DOOR - 0.05, k * DOOR + 0.05, 0, DOOR_H + 0.05, 0.02, WHITE, Mat.Wood);
  if (i.b.open && !far) return;
  part(-DOOR, DOOR, 0, DOOR_H, -0.05, doorColor(i.b), Mat.Wood);
  if (!far) part(DOOR - 0.2, DOOR - 0.14, 0.95, 1.15, -0.03, rgb(0xc9a14e), Mat.Wood);
}
const DOOR = 0.68, DOOR_H = 2.3;
const doorColor = (b: Building): number => rgb([0x6e4630, 0x2f4f46, 0x7b2f2a, 0x33475e][hash(b.seed) % 4]);

/** Covers equal neighbours of a grid with as few rectangles as possible; zeros stay empty. */
function patches(w: number, h: number, value: (x: number, y: number) => number, put: (x0: number, x1: number, y0: number, y1: number, v: number) => void): void {
  const v = Array.from({ length: w * h }, (_, k) => value(k % w, Math.floor(k / w)));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const own = v[y * w + x];
    if (!own) continue;
    let e = x + 1, end = y + 1;
    while (e < w && v[y * w + e] === own) e++;
    while (end < h && v.slice(end * w + x, end * w + e).every((o) => o === own)) end++;
    for (let j = y; j < end; j++) v.fill(0, j * w + x, j * w + e);
    put(x, e, y, end, own);
  }
}

// Vents are computed once per building update, in facade coordinates.
const vents = new WeakMap<Building, number[][]>();
export function fireVents(b: Building): number[][] {
  const cached = vents.get(b);
  if (cached) return cached;
  const nx = b.w * 2, nz = b.d * 2, layer = nx * nz;
  const sx = (b.w * CELL - 2 * INSET) / nx, sz = (b.d * CELL - 2 * INSET) / nz;
  const points: number[][] = [];
  const inside = Interior.of(b);
  for (let i = 0; i < b.modules.length; i++) {
    if (!(b.modules[i] & 1) || (b.scars[i] & 3) < 3) continue;
    const c = i % layer, y = Math.floor(i / layer);
    for (let side = 0; side < 4; side++) {
      const dx = [0,1,0,-1][side], dz = [-1,0,1,0][side];
      const x = c % nx, z = Math.floor(c / nx);
      if (inside?.wallDamage(c,y,side) === 'bow') continue;
      const torn = !!(b.scars[i] & (4 << side));
      if (!torn && (!inside?.blown(c, y, side) || inside.present(inside.next(c, side), y))) continue;
      points.push([b.x * CELL + INSET + (x + .5) * sx + dx * (sx / 2 + .28),
        b.y + y * FLOOR + 1.34, b.z * CELL + INSET + (z + .5) * sz + dz * (sz / 2 + .28),
        dx, dz, (torn ? 8 : 0) + (b.modules[i] & 6)]);
    }
  }
  points.sort((a,b) => b[5] - a[5]);
  if (!points.length) points.push([(b.x + b.w / 2) * CELL, b.y + b.floors * FLOOR, (b.z + b.d / 2) * CELL, 0, 1, 0]);
  const origin = points[0];
  const nearby = points.filter(p => Math.hypot(p[0]-origin[0], p[1]-origin[1], p[2]-origin[2]) < 7).slice(0,5);
  vents.set(b, nearby);
  return nearby;
}
