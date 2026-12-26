import assert from 'node:assert/strict';
import test from 'node:test';
import { rolldown } from 'rolldown';

const bundle = await rolldown({ input: new URL('../web/src/wreck.ts', import.meta.url).pathname });
const { output } = await bundle.generate({ format: 'esm' });
const { tornPlate } = await import('data:text/javascript;base64,' + Buffer.from(output[0].code).toString('base64'));

function plate(seed, slab, width = 0) {
  const faces = [], rods = [];
  const writer = { lamp: null, quad(a,b,c,d,n,color,mat) {
    assert.ok([...a,...b,...c,...d,...n].every(Number.isFinite));
    if (mat === 21) faces.push([a,b,c,d]);
    if (mat === 6) rods.push([a,b,c,d]);
  }};
  const skin = { color: 0, mat: 21, normal: slab ? [0,1,0] : [0,0,-1], lamp: null };
  tornPlate(writer, (u,h,v) => [u,h,v], 4,3,.24,seed,skin,null,{color:0,mat:4,iron:0,ironMat:6},width);
  return { faces, rods };
}

test('breaches repeat by seed, close at seams and leave the fall zone open', () => {
  const sizes = new Set(), counts = new Set();
  for (let seed = 0; seed < 128; seed++) {
    for (const slab of [false,true]) {
      const { faces, rods } = plate(seed, slab);
      assert.deepEqual(plate(seed, slab), { faces, rods });
      sizes.add(faces.length);
      counts.add(rods.length);
      faces.forEach(([a,b,c,d], i) => {
        const next = faces[(i+1)%faces.length];
        assert.deepEqual(a,next[1]);
        assert.deepEqual(d,next[2]);
        assert.ok(Math.abs(c[0]) < 2 && Math.abs(c[1]) < 1.5);
        if (slab) assert.ok(Math.abs(c[0]) >= 1.12 || Math.abs(c[1]) >= .84);
      });
    }
  }
  assert.ok(sizes.size > 6 && counts.size > 6);
});

test('larger facade openings approach the edge without losing the rim', () => {
  const area = width => plate(42, false, width).faces.reduce((sum,[,,a,b]) => sum + (a[0]*b[1]-b[0]*a[1])/2,0);
  assert.ok(area(2) < area(9) && area(9) < area(15));
  assert.ok(area(15) > 9.6 && area(15) < 12);
});
