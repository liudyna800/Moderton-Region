export type Mat4 = Float32Array;
export type Vec3 = [number, number, number];

export const clamp = (v: number, a: number, b: number): number => Math.min(b, Math.max(a, v));
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const norm = (v: Vec3): Vec3 => {
  const l = Math.hypot(...v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0],
];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export function hash(x: number): number {
  x = Math.imul((x ^ (x >>> 16)) >>> 0, 0x45d9f3b);
  x = Math.imul((x ^ (x >>> 16)) >>> 0, 0x45d9f3b);
  return (x ^ (x >>> 16)) >>> 0;
}
export const rand = (x: number): number => hash(x) / 4294967296;

export function perspective(fovY: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovY / 2);
  const m = new Float32Array(16);
  m[0] = f / aspect; m[5] = f; m[10] = (far + near) / (near - far); m[11] = -1; m[14] = (2 * far * near) / (near - far);
  return m;
}
export function ortho(w: number, h: number, near: number, far: number): Mat4 {
  const m = new Float32Array(16);
  m[0] = 2 / w; m[5] = 2 / h; m[10] = 2 / (near - far); m[14] = (far + near) / (near - far); m[15] = 1;
  return m;
}
export function lookTo(eye: Vec3, dir: Vec3, up: Vec3 = [0, 1, 0]): Mat4 {
  const f = norm(dir);
  const s = norm(cross(f, up));
  const u = cross(s, f);
  return new Float32Array([
    s[0], u[0], -f[0], 0, s[1], u[1], -f[1], 0, s[2], u[2], -f[2], 0, -dot(s, eye), -dot(u, eye), dot(f, eye), 1,
  ]);
}
export function mul(a: Mat4, b: Mat4): Mat4 {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    o[c * 4 + r] = a[r] * b[c * 4] + a[r + 4] * b[c * 4 + 1] + a[r + 8] * b[c * 4 + 2] + a[r + 12] * b[c * 4 + 3];
  }
  return o;
}
/** Whether an axis-aligned box touches the view volume. */
export function visible(m: Mat4, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): boolean {
  for (let p = 0; p < 6; p++) {
    const a = p >> 1, s = p & 1 ? -1 : 1;
    const nx = m[3] + s * m[a], ny = m[7] + s * m[4 + a], nz = m[11] + s * m[8 + a], d = m[15] + s * m[12 + a];
    if (nx * (nx > 0 ? x1 : x0) + ny * (ny > 0 ? y1 : y0) + nz * (nz > 0 ? z1 : z0) + d < 0) return false;
  }
  return true;
}

/** Snapshot the six clip planes once for a pass that checks many boxes.
 * Use doubles: storing the sums in Float32 could change a boundary test. */
export type BoxVisibility = (x0:number,y0:number,z0:number,x1:number,y1:number,z1:number)=>boolean;
export function boxVisibility(m:Mat4):BoxVisibility {
  const planes:number[]=[];
  for(let p=0;p<6;p++){
    const a=p>>1,s=p&1?-1:1;
    planes.push(m[3]+s*m[a],m[7]+s*m[4+a],m[11]+s*m[8+a],m[15]+s*m[12+a]);
  }
  return (x0,y0,z0,x1,y1,z1)=>{
    for(let i=0;i<24;i+=4){
      const nx=planes[i],ny=planes[i+1],nz=planes[i+2],d=planes[i+3];
      if(nx*(nx>0?x1:x0)+ny*(ny>0?y1:y0)+nz*(nz>0?z1:z0)+d<0)return false;
    }
    return true;
  };
}
