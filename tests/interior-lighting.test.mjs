import assert from 'node:assert/strict';
import test from 'node:test';
import { rolldown } from 'rolldown';

const bundle = await rolldown({ input: new URL('../web/src/shaders.ts', import.meta.url).pathname });
const { output } = await bundle.generate({ format: 'esm' });
const { BUILDING_FS } = await import('data:text/javascript;base64,' + Buffer.from(output[0].code).toString('base64'));

test('interior ambient cannot change when only the damage/fixture flag changes', () => {
  const start = BUILDING_FS.indexOf('if(v_mat>=12&&v_mat<19)');
  const end = BUILDING_FS.indexOf('if(v_mat==0||v_mat==7||v_mat==8)', start);
  assert.ok(start >= 0 && end > start);
  const branch = BUILDING_FS.slice(start, end);
  const ambient = branch.slice(branch.indexOf('vec3 l='), branch.indexOf('bool on='));
  assert.match(ambient, /mix\(u_groundCol,u_skyCol/);
  // Damage metadata describes a missing fixture, not outdoor exposure. Neither
  // the base ambient nor pre-lamp additions may branch on that metadata.
  assert.doesNotMatch(ambient, /\bv_dmg\b/);
  assert.doesNotMatch(ambient, /\bu_sunCol\b/);
  // Actual room power, occupancy and missing-fixture protection must remain.
  assert.match(branch, /bool on=power&&roomLamp\(/);
  assert.match(branch, /on&&\(v_dmg&72\)!=8/);
});
