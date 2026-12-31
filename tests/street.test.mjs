import assert from 'node:assert/strict';
import test from 'node:test';
import { rolldown } from 'rolldown';

const b = await rolldown({ input: new URL('../web/src/street.ts', import.meta.url).pathname });
const { output } = await b.generate({ format: 'esm' });
const { carriageway, KERB, lampAt, writeStreets } = await import(`data:text/javascript;base64,${Buffer.from(output[0].code).toString('base64')}`);

test('raised pavements cover exactly what is not carriageway, for every kind of crossing', () => {
  for (let arms = 0; arms < 16; arms++) {
    const v = writeStreets((x, z) => (x === 0 && z === 0 ? (16 | arms) << 8 : 0), () => 0, 0, 0, 1);
    const tops = [];
    for (let k = 0; k < v.length; k += 18) if (v[k + 4] === 1) {
      const t = [0, 6, 12].map((o) => [v[k + o], v[k + o + 2]]);
      for (const o of [1, 7, 13]) assert.ok(Math.abs(v[k + o] - KERB) < 1e-6);
      tops.push(t);
    }
    const side = (a, c, p) => (c[0] - a[0]) * (p[1] - a[1]) - (c[1] - a[1]) * (p[0] - a[0]);
    for (let x = 0.11; x < 12; x += 0.23) for (let z = 0.07; z < 12; z += 0.23) {
      const n = tops.filter(([p, q, r]) => { const s = [side(p, q, [x, z]), side(q, r, [x, z]), side(r, p, [x, z])]; return s.every((e) => e > 0) || s.every((e) => e < 0); }).length;
      const c = 3.6 + 1.6 - 6, a = Math.abs(x - 6) - 5.2, d = Math.abs(z - 6) - 5.2;
      if (Math.abs(Math.hypot(a, d) - 1.6) < 0.03 && a < 0 && d < 0) continue;
      assert.equal(n, carriageway(16 | arms, x - 6, z - 6) ? 0 : 1, `arms ${arms} at ${x} ${z} ${c}`);
    }
  }
});

test('lamps stand on the pavement of straight streets and reach over the road', () => {
  let n = 0;
  for (let x = 0; x < 8; x++) for (let z = 0; z < 8; z++) for (let arms = 0; arms < 16; arms++) {
    const l = lampAt(16 | arms, x, z);
    if (!l) continue;
    n++;
    const dx = l.x - (x + 0.5) * 12, dz = l.z - (z + 0.5) * 12;
    assert.ok(!carriageway(16 | arms, dx, dz));
    assert.ok(carriageway(16 | arms, dx + Math.sin(l.yaw) * 1.5, dz + Math.cos(l.yaw) * 1.5));
  }
  assert.equal(n, 64);
});

test('bridge parapets leave connected exits open and disappear with the span', () => {
  const mesh = flags => writeStreets(() => flags << 8, () => 0.8, 0, 0, 1);
  assert.equal(mesh(128).length, 0);
  for (const mask of [5, 10, 3, 7, 15]) {
    const deck = mesh(128 | 16 | mask);
    const tall = [];
    for (let i=0; i<deck.length; i+=6) if (deck[i+1] > 1.8) {
      const [nx,nz] = [deck[i+3],deck[i+5]];
      if (nx) assert.notEqual(mask & 10, 10);
      if (nz) assert.notEqual(mask & 5, 5);
      if (nx || nz) {
        const bit = nx ? (deck[i] > 6 ? 2 : 8) : (deck[i+2] > 6 ? 4 : 1);
        assert.equal(bit & mask, 0);
      }
      tall.push(i);
    }
    const closed = [1,2,4,8].filter(bit=>!(bit & mask)).length;
    assert.equal(tall.length, closed * 12);
    assert.equal(deck.length - mesh(16 | mask).length, closed * 18 * 6);
  }
});
