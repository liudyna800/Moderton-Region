import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { rolldown } from 'rolldown';
import { Simulation } from '../web/src/sim.ts';

const bundle = async (file) => {
  const b = await rolldown({ input: new URL(`../web/src/${file}`, import.meta.url).pathname });
  const { output } = await b.generate({ format: 'esm' });
  return import(`data:text/javascript;base64,${Buffer.from(output[0].code).toString('base64')}`);
};
const { Interior } = await bundle('interior.ts');
const wasm = await readFile(new URL('../web/wasm/engine.wasm', import.meta.url));

/** A town with at least one building of every kind, read the way the renderer reads it. */
async function town() {
  const sim = await Simulation.create(wasm, { size: 256, seed: 7, countries: 3, cities: 2, people: 1500 });
  sim.command([15, 0, 0]);
  for (let kind = 0; kind < 23; kind++) {
    let done = 0;
    for (let z = 2; z < 250 && done < 2; z += 5) for (let x = 2; x < 250 && done < 2; x += 5) if (sim.command([7, kind, x, z, -1, 1])) done++;
  }
  const d = sim.buildings(1e6).slice(), f = new Float32Array(d.buffer), out = [];
  for (let k = 0, at = 1; k < d[0]; k++) {
    if (!d[at + 1]) { at += 16; continue; }
    const total = d[at + 6] * 2 * d[at + 7] * 2 * d[at + 8], words = Math.ceil(total / 4);
    out.push({
      slot: d[at], kind: d[at + 2], style: d[at + 3], x: d[at + 4], z: d[at + 5], w: d[at + 6], d: d[at + 7], floors: d[at + 8], side: d[at + 9], seed: d[at + 10],
      y: f[at + 11], progress: 1, integrity: 1, handle: d[at + 14], modules: new Uint8Array(d.buffer, (at + 16) * 4, total).slice(), glass: new Uint8Array(total),
    });
    at += 16 + words * 2;
  }
  return out;
}
const buildings = await town();

test('every building of every kind can be walked from the door to each room', () => {
  const seen = new Set(), problems = new Map();
  const note = (b, what) => { const k = `${b.kind}: ${what}`; problems.set(k, (problems.get(k) ?? 0) + 1); };
  for (const b of buildings) {
    if (!b.floors) continue;
    seen.add(b.kind);
    const i = Interior.of(b);
    assert.ok(i, `kind ${b.kind} has no way in`);
    if (b.floors > 1) assert.ok(i.top > 0, `kind ${b.kind} has no stairs`);
    const [fx, fz] = i.front(), [dx, dz] = [[0, -1], [1, 0], [0, 1], [-1, 0]][b.side];
    for (let y = 0; y <= i.top; y++) for (let c = 0; c < i.layer; c++) {
      if (!i.planned(c, y) || c === i.stairs) continue;
      const way = i.route({ cell: i.entry, floor: 0 }, { cell: c, floor: y });
      if (!way.length) { note(b, 'no route'); continue; }
      let [x, z, h] = [fx + dx * 0.8, fz + dz * 0.8, b.y];
      const walk = [[fx, b.y, fz], ...way];
      out: for (const [tx, , tz] of walk) {
        const n = Math.max(1, Math.ceil(Math.hypot(tx - x, tz - z) / 0.08)), [sx, sz] = [(tx - x) / n, (tz - z) / n];
        for (let k = 0; k < n; k++) {
          const next = Interior.step([i], x + sx, z + sz, h, () => b.y);
          if (next === null) { note(b, `blocked in ${i.floor(y).rooms[i.floor(y).room[c]].kind}`); break out; }
          x += sx; z += sz; h = next;
        }
      }
      if (![...problems.keys()].some((k) => k.startsWith(`${b.kind}:`))) assert.ok(Math.abs(h - b.y - y * 3) < 0.05, `floor ${y} height ${h - b.y}`);
    }
  }
  assert.deepEqual([...problems], []);
  assert.deepEqual([...seen].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 22]);
});

test('rooms are furnished, fit the building and never change', () => {
  const expect = { 0: 'bedroom', 1: 'corridor', 2: 'corridor', 3: 'shop', 4: 'dining', 5: 'office', 6: 'machines', 10: 'control', 11: 'ward', 12: 'class', 14: 'cell', 16: 'boss', 17: 'bunks' };
  for (const b of buildings) {
    const i = Interior.of(b);
    if (!i) continue;
    const kinds = new Set();
    for (let y = 0; y < b.floors; y++) for (const r of i.floor(y).rooms) kinds.add(r.kind);
    if (expect[b.kind]) assert.ok(kinds.has(expect[b.kind]), `kind ${b.kind}: ${[...kinds]}`);
    assert.ok(i.spots().length > 0, `kind ${b.kind} has no places for people`);
    assert.deepEqual(new Interior({ ...b }).floor(0), i.floor(0));
  }
});

test('walls stop people and a destroyed floor cannot be stood on', () => {
  const b = buildings.find((q) => q.kind === 1), i = Interior.of(b);
  const wall = i.floor(0).solids[0];
  assert.equal(Interior.step([i], (wall.x0 + wall.x1) / 2, (wall.z0 + wall.z1) / 2, b.y, () => b.y), null);
  const hit = { ...b, modules: b.modules.slice() }, c = [...Array(i.layer).keys()].find((k) => i.planned(k, 1) && k !== i.stairs);
  hit.modules[i.layer + c] = 128;
  const [x, z] = i.centre(c), j = Interior.of(hit);
  assert.equal(Interior.step([j], x, z, b.y + 3, () => b.y), null);
  assert.equal(j.entry, i.entry);
});
