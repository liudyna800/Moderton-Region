import { AGENT_WORDS, HEADER } from './protocol';
import type { Mat4 } from './math';

/** Deduplicate only bit-identical attributes, preserving triangle order, flat
 * material/limb tags and normals (including hard edges). This lets the post-
 * transform vertex cache reuse expensive animated vertex shader results. */
export function indexActorVertices(data: Float32Array): { vertices: Float32Array; indices: Uint16Array } | undefined {
  const bits = new Uint32Array(data.buffer, data.byteOffset, data.length);
  const unique = new Map<number, number>(), vertices = new Uint32Array(data.length), indices = new Uint16Array(data.length / 8);
  const chain=new Uint16Array(Math.min(indices.length,65535));
  let n = 0;
  for (let at = 0, i = 0; at < bits.length; at += 8, i++) {
    // Hash only narrows the lookup; compare every original word on hash
    // collisions, including NaN payloads and signed zeros.
    let hash=2166136261;
    for(let j=0;j<8;j++)hash=Math.imul(hash^bits[at+j],16777619);
    const head=unique.get(hash)??0;
    let link=head;
    while(link){
      const offset=(link-1)*8;
      let j=0;while(j<8&&bits[at+j]===vertices[offset+j])j++;
      if(j===8)break;
      link=chain[link-1];
    }
    let k=link-1;
    if(k<0){
      // The all-ones index is reserved by WebGL2 primitive restart.
      if(n>=65535)return undefined;
      k=n++;chain[k]=head;unique.set(hash,k+1);
      for(let j=0;j<8;j++)vertices[k*8+j]=bits[at+j];
    }
    indices[i]=k;
  }
  return { vertices: new Float32Array(vertices.buffer, 0, n * 8), indices };
}

/** Stable, reusable per-pass instance selection. Nothing feeds back to the
 * authoritative simulation or its motion history. All six words, including
 * packed uint metadata, and all animation parameters are copied unchanged. */
export class ActorBatch {
  words = new Uint32Array(0);
  motion = new Float32Array(0);
  readonly counts = new Uint32Array(3);
  readonly starts = new Uint32Array(3);
  private selection = new Uint32Array(0);
  private planes = new Float64Array(24);
  private groundAlpha = new Float64Array(0);
  private groundY = new Float64Array(0);
  private snapshot: Uint32Array | undefined;
  private count = 0;
  private selectedMotion: Float32Array | undefined;
  private readonly selectedVP = new Float32Array(16);
  private selectedAlpha = NaN;
  private selectedBig = NaN;
  private selectedClasses = 0;
  private selectedGround: ((x: number, z: number) => number) | undefined;
  total = 0;
  changed = true;
  /** A conservative sphere around every articulated pose. Cull the whole
   * sphere, never the actor origin alone. Keep space for the terrain kerb,
   * float32 GPU roundoff and all heading changes. The car bound includes the
   * full rotated body. People scale with pixel mode's existing enlargement. */
  select(words: Uint32Array, motion: Float32Array, vp: Mat4, alpha: number, big: number,
    ground: (x: number, z: number) => number, classes: number[]): void {
    const mask = classes.reduce((m,k) => m | (1 << k), 0);
    // A stationary camera and unchanged simulation snapshot have the same
    // visible instances. Ground is updated together with actor invalidation
    // by Renderer.apply; a changed ground function also forces selection.
    if (this.snapshot === words && this.selectedMotion === motion &&
        this.selectedAlpha === alpha && this.selectedBig === big &&
        this.selectedClasses === mask && this.selectedGround === ground &&
        this.selectedVP.every((v,k) => v === vp[k])) {
      this.changed = false;
      return;
    }
    const groundChanged = this.snapshot !== words || this.selectedGround !== ground;
    this.selectedVP.set(vp);
    this.selectedAlpha = alpha; this.selectedBig = big;
    this.selectedClasses = mask; this.selectedGround = ground;
    const total = words[4] + words[5] + words[6];
    if (this.selection.length < total) {
      const cap = Math.max(total, this.selection.length * 2, 256);
      const s = new Uint32Array(cap); s.set(this.selection); this.selection = s;
      this.words = new Uint32Array(cap * AGENT_WORDS); this.motion = new Float32Array(cap * 4);
      this.groundAlpha = new Float64Array(cap); this.groundAlpha.fill(NaN);
      this.groundY = new Float64Array(cap);
      this.snapshot = undefined;
    }
    if (groundChanged) this.groundAlpha.fill(NaN, 0, total);
    this.changed = this.snapshot !== words || this.selectedMotion !== motion;
    this.selectedMotion = motion;
    const f = new Float32Array(words.buffer, words.byteOffset, words.length);
    const p = this.planes;
    for (let k = 0; k < 6; k++) {
      const j = k >> 1, s = k & 1 ? -1 : 1, at = k * 4;
      const nx = vp[3] + s * vp[j], ny = vp[7] + s * vp[4 + j], nz = vp[11] + s * vp[8 + j];
      const length = Math.hypot(nx, ny, nz) || 1;
      p[at] = nx / length; p[at + 1] = ny / length; p[at + 2] = nz / length; p[at + 3] = (vp[15] + s * vp[12 + j]) / length;
    }
    const a0=p[0],b0=p[1],c0=p[2],d0=p[3],a1=p[4],b1=p[5],c1=p[6],d1=p[7],a2=p[8],b2=p[9],c2=p[10],d2=p[11],a3=p[12],b3=p[13],c3=p[14],d3=p[15],a4=p[16],b4=p[17],c4=p[18],d4=p[19],a5=p[20],b5=p[21],c5=p[22],d5=p[23];
    let n = 0, first = 0;
    for (let k = 0; k < 3; k++) {
      const count = words[4 + k];
      this.starts[k] = n;
      if (classes.includes(k)) {
        const radius = k === 2 ? 3.4 : 3.5 * big + .4;
        for (let index = first; index < first + count; index++) {
          const at = HEADER + AGENT_WORDS * index;
          const x = f[at] + (f[at + 2] - f[at]) * alpha, z = f[at + 1] + (f[at + 3] - f[at + 1]) * alpha;
          // Camera movement changes the clip planes, not the terrain sample.
          // Stationary actors also retain the identical point at every alpha.
          const prior = this.groundAlpha[index];
          const stationary = f[at] === f[at + 2] && f[at + 1] === f[at + 3];
          let y = this.groundY[index];
          if (prior !== alpha && !(stationary && !Number.isNaN(prior))) {
            y = ground(x, z);
            this.groundAlpha[index] = alpha; this.groundY[index] = y;
          }
          // Planes are constant for this pass; keep their coefficients in
          // scalar locals and short-circuit the six exact sphere tests.
          if(a0*x+b0*y+c0*z+d0 < -radius || a1*x+b1*y+c1*z+d1 < -radius ||
             a2*x+b2*y+c2*z+d2 < -radius || a3*x+b3*y+c3*z+d3 < -radius ||
             a4*x+b4*y+c4*z+d4 < -radius || a5*x+b5*y+c5*z+d5 < -radius)continue;
          if (!this.changed && this.selection[n] !== index) this.changed = true;
          this.selection[n++] = index;
        }
      }
      this.counts[k] = n - this.starts[k];
      first += count;
    }
    this.changed ||= this.count !== n;
    this.count = n; this.total = n; this.snapshot = words;
    if (this.changed) {
      // Tiny visible crowds can retain the simple packing loop.
      if(n<256){
        for(let i=0;i<n;i++){
          const index=this.selection[i],at=HEADER+index*AGENT_WORDS;
          for(let j=0;j<AGENT_WORDS;j++)this.words[i*AGENT_WORDS+j]=words[at+j];
          for(let j=0;j<4;j++)this.motion[i*4+j]=motion[index*4+j];
        }
        return;
      }
      // Visible indices are in source order. Bulk-copy long uninterrupted
      // runs; sparse visibility still uses the allocation-free scalar path.
      // Both views carry the original six packed words / four motion floats.
      const selected=this.selection, packed=this.words, motionOut=this.motion;
      for (let i = 0; i < n;) {
        const index=selected[i];
        let end=i+1;
        while(end<n&&selected[end]===index+end-i)end++;
        if(end-i>=16&&HEADER+(index+end-i)*AGENT_WORDS<=words.length&&(index+end-i)*4<=motion.length){
          const at=HEADER+index*AGENT_WORDS,stop=at+(end-i)*AGENT_WORDS;
          packed.set(words.subarray(at,stop),i*AGENT_WORDS);
          motionOut.set(motion.subarray(index*4,(index+end-i)*4),i*4);
        }else for(let k=i;k<end;k++){
          const src=selected[k],at=HEADER+src*AGENT_WORDS;
          let dst=k*AGENT_WORDS;
          for(let j=0;j<AGENT_WORDS;j++)packed[dst+j]=words[at+j];
          dst=k*4;
          for(let j=0;j<4;j++)motionOut[dst+j]=motion[src*4+j];
        }
        i=end;
      }
    }
  }
  invalidate(): void { this.snapshot = undefined; }
}
