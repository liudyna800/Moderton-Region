import { CELL } from './protocol';
import { clamp, hash, rand } from './math';
import { FLOOR, INSET, Interior } from './interior';
import type { MeshWriter } from './mesh';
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
  const y0 = b.y, h = hash(b.seed), wall = wallColor(b.style, b.seed);
  const built = b.progress >= 1;
  if (b.style === 29) {
    if (!built) return;
    const cx = (b.x + b.w / 2) * CELL, cz = (b.z + b.d / 2) * CELL;
    const [dx, dz] = [[0, -1], [1, 0], [0, 1], [-1, 0]][b.side];
    const at = (a: number, d: number): [number, number] => [cx - dz * a + dx * d, cz + dx * a + dz * d];
    const strip = (a0: number, d0: number, a1: number, d1: number, h: number, color: number): void => {
      const [x0, z0] = at(a0, d0), [x1, z1] = at(a1, d1);
      m.quad([Math.min(x0,x1), h, Math.max(z0,z1)], [Math.max(x0,x1), h, Math.max(z0,z1)],
        [Math.max(x0,x1), h, Math.min(z0,z1)], [Math.min(x0,x1), h, Math.min(z0,z1)], [0, 1, 0], color, Mat.Concrete, [0, 0, Math.abs(x1-x0), Math.abs(z1-z0)]);
    };
    strip(-12, -12, 12, 12, y0 + 0.012, rgb(0x424850));
    if (!far) for (const side of [-1, 1]) {
      for (let x = -12; x <= 12; x += 3) {
        if (side > 0 && Math.abs(x - (b.parkingEntrance ?? 0)) < 3) continue;
        strip(x - 0.055, 4.45 * side, x + 0.055, 9.55 * side, y0 + 0.021, WHITE);
      }
    }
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
    const face = v & 64 ? Mat.Render : front && y === 0 && side === b.side && built ? Mat.Shopfront : wallMat;
    // The spare high bits of the material carry the corner state.
    const mat = face | (v >>> 27 & 7) << 5;
    const n: [number, number, number] = [dx, 0, dz];
    const [v0, v1] = v & 64 ? [y * FLOOR, hi - y0] : [y, end];
    const uv: [number, number, number, number] = [k, v0, e, v1];
    if (side === 2) { const z = z0 + (line + 1) * sz; m.quad([x0 + k * sx, lo, z], [x0 + e * sx, lo, z], [x0 + e * sx, hi, z], [x0 + k * sx, hi, z], n, wall, mat, uv); }
    if (side === 0) { const z = z0 + line * sz; m.quad([x0 + e * sx, lo, z], [x0 + k * sx, lo, z], [x0 + k * sx, hi, z], [x0 + e * sx, hi, z], n, wall, mat, [e, v0, k, v1]); }
    if (side === 1) { const x = x0 + (line + 1) * sx; m.quad([x, lo, z0 + e * sz], [x, lo, z0 + k * sz], [x, hi, z0 + k * sz], [x, hi, z0 + e * sz], n, wall, mat, [e, v0, k, v1]); }
    if (side === 3) { const x = x0 + line * sx; m.quad([x, lo, z0 + k * sz], [x, lo, z0 + e * sz], [x, hi, z0 + e * sz], [x, hi, z0 + k * sz], n, wall, mat, uv); }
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
  // Keep the undamaged parts of a pitched roof on either side of the ridge.
  function pitchedRoof(endX:number,endZ:number,rise:number,color:number):void {
    if (!roofDamage || !inside) {
      m.gable(x0,top,z0,endX,endZ,rise,color,wall,Mat.Tiles);
      return;
    }
    const alongX=endX-x0>=endZ-z0;
    const half=(alongX ? endZ-z0 : endX-x0)/2;
    const height=(x:number,z:number)=>rise*(1-Math.abs((alongX ? z-z0 : x-x0)/half-1));
    const cols=Math.round((endX-x0)/sx), rows=Math.round((endZ-z0)/sz);
    for(let z=0;z<rows;z++) for(let x=0;x<cols;x++){
      const state=inside.slab(z*nx+x,floors);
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
    if (!roofless(px - ex, pz - ez)) return;
    const hx = b.side % 2 === 0 ? width / 2 : 0.08, hz = b.side % 2 === 0 ? 0.08 : width / 2;
    m.box(px - hx * (b.side % 2 === 0 ? 1.4 : 1) + (ex < 0 ? -1.1 : 0), y0 + height + 0.15, pz - hz * (b.side % 2 ? 1.4 : 1) + (ez < 0 ? -1.1 : 0),
      px + hx * (b.side % 2 === 0 ? 1.4 : 1) + (ex > 0 ? 1.1 : 0), y0 + height + 0.3, pz + hz * (b.side % 2 ? 1.4 : 1) + (ez > 0 ? 1.1 : 0), CONCRETE, Mat.Concrete, true);
  };
  const roofless = (x: number, z: number): boolean => has(clamp(Math.floor((x - x0) / sx), 0, nx - 1), 0, clamp(Math.floor((z - z0) / sz), 0, nz - 1));
  const units = (n: number): void => {
    for (let k = 0; k < n; k++) {
      const x = x0 + 1.5 + rand(b.seed + k * 7) * (x1 - x0 - 4), z = z0 + 1.5 + rand(b.seed + k * 13) * (z1 - z0 - 4);
      if (roofed(x, z)) m.box(x, top, z, x + 1.4, top + 0.9, z + 1.1, STEEL, Mat.Metal);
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
  switch (b.style) {
    case 0: {
      if (solid) {
        pitchedRoof(x1,z1,2.1,TILE[h % TILE.length]);
        if (roofed(x0+1.2,z0+1.4)) m.box(x0 + 1.2, top + 0.6, z0 + 1.4, x0 + 1.9, top + 2.9, z0 + 2.1, rgb(0x8c5a48), Mat.Concrete);
      }
      porch(1.1, 2.1);
      break;
    }
    case 1: case 2: {
      parapet(m, b, at, floors, x0, z0, sx, sz, top, wall);
      if (roofed(cx - 2, cz - 2)) m.box(cx - 3, top, cz - 3, cx, top + 2.4, cz - 0.5, CONCRETE, Mat.Concrete);
      balconies(m, has, b, nx, nz, floors, x0, z0, sx, sz, y0);
      units(3);
      porch(1.8, 2.3);
      break;
    }
    case 28:
    case 3: case 4: {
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
      if (roofed(cx, cz)) m.lathe(cx, top, cz, [[0.25, 0], [0.12, 9], [0, 9.2]], 6, STEEL, Mat.Metal);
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
      if(solid)for (const k of [0, 1]) m.lathe(x1 - 2 - k * 3.4, y0, z0 + 2, [[0.9, 0], [0.7, 18], [0.55, 18]], 10, RED, Mat.Stripes);
      porch(3, 2.7);
      break;
    }
    case 7: {
      const bx = x0 + sx * 2, bz = z0 + sz * 3;
      if (has(0, 0, 0) && has(1, 0, 2)) pitchedRoof(bx,bz,2.6,rgb(0x5b5f63));
      if (b.integrity > 0.4) {
        m.lathe(bx + 2, y0, z0 + 2, [[1.5, 0], [1.5, 7], [0.9, 8.1], [0, 8.6]], 12, STEEL, Mat.Metal);
        m.lathe(bx + 5.6, y0, z0 + 2, [[1.5, 0], [1.5, 6], [0.9, 7.1], [0, 7.6]], 12, STEEL, Mat.Metal);
      }
      break;
    }
    case 8: {
      const px = x1 - 3, pz = z1 - 3;
      for (const [dx, dz] of [[-2, -2], [2, -2], [-2, 2], [2, 2]]) beam(m, [px + dx, y0, pz + dz], [px + dx * 0.25, y0 + 13, pz + dz * 0.25], 0.22, STEEL);
      m.box(px - 1.2, y0 + 13, pz - 0.5, px + 1.2, y0 + 14.4, pz + 0.5, RED, Mat.Metal, true);
      m.lathe(x0 + 3, y0, z1 - 3.4, [[3, 0], [1.2, 2.2], [0, 2.7]], 9, rgb(0x2a2a2c), Mat.Concrete);
      break;
    }
    case 9: {
      const w = x1 - x0;
      for (const k of [0.62, 0.86]) coolingTower(m, x0 + w * k, y0, z0 + 5.6, 4.6, 17);
      for (const k of [0.1, 0.3]) m.lathe(x0 + w * k, y0, z0 + 4, [[1.6, 0], [1.05, 34], [0.8, 34]], 14, RED, Mat.Stripes);
      m.lathe(x0 + w * 0.2, y0, z0 + 8.6, [[4, 0], [1.6, 2.6], [0, 3.1]], 10, rgb(0x232325), Mat.Concrete);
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
      break;
    }
    case 11:
      parapetIf();
      if (roofed(x0 + 2, cz + 2)) {
        m.box(x0 + 1.2, top, cz + 1.9, x0 + 4.2, top + 0.5, cz + 2.8, RED, Mat.Sign);
        m.box(x0 + 2.25, top, cz + 0.9, x0 + 3.15, top + 0.52, cz + 3.8, RED, Mat.Sign);
      }
      units(3);
      porch(3, 2.5);
      break;
    case 12:
      parapetIf();
      porch(2.4, 2.4);
      flag(m, x0 - 0.2, y0, z1 + 0.3, 8, rgb(0x3f79b5));
      break;
    case 13:
      if (solid) m.box(x1 - 3, top, z0, x1, top + 5, z0 + 3, wall, Mat.Concrete);
      for (const k of [0.2, 0.5, 0.8]) if (ez) m.box(x0 + (x1 - x0) * k - 1.5, y0, (ez > 0 ? z1 : z0) - 0.08, x0 + (x1 - x0) * k + 1.5, y0 + 2.7, (ez > 0 ? z1 : z0) + 0.08, WHITE, Mat.Metal);
      break;
    case 14:
      parapetIf();
      if (solid) m.box(cx - 1.2, top, cz - 0.3, cx + 1.2, top + 0.45, cz + 0.3, rgb(0x2b5fd0), Mat.Glow);
      porch(1.8, 2.3);
      break;
    case 15:
      if (solid) {
        m.box(cx - 2, top, cz - 2, cx + 2, top + 6, cz + 2, wall, Mat.Concrete);
        m.lathe(cx, top + 6, cz, [[2.6, 0], [0, 4]], 4, rgb(0x4f7d6c), Mat.Tiles);
        m.box(cx - 1, top + 3.4, cz - 2.06, cx + 1, top + 5.4, cz + 2.06, WHITE, Mat.Glow);
      }
      columns(m, b, x0, x1, z0, z1, y0, ex, ez);
      porch(2.4, 2.6);
      break;
    case 16:
      if (solid) {
        m.lathe(cx, top, cz, [[3.6, 0], [3.6, 2.2], [3.3, 2.4], [3.1, 3.6], [2.2, 5], [0.9, 5.8], [0.3, 6], [0.15, 8], [0, 8]], 20, rgb(0x5f8f7f), Mat.Metal);
        flag(m, cx, top + 7, cz, 4, RED);
      }
      columns(m, b, x0, x1, z0, z1, y0, ex, ez);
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
      const spots = 6 + Math.min(26, b.level ?? 0);
      for (let k = 0; k < spots; k++) {
        const s = hash(h + k * 131), deep = 5 + rand(s) * (span - 8), side = k % 7 === 6 ? 0 : k % 2 ? 1 : -1;
        const [x, z] = side ? L(side * (6.2 + rand(s + 1) * (wide - 8)), deep) : L((rand(s + 1) - 0.5) * 8, span - 2.5);
        const r = 1.6 + rand(s + 2) * 1.7 + (b.level ?? 0) * 0.03, tall = r * (0.45 + rand(s + 3) * 0.25);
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
      slab(0, 0, 4, span * 0.6, 0, 0.05, rgb(0xb4a990), Mat.Paving); slab(0, span * 0.6, 1.6, span * 0.3, 0, 0.05, rgb(0xb4a990), Mat.Paving);
      const graves = 6 + (b.level ?? 0) * 2;
      for (let k = 0, made = 0; made < graves && k < 120; k++) {
        const col = k % 8, a = (col < 4 ? -1 : 1) * (4 + (col % 4) * 2.4), d = 3 + Math.floor(k / 8) * 3.6;
        if (d > span - 4 || Math.abs(a) > wide - 1) continue;
        made++;
        const s = hash(h + k * 17), stone = [rgb(0x565b61), rgb(0x8c8a84), rgb(0x3d4146)][s % 3];
        slab(a, d, 1.0, 2.1, 0, 0.16, rgb(0x6d6250), Mat.Concrete);
        if (s % 4) slab(a, d + 1.95, 0.75, 0.16, 0, 0.75 + rand(s) * 0.4, stone, Mat.Concrete);
        else { slab(a, d + 2.0, 0.1, 0.1, 0, 1.3, stone, Mat.Concrete); slab(a, d + 2.0, 0.6, 0.1, 0.85, 0.1, stone, Mat.Concrete); }
      }
      for (const a of [-wide + 0.4, wide - 0.4]) slab(a, 0, 0.7, span, 0, 1.0, rgb(0x3f5a34), Mat.Render);
      for (const a of [-2.6, 2.6]) slab(a, 0.1, 0.55, 0.55, 0, 2.3, rgb(0x9b9489), Mat.Concrete);
      break;
    }
    case 25:
      if(solid) pitchedRoof(x1,z1,2.1,rgb(0x3f4554));
      columns(m,b,x0,x1,z0,z1,y0,ex,ez);porch(2,2.5);
      break;
    case 27:
      if (solid) pitchedRoof(x1, z1, 1.4, rgb(0x40566a));
      porch(3.2, 2.5);
      units(3);
      break;
    case 26:
      if(solid) pitchedRoof(x1,z1,1.6,rgb(0x567488));
      for(let j=0;j<6;j++){
        const x=x0+2+j*4.5;
        m.box(x-1.25,y0,z0-1.6,x+1.25,y0+1.2,z0-.2,rgb(0xb58952),Mat.Wood);
        m.box(x-1.25,y0+1.2,z0-1.6,x+1.25,y0+1.3,z0-.2,STEEL,Mat.Metal);
      }
      break;
    case 22:
      if (b.integrity > 0.3) crane(m, x1 - 2, y0, z1 - 2, 17, h);
      break;
  }

  function parapetIf(): void {
    parapet(m, b, at, floors, x0, z0, sx, sz, top, wall);
  }
}

type At = (x: number, y: number, z: number) => number;

/** A square of one of five kinds: fountain, playground, sports ground, pond or flower beds; the middle is always kept for the main thing. */
function park(m: MeshWriter, type: number, h: number, cx: number, cz: number, x0: number, z0: number, x1: number, z1: number, y: number): void {
  const WOOD = rgb(0x7a5232), SAND = rgb(0xd8c48e), GREEN = rgb(0x4d8a3f), IRON = rgb(0x34393d), WATER = rgb(0x3f83a8), RED = rgb(0xc2473a), YELLOW = rgb(0xe0b23c), BLUE = rgb(0x3c78b4);
  const box = (x: number, z: number, w: number, d: number, lo: number, hi: number, c: number, mat = Mat.Concrete): void => m.box(cx + x - w / 2, y + lo, cz + z - d / 2, cx + x + w / 2, y + hi, cz + z + d / 2, c, mat);
  const post = (x: number, z: number, r: number, lo: number, hi: number, c: number): void => m.lathe(cx + x, y + lo, cz + z, [[r, 0], [r, hi - lo], [0, hi - lo]], 7, c, Mat.Metal);
  const R = Math.min(x1 - x0, z1 - z0) / 2;
  // Ring walk with four gates, lawns between them.
  m.lathe(cx, y, cz, [[5, 0], [5, 0.05], [0, 0.05]], 20, rgb(0xcbbf9f), Mat.Paving);
  for (const s of [-1, 1]) { box(0, s * (R + 5) / 2, 1.9, R - 5 + 0.6, 0, 0.05, rgb(0xcbbf9f), Mat.Paving); box(s * (R + 5) / 2, 0, R - 5 + 0.6, 1.9, 0, 0.05, rgb(0xcbbf9f), Mat.Paving); }
  const bench = (x: number, z: number, along: boolean, back: number): void => {
    const w = along ? 1.8 : 0.45, d = along ? 0.45 : 1.8;
    box(x, z, w, d, 0.4, 0.47, WOOD, Mat.Wood); box(x + (along ? 0 : back * 0.24), z + (along ? back * 0.24 : 0), along ? 1.8 : 0.06, along ? 0.06 : 1.8, 0.5, 0.9, WOOD, Mat.Wood);
    for (const k of [-0.75, 0.75]) box(x + (along ? k : 0), z + (along ? 0 : k), along ? 0.07 : 0.4, along ? 0.4 : 0.07, 0, 0.4, IRON, Mat.Metal);
  };
  for (const s of [-1, 1]) for (const q of [-1, 1]) {
    bench(s * 2.6, q * 7, false, s); box(s * 1.7, q * 5.7, 0.4, 0.4, 0, 0.8, IRON, Mat.Metal);
    post(s * 1.6, q * (R - 1.4), 0.05, 0, 3.4, IRON); m.lathe(cx + s * 1.6, y + 3.35, cz + q * (R - 1.4), [[0.1, 0], [0.24, 0.12], [0.2, 0.4], [0, 0.5]], 8, WHITE, Mat.Glow);
    // Trees in the corners, a hedge along the edge.
    const a = hash(h + s * 7 + q * 13), k = 0.85 + rand(a) * 0.35, tx = cx + s * (R - 2.2), tz = cz + q * (R - 2.2);
    m.lathe(tx, y, tz, [[0.2, 0], [0.13, 2.2 * k]], 6, rgb(0x6b4c33), Mat.Wood);
    m.lathe(tx, y + 1.7 * k, tz, [[0.5, 0], [1.6 * k, 0.8 * k], [1.7 * k, 1.8 * k], [1 * k, 2.9 * k], [0, 3.4 * k]], 8, [GREEN, rgb(0x5f9a45), rgb(0x3f7a3b)][a % 3], Mat.Concrete);
    box(s * (R / 2 + 1.2), q * (R - 0.3), R - 3.6, 0.5, 0, 0.75, GREEN, Mat.Concrete);
  }
  if (type === 0) m.lathe(cx, y, cz, [[2.5, 0], [2.5, 0.55], [2.2, 0.55], [2.2, 0.35], [0.35, 0.35], [0.28, 1.4], [1.1, 1.65], [0.9, 1.7], [0.2, 1.62], [0.15, 2.2], [0, 2.3]], 18, WHITE, Mat.Concrete);
  if (type === 0 || type === 3) m.lathe(cx, y, cz, [[type ? 2.9 : 2.2, type ? 0.09 : 0.42], [0, type ? 0.09 : 0.42]], 18, WATER, Mat.Metal);
  if (type === 3) for (let k = 0; k < 14; k++) { const a = k / 14 * 6.283, s = 0.3 + rand(h + k) * 0.3; box(Math.cos(a) * 3, Math.sin(a) * 3, s, s, 0, 0.14 + s * 0.4, CONCRETE); }
  if (type === 4) for (let k = 0; k < 5; k++) m.lathe(cx, y + k * 0.16, cz, [[2.8 - k * 0.55, 0], [2.7 - k * 0.55, 0.2], [0, 0.22]], 14, [RED, YELLOW, WHITE, rgb(0xb566a8), RED][k], Mat.Concrete);
  if (type === 1) {
    box(0, 0, 4.6, 4.6, 0.04, 0.1, SAND);
    // Slide tower in the middle, swings and a sandbox on the lawn.
    for (const s of [-0.6, 0.6]) for (const q of [-0.6, 0.6]) post(s, q, 0.06, 0, 2.6, RED);
    box(0, 0, 1.3, 1.3, 1.4, 1.5, YELLOW, Mat.Wood); m.lathe(cx, y + 2.6, cz, [[1.05, 0], [0, 0.7]], 4, BLUE, Mat.Metal); beam(m, [cx + 0.6, y + 1.45, cz], [cx + 2.2, y + 0.15, cz], 0.28, YELLOW);
    for (const s of [-1, 1]) { beam(m, [cx + 5, y, cz + 6.2 + s * 1.6 - 0.5], [cx + 5, y + 2.3, cz + 6.2 + s * 1.6], 0.05, BLUE); beam(m, [cx + 5.9, y, cz + 6.2 + s * 1.6], [cx + 5, y + 2.3, cz + 6.2 + s * 1.6], 0.05, BLUE); post(5, 6.2 + s * 0.6, 0.015, 0.5, 2.3, IRON); box(5, 6.2 + s * 0.6, 0.3, 0.55, 0.45, 0.5, RED, Mat.Wood); }
    box(5, 6.2, 0.08, 3.4, 2.26, 2.34, BLUE, Mat.Metal); box(-5.6, 6, 2.6, 2.6, 0, 0.28, WOOD, Mat.Wood); box(-5.6, 6, 2.3, 2.3, 0.2, 0.3, SAND);
  }
  if (type === 2) {
    box(-6.2, 0, 5, 13, 0.02, 0.06, rgb(0x3f7f6b)); box(-6.2, 0, 4.6, 0.08, 0.06, 0.07, WHITE);
    for (const q of [-1, 1]) { post(-6.2, q * 6.3, 0.06, 0, 3, IRON); box(-6.2, q * 6.1, 1.5, 0.06, 2.5, 3.4, WHITE); m.lathe(cx - 6.2, y + 2.65, cz + q * 5.8, [[0.24, 0], [0.24, 0.04]], 10, RED, Mat.Metal); }
    for (const s of [-0.9, 0.9]) { post(6 + s, 6, 0.05, 0, 2.3, IRON); post(6 + s, -6, 0.05, 0, 1.2, IRON); } box(6, 6, 1.8, 0.06, 2.24, 2.3, IRON, Mat.Metal); box(6, -6, 1.8, 0.06, 1.14, 1.2, IRON, Mat.Metal);
    m.lathe(cx, y, cz, [[1.1, 0], [1.1, 0.5], [0.7, 0.55], [0.6, 2], [0, 2.1]], 8, CONCRETE, Mat.Concrete);
  }
}

function parapet(m: MeshWriter, b: Building, at: At, floors: number, x0: number, z0: number, sx: number, sz: number, top: number, color: number): void {
  const nx = b.w * 2, nz = b.d * 2, t = 0.22, h = 0.55;
  const has = (x: number, z: number): boolean => (at(x, floors - 1, z) & 1) === 1;
  // A hole in the roof keeps its torn edge: only the outline of the house has a parapet.
  const edge = (x: number, z: number): boolean => !(at(x, floors - 1, z) & 129);
  const open = (x: number, z: number): boolean => !has(x, z) || Interior.of(b)?.slab(z*nx+x,floors)===2;
  if (m.coarse) {
    // One rail for the whole side: its faces and the top.
    for (let side = 0; side < 4; side++) for (let line = 0; line < (side % 2 ? nx : nz); line++) {
      const [dx, dz] = [[0, -1], [1, 0], [0, 1], [-1, 0]][side];
      patches(side % 2 ? nz : nx, 1, (k) => { const [x, z] = side % 2 ? [line, k] : [k, line]; return +(!open(x, z) && edge(x + dx, z + dz)); }, (k, e) => {
        const alongX = side % 2 === 0, o = alongX ? z0 + (line + (side === 2 ? 1 : 0)) * sz : x0 + (line + (side === 1 ? 1 : 0)) * sx, i = o - (alongX ? dz : dx) * t;
        const [u, v] = alongX ? [x0 + k * sx, x0 + e * sx] : [z0 + k * sz, z0 + e * sz], at = (u: number, h: number, d: number): [number, number, number] => alongX ? [u, h, d] : [d, h, u], w: [number, number, number, number] = [0, 0, v - u, h];
        m.quad(at(u, top, o), at(v, top, o), at(v, top + h, o), at(u, top + h, o), [dx, 0, dz], color, Mat.Concrete, w);
        m.quad(at(u, top, i), at(v, top, i), at(v, top + h, i), at(u, top + h, i), [-dx, 0, -dz], color, Mat.Concrete, w);
        m.quad(at(u, top + h, o), at(v, top + h, o), at(v, top + h, i), at(u, top + h, i), [0, 1, 0], color, Mat.Concrete, w);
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
  for (let y = 1; y < floors; y++) for (let k = 0; k < (alongX ? nx : nz); k += 3) {
    const x = alongX ? k : side === 1 ? nx - 1 : 0, z = alongX ? (side === 2 ? nz - 1 : 0) : k;
    if (!has(x, y, z) || Interior.of(b)?.breached(z * nx + x, y, side) || Interior.of(b)?.blank(z * nx + x, y)) continue;
    const lo = y0 + y * FLOOR + 0.05;
    const a = x0 + x * sx, p = z0 + z * sz;
    const q: [number, number, number, number] = side === 2 ? [a + 0.5, p + sz, a + sx - 0.5, p + sz + 1]
      : side === 0 ? [a + 0.5, p - 1, a + sx - 0.5, p] : side === 1 ? [a + sx, p + 0.5, a + sx + 1, p + sz - 0.5] : [a - 1, p + 0.5, a, p + sz - 0.5];
    m.box(q[0], lo, q[1], q[2], lo + 0.95, q[3], color, Mat.Metal, true);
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
