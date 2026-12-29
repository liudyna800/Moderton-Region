import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Simulation } from '../web/src/sim.ts';
const CELL = 12; // Stable engine/renderer cell size, in world metres.

const wasm = await readFile(new URL('../web/wasm/engine.wasm', import.meta.url));
const options = { size: 128, seed: 7, countries: 1, cities: 1, people: 120 };

function checkReport(sim, id) {
  const city = sim.describe(3, id), report = sim.describe(11, id);
  assert.equal(report.city, id);
  assert.equal(report.blocks.length, city.blocks);
  assert.ok(report.blocks.length > 0);
  const coords = new Set();
  const totals = new Map();
  for (const b of report.blocks) {
    assert.ok(Number.isInteger(b.bx) && Number.isInteger(b.bz));
    const coordinate = `${b.bx},${b.bz}`;
    assert.ok(!coords.has(coordinate), 'one entry per city block');
    coords.add(coordinate);
    assert.equal(b.x, city.x + (8 * b.bx + 4) * CELL);
    assert.equal(b.z, city.z + (8 * b.bz + 4) * CELL);
    assert.ok(b.x >= 0 && b.x < sim.size * CELL);
    assert.ok(b.z >= 0 && b.z < sim.size * CELL);
    assert.ok([1,2,3,4,5,6,7].includes(b.zone));
    assert.ok([1,2,3,4,5,6,7].includes(b.planned));
    assert.ok([1,2,3].includes(b.band));
    for (const value of [b.buildings,b.housing,b.jobs,b.residents]) {
      assert.ok(Number.isFinite(value) && value >= 0);
    }
    if (b.bx === 0 && b.bz === 0) {
      assert.equal(b.zone, 1);
      assert.equal(b.band, 1);
    }
    const t=totals.get(b.zone) || {blocks:0,buildings:0,housing:0,jobs:0,residents:0};
    t.blocks++;
    for (const key of ['buildings','housing','jobs','residents']) t[key]+=b[key];
    totals.set(b.zone,t);
  }
  assert.ok(coords.has('0,0'));
  const summary = new Set();
  for (const district of report.districts) {
    assert.ok([1,2,3,4,5,6,7].includes(district.zone));
    assert.ok(!summary.has(district.zone), 'one summary per zone');
    summary.add(district.zone);
    const t=totals.get(district.zone) || {blocks:0,buildings:0,housing:0,jobs:0,residents:0};
    assert.equal(district.blocks,t.blocks);
    for(const key of ['buildings','housing','jobs','residents']) assert.ok(Math.abs(district[key]-t[key]) < 0.001, key);
    assert.ok(Number.isInteger(district.residents) && district.residents >= 0);
  }
  assert.ok([...totals.keys()].every(zone=>summary.has(zone)));
  assert.ok(Array.isArray(report.plots) && report.plots.length>0);
  const plotCells=new Set();
  let occupied=0;
  for (const p of report.plots) {
    assert.ok(Number.isInteger(p.x/CELL)&&Number.isInteger(p.z/CELL));
    assert.ok(Number.isInteger(p.w)&&p.w>0 && Number.isInteger(p.d)&&p.d>0);
    assert.ok(p.x>=0&&p.z>=0&&p.x+p.w*CELL<=sim.size*CELL&&p.z+p.d*CELL<=sim.size*CELL);
    assert.ok([1,2,3,4,5,6,7].includes(p.zone));
    assert.ok([1,2,3].includes(p.band));
    assert.equal(typeof p.occupied,'boolean');
    if(p.occupied) occupied++;
    for(let dz=0;dz<p.d;dz++) for(let dx=0;dx<p.w;dx++) {
      const i=(p.z/CELL+dz)*sim.size+p.x/CELL+dx;
      assert.ok(!plotCells.has(i),'parcels cannot overlap');
      plotCells.add(i);
      const c=sim.describe(6,i);
      assert.ok(c&&!c.road&&c.kind>1,'parcels contain neither roads nor water');
      assert.equal(c.city,id,'parcels never claim neighboring city land');
      assert.equal(Boolean(c.building),p.occupied,'parcel occupancy agrees with world cells');
    }
  }
  assert.ok(occupied>0,'developed city exposes occupied civilian parcels');
  return report;
}

test('civilian district describe exposes valid block centers, classifications and totals', async()=>{
  const sim=await Simulation.create(wasm, options);
  const report=checkReport(sim,0);
  const before=sim.save();
  assert.deepEqual(checkReport(sim,0),report);
  assert.deepEqual(sim.save(),before,'opening district report cannot mutate the city');
  assert.equal(sim.describe(11,1),null);
  assert.equal(sim.describe(11,0xffffffff),null);
});

test('previous published .97 city save loads read-only, with district report computed from old blocks', async()=>{
  const legacyWasm=await readFile(new URL('../assets/engine-BmqsXMDh.wasm',import.meta.url));
  const old=await Simulation.create(legacyWasm, options);
  const saved=old.save();
  // Compare with the previous reader's post-load normalization, rather than
  // requiring older files to avoid all already-existing loader normalization.
  assert.equal(old.load(saved),true);
  const normalized=old.save();
  const city=old.describe(3,0);
  const sim=await Simulation.create(wasm,{...options,countries:0});
  assert.equal(sim.describe(11,0),null);
  assert.equal(sim.load(saved),true);
  assert.deepEqual(sim.describe(3,0),city);
  assert.deepEqual(sim.save(),normalized);
  checkReport(sim,0);
  assert.deepEqual(sim.save(),normalized,'report must preserve the previous save byte-for-byte');
});

test('district reports reflect an ordinary new home on the next request', async()=>{
  const sim=await Simulation.create(wasm, options);
  const before=checkReport(sim,0);
  const city=sim.describe(3,0);
  const grid=sim.describe(7,0);
  let built;
  for (let i=0;i<grid.length && !built;i++) {
    if (grid[i] !== 1) continue;
    const x=i%sim.size, z=Math.floor(i/sim.size);
    // Exclude the shared boundary streets so one district owns the parcel.
    if ((x-city.x/CELL)%8===0 || (z-city.z/CELL)%8===0) continue;
    const cell=sim.describe(6,i);
    if (cell.road || cell.building) continue;
    const handle=sim.command([7,0,x,z,0,1]); // Ordinary house.
    if (handle>0) built={x,z,bx:Math.floor((x-city.x/CELL)/8),bz:Math.floor((z-city.z/CELL)/8)};
  }
  assert.ok(built,'test has an available ordinary lot');
  const key=b=>b.bx===built.bx&&b.bz===built.bz;
  const oldBlock=before.blocks.find(key);
  const after=checkReport(sim,0);
  const newBlock=after.blocks.find(key);
  assert.ok(oldBlock&&newBlock);
  assert.equal(newBlock.buildings,oldBlock.buildings+1);
  assert.ok(newBlock.housing>oldBlock.housing);
  const parcel=after.plots.find(p=>p.x===built.x*CELL&&p.z===built.z*CELL);
  assert.ok(parcel&&parcel.occupied&&parcel.w===1&&parcel.d===1,'new house marks its own real parcel');
});

test('parcel reports for multiple cities never claim the same cell',async()=>{
  const sim=await Simulation.create(wasm,{size:256,seed:9,countries:2,cities:2,people:120});
  const ids=sim.describe(0,0).cities;
  assert.ok(ids.length>=2);
  const claimed=new Set();
  for(const id of ids) {
    const report=checkReport(sim,id);
    for(const p of report.plots) for(let dz=0;dz<p.d;dz++) for(let dx=0;dx<p.w;dx++) {
      const i=(p.z/CELL+dz)*sim.size+p.x/CELL+dx;
      assert.ok(!claimed.has(i),'multiple cities cannot own the same plot');
      claimed.add(i);
    }
  }
});
