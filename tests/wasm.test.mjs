import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Simulation } from '../web/src/sim.ts';

const wasm = await readFile(new URL('../web/wasm/engine.wasm', import.meta.url));
const options = { size: 128, seed: 7, countries: 1, cities: 1, people: 400 };
const view = { x: 512, z: 512, dx: 0, dz: 0, near: 100, far: 5000, follow: 0, limit: 5000 };

test('snapshot layout matches the renderer', async () => {
  const sim = await Simulation.create(wasm, options);
  sim.step(1500);
  sim.command([9, 500, 5, 500, 10, 300]);
  const chunks = sim.chunks(1000).slice();
  assert.equal(chunks[0], 16);
  assert.equal(chunks.length, 1 + 16 * (1 + 32 * 32 + 33 * 33));
  const b = sim.buildings(10000).slice();
  let at = 1;
  for (let k = 0; k < b[0]; k++) at += 16 + (b[at + 1] ? Math.ceil((b[at + 6] * 2 * b[at + 7] * 2 * b[at + 8]) / 4) * 3 : 0);
  assert.equal(at, b.length);
  const s = sim.snapshot(view).slice();
  const agents = s[4] + s[5] + s[6] + s[7];
  assert.ok(agents > 0);
  assert.equal(s.length, 32 + agents * 6 + s[8] * 8 + s[9] * 12 + s[10] * 7 + s[26] * 3);
  assert.equal(s[3], sim.describe(0, 0).population);
});

test('every description is valid JSON and unknown ids give null', async () => {
  const sim = await Simulation.create(wasm, options);
  sim.step(700);
  const city = sim.describe(3, 0);
  assert.equal(sim.describe(1, city.mayor).rank, 'Mayor');
  assert.ok(sim.describe(4, 0).presidentName.length > 3);
  assert.ok(sim.describe(5, 0).name);
  for (let what = 0; what < 9; what++) for (const id of [0, 1, 0xffffffff]) sim.describe(what, id);
  assert.equal(sim.describe(1, 0xffffffff), null);
});

test('a save restores the same world and garbage is refused', async () => {
  const a = await Simulation.create(wasm, options);
  a.step(900);
  const save = a.save();
  a.step(400);
  const b = await Simulation.create(wasm, { ...options, countries: 0 });
  assert.equal(b.load(new Uint8Array([1, 2, 3])), false);
  assert.equal(b.load(save), true);
  b.step(400);
  assert.deepEqual(b.describe(0, 0), a.describe(0, 0));
  assert.deepEqual(b.save(), a.save());
});

test('every building type keeps its original footprint on every floor after hits and fire', async () => {
  const sim = await Simulation.create(wasm, { ...options, size: 256, countries: 3, cities: 2, people: 1500 });
  sim.command([15, 0, 0]);
  for (let kind = 0; kind < 27; kind++) {
    let placed = false;
    for (let z = 2; z < 250 && !placed; z += 5) for (let x = 2; x < 250 && !placed; x += 5)
      placed = !!sim.command([7, kind, x, z, -1, 1]);
  }
  const read = () => {
    const d = sim.buildings(10000).slice(), f = new Float32Array(d.buffer), out = new Map();
    for (let i = 0, a = 1; i < d[0]; i++) {
      const n = d[a+1] ? d[a+6]*d[a+7]*4*d[a+8] : 0;
      if (n) out.set(d[a], { w:d[a+6],depth:d[a+7],kind:d[a+2], x:12*(d[a+4]+d[a+6]/2), z:d[a+5]*12+3,
        y:f[a+11]+3*d[a+8]-1.5, mask:new Uint8Array(d.buffer,(a+16)*4,n).map(v=>v&1) });
      a += 16 + Math.ceil(n/4)*3;
    }
    return out;
  };
  const seen = new Set();
  for (const [slot, b] of read()) {
    if (seen.has(b.kind)) continue;
    seen.add(b.kind);
    const last = b.mask.lastIndexOf(1), nx=b.w*2, nz=b.depth*2;
    const x=b.x+((last%nx+.5)/nx-.5)*(12*b.w-5);
    const z=b.z-.5+(Math.floor(last/nx)%nz+.5)*(12*b.depth-5)/nz;
    for (let j=0;j<3;j++) sim.command([9,x,b.y,z,23,1000]);
    assert.deepEqual(read().get(slot)?.mask,b.mask,'impact on kind '+b.kind);
    sim.step(100);
    assert.deepEqual(read().get(slot)?.mask,b.mask,'fire on kind '+b.kind);
  }
  assert.equal(seen.size, 24); // Park, landfill and cemetery are open-air sites.
});

test('political map uses the city recorded for each terrain cell', async () => {
  const sim = await Simulation.create(wasm, { ...options, size: 256, countries: 3, cities: 2 });
  const ids = sim.describe(7, 0);
  assert.equal(ids.length, 256 ** 2);
  assert.ok(new Set(ids).size >= 3);
  for (let i = 0; i < ids.length; i += 37) assert.equal(ids[i] - 1, sim.describe(6, i).city);
});

test('empty worlds start on land at every menu size and preserve their mode', async () => {
  for (const size of [128, 256, 512, 1024]) {
    const sim = await Simulation.create(wasm, { ...options, size, countries: 0 });
    assert.equal(sim.command([22]), 1);
    assert.equal(sim.describe(0, 0).population, 0);
    const i = sim.command([24]);
    assert.ok(i >= 0);
    assert.equal(sim.command([23, i % size, Math.floor(i / size), 24]), 0);
    assert.equal(sim.describe(3, 0).people, 24);
    assert.ok(sim.describe(3, 0).sites > 0);
    if (size === 128) {
      const saved = sim.save();
      assert.ok(sim.load(saved));
      assert.equal(sim.describe(0,0).frontier, true);
      sim.step(14400);
      assert.ok(sim.describe(3,0).housing > 0);
    }
  }
});
