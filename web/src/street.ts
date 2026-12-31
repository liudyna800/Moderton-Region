import { CELL } from './protocol';

/** Half width of the carriageway, height of the pavement and radius of the rounded corners, metres. */
export const ROAD = 3.6, KERB = 0.15, ROUND = 1.6;
const HALF = CELL / 2;
const N = 1, E = 2, S = 4, W = 8;
// Each rounded corner has the same six subdivisions. Reuse the exact
// trigonometric coefficients for every ordinary street cell.
const cornerArc = Array.from({length: 6}, (_,i) => {
  const a = ((i+1)/6)*Math.PI/2;
  return [Math.sin(a),Math.cos(a)] as const;
});
const cornerNormal = Array.from({length: 6}, (_,i) => {
  const a = ((i+.5)/6)*Math.PI/2;
  return [Math.sin(a),Math.cos(a)] as const;
});
type Cell = (x: number, z: number) => number;

/** Whether a point of a street cell, relative to its middle, belongs to the carriageway. */
export function carriageway(f: number, x: number, z: number): boolean {
  const a = Math.abs(x), b = Math.abs(z), h = (f & (x > 0 ? E : W)) !== 0, v = (f & (z > 0 ? S : N)) !== 0, c = ROAD + ROUND;
  if (a < ROAD && b < ROAD) return true;
  if (a < ROAD) return v;
  if (b < ROAD) return h;
  return h && v && a < c && b < c && Math.hypot(a - c, b - c) > ROUND;
}

/** Street lamps stand on straight stretches, by turns on both sides; same rule as `lampAt` in the shaders. */
export function lampAt(f: number, x: number, z: number): { x: number; z: number; yaw: number } | null {
  const arms = f & 15;
  if (!(f & 16) || (arms !== (N | S) && arms !== (E | W))) return null;
  const along = arms === (N | S) ? z : x;
  if (along % 2) return null;
  const s = along % 4 ? 1 : -1, cx = (x + 0.5) * CELL, cz = (z + 0.5) * CELL;
  return arms === (N | S) ? { x: cx + s * 3.95, z: cz, yaw: -s * Math.PI / 2 } : { x: cx, z: cz + s * 3.95, yaw: s > 0 ? Math.PI : 0 };
}

/** Raised pavements with kerbs for a square of cells: position and normal per vertex. */
export function writeStreets(cell: Cell, ground: (x: number, z: number) => number, x0: number, z0: number, size: number): Float32Array {
  const out: number[] = [];
  for (let z = z0; z < z0 + size; z++) for (let x = x0; x < x0 + size; x++) {
    const f = (cell(x, z) >> 8) & 255;
    if (!(f & 16)) continue;
    const cx = (x + 0.5) * CELL, cz = (z + 0.5) * CELL;
    // Just inside the cell, so that heights come from its own two triangles.
    const y = (px: number, pz: number): number => ground(cx + px * 0.9999, cz + pz * 0.9999);
    const top = (...p: [number, number][]): void => {
      if (p.length < 3) return;
      // A fan repeats its first vertex in every triangle and each edge
      // vertex twice. Sample the same terrain location only once per fan.
      const [ax,az]=p[0], ay=y(ax,az)+KERB;
      let [bx,bz]=p[1], by=y(bx,bz)+KERB;
      for (let k=2;k<p.length;k++) {
        const [dx,dz]=p[k], dy=y(dx,dz)+KERB;
        out.push(cx+ax,ay,cz+az,0,1,0,cx+bx,by,cz+bz,0,1,0,cx+dx,dy,cz+dz,0,1,0);
        bx=dx;bz=dz;by=dy;
      }
    };
    const side = (ax: number, az: number, bx: number, bz: number, nx: number, nz: number): void => {
      const a = y(ax, az), b = y(bx, bz);
      const v = (px: number, h: number, pz: number): void => { out.push(cx + px, h, cz + pz, nx, 0, nz); };
      v(ax, a - 0.1, az); v(bx, b - 0.1, bz); v(bx, b + KERB, bz);
      v(ax, a - 0.1, az); v(bx, b + KERB, bz); v(ax, a + KERB, az);
    };
    for (const [bit, dx, dz] of [[N, 0, -1], [E, 1, 0], [S, 0, 1], [W, -1, 0]]) {
      const p = (u: number, v: number): [number, number] => [dx * v - dz * u, dz * v + dx * u];
      // Bit 7 comes from the chunk flags. Cast parapets only along closed
      // edges so that bends, junctions and new detours stay open.
      if ((f & 128) && !(f & bit)) {
        const a = HALF - 0.34, b = HALF - 0.04, h = HALF - 0.05;
        const quad = (u: number, v: number, nx: number, ny: number, nz: number, low: number): void => {
          for (const [s,t,r] of [[-h,u,low],[h,u,low],[h,v,1.15],[-h,u,low],[h,v,1.15],[-h,v,1.15]]) {
            const [px,pz] = p(s,t);
            out.push(cx+px, y(px,pz)+r, cz+pz, nx,ny,nz);
          }
        };
        quad(a,a,-dx,0,-dz,KERB);
        quad(b,b,dx,0,dz,-1.2);
        quad(a,b,0,1,0,1.15);
      }
      const lip = (v: number, u: number, s: number): void => { const a = p(-u, v), b = p(u, v); side(a[0], a[1], b[0], b[1], dx * s, dz * s); };
      if (!(f & bit)) { top(p(-ROAD, ROAD), p(ROAD, ROAD), p(ROAD, HALF), p(-ROAD, HALF)); lip(ROAD, ROAD, -1); }
      if (!((cell(x + dx, z + dz) >> 8) & 16)) lip(HALF, HALF, 1);
    }
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const h = (f & (sx > 0 ? E : W)) !== 0, v = (f & (sz > 0 ? S : N)) !== 0;
      const inner = h && v ? ROAD + ROUND : ROAD;
      const arc: [number, number][] = [[sx * inner, sz * ROAD]];
      if (h && v) {
        for (const [sin,cos] of cornerArc) arc.push([sx * (inner - ROUND * sin), sz * (inner - ROUND * cos)]);
        for (let k = 0; k < 6; k++) { const [sin,cos]=cornerNormal[k]; side(...arc[k], ...arc[k + 1], -sx * sin, -sz * cos); }
      }
      // The fan starts in the outer corner: its middle edge lies on the diagonal of the terrain cell.
      top([sx * HALF, sz * HALF], [sx * HALF, sz * ROAD], ...arc, [sx * ROAD, sz * HALF]);
      if (h) side(sx * inner, sz * ROAD, sx * HALF, sz * ROAD, 0, -sz);
      if (v) side(sx * ROAD, sz * inner, sx * ROAD, sz * HALF, -sx, 0);
    }
  }
  return new Float32Array(out);
}

/** One vehicle head for each incoming arm, with a pedestrian head facing its
 * zebra crossing. Poles sit in the paved corner, outside the carriageway. */
export function signalsAt(f:number,x:number,z:number):{x:number;z:number;yaw:number}[]{
  const arms=f&15;
  if(!(f&16)||[N,E,S,W].filter(b=>!!(arms&b)).length<3)return [];
  const cx=(x+.5)*CELL,cz=(z+.5)*CELL;
  return [[N,0,-1],[E,1,0],[S,0,1],[W,-1,0]]
    .filter(([bit])=>!!(arms&bit))
    .map(([,dx,dz])=>({x:cx+dx*5.65+dz*5.65,z:cz+dz*5.65-dx*5.65,yaw:Math.atan2(dx,dz)}));
}
