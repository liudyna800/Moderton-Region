import { FRAME_MS, type FromWorker, type ToWorker, type ViewRequest } from './protocol';
import { Simulation } from './sim';
import { FrameWindow, SnapshotGate } from './lifecycle';
import { FrameBuffers, StaticDelta, buildingRecordWords, chunkRecordWords } from './frame-transport';
import wasmUrl from '../wasm/engine.wasm?url';

const scope = self as unknown as { postMessage(m: FromWorker, transfer?: Transferable[]): void };
const pool = new FrameBuffers();
const chunkDelta = new StaticDelta(chunkRecordWords);
const buildingDelta = new StaticDelta(buildingRecordWords);
let sim: Simulation | null = null;
let speed = 1;
let owed = 0;
const frames = new FrameWindow();
const gate = new SnapshotGate();
let next = 0;
let view: ViewRequest = { x: 0, z: 0, dx: 0, dz: 0, near: 0, far: 1e6, follow: 0, limit: 60000 };

function frame(): void {
  if (!sim || !frames.available || !gate.needed(speed)) return;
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
  const words = pool.copy(raw);
  const flags = pool.copy(sim.flags());
  const rawChunks=sim.chunks(64), chunkCount=rawChunks[0];
  const chunks=chunkDelta.apply(rawChunks);
  const rawBuildings=sim.buildings(400), buildingCount=rawBuildings[0];
  const buildings=buildingDelta.apply(rawBuildings);
  const fleet=pool.copy(sim.fleetView());
  const transfer: Transferable[] = [fleet.buffer as ArrayBuffer,words.buffer as ArrayBuffer, flags.buffer as ArrayBuffer];
  if (chunks) transfer.push(chunks.buffer as ArrayBuffer);
  if (buildings) transfer.push(buildings.buffer as ArrayBuffer);
  frames.sent();
  gate.sent(speed,chunkCount>0||buildingCount>0||ticks>0);
  scope.postMessage({ type: 'frame', follow: view.follow, fleet, words, length, flags, chunks, buildings, cost: performance.now() - start, ticks }, transfer);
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
      speed = m.speed ?? 1;
      sim = await Simulation.create(await fetch(wasmUrl), m.options);
      scope.postMessage({ type: 'ready', size: sim.size });
      next = performance.now();
      loop();
      return;
    }
    if (m.type === 'speed') {
      if(speed!==m.value){
        // A requested speed governs future world time. Previously carried
        // work belongs to the old speed, especially when the user pauses.
        owed=0;gate.invalidate();
      }
      speed=m.value;
    }
    else if (m.type === 'view') {
      const v=m.view;
      if(v.x!==view.x||v.z!==view.z||v.dx!==view.dx||v.dz!==view.dz||v.near!==view.near||v.far!==view.far||v.follow!==view.follow||v.limit!==view.limit)gate.invalidate();
      view=v;
    }
    else if (m.type === 'consumed') frames.consumed();
    else if (m.type === 'recycle') pool.recycle(m.buffers);
    else if (!sim) return;
    else if (m.type === 'command') {
      const value=sim.command(m.args);gate.invalidate();
      scope.postMessage({ type: 'reply', id: m.id, value });
    }
    else if (m.type === 'describe') scope.postMessage({ type: 'reply', id: m.id, value: sim.describe(m.what, m.key) });
    else if (m.type === 'save') scope.postMessage({ type: 'reply', id: m.id, value: sim.save() });
    else if (m.type === 'load') {
      const ok = sim.load(new Uint8Array(m.data));
      if (ok) { owed=0; chunkDelta.clear(); buildingDelta.clear(); pool.clear(); gate.invalidate(); }
      scope.postMessage({ type: 'reply', id: m.id, value: ok ? sim.size : 0 });
    }
  } catch (e) {
    scope.postMessage({ type: 'error', message: String(e) });
  }
};
