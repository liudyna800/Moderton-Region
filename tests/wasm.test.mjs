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
