import assert from 'node:assert/strict';
import test from 'node:test';
import { rolldown } from 'rolldown';
import { digest, fixtures } from './wreck-perf.fixture.mjs';

const bundle=await rolldown({input:new URL('../web/src/bake.ts',import.meta.url).pathname});
const {output}=await bundle.generate({format:'esm'});
const {bake}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));

test('damaged meshes are deterministic after corrected local facade and loose-prop placement',()=>{
  // 0.0.59 intentionally changes exposed-room props and distant interior
  // backing; source-independent support and facade invariants are tested
  // separately by the new exposed-room and facade-condition fixtures.
  const expected=[
    {sha:'a5140b51cca8ba425ba28f6405a99530995e3fd9c6a044b0f9e081b10dee7529',bytes:2846784},
    {sha:'39bac62c1deec2c64f93c927ece44f33ba2a3df5025adb27b38d1abf5363e07c',bytes:12633984},
    {sha:'2623108b06d73a080a5dfeb67b836df8f57fd465e321dbfbd6901ef95246c0f8',bytes:7685568},
    {sha:'3718e7acf6e5d63dd330a109162274ef2f6d3c9a0ab54c1418e81ce9f97eab41',bytes:11409024},
    {sha:'bdc728579f456c3ddc47c02464fc315c2ee3c5db793333b82b3db3b9b22fab20',bytes:2761920},
    {sha:'bd005ebb081030e2b06a3a535a4a1a6bb754f60877e1c0e640e1c2e7912e51d2',bytes:4401024},
  ];
  for(let i=0;i<fixtures.length;i++)assert.deepEqual(digest(bake,[fixtures[i]]),expected[i]);
  const combined={sha:'83ce372a84b8eec99edf7ebf82b7d89de0bec3d8039920b9aead148c8cce1d76',bytes:41738304};
  assert.deepEqual(digest(bake,fixtures),combined,'the caches must not change later builds');
});
