import { clamp, lookTo, mul, norm, ortho, perspective, type Mat4, type Vec3 } from './math';

/** pixel: WorldBox-like map; iso: city-builder 2.5D; free: flight; person: through somebody's eyes. */
export type CameraMode = 'pixel' | 'iso' | 'free' | 'person';

const PIXEL_PITCH = 0.93;
const PIXEL_ZOOM_FACTOR = 0.6;

// Allow the square world to fit even when the map is opened on a narrow
// portrait screen. Leave room for the pixel-art scale's discrete steps.
export function pixelZoomLimit(world: number, aspect: number): number {
  const a = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  return Math.max(1200, world * 1.25 * Math.max(1, 1 / a));
}

export class Camera {
  /** Set while rooms are being drawn, so walls next to the eye are not cut away. */
  close = false;
  mode: CameraMode = 'iso';
  /** Point of interest for the pixel and iso views. */
  x = 0; z = 0;
  /** Metres visible vertically in the pixel view, distance in the iso view. */
  zoom = 260;
  private pixelZoomEntry: { previous: number; converted: number } | null = null;
  // Free view stores its eye in x/z during rendering, unlike an orbit/map
  // focus. Preserve the original map landmark only while the pose is unchanged.
  private freeEntry: { x:number; z:number; eye:Vec3; yaw:number; pitch:number } | null = null;
  yaw = Math.PI / 4; pitch = 0.85;
  eye: Vec3 = [0, 200, 0];
  /** Free view and first person look direction. */
  lookYaw = 0; lookPitch = -0.4;
  width = 1; height = 1;
  dir: Vec3 = [0, 0, 1]; right: Vec3 = [1, 0, 0]; up: Vec3 = [0, 1, 0];
  vp: Mat4 = new Float32Array(16);
  fov = 1;
  far = 6000;
  /** Pixel view: art pixels per metre, screen pixels per art pixel, size of the art and its shift on screen. */
  readonly art = { density: 2, size: 2, w: 1, h: 1, shiftX: 0, shiftY: 0 };

  get aspect(): number { return this.width / this.height; }

  /** Latest look direction, including pointer events since the last rendered frame. */
  lookDirection(): Vec3 {
    const c = Math.cos(this.lookPitch);
    return [Math.sin(this.lookYaw) * c, Math.sin(this.lookPitch), Math.cos(this.lookYaw) * c];
  }

  update(ground: (x: number, z: number) => number): void {
    if (this.mode === 'pixel') return this.updatePixel();
    if (this.mode === 'iso') {
      this.fov = 0.42;
      const c = Math.cos(this.pitch);
      this.dir = [-Math.sin(this.yaw) * c, -Math.sin(this.pitch), -Math.cos(this.yaw) * c];
      const y = Math.max(0, ground(this.x, this.z));
      this.eye = [this.x - this.dir[0] * this.zoom, y - this.dir[1] * this.zoom, this.z - this.dir[2] * this.zoom];
    } else {
      this.fov = this.mode === 'person' ? 1.25 : 1.05;
      this.dir = this.lookDirection();
      if (this.mode === 'free') { this.x = this.eye[0]; this.z = this.eye[2]; }
    }
    const near = this.mode === 'person' || this.close ? 0.08 : this.mode === 'iso' ? Math.max(1, this.zoom * 0.1) : 0.4;
    this.far = this.mode === 'iso' ? this.zoom * 4 + 1500 : 7000;
    this.vp = mul(perspective(this.fov, this.aspect, near, this.far), lookTo(this.eye, this.dir));
    this.right = norm([-this.dir[2], 0, this.dir[0]]);
    const [r, d] = [this.right, this.dir];
    this.up = [r[1] * d[2] - r[2] * d[1], r[2] * d[0] - r[0] * d[2], r[0] * d[1] - r[1] * d[0]];
  }

  /**
   * The pixel view is the same world without perspective, seen steeply from the south and drawn small.
   * Everything keeps its real proportions; the picture moves in whole art pixels, so nothing shimmers.
   */
  private updatePixel(): void {
    const a = this.art, unit = Math.max(1, Math.round(this.height / 700)) * 2, scale = this.height / this.zoom;
    let best = 1e9;
    const densities = [0.25, 0.5, 1, 2, 4, 6];
    // The original density floor made scrolling stop visibly zooming out
    // long before a large world fitted on screen. Keep all existing near
    // scales and add dyadic overview levels only below the old floor.
    if (scale > 0 && scale < 0.25 * unit) {
      for (let d = 0.125; d * unit >= scale * 0.5 && d >= 1 / 16384; d *= 0.5) densities.push(d);
    }
    for (const density of densities) for (let size = unit; size <= (density === 6 ? unit * 5 : density === 0.25 ? unit * 1.5 : unit * 1.5); size += Math.max(1, unit / 2)) {
      const off = Math.abs(Math.log((density * size) / scale));
      if (off < best - 1e-6) { best = off; a.density = density; a.size = size; }
    }
    a.w = Math.ceil(this.width / a.size) + 2; a.h = Math.ceil(this.height / a.size) + 2;
    const sin = Math.sin(PIXEL_PITCH), cos = Math.cos(PIXEL_PITCH);
    this.dir = [0, -sin, -cos]; this.right = [1, 0, 0]; this.up = [0, cos, -sin];
    const u = this.x * a.density, v = -this.z * sin * a.density, su = Math.floor(u), sv = Math.floor(v);
    a.shiftX = u - su; a.shiftY = v - sv;
    const x = su / a.density, z = -sv / a.density / sin;
    this.eye = [x - this.dir[0] * 120, -this.dir[1] * 120, z - this.dir[2] * 120];
    this.fov = 0.5;
    // On an oblique map a wide vertical span also spans a large distance
    // along the viewing ray. Increase depth coverage at overview scales
    // so terrain and buildings at both ends remain inside the frustum.
    this.far = Math.max(3000, a.h / a.density * cos / sin + 1024);
    this.vp = mul(ortho(a.w / a.density, a.h / a.density, -this.far / 2, this.far / 2), lookTo(this.eye, this.dir));
  }

  /** Metres of ground per screen pixel, across and into the picture. */
  get pixelStep(): [number, number] {
    const s = 1 / (this.art.density * this.art.size);
    return [s, s / Math.sin(PIXEL_PITCH)];
  }

  /** Where a ray through a canvas point begins. */
  origin(u: number, v: number): Vec3 {
    if (this.mode !== 'pixel') return this.eye;
    const a = this.art, x = ((u - 0.5) * this.width) / a.size / a.density + a.shiftX / a.density, y = ((0.5 - v) * this.height) / a.size / a.density + a.shiftY / a.density;
    const origin = [0, 1, 2].map((k) => this.eye[k] + this.right[k] * x + this.up[k] * y - this.dir[k] * 200) as Vec3;
    // Shift along the very same ray, not across the picture: a corner of
    // a wide oblique view may otherwise start below the ground (or so far
    // above it that the fixed-step picker cannot reach it). Ordinary
    // terrain is at most 90 m high, with buildings above that.
    const shift = (clamp(origin[1], 200, 400) - origin[1]) / this.dir[1];
    if (shift) for (let k = 0; k < 3; k++) origin[k] += this.dir[k] * shift;
    return origin;
  }

  /** Carries the place being looked at over to another view. */
  switchTo(mode: CameraMode, ground: (x: number, z: number) => number, pixelMax = 1200): void {
    if (mode === this.mode) return;
    const from = this.mode;
    if (from === 'pixel') {
      // Pixel mode stores a view span, not an orbit distance. Reverse the
      // conversion on leaving it. If no zoom occurred, restore even a
      // distance whose pixel conversion was clamped at the view limits.
      const entry=this.pixelZoomEntry;
      this.zoom=entry && this.zoom===entry.converted ? entry.previous : this.zoom / PIXEL_ZOOM_FACTOR;
      this.pixelZoomEntry=null;
    }
    // Look and orbit angles can change between pointer events and rendering.
    // Switching views must use the current angles, not the previous frame's dir.
    if (from === 'free') {
      const entry=this.freeEntry;
      this.freeEntry=null;
      if (entry && this.eye[0]===entry.eye[0] && this.eye[1]===entry.eye[1] && this.eye[2]===entry.eye[2]
          && this.lookYaw===entry.yaw && this.lookPitch===entry.pitch) {
        this.x=entry.x; this.z=entry.z;
      } else {
        const distance = Math.cos(this.lookPitch) * 60;
        this.x = this.eye[0] + Math.sin(this.lookYaw) * distance;
        this.z = this.eye[2] + Math.cos(this.lookYaw) * distance;
      }
    } else if (from === 'person') { this.x = this.eye[0]; this.z = this.eye[2]; }
    if (mode === 'free') {
      if (from === 'iso') {
        const distance = Math.min(this.zoom, 300), horizontal = Math.cos(this.pitch) * distance;
        this.eye = [this.x + Math.sin(this.yaw) * horizontal, ground(this.x, this.z) + Math.sin(this.pitch) * distance, this.z + Math.cos(this.yaw) * horizontal];
      } else this.eye = [this.x, ground(this.x, this.z) + 60, this.z + 80];
      const d = norm([this.x - this.eye[0], ground(this.x, this.z) - this.eye[1], this.z - this.eye[2]]);
      this.lookYaw = Math.atan2(d[0], d[2]);
      this.lookPitch = Math.asin(d[1]);
      this.freeEntry=from==='iso'||from==='pixel'
        ? { x:this.x,z:this.z,eye:[...this.eye],yaw:this.lookYaw,pitch:this.lookPitch }
        : null;
    }
    if (mode === 'iso') this.zoom = clamp(this.zoom, 45, 1500);
    if (mode === 'pixel') {
      const previous=this.zoom;
      this.zoom=clamp(previous*PIXEL_ZOOM_FACTOR,40,pixelMax);
      this.pixelZoomEntry={previous,converted:this.zoom};
    }

    if (mode === 'person') this.lookPitch = 0;
    this.mode = mode;
  }

  /** World ray through a canvas point given in 0..1 coordinates. */
  ray(u: number, v: number): Vec3 {
    if (this.mode === 'pixel') return this.dir;
    const t = Math.tan(this.fov / 2), x = (u * 2 - 1) * t * this.aspect, y = (1 - v * 2) * t;
    return norm([0, 1, 2].map((k) => this.dir[k] + this.right[k] * x + this.up[k] * y) as Vec3);
  }
}
