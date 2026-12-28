import type { Vec3 } from './math';
import type { Move } from './wreck';

/** Growable vertex writer: position, normal+flags, colour+material, uv, building slot. */
export class MeshWriter {
  static readonly STRIDE = 32;
  private buffer = new ArrayBuffer(1 << 16);
  private f = new Float32Array(this.buffer);
  private i8 = new Int8Array(this.buffer);
  private u8 = new Uint8Array(this.buffer);
  private u32 = new Uint32Array(this.buffer);
  count = 0;
  /** Without loose bits and reinforcement, for what is far away. */
  light = false;
  /** Loose things smaller than this are left out, and cushions lose their round edges. */
  small = 0;
  /** Fewer faces on round things and no undersides, for what is far away. */
  coarse = false;
  slot = 0;
  flags = 0;
  /** What is behind a window: floor, paint, curtains, width of the wall and furniture, 16 bits. */
  info = 0;
  /** Indoors the texture coordinates carry the way to the lamp of the room instead. */
  lamp: [number, number] | null = null;

  /** Applied to everything written while it is set. */
  move: Move | null = null;

  reset(): void { this.count = 0; }
  /** Copy of the vertices written since `from`. */
  since(from: number): Uint8Array { return this.u8.slice(from * MeshWriter.STRIDE, this.count * MeshWriter.STRIDE); }
  append(bytes: Uint8Array): void {
    const at = this.count * MeshWriter.STRIDE;
    this.reserve(at + bytes.length);
    this.u8.set(bytes, at);
    this.count += bytes.length / MeshWriter.STRIDE;
  }
  private reserve(size: number): void {
    if (size <= this.buffer.byteLength) return;
    const next = new ArrayBuffer(Math.max(size, this.buffer.byteLength * 2));
    new Uint8Array(next).set(this.u8);
    this.buffer = next;
    this.f = new Float32Array(next); this.i8 = new Int8Array(next); this.u8 = new Uint8Array(next); this.u32 = new Uint32Array(next);
  }
  data(): Uint8Array { return new Uint8Array(this.buffer, 0, this.count * MeshWriter.STRIDE); }

  private vertex(p: Vec3, n: Vec3, color: number, mat: number, u: number, v: number): void {
    const at = this.count++ * MeshWriter.STRIDE;
    const t = this.move;
    let x = p[0], y = p[1], z = p[2], nx = n[0], ny = n[1], nz = n[2];
    if (t) {
      x = t[0] * p[0] + t[1] * p[1] + t[2] * p[2] + t[3];
      y = t[4] * p[0] + t[5] * p[1] + t[6] * p[2] + t[7];
      z = t[8] * p[0] + t[9] * p[1] + t[10] * p[2] + t[11];
      nx = t[0] * n[0] + t[1] * n[1] + t[2] * n[2];
      ny = t[4] * n[0] + t[5] * n[1] + t[6] * n[2];
      nz = t[8] * n[0] + t[9] * n[1] + t[10] * n[2];
    }
    const w = at >> 2;
    this.f[w] = x; this.f[w + 1] = y; this.f[w + 2] = z;
    this.i8[at + 12] = nx * 127; this.i8[at + 13] = ny * 127; this.i8[at + 14] = nz * 127; this.i8[at + 15] = this.flags;
    this.u32[w + 4] = (color & 0xffffff) | (mat << 24);
    const l = this.lamp;
    this.f[w + 5] = l ? l[0] - x : u; this.f[w + 6] = l ? l[1] - z : v;
    this.u32[w + 7] = this.slot | this.info << 16;
  }

  /** Quad a-b-c-d, counter-clockwise from the outside. */
  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, n: Vec3, color: number, mat: number, uv: [number, number, number, number]): void {
    const [u0, v0, u1, v1] = uv;
    // The two triangles share A and C, including all packed attributes.
    // Reserve once before copying their exact 32-byte representation.
    const at = this.count * (MeshWriter.STRIDE >> 2);
    this.reserve((this.count + 6) * MeshWriter.STRIDE);
    this.vertex(a, n, color, mat, u0, v0); this.vertex(b, n, color, mat, u1, v0); this.vertex(c, n, color, mat, u1, v1);
    this.u32.copyWithin(at + 24, at, at + 8);
    this.u32.copyWithin(at + 32, at + 16, at + 24);
    this.count += 2;
    this.vertex(d, n, color, mat, u0, v1);
  }
  tri(a: Vec3, b: Vec3, c: Vec3, n: Vec3, color: number, mat: number): void {
    this.reserve((this.count + 3) * MeshWriter.STRIDE);
    this.vertex(a, n, color, mat, 0, 0); this.vertex(b, n, color, mat, 1, 0); this.vertex(c, n, color, mat, 0.5, 1);
  }

  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, color: number, mat: number, bottom = false): void {
    const w = x1 - x0, h = y1 - y0, d = z1 - z0;
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], color, mat, [0, 0, w, h]);
    this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1], color, mat, [0, 0, w, h]);
    this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0], color, mat, [0, 0, d, h]);
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], color, mat, [0, 0, d, h]);
    this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0], color, mat, [0, 0, w, d]);
    if (bottom && !this.coarse) this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], color, mat, [0, 0, w, d]);
  }

  /** Surface of revolution through (radius, height) points. */
  lathe(x: number, y: number, z: number, profile: [number, number][], sides: number, color: number, mat: number): void {
    if (this.coarse) sides = Math.max(4, sides >> 1);
    for (let k = 0; k + 1 < profile.length; k++) {
      const [r0, h0] = profile[k], [r1, h1] = profile[k + 1];
      const l = Math.hypot(h1 - h0, r0 - r1) || 1;
      const ny = (r0 - r1) / l, nr = (h1 - h0) / l;
      for (let s = 0; s < sides; s++) {
        const a0 = (s / sides) * Math.PI * 2, a1 = ((s + 1) / sides) * Math.PI * 2, am = (a0 + a1) / 2;
        const p = (r: number, h: number, a: number): Vec3 => [x + Math.sin(a) * r, y + h, z + Math.cos(a) * r];
        this.quad(p(r0, h0, a0), p(r0, h0, a1), p(r1, h1, a1), p(r1, h1, a0), [Math.sin(am) * nr, ny, Math.cos(am) * nr], color, mat,
          [(s * r0 * 6.28) / sides, h0, ((s + 1) * r0 * 6.28) / sides, h1]);
      }
    }
  }

  /** Cushion: a box whose upper edges are rounded off. */
  soft(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, color: number, mat: number): void {
    const r = Math.min(0.06, (x1 - x0) * 0.3, (z1 - z0) * 0.3, (y1 - y0) * 0.45);
    const ring = (inset: number, y: number): Vec3[] => [[x0 + inset, y, z1 - inset], [x1 - inset, y, z1 - inset], [x1 - inset, y, z0 + inset], [x0 + inset, y, z0 + inset]];
    const levels: [Vec3[], number][] = [[ring(0, y0), 0], [ring(0, y1 - r), 0.38], [ring(r * 0.3, y1 - r * 0.3), 0.92], [ring(r, y1), 0]];
    const side: Vec3[] = [[0, 0, 1], [1, 0, 0], [0, 0, -1], [-1, 0, 0]];
    for (let k = 0; k < 3; k++) for (let s = 0; s < 4; s++) {
      const [a, up] = levels[k], b = levels[k + 1][0], t = k === 0 ? 0 : up, q = Math.sqrt(1 - t * t), n = side[s];
      this.quad(a[s], a[(s + 1) % 4], b[(s + 1) % 4], b[s], [n[0] * q, t, n[2] * q], color, mat, [0, 0, 1, 1]);
    }
    const [a, b, c, d] = levels[3][0];
    this.quad(a, b, c, d, [0, 1, 0], color, mat, [0, 0, 1, 1]);
  }

  gable(x0: number, y: number, z0: number, x1: number, z1: number, rise: number, color: number, wall: number, mat: number): void {
    const o = 0.35;
    const alongX = x1 - x0 >= z1 - z0;
    if (alongX) {
      const zm = (z0 + z1) / 2, l = Math.hypot(rise, zm - z0);
      const e = (rise * o) / (zm - z0);
      const n: Vec3 = [0, (zm - z0) / l, rise / l];
      this.quad([x0 - o, y - e, z1 + o], [x1 + o, y - e, z1 + o], [x1 + o, y + rise, zm], [x0 - o, y + rise, zm], n, color, mat, [0, 0, x1 - x0, l]);
      this.quad([x1 + o, y - e, z0 - o], [x0 - o, y - e, z0 - o], [x0 - o, y + rise, zm], [x1 + o, y + rise, zm], [0, n[1], -n[2]], color, mat, [0, 0, x1 - x0, l]);
      this.tri([x1, y, z1], [x1, y, z0], [x1, y + rise, zm], [1, 0, 0], wall, 4);
      this.tri([x0, y, z0], [x0, y, z1], [x0, y + rise, zm], [-1, 0, 0], wall, 4);
    } else {
      const xm = (x0 + x1) / 2, l = Math.hypot(rise, xm - x0);
      const e = (rise * o) / (xm - x0);
      const n: Vec3 = [rise / l, (xm - x0) / l, 0];
      this.quad([x1 + o, y - e, z1 + o], [x1 + o, y - e, z0 - o], [xm, y + rise, z0 - o], [xm, y + rise, z1 + o], n, color, mat, [0, 0, z1 - z0, l]);
      this.quad([x0 - o, y - e, z0 - o], [x0 - o, y - e, z1 + o], [xm, y + rise, z1 + o], [xm, y + rise, z0 - o], [-n[0], n[1], 0], color, mat, [0, 0, z1 - z0, l]);
      this.tri([x0, y, z1], [x1, y, z1], [xm, y + rise, z1], [0, 0, 1], wall, 4);
      this.tri([x1, y, z0], [x0, y, z0], [xm, y + rise, z0], [0, 0, -1], wall, 4);
    }
  }
}
