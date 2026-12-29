import assert from 'node:assert/strict';
import test from 'node:test';
import { rolldown } from 'rolldown';

const bundle = await rolldown({ input: new URL('../web/src/fleet.ts', import.meta.url).pathname });
const { output } = await bundle.generate({ format: 'esm' });
const { Fleet, serviceModels } = await import('data:text/javascript;base64,' + Buffer.from(output[0].code).toString('base64'));
const models = serviceModels(), names = ['engine', 'ambulance', 'ambulance', 'patrol', 'excavator', 'lorry', 'skid', 'flatbed', 'crewvan', 'hearse', 'cranetruck', 'crewvan'];
// These correspond to the simulation's conservative service-car dimensions.
const length = [4.2, 2.7, 2.7, 2.7, 2.2, 4.2, 1.9, 4.2, 2.7, 2.7, 4.2, 2.7], width = 1.23;
const corners = (model, x, y, z, yaw, w, h, l, pitch) => {
  const all = [];
  for (let k = 0; k < model.data.length; k += 8) {
    // Same scale/pitch/yaw order as PROP_VS, not just an AABB of the static mesh.
    let a = model.data[k] * w, b = model.data[k+1] * h, c = model.data[k+2] * l;
    [b,c] = [b*Math.cos(pitch)-c*Math.sin(pitch), b*Math.sin(pitch)+c*Math.cos(pitch)];
    all.push([x+a*Math.cos(yaw)+c*Math.sin(yaw), y+b, z-a*Math.sin(yaw)+c*Math.cos(yaw)]);
  }
  return all;
};
test('the complete service vehicle chassis and mirrors match its collision footprint', () => {
  for (let duty = 0; duty < names.length; duty++) for (const [x, y, z] of corners(models[names[duty]], 0, 0, 0, 0, 1, 1, 1, 0)) {
    assert.ok(Math.abs(x) <= width + 1e-5, names[duty] + ' width ' + x);
    assert.ok(Math.abs(z) <= length[duty] + 1e-5, names[duty] + ' length ' + z);
    assert.ok(y >= -1e-5, names[duty] + ' wheel below model zero ' + y);
  }
});
test('moving service vehicles stow articulated tools, including during turns', () => {
  for (const yaw of [0, Math.PI/4, Math.PI/2, Math.PI, -Math.PI/2]) for (const phase of [0, 2, 3]) for (let duty = 0; duty < names.length; duty++) {
    const fleet = new Fleet(new Map());
    fleet.apply(new Float32Array([100, 100, yaw, duty, phase, 0, 20, 0, 0, 101, 103, 0]));
    const batches = fleet.instances(() => 0, 1, 10);
    assert.ok(batches.has(names[duty]));
    assert.ok(!batches.has('craneFeet'), 'moving crane has deployed feet');
    for (const [name, list] of batches) {
      assert.ok(models[name], 'unknown model ' + name);
      for (let i = 0; i < list.length; i += 12) for (const [x, , z] of corners(models[name], ...list.slice(i,i+8))) {
        const a = (x-100)*Math.cos(yaw) - (z-100)*Math.sin(yaw);
        const b = (x-100)*Math.sin(yaw) + (z-100)*Math.cos(yaw);
        assert.ok(Math.abs(a) <= width + 1e-5, `${names[duty]} / ${name}: transport width ${a}`);
        assert.ok(Math.abs(b) <= length[duty] + 1e-5, `${names[duty]} / ${name}: transport length ${b}`);
      }
    }
  }
});
test('crane rests on visible supports only when it is working', () => {
  const fleet = new Fleet(new Map());
  fleet.apply(new Float32Array([100,100,0,10,1,1,20,0,0,100,104,0]));
  const batches = fleet.instances(() => 0, 1, 10);
  const feet = batches.get('craneFeet');
  assert.ok(feet?.length === 12);
  for (const [x, , z] of corners(models.craneFeet,...feet.slice(0,8))) {
    assert.ok(Math.abs(x-100) <= width+1e-5); assert.ok(Math.abs(z-100) <= length[10]+1e-5);
  }
});
