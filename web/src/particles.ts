import type { GL } from './gl';

export const enum P { Fire, Smoke, Spark, Dust, Glass, Tracer, Steam, Flame }
const CAPACITY = 16384, FLOATS = 12;

/** Ring buffer of particles; each one is uploaded once and then lives on the GPU. */
export class Particles {
  readonly buffer: WebGLBuffer;
  readonly vao: WebGLVertexArrayObject;
  readonly capacity = CAPACITY;
  private readonly data = new Float32Array(CAPACITY * FLOATS);
  private head = 0;
  private from = 0;
  private fresh = 0;
  private until = 0;
  /** Only slots that have ever been emitted since the last quiet period. */
  count=0;
  constructor(private readonly gl: GL) {
    this.buffer = gl.createBuffer()!;
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    for (let k = 0; k < CAPACITY; k++) this.data[k * FLOATS + 7] = 0.001;
    gl.bufferData(gl.ARRAY_BUFFER, this.data, gl.DYNAMIC_DRAW);
    for (let k = 0; k < 3; k++) {
      gl.enableVertexAttribArray(k);
      gl.vertexAttribPointer(k, 4, gl.FLOAT, false, FLOATS * 4, k * 16);
      gl.vertexAttribDivisor(k, 1);
    }
    gl.bindVertexArray(null);
  }
  emit(kind: P, now: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number, floor = 0): void {
    if(now>=this.until && this.count){this.head=this.from=this.fresh=this.count=0;}
    this.count=Math.min(CAPACITY,this.count+1);
    this.data.set([x, y, z, now, vx, vy, vz, life, size, kind, floor, Math.random()], this.head * FLOATS);
    this.head = (this.head + 1) % CAPACITY;
    this.fresh = Math.min(CAPACITY, this.fresh + 1);
    this.until = Math.max(this.until, now + life);
  }
  alive(now: number): boolean { return now < this.until; }
  flush(): void {
    if (!this.fresh) return;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    const first = Math.min(this.fresh, CAPACITY - this.from);
    gl.bufferSubData(gl.ARRAY_BUFFER, this.from * FLOATS * 4, this.data, this.from * FLOATS, first * FLOATS);
    if (first < this.fresh) gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data, 0, (this.fresh - first) * FLOATS);
    this.from = this.head;
    this.fresh = 0;
  }

  explosion(now: number, x: number, y: number, z: number, r: number): void {
    const n = Math.min(60, 12 + r * 2.5);
    const s = (k: number): number => (Math.random() * 2 - 1) * k;
    for (let k = 0; k < n; k++) this.emit(P.Fire, now, x + s(r * 0.2), y + Math.random() * r * 0.2, z + s(r * 0.2), s(r * 2), Math.random() * r * 2, s(r * 2), 0.35 + Math.random() * 0.6, r * (0.16 + Math.random() * 0.2));
    for (let k = 0; k < n * 0.7; k++) this.emit(P.Smoke, now + Math.random() * 0.2, x + s(r * 0.3), y + Math.random() * r * 0.4, z + s(r * 0.3), s(r * 0.8), Math.random() * r, s(r * 0.8), 2.5 + Math.random() * 4, r * (0.18 + Math.random() * 0.2));
    for (let k = 0; k < n; k++) this.emit(P.Spark, now, x, y + 0.5, z, s(r * 3), Math.random() * r * 2.5, s(r * 3), 0.5 + Math.random() * 1.2, 0.08 + r * 0.012, y - 2);
    for (let k = 0; k < n * 0.5; k++) { const a = Math.random() * 6.28; this.emit(P.Dust, now, x, Math.max(0.5, y * 0.3), z, Math.cos(a) * r * 2.4, 0.5, Math.sin(a) * r * 2.4, 1.2 + Math.random() * 1.6, r * 0.2); }
  }
}
