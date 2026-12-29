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
  private motionWords = new Uint32Array(0);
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
      this.words = w; this.motion = m; this.motionWords = new Uint32Array(m.buffer);
      this.changed = true;
    }
    const at = this.cursor * 7, mt = this.cursor * 4;
    if (!this.changed && count < 8) {
      // Tiny households avoid allocating a temporary view in the common
      // finite-value case; compare stored payloads only when both are NaN.
      for(let i=0;i<count*7;i++)if(this.words[at+i]!==words[i]){this.changed=true;break;}
      for(let i=0;!this.changed&&i<count*4;i++){
        const a=this.motion[mt+i],b=motion[i];
        if(!Object.is(a,b))this.changed=true;
        else if(Number.isNaN(a)){
          const bits=new Uint32Array(motion.buffer,motion.byteOffset,motion.length);
          if(this.motionWords[mt+i]!==bits[i])this.changed=true;
        }
      }
    } else if (!this.changed) {
      const nw=count*7,nm=count*4,out=this.words;
      let i=0;
      for (;i+3<nw;i+=4) {
        if(out[at+i]!==words[i]||out[at+i+1]!==words[i+1]||out[at+i+2]!==words[i+2]||out[at+i+3]!==words[i+3]){this.changed=true;break;}
      }
      for(;!this.changed&&i<nw;i++)if(out[at+i]!==words[i])this.changed=true;
      if(!this.changed){
        // Compare packed motion exactly, rather than interpreting NaN or
        // signed-zero payloads as ordinary JavaScript numbers.
        const bits=new Uint32Array(motion.buffer,motion.byteOffset,motion.length),dst=this.motionWords;
        for(let j=0;j<nm;j+=4){
          if(dst[mt+j]!==bits[j]||dst[mt+j+1]!==bits[j+1]||dst[mt+j+2]!==bits[j+2]||dst[mt+j+3]!==bits[j+3]){this.changed=true;break;}
        }
      }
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
