import assert from 'node:assert/strict';
import test from 'node:test';
import { rolldown } from 'rolldown';
import { digest, fixtures } from './wreck-perf.fixture.mjs';

const bundle=await rolldown({input:new URL('../web/src/bake.ts',import.meta.url).pathname});
const {output}=await bundle.generate({format:'esm'});
const {bake}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));

test('damaged facade and room geometry stays byte-identical to 0.0.47 at every detail',()=>{
  const before={sha:'7882b3d5a895edc46cffae5368f643f6a29b83851070e78fb772685021af467b',bytes:41776704};
  assert.deepEqual(digest(bake,fixtures),before);
  assert.deepEqual(digest(bake,fixtures),before,'the caches must not change later builds');
});
