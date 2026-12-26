import { clamp, lookTo, mul, norm, perspective, type Mat4, type Vec3 } from './math';

/** pixel: WorldBox-like map; iso: city-builder 2.5D; free: flight; person: through somebody's eyes. */
export type CameraMode = 'pixel' | 'iso' | 'free' | 'person';

export class Camera {
  /** Set while rooms are being drawn, so walls next to the eye are not cut away. */
  close = false;
  mode: CameraMode = 'iso';
  /** Point of interest for the pixel and iso views. */
  x = 0; z = 0;
  /** Metres visible vertically in the pixel view, distance in the iso view. */
  zoom = 260;
  yaw = Math.PI / 4; pitch = 0.85;
  eye: Vec3 = [0, 200, 0];
  /** Free view and first person look direction. */
  lookYaw = 0; lookPitch = -0.4;
  width = 1; height = 1;
  dir: Vec3 = [0, 0, 1]; right: Vec3 = [1, 0, 0]; up: Vec3 = [0, 1, 0];
  vp: Mat4 = new Float32Array(16);
  fov = 1;
  far = 6000;

  get aspect(): number { return this.width / this.height; }

  update(ground: (x: number, z: number) => number): void {
    if (this.mode === 'pixel') return;
    if (this.mode === 'iso') {
      this.fov = 0.42;
      const c = Math.cos(this.pitch);
      this.dir = [-Math.sin(this.yaw) * c, -Math.sin(this.pitch), -Math.cos(this.yaw) * c];
      const y = Math.max(0, ground(this.x, this.z));
      this.eye = [this.x - this.dir[0] * this.zoom, y - this.dir[1] * this.zoom, this.z - this.dir[2] * this.zoom];
    } else {
      this.fov = this.mode === 'person' ? 1.25 : 1.05;
      const c = Math.cos(this.lookPitch);
      this.dir = [Math.sin(this.lookYaw) * c, Math.sin(this.lookPitch), Math.cos(this.lookYaw) * c];
      if (this.mode === 'free') { this.x = this.eye[0]; this.z = this.eye[2]; }
    }
    const near = this.mode === 'person' || this.close ? 0.08 : this.mode === 'iso' ? Math.max(1, this.zoom * 0.1) : 0.4;
    this.far = this.mode === 'iso' ? this.zoom * 4 + 1500 : 7000;
    this.vp = mul(perspective(this.fov, this.aspect, near, this.far), lookTo(this.eye, this.dir));
    this.right = norm([-this.dir[2], 0, this.dir[0]]);
    const [r, d] = [this.right, this.dir];
    this.up = [r[1] * d[2] - r[2] * d[1], r[2] * d[0] - r[0] * d[2], r[0] * d[1] - r[1] * d[0]];
  }

  /** Carries the place being looked at over to another view. */
  switchTo(mode: CameraMode, ground: (x: number, z: number) => number): void {
    if (mode === this.mode) return;
    const from = this.mode;
    if (from === 'free' || from === 'person') { this.x = this.eye[0] + (from === 'free' ? this.dir[0] * 60 : 0); this.z = this.eye[2] + (from === 'free' ? this.dir[2] * 60 : 0); }
    if (mode === 'free') {
      if (from === 'iso') {
        this.eye = [this.x - this.dir[0] * Math.min(this.zoom, 300), 0, this.z - this.dir[2] * Math.min(this.zoom, 300)];
        this.eye[1] = ground(this.x, this.z) - this.dir[1] * Math.min(this.zoom, 300);
      } else this.eye = [this.x, ground(this.x, this.z) + 60, this.z + 80];
      const d = norm([this.x - this.eye[0], ground(this.x, this.z) - this.eye[1], this.z - this.eye[2]]);
      this.lookYaw = Math.atan2(d[0], d[2]);
      this.lookPitch = Math.asin(d[1]);
    }
    if (mode === 'iso') this.zoom = clamp(this.zoom, 60, 900);
    if (mode === 'pixel') this.zoom = clamp(this.zoom, 90, 2400);
    if (mode === 'person') this.lookPitch = 0;
    this.mode = mode;
  }

  /** World ray through a canvas point given in 0..1 coordinates. */
  ray(u: number, v: number): Vec3 {
    const t = Math.tan(this.fov / 2), x = (u * 2 - 1) * t * this.aspect, y = (1 - v * 2) * t;
    return norm([0, 1, 2].map((k) => this.dir[k] + this.right[k] * x + this.up[k] * y) as Vec3);
  }
}
