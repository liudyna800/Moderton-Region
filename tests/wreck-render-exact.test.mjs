import assert from 'node:assert/strict';
import test from 'node:test';
import { rolldown } from 'rolldown';
import { digest, fixtures } from './wreck-perf.fixture.mjs';

const bundle=await rolldown({input:new URL('../web/src/bake.ts',import.meta.url).pathname});
const {output}=await bundle.generate({format:'esm'});
const {bake}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));

test('visual mesh snapshots are deterministic after local mounted facade trim changes',()=>{
  // 0.0.61 retains every previous triangle in the same order and adds only
  // mounted Metal/Glow decoration on intact original walls of legacy homes
  // and offices. The school and hospital fixtures remain byte-identical.
  const expected=[
    {sha:'2c9e43b9d2aab4e18e14c93a55affd25a2adc88c9668c34d202bcd7fa7fdce3b',bytes:2860608},
    {sha:'5befaf8ceabdb672b5383ac15a88e7563aada8c95eef05cbb8d9a631f489f864',bytes:12647040},
    {sha:'8db73bdde9703d1c2c7547247055214add1c8c3ded35e3014198dd92b02d38b2',bytes:7697088},
    {sha:'3718e7acf6e5d63dd330a109162274ef2f6d3c9a0ab54c1418e81ce9f97eab41',bytes:11409024},
    {sha:'1154d24c36c30a88a5127a8a2bbc48dba860f9898a611dfdc9c00e90c413812f',bytes:2786112},
    {sha:'bd005ebb081030e2b06a3a535a4a1a6bb754f60877e1c0e640e1c2e7912e51d2',bytes:4401024},
  ];
  for(let i=0;i<fixtures.length;i++)assert.deepEqual(digest(bake,[fixtures[i]]),expected[i]);
  const combined={sha:'44d2831f6b49f8749a029a3d200a21fe20541def1f76c8836f1d8f45117c99d5',bytes:41800896};
  assert.deepEqual(digest(bake,fixtures),combined,'the caches must not change later builds');
});
