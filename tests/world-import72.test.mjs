import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {Simulation} from '../web/src/sim.ts';
import {readWorldFile} from '../web/src/world-import.ts';

test('a local backup opens unchanged, preserving the ordinary city saved in it', async () => {
  const wasm = readFileSync(new URL('../web/wasm/engine.wasm', import.meta.url));
  const source = await Simulation.create(wasm, {size:128, seed:7, countries:1, cities:1, people:120});
  source.step(25);
  const before = source.describe(0,0);
  const data = source.save();
  const loaded = await readWorldFile(new Blob([data]));
  assert.deepEqual(loaded, data);
  const target = await Simulation.create(wasm, {size:64, seed:1, countries:0, cities:0, people:0});
  assert.equal(target.load(loaded),true);
  const after = target.describe(0,0);
  assert.equal(target.size,source.size);
  for (const field of ['tick','population','cities','buildings','vehicles'])
    assert.deepEqual(after[field],before[field],field);
  assert.equal(target.load(await readWorldFile(new Blob([Uint8Array.of(0x4d,0x44,0x52,0x45,255,0,0,0)]))),false);
  assert.deepEqual(target.describe(0,0),after,'bad version must leave current world unchanged');
});

test('reject unrelated or empty files, and reject oversized files without reading them', async () => {
  await assert.rejects(readWorldFile(new Blob([])),/пуст/);
  await assert.rejects(readWorldFile(new Blob(['not a game save'])),/не файл/);
  await assert.rejects(readWorldFile({size:128*1024*1024+1,arrayBuffer(){assert.fail('must not read large input')}}),/128 МБ/);
});
