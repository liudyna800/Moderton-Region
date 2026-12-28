import { rand } from './math';
import type { MeshWriter } from './mesh';

type P3 = [number, number, number];
/** Maps a point of a surface (u along, h up, both from its middle) at depth v to the world. */
export type Surface = (u: number, h: number, v: number) => P3;
export interface Skin { color: number; mat: number; normal: P3; uv?: [number, number, number, number]; lamp: [number, number] | null }

/** Window in a plate: half-width and vertical limits as parts of its half-size. */
export interface Hole { x: number; y0: number; y1: number }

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
  // Adjacent quads share these mapped corners. Curved slabs otherwise
  // repeat the same coordinate transforms and trigonometry on every edge.
  const inner0=p.map(a=>at(a.u,a.h,0)), inner1=p.map(a=>at(a.u,a.h,thick));
  const outer0=front?p.map(a=>at(a.bu,a.bh,0)):null;
  const outer1=back?p.map(a=>at(a.bu,a.bh,thick)):null;
  const centre=at(0,0,0), barOdds=.1+.24*rand(seed+99);
  for (let k = 0; k < n; k++) {
    const next=(k+1)%n, a=p[k], b=p[next];
    if(front&&outer0){
      m.lamp=front.lamp;
      m.quad(outer0[next],outer0[k],inner0[k],inner0[next],front.normal,front.color,front.mat,front.uv??[0,0,1,1]);
    }
    if(back&&outer1){
      m.lamp=back.lamp;
      m.quad(outer1[next],outer1[k],inner1[k],inner1[next],back.normal,back.color,back.mat,back.uv??[0,0,1,1]);
    }
    const mid = at((a.u + b.u) / 2, (a.h + b.h) / 2, 0), to = sub(centre, mid), l = Math.hypot(...to) || 1;
    m.lamp = (front ?? back)!.lamp;
    m.quad(inner0[k],inner0[next],inner1[next],inner1[k], [to[0] / l, to[1] / l, to[2] / l], core.color, core.mat, [0, 0, 1, 1]);
    // Sparse snapped bars and longer hanging cables. Bend in world Y
    // so gravity still works on horizontal slabs.
    const key = seed + 200 + k * 10;
    if (m.light || rand(key) > barOdds) continue;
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

/** Edges stay anchored while the middle of the panel bows. */
export function deflection(x: number, y: number): number {
  return Math.max(0, 1 - x*x) * Math.max(0, 1 - y*y);
}

/** Continuous reinforced panel with a patch of spalled cover. The two
 * directions of reinforcement follow the curvature of the remaining core. */
export function bowedPlate(m: MeshWriter, at: Surface, w: number, h: number, thick: number,
  depth: number, seed: number, front: Skin, back: Skin, hole?: Hole | null): void {
  const prev = m.lamp, uv: [number,number,number,number] = [0,0,1,1];
  const p = (x: number, y: number, d: number) => at(w*x/2, h*y/2, d + depth*deflection(x,y));
  const normal = (a: P3, b: P3, c: P3, ref: P3): P3 => {
    const ux=b[0]-a[0],uy=b[1]-a[1],uz=b[2]-a[2],vx=c[0]-a[0],vy=c[1]-a[1],vz=c[2]-a[2];
    const x=uy*vz-uz*vy,y=uz*vx-ux*vz,z=ux*vy-uy*vx;
    const scale = (x*ref[0]+y*ref[1]+z*ref[2]<0 ? -1 : 1) / (Math.hypot(x,y,z)||1);
    return [x*scale,y*scale,z*scale];
  };
  const offset = rand(seed+44) > .5 ? 0 : -1;
  // The grid follows the edges of the window, so the opening stays an opening.
  const cuts = (lo: number, hi: number): number[] => [-1, (lo-1)/2, lo, lo+(hi-lo)/3, hi-(hi-lo)/3, hi, (hi+1)/2, 1];
  const even = [-1, -2/3, -1/3, 0, 1/3, 2/3, 1];
  const xs = hole ? cuts(-hole.x, hole.x) : even, ys = hole ? cuts(hole.y0, hole.y1) : even;
  const grid=(d:number)=>xs.map(x=>ys.map(y=>p(x,y,d)));
  const frontGrid=grid(0), backGrid=grid(thick);
  if (hole) {
    m.lamp = front.lamp;
    const o = at(0,0,0), sub = (q: P3): P3 => [q[0]-o[0], q[1]-o[1], q[2]-o[2]], U = sub(at(1,0,0)), H = sub(at(0,1,0));
    const edge = (x: number, y: number, X: number, Y: number, n: P3): void => m.quad(p(x,y,0), p(X,Y,0), p(X,Y,thick), p(x,y,thick), n, 0x8b857b, back.mat, uv);
    for (let k=2;k<5;k++) {
      edge(xs[k], hole.y0, xs[k+1], hole.y0, H);
      edge(xs[k], hole.y1, xs[k+1], hole.y1, H.map((q)=>-q) as P3);
      edge(-hole.x, ys[k], -hole.x, ys[k+1], U);
      edge(hole.x, ys[k], hole.x, ys[k+1], U.map((q)=>-q) as P3);
    }
  }
  for (let s=0;s<xs.length-1;s++) for (let t=0;t<ys.length-1;t++) {
    if (hole && s>1 && s<5 && t>1 && t<5) continue;
    const i=s-3, j=t-3, x=xs[s], y=ys[t], X=xs[s+1], Y=ys[t+1];
    const chipped = hole===undefined && i>=offset && i<=offset+1 && (j===0 || j===-1 && rand(seed+i+10)>.38);
    for (const skin of [front,back]) {
      m.lamp=skin.lamp;
      const points=skin===front?frontGrid:backGrid;
      const a=points[s][t],b=points[s+1][t],c=points[s+1][t+1],e=points[s][t+1];
      const n=normal(a,b,e,skin.normal);
      const color=chipped && skin===front ? 0x514c49 : skin.color;
      m.quad(a,b,c,e,n,color,skin.mat,[(x+1)/2, .72*(1-Math.abs(y)), (X+1)/2, .72*(1-Math.abs(Y))]);
      if (!chipped || skin!==front || m.light) continue;
      // Follow the same triangle diagonals as the concrete so bars never float.
      const point=(u:number,v:number):P3 => a.map((q,k)=>q+(b[k]-q)*Math.max(0,u-v)
        +(e[k]-q)*Math.max(0,v-u)+(c[k]-q)*Math.min(u,v)+n[k]*.012) as P3;
      for (const t of [.16,.5,.84]) for (const cross of [true,false]) {
        const bar=(s:number,r:number)=>cross?point(s,r):point(r,s);
        for (const [l,r] of [[0,t],[t,1]]) m.quad(bar(l,t-.013),bar(r,t-.013),
          bar(r,t+.013),bar(l,t+.013),n,0x2c394b,skin.mat===21 ? 6 : skin.mat,uv);
      }
    }
  }
  m.lamp=prev;
}

/** Reuse the exact deterministic slab boundary for debris and its visible
 * mesh. Bound the cache so cities with many older wrecks cannot retain every ring. */
const ledges = new Map<string, { x: number; z: number; s: number }[]>();
/** Outline of a slab broken off along the given sides (N, E, S, W). */
function ledge(w: number, d: number, sides: boolean[], seed: number): { x: number; z: number; s: number }[] {
  const mask=(sides[0]?1:0)|(sides[1]?2:0)|(sides[2]?4:0)|(sides[3]?8:0);
  const key= w+':'+d+':'+mask+':'+seed, cached=ledges.get(key);
  if(cached) return cached;
  const n = 7, ring: { x: number; z: number; s: number }[] = [];
  const bite = (s: number, j: number): number => sides[s] ? .08 + rand(seed + s * 31 + 7) * .5 + rand(seed + s * 31 + j * 3) * .75 : 0;
  for (let s = 0; s < 4; s++) for (let j = 0; j < n; j++) {
    const t = j / n - .5, o = [0, 0, 0, 0];
    o[s] = bite(s, j); if (!j) o[(s + 3) % 4] = bite((s + 3) % 4, n);
    const [x, z] = [[t * w, -d / 2], [w / 2, t * d], [-t * w, d / 2], [-w / 2, -t * d]][s];
    ring.push({ x: x + o[3] - o[1], z: z + o[0] - o[2], s });
  }
  if(ledges.size>=512) ledges.delete(ledges.keys().next().value!);
  ledges.set(key,ring);
  return ring;
}
/** Whether what is left of a broken slab still carries a point, relative to its middle. */
export function carries(w: number, d: number, sides: boolean[], seed: number, x: number, z: number): boolean {
  const ring = ledge(w, d, sides, seed);
  let inside = false;
  ring.forEach((a, k) => { const b = ring[(k + 1) % ring.length]; if ((a.z > z) !== (b.z > z) && x < a.x + ((b.x - a.x) * (z - a.z)) / (b.z - a.z)) inside = !inside; });
  return inside;
}
/** Fill an irregular display polygon with the same even/odd rule as its
 * surface query. Split at every vertex and edge crossing, pairing the
 * boundary intersections in each band. This also handles crossed corners. */
function concaveTriangles(ring: readonly {x:number;z:number}[]): {x:number;z:number}[][] {
  const eps=1e-9, cuts=ring.map(p=>p.z);
  const edges=ring.map((a,k)=>[a,ring[(k+1)%ring.length]] as const).filter(([a,b])=>Math.abs(b.z-a.z)>eps)
    .map(([a,b])=>({lo:Math.min(a.z,b.z),hi:Math.max(a.z,b.z),slope:(b.x-a.x)/(b.z-a.z),a}));
  const x=(e:typeof edges[number],z:number)=>e.a.x+(z-e.a.z)*e.slope;
  for(let i=0;i<edges.length;i++)for(let j=0;j<i;j++){
    const a=edges[i],b=edges[j],lo=Math.max(a.lo,b.lo),hi=Math.min(a.hi,b.hi);
    if(hi-lo<=eps||Math.abs(a.slope-b.slope)<=eps)continue;
    const z=lo+(x(b,lo)-x(a,lo))/(a.slope-b.slope);
    if(z>lo+eps&&z<hi-eps)cuts.push(z);
  }
  cuts.sort((a,b)=>a-b);
  const out:{x:number;z:number}[][]=[];
  const add=(a:{x:number;z:number},b:{x:number;z:number},c:{x:number;z:number})=>{
    if((b.x-a.x)*(c.z-a.z)-(b.z-a.z)*(c.x-a.x)>eps)out.push([a,b,c]);
  };
  for(let k=1;k<cuts.length;k++){
    const lo=cuts[k-1],hi=cuts[k];if(hi-lo<=eps)continue;
    const mid=(lo+hi)/2, active=edges.filter(e=>e.lo<mid&&e.hi>mid).sort((a,b)=>x(a,mid)-x(b,mid));
    for(let j=0;j+1<active.length;j+=2){
      const l=active[j],r=active[j+1];
      const a={x:x(l,lo),z:lo},b={x:x(r,lo),z:lo},c={x:x(r,hi),z:hi},d={x:x(l,hi),z:hi};
      add(a,b,c);add(a,c,d);
    }
  }
  return out;
}

/** A floor whose neighbour has fallen, with bent rods and pieces hanging on the broken sides. */
export function brokenSlab(m: MeshWriter, cx: number, y: number, cz: number, w: number, d: number, sides: boolean[], seed: number, color: number, mat: number, iron: number): void {
  const ring = ledge(w, d, sides, seed), move = m.move;
  const top = y + .02, low = y - .16;
  const concave=ring.some((a,k)=>{const b=ring[(k+1)%ring.length];return a.x*b.z-b.x*a.z<0;});
  const fill=concave?concaveTriangles(ring):null;
  if(fill)for(const [a,b,c] of fill){
    const point=(q:{x:number;z:number},h:number):P3=>[cx+q.x,h,cz+q.z];
    m.tri(point(c,top),point(b,top),point(a,top),[0,1,0],color,mat);
    m.tri(point(a,low),point(b,low),point(c,low),[0,-1,0],color,mat);
  }
  ring.forEach((a, k) => {
    const b = ring[(k + 1) % ring.length], out: P3 = [[0, 0, -1], [1, 0, 0], [0, 0, 1], [-1, 0, 0]][a.s] as P3;
    const A = (q: { x: number; z: number }, h: number): P3 => [cx + q.x, h, cz + q.z];
    if(!fill){
      m.tri(A(b, top), A(a, top), [cx, top, cz], [0, 1, 0], color, mat);
      m.tri(A(a, low), A(b, low), [cx, low, cz], [0, -1, 0], color, mat);
    }
    m.quad(A(b, low), A(a, low), A(a, top), A(b, top), out, 0x5c6268, mat, [0, 0, 1, 1]);
    if (!sides[a.s] || rand(seed + k * 11 + 3) > .55) return;
    const l = .25 + rand(seed + k * 11 + 4) * .8, drop = rand(seed + k * 11 + 5) * .7 * l, r = .014, p = A(a, y - .07);
    const mid: P3 = [p[0] + out[0] * l * .6, p[1] - drop * .25, p[2] + out[2] * l * .6], e: P3 = [p[0] + out[0] * l, p[1] - drop, p[2] + out[2] * l];
    for (const [u, v] of [[p, mid], [mid, e]]) m.quad([u[0], u[1] - r, u[2]], [v[0], v[1] - r, v[2]], [v[0], v[1] + r, v[2]], [u[0], u[1] + r, u[2]], [out[2], 0, -out[0]], iron, mat, [0, 0, 1, 1]);
  });
  for (let s = 0; s < 4; s++) {
    if (!sides[s] || rand(seed + s * 57 + 9) > .5) continue;
    // A slab torn off on three sides and held by its reinforcement.
    const [ox, oz] = [[0, -1], [1, 0], [0, 1], [-1, 0]][s], span = s % 2 ? d : w, at = (rand(seed + s * 57 + 10) - .5) * span * .5, deep = (s % 2 ? w : d) / 2 - .75;
    const a = .8 + rand(seed + s * 57 + 11) * .7, c = Math.cos(a), q = Math.sin(a), half = span * (.1 + rand(seed + s * 57 + 12) * .14), len = .8 + rand(seed + s * 57 + 13) * 1.2;
    m.move = [oz, ox * q, ox * c, cx + ox * deep + oz * at, 0, c, -q, y - .1, -ox, oz * q, oz * c, cz + oz * deep - ox * at];
    m.box(-half, -.08, 0, half, .08, len, color, mat, true);
  }
  m.move = move;
}

/** Heap of broken floors and walls that stays where storeys have come down. */
export function heap(m: MeshWriter, cx: number, y: number, cz: number, w: number, d: number, storeys: number, seed: number, wall: number, mat: number, floor?: (x: number, z: number) => number): void {
  const count = Math.min(18, 6 + storeys * 3), high = Math.min(2.3, .35 + storeys * .3), move = m.move;
  for (let k = 0; k < count; k++) {
    const r = (j: number): number => rand(seed + k * 17 + j), x = r(0) * 2 - 1, z = r(1) * 2 - 1, near = Math.max(0, 1 - (x * x + z * z) * .5);
    const big = k % 3 === 0, a = big ? .7 + r(2) * 1.1 : .15 + r(2) * .4, b = a * (.45 + r(3) * .5), t = big ? .09 + r(4) * .05 : .08 + r(4) * .16;
    const yaw = r(5) * 6.28, tip = (r(6) - .5) * (big ? 1.1 : 2), c = Math.cos(yaw), s = Math.sin(yaw), u = Math.cos(tip), v = Math.sin(tip);
    const px = cx + x * w * .46, pz = cz + z * d * .46;
    m.move = [c, s * v, s * u, px, 0, u, -v, (floor ? floor(px, pz) : y) + t + high * near * (.25 + r(7) * .75), -s, c * v, c * u, pz];
    m.box(-a, -t, -b, a, t, b, [0x8c9298, 0x72787d, wall, 0x4a5c86][Math.floor(r(8) * 4)], mat, true);
    if (big) for (const e of [-.5, .1, .6]) m.box(a, -.015, b * e, a + .2 + r(9) * .6, .015, b * e + .03, 0x2c394b, mat, true);
  }
  m.move = move;
}

/** Point-in-polygon against the exact opening used to draw a slab. */
export function slabOpening(seed:number,w:number,h:number,x:number,z:number):boolean {
  const ring=outline(seed,w,h,true,0);
  let inside=false;
  for(let i=0;i<ring.length;i++){
    const a=ring[i], b=ring[(i+1)%ring.length];
    if ((a.h>z)!==(b.h>z) && x<a.u+(b.u-a.u)*(z-a.h)/(b.h-a.h)) inside=!inside;
  }
  return inside;
}
