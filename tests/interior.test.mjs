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
  for (let kind = 0; kind < 27; kind++) {
    let done = 0;
    for (let z = 2; z < 250 && done < 2; z += 5) for (let x = 2; x < 250 && done < 2; x += 5) if (sim.command([7, kind, x, z, -1, 1])) done++;
  }
  const d = sim.buildings(1e6).slice(), f = new Float32Array(d.buffer), out = [];
  for (let k = 0, at = 1; k < d[0]; k++) {
    if (!d[at + 1]) { at += 16; continue; }
    const total = d[at + 6] * 2 * d[at + 7] * 2 * d[at + 8], words = Math.ceil(total / 4);
    out.push({
      slot: d[at], kind: d[at + 2], style: d[at + 3], x: d[at + 4], z: d[at + 5], w: d[at + 6], d: d[at + 7], floors: d[at + 8], side: d[at + 9], seed: d[at + 10],
      y: f[at + 11], progress: 1, integrity: 1, handle: d[at + 14], modules: new Uint8Array(d.buffer, (at + 16) * 4, total).slice(), glass: new Uint8Array(total), scars: new Uint8Array(total),
    });
    at += 16 + words * 3;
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
  assert.deepEqual([...seen].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 22, 25, 26]);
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

test('furniture never cuts into walls, doors, windows or other furniture', () => {
  const bad = new Map(), kinds = new Set();
  let items = 0;
  for (const b of buildings) {
    const i = Interior.of(b);
    if (!i || kinds.has(`${b.kind}/${b.side}/${b.seed % 5}`)) continue;
    kinds.add(`${b.kind}/${b.side}/${b.seed % 5}`);
    for (let y = 0; y < Math.min(3, b.floors); y++) {
      const f = i.floor(y), cells = new Map();
      for (const p of f.pieces) if (p.y1 > b.y + y * 3 + 0.05) (cells.get(p.cell) ?? cells.set(p.cell, []).get(p.cell)).push(p);
      for (const [c, list] of cells) {
        const own = list.filter((p) => p.item);
        items += new Set(own.map((p) => p.item)).size;
        for (const p of own) for (const q of list) {
          if (q.item === p.item) continue;
          const o = Math.min(Math.min(p.x1, q.x1) - Math.max(p.x0, q.x0), Math.min(p.y1, q.y1) - Math.max(p.y0, q.y0), Math.min(p.z1, q.z1) - Math.max(p.z0, q.z0));
          if (o > 0.015) bad.set(`${b.kind} ${f.rooms[f.room[c]].kind}`, o);
        }
        for (const w of f.panes) if (w.cell === c && w.type === 0) {
          const [cx, cz] = i.centre(c), [dx, dz] = [[0, -1], [1, 0], [0, 1], [-1, 0]][w.side];
          for (const p of own) {
            const u = dx ? p.z1 - p.z0 : p.x1 - p.x0, near = dx ? i.sx / 2 - Math.max(dx * (p.x0 - cx), dx * (p.x1 - cx)) : i.sz / 2 - Math.max(dz * (p.z0 - cz), dz * (p.z1 - cz));
            if (near < 0.45 && u > 0.6 && p.y1 > b.y + y * 3 + 1.35) bad.set(`${b.kind} ${f.rooms[f.room[c]].kind} window`, p.y1 - b.y - y * 3);
          }
        }
      }
    }
  }
  assert.deepEqual([...bad], []);
  assert.ok(items > 500, `${items} pieces of furniture`);
});

test('stairs never cross a window and the facade knows the rooms behind it', () => {
  let stairs = 0, seen = 0;
  for (const b of buildings.slice(0, 80)) {
    const i = Interior.of(b);
    if (!i) continue;
    for (let y = 0; y < b.floors; y++) {
      const f = i.floor(y);
      for (const p of f.panes) {
        assert.ok(!i.blank(p.cell, y), `${b.kind} floor ${y}`);
        const v = i.behind(p.cell, y, p.side);
        assert.ok(v > 0 && v < 65536);
        seen++;
      }
      stairs += i.stairs >= 0 ? 1 : 0;
    }
  }
  assert.ok(stairs > 20 && seen > 500);
});

test('a hit throws furniture about inside its room, tears walls and shows the rooms behind them', async () => {
  const { MeshWriter } = await bundle('mesh.ts'), { writeBuilding, writeWreck } = await bundle('buildings.ts');
  const kinds = new Set();
  for (const b of buildings) {
    if (!b.floors || kinds.has(b.kind)) continue;
    kinds.add(b.kind);
    const calm = new MeshWriter(), hit = new MeshWriter(), i = Interior.of(b);
    writeBuilding(calm, b, false);
    const all = b.modules.map((v) => (v & 1 ? 1 : 0));
    for (const [name, scar, glass] of [['near', 3, 0xaa], ['direct', 0xff, 0xaa], ['light', 1, 0x55]]) {
      hit.reset();
      const copy = { ...b, mesh: undefined, scars: all.map((v) => v * scar), glass: all.map((v) => v * glass) };
      writeBuilding(hit, copy, false);
      // The renderer batches exposed rooms separately from the facade.
      if (scar > 1) writeWreck(hit, copy, false);
      const d = hit.data().slice(), f = new Float32Array(d.buffer);
      for (let k = 0; k < f.length; k += 8) for (const o of [0, 1, 2]) assert.ok(Number.isFinite(f[k + o]), `${b.kind} ${name}`);
      if (scar > 1) assert.ok(hit.count > calm.count, `${b.kind} ${name}: rooms are visible`);
      const room = new MeshWriter(), inside = Interior.of(copy);
      inside.write(room, 0, b.floors - 1);
      const g = new Float32Array(room.data().slice().buffer), e = 0.35;
      for (let k = 0; k < g.length; k += 8) {
        assert.ok(g[k] > i.x0 - e && g[k] < i.x0 + i.nx * i.sx + e && g[k + 2] > i.z0 - e && g[k + 2] < i.z0 + i.nz * i.sz + e, `${b.kind} ${name}: stays inside`);
        assert.ok(g[k + 1] > b.y - 0.4 && g[k + 1] < b.y + b.floors * 3 + 0.4, `${b.kind} ${name}: height ${g[k + 1] - b.y}`);
      }
    }
  }
  assert.ok(kinds.size > 15);
});

test('vents stay on the torn facade, nearby frames disappear and distant cracks remain', async () => {
  const { fireVents } = await bundle('buildings.ts');
  const base = buildings.find(b => b.kind === 1 && b.floors >= 3);
  const b = { ...base, scars: base.scars.slice(), glass: base.glass.slice() };
  const inside = Interior.of(b);
  const cell = Array.from({ length: inside.nx }, (_, c) => c).find(c => inside.present(c, 1));
  const index = inside.nx * inside.nz + cell;
  b.scars[index] = 3 | 4;
  b.glass[index] = 2;
  const [x,z] = inside.centre(cell);
  const [vent] = fireVents(b);
  assert.ok(Math.abs(vent[0]-x) < .01 && vent[2] < z - inside.sz/2);
  assert.ok(inside.charred(cell, 1));
  b.scars[index] = 3;
  assert.ok(inside.blown(cell, 1, 0));
  b.scars[index] = 1;
  b.glass[index] = 1;
  assert.ok(!inside.blown(cell, 1, 0));
});

test('a fallen outer wall never turns adjacent rooms into facades', async () => {
  const { MeshWriter } = await bundle('mesh.ts'), { writeBuilding } = await bundle('buildings.ts');
  const base = buildings.find(b => b.kind === 1 && b.floors >= 3);
  const b = { ...base, modules: base.modules.slice(), scars: base.scars.slice() };
  const nx = b.w*2, layer = nx*b.d*2, k = layer*(b.floors-1)+1;
  b.modules[k] = 127;
  b.scars[k] = 7;
  const interior = Interior.of(b);
  assert.ok(interior.breached(1, b.floors-1, 0));
  assert.ok(!interior.breached(0, b.floors-1, 1));
  const mesh = new MeshWriter();
  writeBuilding(mesh,b,false);
  const data = mesh.data().slice(), vertices = new Float32Array(data.buffer);
  let roof = false;
  for (let i=0; i<data.length; i+=32) {
    assert.notEqual(data[i+19], 21, 'no new torn facade on an interior wall');
    if (data[i+19] === 1 && Math.abs(vertices[i/4+1] - (b.y + b.floors*3)) < .001) roof = true;
  }
  assert.ok(roof);
});

test('lost support bows, then breaks spans without deleting rooms', () => {
  const base=buildings.find(b=>b.kind===1 && b.floors>=3);
  const plan=Interior.of(base), n=plan.layer;
  const c=[0,plan.nx-1].find(c=>c!==plan.stairs && plan.present(c,1));
  const [x,z]=plan.centre(c);
  const damaged=(width,wear,scar)=>{
    const b={...base,modules:base.modules.slice(),scars:base.scars.slice()};
    b.modules[c]=1 | wear<<1 | width<<3;
    b.scars[c]=scar;
    return Interior.of(b);
  };
  const weak=damaged(9,3,7);
  assert.equal(weak.slab(c,1),1);
  assert.ok(weak.support(x,z,base.y+3)<base.y+3);
  const lost=damaged(15,3,7);
  assert.equal(lost.slab(c,1),2);
  assert.ok(lost.present(c,1));
  assert.equal(lost.support(x,z,base.y+3),base.y);
  assert.equal(lost.support(x+plan.sx*.499,z,base.y+3),base.y+3);
  assert.equal(lost.slab(c,0),0);
  assert.equal(plan.slab(c,1),0);
  const modules=base.modules.slice(),scars=base.scars.slice();
  const top=(base.floors-1)*n+c;
  modules[top]=127; scars[top]=7;
  const roof=Interior.of({...base,modules,scars});
  assert.equal(roof.slab(c,base.floors),2);
  assert.ok(roof.floor(base.floors-1).tears.some(t=>t.side===-2 && t.cell===c));
});

test('a partition and its reverse share the same failure mode',()=>{
  const base=buildings.find(b=>b.kind===1 && b.floors>=3);
  const seen=new Set();
  for(let seed=0;seed<40;seed++){
    const i=Interior.of({...base,seed,scars:base.modules.map(m=>m&1?71:0)});
    const state=i.wallDamage(0,0,1);
    assert.equal(state,i.wallDamage(1,0,3));
    seen.add(state);
  }
  assert.deepEqual(seen,new Set(['bow','tear','fall']));
});
