import assert from 'node:assert/strict';
import test from 'node:test';
import { rolldown } from 'rolldown';
import { digest, fixtures } from './wreck-perf.fixture.mjs';

const bundle=await rolldown({input:new URL('../web/src/bake.ts',import.meta.url).pathname});
const {output}=await bundle.generate({format:'esm'});
const {bake}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));

test('visual mesh snapshots are deterministic after local mounted facade trim changes',()=>{
  // Concave floor outlines now use the same even/odd fill as local collision.
  // These snapshots include the intentionally changed surface triangles and omit
  // a decorative canopy only when its authored mounting face is absent.
  const expected=[
    {sha:'d99064de062517799a0b5ff9033ccf281335e33df3f1f92430e1244ce75bf9c1',bytes:2862528},
    {sha:'d915673fcdcdfb3adb8ae99216feffd3f8e973d326e704d366ec7c2d0926a231',bytes:12630144},
    {sha:'6ce08ba5f93071fd31c2172d468cf714fbb30567436a40d59d27a5e8bb76e100',bytes:7694592},
    {sha:'0fa312c0600d17dcca2bb1d0b66e97265928a763ba0448e78b27b274ff9555c9',bytes:11396928},
    {sha:'890a6242605ac9c976be9922fe54390d3527b00a91a383f1d61dee8068d86612',bytes:2781120},
    {sha:'0c0df9245cf5eb59d7db32193e7222ee2ebf0381799202a0ddad85ce2c80cdef',bytes:4380864},
  ];
  for(let i=0;i<fixtures.length;i++)assert.deepEqual(digest(bake,[fixtures[i]]),expected[i]);
  const combined={sha:'61a7a178ed4003b392b52edea083557f6972927b1268d816cec52558cb6173fd',bytes:41746176};
  assert.deepEqual(digest(bake,fixtures),combined,'the caches must not change later builds');
});
