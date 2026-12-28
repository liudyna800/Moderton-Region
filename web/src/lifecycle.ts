/** Tracks requests across resets and worker crashes, so a caller never waits forever. */
export class Requests {
  private pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private next = 1;
  private readonly timeout: number;
  constructor(timeout = 30_000) { this.timeout = timeout; }
  ask<T>(send: (id: number) => void): Promise<T> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(id, new Error('Симуляция не отвечает')), this.timeout);
      this.pending.set(id, { resolve, reject, timer });
      try { send(id); } catch (e) { this.fail(id, e instanceof Error ? e : new Error(String(e))); }
    });
  }
  reply(id: number, value: unknown): void {
    const p = this.pending.get(id);
    if (!p) return;
    clearTimeout(p.timer); this.pending.delete(id); p.resolve(value);
  }
  private fail(id: number, error: Error): void {
    const p = this.pending.get(id);
    if (!p) return;
    clearTimeout(p.timer); this.pending.delete(id); p.reject(error);
  }
  reset(error: Error): void { for (const id of this.pending.keys()) this.fail(id, error); }
}

export function intParam(raw: string | null, fallback: number, min: number, max: number): number {
  if (raw === null || !raw.trim()) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? Math.max(min, Math.min(max, Math.trunc(value))) : fallback;
}

/** Two unconsumed frames are sufficient for interpolation; no unbounded background queue. */
export class FrameWindow {
  private pending = 0;
  get available(): boolean { return this.pending < 2; }
  sent(): void { this.pending++; }
  consumed(): void { this.pending = Math.max(0, this.pending - 1); }
}

/** Static paused worlds need no new copies of the same simulation snapshot.
 * Drain all bounded static exports and send two quiet frames so interpolation
 * has an identical pair. Any changed input or edit wakes the transport. */
export class SnapshotGate {
  private quiet=0;
  invalidate():void { this.quiet=0; }
  needed(speed:number):boolean { return speed!==0||this.quiet<2; }
  sent(speed:number,moreStatic:boolean):void {
    this.quiet=speed!==0||moreStatic?0:Math.min(2,this.quiet+1);
  }
}
