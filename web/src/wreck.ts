import { rand } from './math';
import type { MeshWriter } from './mesh';

type P3 = [number, number, number];
/** Maps a point of a surface (u along, h up, both from its middle) at depth v to the world. */
export type Surface = (u: number, h: number, v: number) => P3;
export interface Skin { color: number; mat: number; normal: P3; uv?: [number, number, number, number]; lamp: [number, number] | null }

/** Row-major 3 x 4 matrix that moves whatever a `MeshWriter` is given. */
export type Move = number[];

/** Outline of a hole: torn, never a neat rectangle, inside a w x h plate. */
function outline(seed: number, w: number, h: number, slab: boolean, width: number): { u: number; h: number; bu: number; bh: number }[] {
  // Follow the boundary counterclockwise. Keeping each chip on its own
  // ray from an offset centre prevents overlapping triangles at corners.
  const cx = slab ? 0 : (rand(seed) - .5) * .48, cy = slab ? 0 : (rand(seed + 1) - .5) * .38;
  const size = slab ? .52 + .42 * rand(seed + 2) : .48 + .31 * rand(seed + 2), tilt = rand(seed + 3) * 6.28;
  const points = [];
  for (let side = 0; side < 4; side++) {
    const count = 4 + Math.floor(rand(seed + 4 + side) * 5);
    for (let j = 0; j < count; j++) {
      const key = seed + 10 + side * 20 + j * 2;
      const t = 2 * (j ? j + .64 * (rand(key) - .5) : 0) / count - 1;
      const x = [t, 1, -t, -1][side], y = [-1, t, 1, -t][side];
      const angle = Math.atan2(y - cy, x - cx);
      const lobes = .16 * Math.cos(2 * angle + tilt) + .1 * Math.sin(3 * angle - tilt);
      const raw = Math.max(slab ? .58 : .31, Math.min(.984, size + lobes + .38 * (rand(key + 1) - .5)
        - .19 * Math.abs(x * y)));
      // Preserve the old outline for legacy saves. Larger openings approach
      // the boundaries without erasing the supporting edge of the panel.
      const r = width ? raw + (.984 - raw) * (width / 15) ** 1.55 * .86 : raw;
      points.push({ u: (cx + (x - cx) * r) * w / 2, h: (cy + (y - cy) * r) * h / 2,
        bu: x * w / 2, bh: y * h / 2 });
    }
  }
  return points;
}

/** A plate with a torn hole, seen from both sides, with its broken edge and bent reinforcement. */
export function tornPlate(m: MeshWriter, at: Surface, w: number, h: number, thick: number, seed: number, front: Skin | null, back: Skin | null, core: { color: number; mat: number; iron: number; ironMat: number }, width = 0): void {
  const p = outline(seed, w, h, front?.normal[1] === 1, width), n = p.length;
  const sub = (a: P3, b: P3): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const lamp = m.lamp;
  for (let k = 0; k < n; k++) {
    const a = p[k], b = p[(k + 1) % n];
    for (const [skin, v] of [[front, 0], [back, thick]] as const) if (skin) {
      m.lamp = skin.lamp;
      m.quad(at(b.bu, b.bh, v), at(a.bu, a.bh, v), at(a.u, a.h, v), at(b.u, b.h, v), skin.normal, skin.color, skin.mat, skin.uv ?? [0, 0, 1, 1]);
    }
    const mid = at((a.u + b.u) / 2, (a.h + b.h) / 2, 0), to = sub(at(0, 0, 0), mid), l = Math.hypot(...to) || 1;
    m.lamp = (front ?? back)!.lamp;
    m.quad(at(a.u, a.h, 0), at(b.u, b.h, 0), at(b.u, b.h, thick), at(a.u, a.h, thick), [to[0] / l, to[1] / l, to[2] / l], core.color, core.mat, [0, 0, 1, 1]);
    // Sparse snapped bars and longer hanging cables. Bend in world Y
    // so gravity still works on horizontal slabs.
    const key = seed + 200 + k * 10;
    if (rand(key) > .1 + .24 * rand(seed + 99)) continue;
    const cable = rand(key + 1) < .28 && (a.h > 0 || front?.normal[1]);
    const steps = cable ? 5 : 2;
    const length = .13 + rand(key + 2) * (cable ? .68 : .43);
    const bend = (rand(key + 3) - .5) * .52, depth = (rand(key + 4) - .5) * .7;
    const radius = .008 + .012 * rand(key + 5);
    const start = at(a.u, a.h, thick / 2);
    const normal = (front ?? back)!.normal;
    const width = at(a.u - a.h / l * radius, a.h + a.u / l * radius, thick / 2);
    const offset = sub(width, start);
    const edge = (v: P3, sign: number): P3 => [v[0] + sign * offset[0], v[1] + sign * offset[1], v[2] + sign * offset[2]];
    let prev = start;
    for (let j = 1; j <= steps; j++) {
      const t = j / steps, curve = cable ? Math.sin(t * Math.PI) : Math.max(0, 2 * t - 1);
      const end = at(a.u * (1 - length * t) + bend * curve, a.h * (1 - length * t),
        thick / 2 + depth * t + .08 * curve);
      end[1] -= (cable ? .38 + .6 * rand(key + 6) : .12) * t * t;
      m.quad(edge(prev, -1), edge(end, -1), edge(end, 1), edge(prev, 1), normal,
        cable ? 0x242222 : core.iron, core.ironMat, [0, 0, 1, 1]);
      prev = end;
    }
  }
  m.lamp = lamp;
}

export interface Box { x0: number; y0: number; z0: number; x1: number; y1: number; z1: number }

/** Throws a thing about: turned by `yaw`, tipped by `tip`, moved by (dx, dz), then resting on `floor` within the room. */
export function toss(b: Box, room: { x0: number; z0: number; x1: number; z1: number }, floor: number, yaw: number, tip: number, dx: number, dz: number): Move {
  const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2, cz = (b.z0 + b.z1) / 2;
  const c = Math.cos(yaw), s = Math.sin(yaw), t = Math.cos(tip), q = Math.sin(tip);
  // Things tip over their longer side, so nothing ends up standing on its end.
  const r = b.z1 - b.z0 > b.x1 - b.x0 ? [c * t, -c * q, s, q, t, 0, -s * t, s * q, c] : [c, s * q, s * t, 0, t, -q, -s, c * q, c * t];
  const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  for (let k = 0; k < 8; k++) {
    const p = [(k & 1 ? b.x1 : b.x0) - cx, (k & 2 ? b.y1 : b.y0) - cy, (k & 4 ? b.z1 : b.z0) - cz];
    for (let a = 0; a < 3; a++) { const v = r[a * 3] * p[0] + r[a * 3 + 1] * p[1] + r[a * 3 + 2] * p[2]; lo[a] = Math.min(lo[a], v); hi[a] = Math.max(hi[a], v); }
  }
  const keep = (v: number, a: number, from: number, to: number): number => (hi[a] - lo[a] > to - from ? (from + to - hi[a] - lo[a]) / 2 : Math.max(from - lo[a], Math.min(to - hi[a], v)));
  const x = keep(cx + dx, 0, room.x0, room.x1), z = keep(cz + dz, 2, room.z0, room.z1), y = floor - lo[1];
  const o = [x, y, z], out: number[] = [];
  for (let a = 0; a < 3; a++) out.push(r[a * 3], r[a * 3 + 1], r[a * 3 + 2], o[a] - r[a * 3] * cx - r[a * 3 + 1] * cy - r[a * 3 + 2] * cz);
  return out;
}
