import assert from 'node:assert/strict';
import test from 'node:test';
import { rolldown } from 'rolldown';
import { digest, fixtures } from './wreck-perf.fixture.mjs';

const bundle=await rolldown({input:new URL('../web/src/bake.ts',import.meta.url).pathname});
const {output}=await bundle.generate({format:'esm'});
const {bake}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));

test('damaged meshes stay exact except the intentionally corrected absent classroom ceiling',()=>{
  // Five fixtures are byte-identical to the prior baseline. The school
  // fixture deliberately loses only the floating decorative geometry; its
  // new signature is covered by interior-surfaces57.test.mjs.
  const expected=[
    {sha:'9b4cb02cee1966c4aa091d873ff39738403c19787396191a42ab9e5afa3ebb28',bytes:2851392},
    {sha:'fb9508df76ecfd66c5a30d189c0f45af93de8bc3cd34aa18bf418e50bcaa2264',bytes:12639744},
    {sha:'049f0a8d16e12dc29421a5517073d279645da18989ee93a1cdc7ffd3b4396155',bytes:7672320},
    {sha:'a0431125fc086f5894c957f7224a6604b09863bb7acaac4181e8a89499d0f953',bytes:11409024},
    {sha:'13741d0edf0863832cba8555e325619c439d5bb60ffa945b777c11402784f6ae',bytes:2781888},
    {sha:'a99f47e37c1410f2428c6e48085f7f3e5e519139bd0bbd491f283552807c50d4',bytes:4401024},
  ];
  for(let i=0;i<fixtures.length;i++)assert.deepEqual(digest(bake,[fixtures[i]]),expected[i]);
  const combined={sha:'35e9cd2ca62d2db551e76ab3f27e3c07993ccbd0f8e5bebbd69072e2dffbdc3c',bytes:41755392};
  assert.deepEqual(digest(bake,fixtures),combined,'the caches must not change later builds');
});
