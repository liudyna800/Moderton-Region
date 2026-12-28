import type { GL } from './gl';

export const enum P { Fire, Smoke, Spark, Dust, Glass, Tracer, Steam, Flame }
const CAPACITY = 16384, FLOATS = 12, PAGE = 256, PAGES = CAPACITY / PAGE;
// A few contiguous ranges save vertex work; avoid hundreds of tiny draw calls.
const MAX_RANGES = 8, MIN_SAVED = PAGE * 2;

/** Ring buffer of particles; each one is uploaded once and then lives on the GPU. */
export class Particles {
  readonly buffer: WebGLBuffer;
  readonly vao: WebGLVertexArrayObject;
  private readonly pages: WebGLVertexArrayObject[] = [];
  private readonly expires = new Float64Array(PAGES);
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
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    for (let k = 0; k < CAPACITY; k++) this.data[k * FLOATS + 7] = 0.001;
    gl.bufferData(gl.ARRAY_BUFFER, this.data, gl.DYNAMIC_DRAW);
    // WebGL 2 has no base-instance parameter. These VAOs point into the
    // same GPU ring, so drawing a range needs neither copying nor uploading.
    for (let page = 0; page < PAGES; page++) {
      const vao = gl.createVertexArray()!;
      this.pages.push(vao);
      gl.bindVertexArray(vao);
      for (let k = 0; k < 3; k++) {
        gl.enableVertexAttribArray(k);
        gl.vertexAttribPointer(k, 4, gl.FLOAT, false, FLOATS * 4, page * PAGE * FLOATS * 4 + k * 16);
        gl.vertexAttribDivisor(k, 1);
      }
    }
    this.vao = this.pages[0];
    gl.bindVertexArray(null);
  }
  emit(kind: P, now: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number, floor = 0): void {
    if(now>=this.until && this.count){
      this.head=this.from=this.fresh=this.count=0;
      this.expires.fill(0);
    }
    this.count=Math.min(CAPACITY,this.count+1);
    // A hit or collapsed-building effect can emit hundreds in one frame.
    // Write directly to the staging ring instead of allocating an array
    // for each instance; the random call order and float payload are identical.
    const d=this.data, i=this.head * FLOATS;
    d[i]=x; d[i+1]=y; d[i+2]=z; d[i+3]=now;
    d[i+4]=vx; d[i+5]=vy; d[i+6]=vz; d[i+7]=life;
    d[i+8]=size; d[i+9]=kind; d[i+10]=floor; d[i+11]=Math.random();
    const page=Math.floor(this.head/PAGE);
    // The shader receives float32 time/lifetime and evaluates age/life.
    // Leave a conservative rounding margin: no page can be culled while
    // a particle might still appear. Overwrites may leave an upper bound
    // too high temporarily; this only draws extra harmless expired slots.
    const end=d[i+3]+d[i+7];
    const bound=Number.isFinite(end)&&d[i+7]>0
      ? end + Math.max(0.0001,(Math.abs(d[i+3])+Math.abs(d[i+7]))*2**-21)
      : Infinity;
    this.expires[page]=Math.max(this.expires[page],bound);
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

  /** Submit only pages that can contain a visible particle, in the
   * original physical slot order. All shader inputs and blend order of
   * visible particles stay exactly the same as a full ring draw. */
  draw(now: number): number {
    if (!this.count || !this.alive(now)) return 0;
    const gl=this.gl, length=Math.ceil(this.count/PAGE), clock=Math.fround(now);
    let ranges=0, submitted=0, active=false;
    for(let p=0;p<length;p++){
      const live=clock<this.expires[p];
      if(live){submitted+=Math.min(PAGE,this.count-p*PAGE);if(!active)ranges++;}
      active=live;
    }
    if(!ranges)return 0;
    if(ranges>MAX_RANGES || this.count-submitted<MIN_SAVED){
      gl.bindVertexArray(this.vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,this.count);
      return 1;
    }
    for(let p=0;p<length;){
      if(clock>=this.expires[p]){p++;continue;}
      const first=p++;
      while(p<length&&clock<this.expires[p])p++;
      gl.bindVertexArray(this.pages[first]);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,Math.min(this.count,p*PAGE)-first*PAGE);
    }
    return ranges;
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
