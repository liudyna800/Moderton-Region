import { hash, rand, type Vec3 } from './math';

/** Small instanced models: position, normal, and two tags (colour slot, limb). */
export class ModelWriter {
  readonly data: number[] = [];
  count = 0;
  slot = 0;
  limb = 0;
  private v(p: Vec3, n: Vec3): void { this.data.push(...p, ...n, this.slot, this.limb); this.count++; }
  tri(a: Vec3, b: Vec3, c: Vec3, na?: Vec3, nb?: Vec3, nc?: Vec3): void {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n: Vec3 = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const l = Math.hypot(...n) || 1;
    const f: Vec3 = [n[0] / l, n[1] / l, n[2] / l];
    this.v(a, na ?? f); this.v(b, nb ?? f); this.v(c, nc ?? f);
  }
  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3): void { this.tri(a, b, c); this.tri(a, c, d); }
  /** Box that may taper towards the top. */
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, tx = 0, tz = 0): void {
    const a: Vec3 = [x0, y0, z0], b: Vec3 = [x1, y0, z0], c: Vec3 = [x1, y0, z1], d: Vec3 = [x0, y0, z1];
    const e: Vec3 = [x0 + tx, y1, z0 + tz], f: Vec3 = [x1 - tx, y1, z0 + tz], g: Vec3 = [x1 - tx, y1, z1 - tz], h: Vec3 = [x0 + tx, y1, z1 - tz];
    this.quad(d, c, g, h); this.quad(b, a, e, f); this.quad(c, b, f, g); this.quad(a, d, h, e); this.quad(h, g, f, e); this.quad(a, b, c, d);
  }
  /** Smooth ellipsoid stack around the y axis: [radiusX, radiusZ, y] rings. */
  loft(cx: number, cz: number, rings: [number, number, number][], sides: number): void {
    const p = (r: [number, number, number], s: number): Vec3 => {
      const a = (s / sides) * Math.PI * 2;
      return [cx + Math.sin(a) * r[0], r[2], cz + Math.cos(a) * r[1]];
    };
    const n = (s: number, y: number): Vec3 => {
      const a = (s / sides) * Math.PI * 2, r = Math.sqrt(Math.max(0, 1 - y * y));
      return [Math.sin(a) * r, y, Math.cos(a) * r];
    };
    for (let k = 0; k + 1 < rings.length; k++) {
      const [q, r] = [rings[k], rings[k + 1]];
      const slope = (a: [number, number, number], b: [number, number, number]): number => {
        const dr = a[0] - b[0], dy = b[2] - a[2];
        return dr / (Math.hypot(dr, dy) || 1);
      };
      const here = slope(q, r);
      const ny0 = k ? (slope(rings[k - 1], q) + here) / 2 : here, ny1 = k + 2 < rings.length ? (here + slope(r, rings[k + 2])) / 2 : here;
      for (let s = 0; s < sides; s++) {
        const a = p(q, s), b = p(q, s + 1), c = p(r, s + 1), d = p(r, s);
        if (q[0] > 0) this.tri(a, b, c, n(s, ny0), n(s + 1, ny0), n(s + 1, ny1));
        if (r[0] > 0) this.tri(a, c, d, n(s, ny0), n(s + 1, ny1), n(s, ny1));
      }
    }
  }
  wheel(x: number, y: number, z: number, r: number, w: number): void {
    const n = 10;
    for (let k = 0; k < n; k++) {
      const a = (k / n) * 6.2832, b = ((k + 1) / n) * 6.2832;
      const p = (g: number, o: number): Vec3 => [x + o, y + Math.cos(g) * r, z + Math.sin(g) * r];
      this.quad(p(b, -w), p(a, -w), p(a, w), p(b, w));
      this.tri([x + w, y, z], p(b, w), p(a, w));
      this.tri([x - w, y, z], p(a, -w), p(b, -w));
    }
  }
  /** Rounded tube along z with a pointed nose. */
  loftZ(r: number, a: number, b: number): void {
    const n = 8;
    for (let k = 0; k < n; k++) {
      const p = (g: number, z: number, q: number): Vec3 => [Math.cos(g) * q, Math.sin(g) * q, z];
      const u = (k / n) * 6.2832, v = ((k + 1) / n) * 6.2832;
      this.quad(p(u, a, r), p(v, a, r), p(v, b - r * 2, r), p(u, b - r * 2, r));
      this.tri(p(u, b - r * 2, r), p(v, b - r * 2, r), [0, 0, b]);
      this.tri(p(v, a, r), p(u, a, r), [0, 0, a]);
    }
  }
}

// Colour slots: 0 skin, 1 hair, 2 top, 3 trousers, 4 shoes, 5 dark, 6 glass, 7 headlight, 8 tail light, 9 metal, 10 white.
// People also have: 11 long hair, 12 skirt, 13 jacket, 14 backpack, 15 lips, 16 cap.
// Limbs: 1 head, 2/3 upper arms, 4/5 forearms, 6/7 thighs, 8/9 shins, 10 rifle, 11 turret.

export function person(): ModelWriter {
  const m = new ModelWriter();
  type Ring = [number, number, number];
  m.slot = 3;
  m.loft(0, -0.005, [[0.11, 0.095, 0.84], [0.158, 0.122, 0.9], [0.156, 0.118, 0.97], [0.14, 0.102, 1.03]], 12);
  m.slot = 5;
  m.loft(0, -0.003, [[0.147, 0.109, 0.94], [0.146, 0.108, 0.955]], 12);
  m.slot = 2;
  m.loft(0, -0.003, [[0, 0, 0.955], [0.167, 0.131, 0.955], [0.158, 0.121, 1.0], [0.15, 0.112, 1.07], [0.162, 0.115, 1.2], [0.188, 0.122, 1.32], [0.196, 0.112, 1.39], [0.15, 0.09, 1.44], [0.07, 0.065, 1.475]], 12);
  // Open jacket with a collar over the shirt.
  m.slot = 13;
  for (const s of [-1, 1]) m.box(s * 0.09 - 0.055, 0.98, 0.088, s * 0.09 + 0.055, 1.38, 0.128, 0.012, 0.004);
  m.loft(0, -0.012, [[0.082, 0.078, 1.43], [0.088, 0.084, 1.49]], 10);
  m.slot = 12;
  m.loft(0, -0.005, [[0.235, 0.2, 0.52], [0.205, 0.165, 0.75], [0.152, 0.115, 1.0]], 12);
  m.slot = 14;
  m.box(-0.125, 1.02, -0.27, 0.125, 1.4, -0.105, 0.015, 0.02); m.box(-0.09, 1.05, -0.31, 0.09, 1.2, -0.26, 0.01, 0.01);
  for (const s of [-1, 1]) m.box(s * 0.12 - 0.018, 1.12, 0.09, s * 0.12 + 0.018, 1.41, 0.132);
  m.slot = 0; m.limb = 1;
  m.loft(0, -0.006, [[0.053, 0.052, 1.43], [0.049, 0.05, 1.5], [0.05, 0.055, 1.54]], 10);
  m.loft(0, 0.008, [[0, 0, 1.525], [0.036, 0.042, 1.535], [0.06, 0.077, 1.56], [0.074, 0.094, 1.61], [0.08, 0.101, 1.67], [0.077, 0.098, 1.73], [0.05, 0.062, 1.785], [0, 0, 1.8]], 12);
  m.box(-0.012, 1.625, 0.098, 0.012, 1.672, 0.128, 0.004, 0.01);
  for (const s of [-1, 1]) m.box(s * 0.081 - 0.012, 1.635, -0.012, s * 0.081 + 0.012, 1.69, 0.022, 0.003, 0.004);
  m.slot = 18;
  for (const s of [-1, 1]) m.box(s * 0.033 - 0.015, 1.668, 0.09, s * 0.033 + 0.015, 1.683, 0.107);
  m.slot = 17;
  for (const s of [-1, 1]) m.box(s * 0.033 - 0.006, 1.668, 0.1, s * 0.033 + 0.006, 1.683, 0.109);
  m.slot = 15; m.box(-0.022, 1.588, 0.092, 0.022, 1.597, 0.105);
  m.slot = 19;
  for (const s of [-1, 1]) m.box(s * 0.034 - 0.019, 1.696, 0.092, s * 0.034 + 0.019, 1.704, 0.111);
  m.slot = 1;
  m.loft(0, -0.014, [[0.07, 0.07, 1.6], [0.086, 0.094, 1.66], [0.089, 0.103, 1.72], [0.075, 0.09, 1.78], [0.04, 0.05, 1.817], [0, 0, 1.823]], 12);
  m.slot = 11;
  m.loft(0, -0.05, [[0.055, 0.03, 1.36], [0.088, 0.05, 1.46], [0.092, 0.066, 1.62], [0.08, 0.07, 1.74]], 10);
  m.slot = 16;
  m.loft(0, -0.008, [[0.096, 0.112, 1.725], [0.095, 0.108, 1.775], [0.055, 0.062, 1.835], [0, 0, 1.842]], 12); m.box(-0.07, 1.725, 0.085, 0.07, 1.737, 0.185, 0.012, 0.01);
  for (const s of [-1, 1]) {
    const k = s < 0 ? 0 : 1, x = s * 0.222;
    const up = (r: Ring[]): Ring[] => r.reverse();
    m.slot = 2; m.limb = 2 + k;
    m.loft(x, 0, up([[0, 0, 1.445], [0.044, 0.05, 1.425], [0.057, 0.06, 1.375], [0.05, 0.052, 1.26], [0.041, 0.043, 1.13]]), 9);
    m.limb = 4 + k;
    m.loft(x, 0, [[0.03, 0.033, 0.89], [0.04, 0.042, 1.02], [0.041, 0.043, 1.14]], 9);
    m.slot = 0;
    m.loft(x, 0.004, [[0, 0, 0.735], [0.014, 0.028, 0.75], [0.018, 0.04, 0.8], [0.02, 0.041, 0.84], [0.022, 0.027, 0.9]], 8);
    m.box(x - s * 0.012 - 0.01, 0.79, 0.03, x - s * 0.012 + 0.01, 0.855, 0.056, 0.003, 0.006);
    m.slot = 3; m.limb = 6 + k;
    m.loft(s * 0.082, 0, [[0.055, 0.06, 0.49], [0.066, 0.072, 0.64], [0.079, 0.088, 0.8], [0.083, 0.094, 0.91]], 10);
    m.limb = 8 + k;
    m.loft(s * 0.082, -0.004, [[0.046, 0.052, 0.07], [0.047, 0.055, 0.2], [0.053, 0.064, 0.36], [0.055, 0.06, 0.5]], 10);
    m.slot = 4;
    m.box(s * 0.082 - 0.043, 0, -0.075, s * 0.082 + 0.043, 0.035, 0.185, 0.003, 0.006);
    m.box(s * 0.082 - 0.04, 0.03, -0.07, s * 0.082 + 0.04, 0.1, 0.165, 0.008, 0.035);
  }
  m.slot=20;m.limb=5;
  m.box(.184,.794,.012,.26,.810,.151,.004,.004);
  m.slot=21;m.quad([.188,.811,.016],[.188,.811,.146],[.256,.811,.146],[.256,.811,.016]);
  // A tiny non-persistent droplet, visible only during the rare outdoor gesture.
  m.slot=22;m.limb=17;m.box(-.013,-.012,-.012,.013,.012,.012);
  m.slot = 9; m.limb = 10;
  m.box(-0.03, 1.2, 0.1, 0.03, 1.27, 0.75); m.box(-0.025, 1.05, 0.2, 0.025, 1.2, 0.27); m.box(-0.025, 1.12, 0, 0.025, 1.25, 0.12);
  return m;
}

export function personFar(): ModelWriter {
  const m = new ModelWriter();
  m.slot = 2; m.box(-0.23, 0.9, -0.12, 0.23, 1.48, 0.12);
  m.slot = 0; m.limb = 1; m.box(-0.09, 1.48, -0.1, 0.09, 1.72, 0.1);
  m.slot = 1; m.box(-0.1, 1.7, -0.11, 0.1, 1.8, 0.1);
  m.slot = 3; m.limb = 6; m.box(-0.16, 0, -0.08, -0.02, 0.9, 0.1);
  m.limb = 7; m.box(0.02, 0, -0.08, 0.16, 0.9, 0.1);
  return m;
}

export function car(): ModelWriter {
  const m = new ModelWriter();
  m.slot = 2;
  m.box(-0.88, 0.32, -2.1, 0.88, 0.72, 2.1, 0.03, 0.05);
  m.box(-0.85, 0.7, -2.05, 0.85, 0.88, 2.02, 0.06, 0.12);
  m.box(-0.68, 1.38, -1.0, 0.68, 1.43, 0.55, 0.05, 0.06);
  m.slot = 6; m.box(-0.8, 0.87, -1.6, 0.8, 1.39, 1.15, 0.13, 0.58);
  m.slot = 5; m.box(-0.8, 0.22, -2.14, 0.8, 0.34, 2.14);
  for (const x of [-0.8, 0.8]) for (const z of [-1.3, 1.32]) m.wheel(x, 0.33, z, 0.33, 0.12);
  m.slot = 7; m.box(-0.78, 0.55, 2.06, -0.45, 0.7, 2.13); m.box(0.45, 0.55, 2.06, 0.78, 0.7, 2.13);
  m.slot = 8; m.box(-0.78, 0.57, -2.13, -0.45, 0.7, -2.06); m.box(0.45, 0.57, -2.13, 0.78, 0.7, -2.06);
  return m;
}

export function tank(): ModelWriter {
  const m = new ModelWriter();
  m.slot = 2;
  m.box(-1.2, 0.75, -3.1, 1.2, 1.35, 3.0, 0.08, 0.5);
  m.slot = 5;
  for (const s of [-1.45, 1.45]) {
    m.box(s - 0.27, 0.1, -3.1, s + 0.27, 1.0, 3.1, 0, 0.35);
    for (let k = 0; k < 6; k++) m.wheel(s + Math.sign(s) * 0.17, 0.42, -2.3 + k * 0.92, 0.36, 0.13);
  }
  m.slot = 2; m.limb = 11;
  m.box(-0.95, 1.35, -1.3, 0.95, 2.05, 1.2, 0.25, 0.3);
  m.slot = 9;
  m.box(-0.09, 1.62, 1.1, 0.09, 1.8, 4.9); m.box(-0.13, 1.58, 4.6, 0.13, 1.84, 5.0);
  m.slot = 5; m.box(-0.6, 2.05, -0.6, -0.1, 2.2, -0.1);
  return m;
}

/** Delta-wing drone, nose towards +z. */
export function drone(): ModelWriter {
  const m = new ModelWriter();
  m.slot = 2;
  const nose: Vec3 = [0, 0, 1.75], l: Vec3 = [-1.25, 0, -1.3], r: Vec3 = [1.25, 0, -1.3], up: Vec3 = [0, 0.2, -1.1], down: Vec3 = [0, -0.18, -1.1];
  m.tri(nose, up, l); m.tri(nose, r, up); m.tri(nose, l, down); m.tri(nose, down, r); m.tri(l, up, down); m.tri(r, down, up);
  m.loftZ(0.18, -1.3, 1.6);
  for (const x of [-1.25, 1.25]) m.box(x - 0.03, -0.28, -1.5, x + 0.03, 0.42, -0.9);
  m.slot = 5; m.limb = 12; m.box(-0.5, -0.05, -1.62, 0.5, 0.05, -1.56);
  return m;
}
export function missile(): ModelWriter {
  const m = new ModelWriter();
  m.slot = 10; m.loftZ(0.22, -1.8, 1.8);
  m.slot = 5; m.box(-0.7, -0.03, -1.7, 0.7, 0.03, -1.2); m.box(-0.03, -0.7, -1.7, 0.03, 0.7, -1.2);
  return m;
}

export function chunk(): ModelWriter {
  const m = new ModelWriter();
  m.slot = 2; m.loft(0, 0, [[0, 0, -0.5], [0.42, 0.5, -0.5], [0.52, 0.4, -0.05], [0.3, 0.34, 0.42], [0, 0, 0.5]], 5);
  return m;
}

export function broadleaf(): ModelWriter {
  const m = new ModelWriter();
  m.slot = 0; m.loft(0, 0, [[0.2, 0.2, 0], [0.13, 0.13, 1.2], [0.1, 0.1, 2.6]], 6);
  m.slot = 1; m.limb = 1;
  for (let k = 0; k < 5; k++) {
    const a = k * 2.4, d = k ? 0.75 : 0, y = k ? 2.5 + rand(k * 91) * 1.3 : 3.3, r = k ? 0.95 + rand(k * 37) * 0.35 : 1.35;
    m.loft(Math.sin(a) * d, Math.cos(a) * d, [[0, 0, y - r * 0.8], [r * 0.75, r * 0.75, y - r * 0.45], [r, r, y], [r * 0.7, r * 0.7, y + r * 0.6], [0, 0, y + r * 0.9]], 7);
  }
  return m;
}
export function conifer(): ModelWriter {
  const m = new ModelWriter();
  m.slot = 0; m.loft(0, 0, [[0.17, 0.17, 0], [0.12, 0.12, 1.2]], 6);
  m.slot = 1; m.limb = 1;
  m.loft(0, 0, [[1.3, 1.3, 0.9], [0.45, 0.45, 2.5], [0, 0, 2.6]], 8);
  m.loft(0, 0, [[1.0, 1.0, 2.0], [0.32, 0.32, 3.5], [0, 0, 3.6]], 8);
  m.loft(0, 0, [[0.7, 0.7, 3.1], [0, 0, 5.1]], 8);
  return m;
}
/** Silhouettes for shadows and distant woods. */
export function broadleafFar(): ModelWriter {
  const m = new ModelWriter();
  m.slot = 0; m.loft(0, 0, [[0.17, 0.17, 0], [0, 0, 2.8]], 3);
  m.slot = 1; m.limb = 1; m.loft(0, 0, [[0, 0, 1.6], [1.7, 1.7, 3.1], [0, 0, 4.7]], 5);
  return m;
}
export function coniferFar(): ModelWriter {
  const m = new ModelWriter();
  m.slot = 0; m.loft(0, 0, [[0.15, 0.15, 0], [0, 0, 1.6]], 3);
  m.slot = 1; m.limb = 1; m.loft(0, 0, [[1.2, 1.2, 0.9], [0, 0, 5.1]], 6);
  return m;
}
export function lamp(): ModelWriter {
  const m = new ModelWriter();
  m.slot = 9; m.loft(0, 0, [[0.16, 0.16, 0], [0.16, 0.16, 0.5], [0.08, 0.08, 0.6], [0.055, 0.055, 6.2]], 8);
  m.box(-0.04, 6.12, 0, 0.04, 6.2, 1.5);
  m.box(-0.13, 6.1, 1.05, 0.13, 6.2, 1.75);
  m.slot = 7; m.box(-0.1, 6.06, 1.1, 0.1, 6.1, 1.7);
  return m;
}
export const treeKind = (x: number, z: number): number => hash(x * 7919 + z * 104729);

/** Traffic/foot lights share one pole and static mesh; separate coloured faces
 * have their emissive state chosen in the GPU from the simulation tick. */
export function trafficSignal():ModelWriter{
  const m=new ModelWriter();
  m.slot=9;m.box(-.07,0,-.07,.07,3.35,.07);m.box(-.14,0,-.14,.14,.14,.14);
  m.slot=5;m.box(-.20,2.47,-.095,.20,3.37,.17);
  // +Z faces oncoming cars; three recessed-looking lenses and short visors.
  const lens=(slot:number,h:number):void=>{
    m.slot=slot;m.quad([-.127,h-.096,.175],[.127,h-.096,.175],[.127,h+.096,.175],[-.127,h+.096,.175]);
    m.slot=5;m.box(-.143,h+.092,.17,.143,h+.118,.245);
  };
  lens(19,3.20);lens(20,2.92);lens(21,2.64);
  // Pedestrian heads on both sides of the crossing (facing along the zebra).
  m.slot=5;m.box(-.15,1.43,-.13,.15,2.02,.13);
  for(const [slot,h] of [[22,1.87],[23,1.59]]){
    m.slot=slot;
    m.quad([-.154,h-.092,-.093],[-.154,h-.092,.093],[-.154,h+.092,.093],[-.154,h+.092,-.093]);
    m.quad([.154,h-.092,.093],[.154,h-.092,-.093],[.154,h+.092,-.093],[.154,h+.092,.093]);
  }
  return m;
}
