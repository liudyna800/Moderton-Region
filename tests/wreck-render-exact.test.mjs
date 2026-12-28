import assert from 'node:assert/strict';
import test from 'node:test';
import { rolldown } from 'rolldown';
import { digest, fixtures, damagedBuilding } from './wreck-perf.fixture.mjs';
import {createHash} from 'node:crypto';
import {withoutFarParapets} from './parapet-snapshot.fixture.mjs';

const bundle=await rolldown({input:new URL('../web/src/bake.ts',import.meta.url).pathname});
const {output}=await bundle.generate({format:'esm'});
const {bake}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));

test('visual mesh snapshots are deterministic after local facade trim and closed far-parapet changes',()=>{
  // Concave floor outlines now use the same even/odd fill as local collision.
  // These snapshots include the intentionally changed surface triangles and omit
  // a decorative canopy only when its authored mounting face is absent.
  const expected=[
    {sha:'d99064de062517799a0b5ff9033ccf281335e33df3f1f92430e1244ce75bf9c1',bytes:2862528},
    {sha:'d52df0742515d70bd28eef7880c1fb388d91c95d543348659591c3fbc8dae148',bytes:12631680},
    {sha:'c474389675cff7184296b8ee64f41437f08ab4d104c8bbd08e6d89b844e2a617',bytes:7696128},
    {sha:'02359b4f5ff203b83e1e73301bc954a9841a9e5391c5c30ffd6e16b909aaa9e1',bytes:11398464},
    {sha:'890a6242605ac9c976be9922fe54390d3527b00a91a383f1d61dee8068d86612',bytes:2781120},
    {sha:'fb6c994780b034bded9db4e3d26e862718d2d6eeb9948b85b729217e3fc4d310',bytes:4382400},
  ];
  for(let i=0;i<fixtures.length;i++)assert.deepEqual(digest(bake,[fixtures[i]]),expected[i]);
  const combined={sha:'2c135193cb37a3e1b1fbf66a099e7a7549e2a70f56dabc75fed33cf8a3c252ca',bytes:41752320};
  assert.deepEqual(digest(bake,fixtures),combined,'the caches must not change later builds');
  // Keep the original 0.0.71 byte digest of all near and interior geometry
  // and far geometry excluding only the old parapet triangles.
  const stable=createHash('sha256');let bytes=0;
  for(const fixture of fixtures){
    const b=damagedBuilding(...fixture),r=bake({id:1,b,shell:true,rooms:true});
    for(const data of [r.near,withoutFarParapets(r.far,b),r.wreck]){stable.update(data);bytes+=data.length;}
  }
  assert.equal(stable.digest('hex'),'3bb7efd5dce7dc17af62fa7d6edd5b19abd0f6604b11a1877c097d89f25a652e');
  assert.equal(bytes,41736960);
});
