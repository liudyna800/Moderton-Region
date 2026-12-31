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
  for (let k = 0; k < b[0]; k++) at += 17 + (b[at + 1] ? Math.ceil((b[at + 6] * 2 * b[at + 7] * 2 * b[at + 8]) / 4) * 3 : 0);
  assert.equal(at, b.length);
  const s = sim.snapshot(view).slice();
  const agents = s[4] + s[5] + s[6] + s[7];
  assert.ok(agents > 0);
  assert.equal(s.length, 32 + agents * 6 + s[8] * 8 + s[9] * 12 + s[10] * 7 + s[29] * 3 + s[26] * 9);
  const world = sim.describe(0, 0);
  assert.equal(s[3], world.population);
  assert.equal(s[27], world.vehicles);
  assert.ok(s[27] > 0 && s[6] > 0);
  const carId = s[32 + (s[4] + s[5]) * 6 + 4] & 0x7fffffff;
  const car = sim.describe(9, carId);
  assert.equal(car.id, carId);
  assert.equal(sim.describe(1, car.owner).vehicle, carId);
});

test('every description is valid JSON and unknown ids give null', async () => {
  const sim = await Simulation.create(wasm, options);
  sim.step(700);
  const city = sim.describe(3, 0);
  assert.equal(sim.describe(1, city.mayor).rank, 'Mayor');
  assert.ok(sim.describe(4, 0).presidentName.length > 3);
  assert.ok(sim.describe(5, 0).name);
  for (let what = 0; what < 10; what++) for (const id of [0, 1, 0xffffffff]) sim.describe(what, id);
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

test('every starting car occupies a marked lot on a separate parcel', async () => {
  const sim = await Simulation.create(wasm, options);
  const { vehicles, motorKinds } = sim.describe(0, 0);
  assert.ok(vehicles >= 20);
  const lots = new Set();
  const seen = new Set();
  for (let id = 1; id <= vehicles; id++) {
    const car = sim.describe(9, id);
    const cell = sim.describe(6, Math.floor(car.z / 12) * options.size + Math.floor(car.x / 12));
    assert.ok(car.parked && !cell.road && cell.building);
    assert.equal(sim.describe(2, cell.building).kind, motorKinds[2]);
    const space = `${car.x},${car.z}`;
    assert.ok(!seen.has(space), 'one car per parking space');
    seen.add(space);
    lots.add(cell.building);
  }
  assert.ok(lots.size >= 4);
});

test('room-light roster is independent of camera distance and contains only awake or moving indoor residents', async () => {
  const sim=await Simulation.create(wasm,options);
  sim.step(100);
  const roster=s=>s.slice(s.length-s[26]*9-s[29]*3,s.length-s[26]*9);
  const a=sim.snapshot({...view,near:0,far:10}).slice();
  const b=sim.snapshot({...view,x:100,z:100,near:130,far:5000}).slice();
  assert.deepEqual(roster(a),roster(b));
  assert.ok(a[29]>0);
  const flags=sim.flags().slice(),r=roster(a);
  for(let k=0;k<r.length;k+=3){
    assert.ok(flags[r[k]]&1);
    assert.ok(((r[k+2]>>>20)&63)!==1 || r[k+2]>>>26);
  }
});

test('roads over water export a deck, a gap after blast and a rebuilt crossing', async () => {
  const sim = await Simulation.create(wasm, { ...options, countries: 0 });
  const i = 2 * sim.size + 2;
  const cell = () => sim.describe(6, i);
  const flags = () => {
    const data = sim.chunks(100);
    assert.equal(data[1], 0);
    return data[2 + 2 * 32 + 2] >>> 8 & 0x90;
  };
  const bed = cell().kind;
  assert.ok(bed <= 1);
  sim.command([5,1,2,3,2]);
  assert.ok(cell().bridge);
  assert.equal(flags(), 0x90);
  sim.command([9,30,cell().height + 4,30,13,480]);
  assert.equal(flags(), 0x80);
  assert.equal(cell().road, false);
  assert.equal(cell().kind, bed);
  assert.ok(sim.load(sim.save()));
  sim.command([5,1,2,3,2]);
  assert.equal(flags(), 0x90);
  sim.command([6,2,2]);
  assert.equal(cell().bridge, false);
  assert.equal(flags(), 0x80);
});
