import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { Simulation } from '../web/src/sim.ts';

const wasm = await readFile(new URL('../web/wasm/engine.wasm', import.meta.url));
const world = () => Simulation.create(wasm,{size:128,seed:7,countries:0,cities:0,people:0});
const launch = [26,600,100,600,600,2,420];
function point(sim,id) {
  const u = sim.snapshot({x:600,z:600,dx:0,dz:0,near:100,far:3000,follow:0,limit:1000});
  const f = new Float32Array(u.buffer,u.byteOffset,u.length);
  for (let k=0, i=32+6*(u[4]+u[5]+u[6]+u[7]); k<u[8]; k++,i+=8)
    if(u[i+7]===id) return Array.from(f.slice(i+3,i+6));
  return null;
}

test('manual control affects only one drone, brakes and returns to the original destination',async()=>{
  const sim=await world();
  const auto=sim.command([10,0,...launch.slice(1),-1]);
  const id=sim.command(launch);
  assert.ok(id>0);
  assert.equal(sim.command(launch),0);
  assert.equal(sim.command([27,auto,1,1,0]),0);
  assert.equal(sim.command([27,id,1,1,0]),1);
  sim.step(10);
  const [x,y,z]=point(sim,id);
  assert.ok(x>600 && y>100 && z===600 && Math.hypot(x-600,y-100)<51);
  assert.ok(point(sim,auto)[2]<600);
  sim.command([27,id,0,0,0]);
  sim.step(40);
  const hover=point(sim,id);
  sim.step(10);
  assert.ok(Math.abs(point(sim,id)[0]-hover[0])<0.01);
  assert.equal(sim.command([28,id]),1);
  assert.equal(sim.command([27,id,1,0,0]),0);
  sim.step(12);
  assert.ok(point(sim,id)[2]<600);
});

test('loading clears live inputs and a collision frees the pilot slot',async()=>{
  const sim=await world();
  assert.equal(sim.command([26,-5,...launch.slice(2)]),0);
  const id=sim.command(launch);
  sim.command([27,id,1,0,0]);
  assert.ok(sim.load(sim.save()));
  assert.equal(sim.command([27,id,0,1,0]),0);
  sim.step(5);
  assert.ok(point(sim,id)[2]<600);
  const next=sim.command(launch);
  assert.ok(next>0);
  sim.command([27,next,0,-1,0]);
  sim.step(40);
  assert.equal(point(sim,next),null);
  assert.ok(sim.command(launch)>0);
});
