import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Simulation } from '../web/src/sim.ts';

const previous=await readFile(new URL('../assets/engine-aQfqe4IF.wasm',import.meta.url));
const current=await readFile(new URL('../web/wasm/engine.wasm',import.meta.url));
const options={size:128,seed:7,countries:1,cities:1,people:120};

for(const frontier of [false,true]) test(`0.0.98 ${frontier?'frontier':'populated'} save retains exact normalized bytes without roadworks`,async()=>{
  const config={...options,countries:frontier?0:1};
  const old=await Simulation.create(previous,config);
  if(frontier) {
    assert.equal(old.command([22]),1);
    const cell=old.command([24]);
    assert.ok(cell>=0);
    assert.equal(old.command([23,cell%old.size,Math.floor(cell/old.size),24]),0);
  }
  const saved=old.save();
  assert.equal(saved[4],frontier?0x1c:0x1b);
  // Compare against the preceding loader's normalizations as well as the
  // previous writer, so we do not accidentally claim a migration changed
  // a file that already normalized before this feature existed.
  assert.equal(old.load(saved),true);
  const normalized=old.save();
  const sim=await Simulation.create(current,{...options,countries:0});
  assert.equal(sim.load(saved),true);
  // The new diagnostics are strictly additive. All original world fields
  // and the previous normalized save bytes must still match exactly.
  const {watchdog,...world}=sim.describe(0,0);
  assert.deepEqual(watchdog,{tracked:0,stalled:0,localSteps:0,reroutes:0});
  assert.deepEqual(world,old.describe(0,0));
  assert.deepEqual(sim.save(),normalized);
  assert.equal(sim.save()[4],frontier?0x1c:0x1b);
});
