import { CHUNK } from './protocol';

type View = Uint32Array | Uint8Array | Float32Array;

/** Keep reusable transferable buffers owned by the worker. Copies preserve
 * exact bytes (including fleet IDs stored in float slots). The renderer
 * always receives a view of just the valid payload, not capacity padding. */
export class FrameBuffers {
  private readonly idle: ArrayBuffer[] = [];
  allocated = 0;
  constructor(private readonly limit = 12) {}
  copy<T extends View>(src: T): T {
    const bytes = src.byteLength;
    let best = -1;
    for (let k = 0; k < this.idle.length; k++) {
      const cap = this.idle[k].byteLength;
      if (cap >= bytes && cap <= Math.max(4096, bytes * 4) && (best < 0 || cap < this.idle[best].byteLength)) best = k;
    }
    const buffer = best < 0 ? this.allocate(bytes) : this.idle.splice(best, 1)[0];
    new Uint8Array(buffer, 0, bytes).set(new Uint8Array(src.buffer, src.byteOffset, bytes));
    return (src instanceof Uint32Array ? new Uint32Array(buffer, 0, src.length)
      : src instanceof Float32Array ? new Float32Array(buffer, 0, src.length)
      : new Uint8Array(buffer, 0, src.length)) as T;
  }
  private allocate(bytes: number): ArrayBuffer {
    this.allocated++;
    return new ArrayBuffer(Math.max(4096, Math.ceil(bytes * 1.25 / 4096) * 4096));
  }
  recycle(buffers: ArrayBuffer[]): void {
    if (this.limit <= 0) return;
    for (const b of buffers) {
      if (!b.byteLength) continue;
      // A full pool may contain only buffers for an obsolete camera view.
      // Keep the latest returned capacity instead of discarding every new
      // allocation indefinitely. Retention remains bounded by the same cap.
      if (this.idle.length >= this.limit) this.idle.shift();
      this.idle.push(b);
    }
  }
  clear(): void { this.idle.length = 0; }
}

export function chunkRecordWords(): number { return 1 + CHUNK * CHUNK + (CHUNK + 1) ** 2; }
export function buildingRecordWords(data: Uint32Array, at: number): number {
  // 17-word header, exact module/glass/scar words and optional work state.
  return 17 + (data[at + 1] ? data[at + 6] * data[at + 7] * data[at + 8] * ((data[at + 16] >>> 16) ? 4 : 3) : 0);
}

/** Suppress *only* byte-for-byte unchanged static records. Duplicate
 * dirty notifications otherwise trigger expensive terrain texture uploads,
 * room rebuilds, smoke recalculation and mesh work. Bounded cache: evicted
 * records are always sent again, never guessed or approximated. */
export class StaticDelta {
  private records = new Map<number, Uint32Array>();
  private cachedWords = 0;
  constructor(private readonly wordsAt: (data: Uint32Array, at: number) => number, private readonly maxWords = 1024 * 1024) {}
  clear(): void { this.records.clear(); this.cachedWords = 0; }
  apply(data: Uint32Array): Uint32Array | null {
    try { return this.delta(data); }
    catch (error) {
      // A rejected packet was never delivered. Drop its potentially
      // partial cache changes so the next valid export can resend them.
      this.clear();
      throw error;
    }
  }
  private delta(data: Uint32Array): Uint32Array | null {
    if (!data[0]) return null;
    let at = 1, words = 1;
    const changed: [number, number][] = [];
    for (let k = 0; k < data[0]; k++) {
      const n = this.wordsAt(data, at);
      if (!Number.isSafeInteger(n) || n < 1 || at + n > data.length) throw new Error('Некорректный пакет карты');
      const key = data[at], prev = this.records.get(key);
      let same = prev?.length === n;
      // Long terrain and ordinary building records benefit from four
      // exact word comparisons per iteration. Keep the small-record loop
      // and the final 0–3 words, including arbitrary packed bit patterns.
      if (same && prev && n >= 128) {
        let i = 0;
        for (; i + 3 < n; i += 4) {
          if (prev[i] !== data[at+i] || prev[i+1] !== data[at+i+1] || prev[i+2] !== data[at+i+2] || prev[i+3] !== data[at+i+3]) {same=false;break;}
        }
        if (same) for (; i < n; i++) if (prev[i] !== data[at+i]) {same=false;break;}
      } else if (same) for (let i = 0; i < n; i++) if (prev![i] !== data[at+i]) { same = false; break; }
      if (!same) {
        changed.push([at,n]); words += n;
        if (prev) { this.records.delete(key); this.cachedWords -= prev.length; }
        if (n <= this.maxWords) {
          while (this.cachedWords + n > this.maxWords) {
            const oldest = this.records.keys().next().value!;
            this.cachedWords -= this.records.get(oldest)!.length;
            this.records.delete(oldest);
          }
          this.records.set(key,data.slice(at,at+n)); this.cachedWords += n;
        }
      }
      at += n;
    }
    if (at !== data.length) throw new Error('Некорректный размер пакета карты');
    if (!changed.length) return null;
    if (changed.length === data[0]) return data.slice();
    const out = new Uint32Array(words); out[0] = changed.length;
    let pos = 1;
    for (const [start,n] of changed) { out.set(data.subarray(start,start+n),pos); pos += n; }
    return out;
  }
}
