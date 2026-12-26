import { rand } from './math';
import type { MeshWriter } from './mesh';

type P3 = [number, number, number];
/** Maps a point of a surface (u along, h up, both from its middle) at depth v to the world. */
export type Surface = (u: number, h: number, v: number) => P3;
export interface Skin { color: number; mat: number; normal: P3; uv?: [number, number, number, number]; lamp: [number, number] | null }

/** Row-major 3 x 4 matrix that moves whatever a `MeshWriter` is given. */
export type Move = number[];

/** Outline of a hole: torn, never a neat rectangle, inside a w x h plate. */
function outline(seed: number, w: number, h: number): { u: number; h: number; bu: number; bh: number }[] {
  const corner = Math.atan2(h, w), at = [corner, Math.PI - corner, Math.PI + corner, 2 * Math.PI - corner];
  for (let k = 0; k < 13; k++) at.push(((k + 0.2 + rand(seed + k) * 0.6) / 13) * Math.PI * 2);
  at.sort((a, b) => a - b);
  const wide = 0.72 + rand(seed + 40) * 0.2, high = 0.7 + rand(seed + 41) * 0.24;
  return at.map((a, k) => {
    const c = Math.cos(a), s = Math.sin(a), edge = Math.min(w / 2 / Math.max(Math.abs(c), 1e-6), h / 2 / Math.max(Math.abs(s), 1e-6));
    const r = 0.8 + rand(seed + 60 + k) * 0.32, u = Math.max(-0.95, Math.min(0.95, Math.sign(c) * Math.sqrt(Math.abs(c)) * wide * r)), v = Math.max(-0.95, Math.min(0.95, Math.sign(s) * Math.sqrt(Math.abs(s)) * high * r));
    return { u: (u * w) / 2, h: (v * h) / 2, bu: c * edge, bh: s * edge };
  });
}

/** A plate with a torn hole, seen from both sides, with its broken edge and bent reinforcement. */
export function tornPlate(m: MeshWriter, at: Surface, w: number, h: number, thick: number, seed: number, front: Skin | null, back: Skin | null, core: { color: number; mat: number; iron: number; ironMat: number }): void {
  const p = outline(seed, w, h), n = p.length;
  const sub = (a: P3, b: P3): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const lamp = m.lamp;
  for (let k = 0; k < n; k++) {
    const a = p[k], b = p[(k + 1) % n];
    for (const [skin, v] of [[front, 0], [back, thick]] as const) if (skin) {
      m.lamp = skin.lamp;
      m.quad(at(a.bu, a.bh, v), at(b.bu, b.bh, v), at(b.u, b.h, v), at(a.u, a.h, v), skin.normal, skin.color, skin.mat, skin.uv ?? [0, 1.5, 1, 1.5]);
    }
    const mid = at((a.u + b.u) / 2, (a.h + b.h) / 2, 0), to = sub(at(0, 0, 0), mid), l = Math.hypot(...to) || 1;
    m.lamp = (front ?? back)!.lamp;
    m.quad(at(a.u, a.h, 0), at(b.u, b.h, 0), at(b.u, b.h, thick), at(a.u, a.h, thick), [to[0] / l, to[1] / l, to[2] / l], core.color, core.mat, [0, 0, 1, 1]);
    if (rand(seed + 90 + k) > 0.45) continue;
    // A rod sticks out of the edge and bends.
    const q = 0.2 + rand(seed + 110 + k) * 0.3, side = rand(seed + 130 + k) * 0.5 - 0.1, r = 0.012;
    const s = at(a.u, a.h, thick / 2), e = at(a.u * (1 - q), a.h * (1 - q), thick / 2 + side), d = sub(e, s), dl = Math.hypot(...d) || 1;
    const x: P3 = Math.abs(d[1]) < dl * 0.8 ? [0, r, 0] : [r, 0, r];
    m.quad([s[0] - x[0], s[1] - x[1], s[2] - x[2]], [e[0] - x[0], e[1] - x[1], e[2] - x[2]], [e[0] + x[0], e[1] + x[1], e[2] + x[2]], [s[0] + x[0], s[1] + x[1], s[2] + x[2]], front?.normal ?? back!.normal, core.iron, core.ironMat, [0, 0, 1, 1]);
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
