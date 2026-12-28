/** Indoor actor instances already use an opaque mesh and uniform lighting.
 * Keep exact packed streams for each existing LOD/light combination, so a
 * stationary frame does not repeatedly upload identical per-house buffers.
 * The batch contains only existing submitted actors, without culling,
 * altering their position or reducing their model detail. */
export class OccupantBatch {
  words = new Uint32Array(0);
  motion = new Float32Array(0);
  count = 0;
  changed = true;
  private previousCount = 0;
  private cursor = 0;

  begin(): void {
    this.previousCount = this.count;
    this.cursor = 0;
    this.changed = false;
  }
  add(source: { words: Uint32Array; motion: Float32Array; count: number }): void {
    const {words, motion, count} = source;
    const next = this.cursor + count;
    if (!count) return;
    if (next * 7 > this.words.length) {
      const cap = Math.max(next, this.words.length / 7 * 2, 32);
      const w = new Uint32Array(cap * 7), m = new Float32Array(cap * 4);
      w.set(this.words); m.set(this.motion);
      this.words = w; this.motion = m;
      this.changed = true;
    }
    const at = this.cursor * 7, mt = this.cursor * 4;
    if (!this.changed) {
      for (let i = 0; i < count * 7; i++) if (this.words[at + i] !== words[i]) { this.changed = true; break; }
      for (let i = 0; !this.changed && i < count * 4; i++) if (!Object.is(this.motion[mt+i],motion[i])) this.changed = true;
    }
    if (this.changed) {
      this.words.set(words.subarray(0,count*7), at);
      this.motion.set(motion.subarray(0,count*4), mt);
    }
    this.cursor = next;
  }
  finish(): void {
    this.count = this.cursor;
    this.changed ||= this.count !== this.previousCount;
  }
}
