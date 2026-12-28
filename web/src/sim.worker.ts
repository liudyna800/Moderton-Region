import { FRAME_MS, type FromWorker, type ToWorker, type ViewRequest } from './protocol';
import { Simulation } from './sim';
import { FrameWindow } from './lifecycle';
import wasmUrl from '../wasm/engine.wasm?url';

const scope = self as unknown as { postMessage(m: FromWorker, transfer?: Transferable[]): void };
const pool: ArrayBuffer[] = [];
let sim: Simulation | null = null;
let speed = 1;
let owed = 0;
const frames = new FrameWindow();
let next = 0;
let view: ViewRequest = { x: 0, z: 0, dx: 0, dz: 0, near: 0, far: 1e6, follow: 0, limit: 60000 };

function copy(words: Uint32Array): Uint32Array {
  const at = pool.findIndex((b) => b.byteLength >= words.byteLength);
  const buffer = at >= 0 ? pool.splice(at, 1)[0] : new ArrayBuffer(Math.ceil(words.byteLength * 1.25 / 65536) * 65536);
  const out = new Uint32Array(buffer);
  out.set(words);
  return out;
}

function frame(): void {
  if (!sim || !frames.available) return;
  const start = performance.now();
  owed += speed;
  let ticks = 0;
  // At high speed the simulation gives way to the frame rate instead of piling up debt.
  while (owed >= 1 && performance.now() - start < FRAME_MS * 0.7) {
    const run = Math.min(4, Math.floor(owed));
    sim.step(run);
    owed -= run;
    ticks += run;
  }
  if (owed > speed) owed = 0;
  const raw = sim.snapshot(view);
  const length = raw.length;
  const words = copy(raw);
  const flags = sim.flags().slice();
  const c = sim.chunks(64);
  const chunks = c[0] > 0 ? c.slice() : null;
  const b = sim.buildings(400);
  const buildings = b[0] > 0 ? b.slice() : null;
  const fleet=sim.fleet();
  const transfer: Transferable[] = [fleet.buffer as ArrayBuffer,words.buffer as ArrayBuffer, flags.buffer as ArrayBuffer];
  if (chunks) transfer.push(chunks.buffer as ArrayBuffer);
  if (buildings) transfer.push(buildings.buffer as ArrayBuffer);
  frames.sent();
  scope.postMessage({ type: 'frame', fleet, words, length, flags, chunks, buildings, cost: performance.now() - start, ticks }, transfer);
}

function loop(): void {
  const now = performance.now();
  if (now >= next) {
    next = Math.max(next + FRAME_MS, now + FRAME_MS * 0.2);
    try {
      frame();
    } catch (e) {
      scope.postMessage({ type: 'error', message: String(e) });
      return;
    }
  }
  setTimeout(loop, Math.max(1, next - performance.now()));
}

self.onmessage = async ({ data: m }: MessageEvent<ToWorker>) => {
  try {
    if (m.type === 'init') {
      sim = await Simulation.create(await fetch(wasmUrl), m.options);
      scope.postMessage({ type: 'ready', size: sim.size });
      next = performance.now();
      loop();
      return;
    }
    if (m.type === 'speed') speed = m.value;
    else if (m.type === 'view') view = m.view;
    else if (m.type === 'consumed') frames.consumed();
    else if (m.type === 'recycle') { if (pool.length < 4) pool.push(m.buffer); }
    else if (!sim) return;
    else if (m.type === 'command') scope.postMessage({ type: 'reply', id: m.id, value: sim.command(m.args) });
    else if (m.type === 'describe') scope.postMessage({ type: 'reply', id: m.id, value: sim.describe(m.what, m.key) });
    else if (m.type === 'save') scope.postMessage({ type: 'reply', id: m.id, value: sim.save() });
    else if (m.type === 'load') {
      const ok = sim.load(new Uint8Array(m.data));
      scope.postMessage({ type: 'reply', id: m.id, value: ok ? sim.size : 0 });
    }
  } catch (e) {
    scope.postMessage({ type: 'error', message: String(e) });
  }
};
