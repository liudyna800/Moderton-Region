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
    if (!d[at + 1]) { at += 17; continue; }
    const total = d[at + 6] * 2 * d[at + 7] * 2 * d[at + 8], words = Math.ceil(total / 4);
    out.push({
      slot: d[at], kind: d[at + 2], style: d[at + 3], x: d[at + 4], z: d[at + 5], w: d[at + 6], d: d[at + 7], floors: d[at + 8], side: d[at + 9], seed: d[at + 10],
      y: f[at + 11], progress: 1, integrity: 1, handle: d[at + 14], modules: new Uint8Array(d.buffer, (at + 17) * 4, total).slice(), glass: new Uint8Array(total), scars: new Uint8Array(total),
    });
    at += 17 + words * 3;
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
  assert.deepEqual([...seen].filter(kind=>kind<30).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 22, 25, 26]);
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
      writeWreck(hit, copy, false);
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

test('rubbish at a broken edge drops to a floor that is there',()=>{
  let fell=0;
  for (const b of buildings.filter(b=>b.floors>2)) {
    const plain=Interior.of(b), y=2, layer=plain.layer;
    const c=Array.from({length:layer},(_,k)=>k).find(k=>k!==plain.stairs && plain.planned(k,y) && plain.planned(k,y-1) && [0,1,2,3].some(s=>{const n=plain.next(k,s);return n!==plain.stairs && plain.planned(n,y) && plain.planned(n,y-1);}));
    if (c===undefined) continue;
    const n=[0,1,2,3].map(s=>plain.next(c,s)).find(n=>n!==plain.stairs && plain.planned(n,y) && plain.planned(n,y-1));
    const modules=b.modules.slice();
    for (const f of [y-1,y]) modules[f*layer+n]=128;
    const i=new Interior({...b,modules}), [cx,cz]=i.centre(c), [nx,nz]=i.centre(n);
    assert.ok(i.land(c,y,cx,cz)>b.y+y*3-.4);
    const edge=i.land(c,y,cx+(nx-cx)*.49,cz+(nz-cz)*.49);
    if (edge<b.y+y*3-1) fell++;
    assert.ok(i.land(n,y,nx,nz)<b.y+y*3-1);
  }
  assert.ok(fell>0);
});

test('a room without its ceiling is lit by a neighbour, then by a temporary bulb',()=>{
  let borrowed=0, hung=0;
  for (const b of buildings.filter(b=>b.floors)) {
    const plain=Interior.of(b);
    for (let c=0;c<plain.layer;c++) if (plain.planned(c,0) && c!==plain.stairs) {
      const scars=b.scars.slice(), works=new Uint8Array(scars.length); scars[c]=3;
      const dark=new Interior({...b,scars}).lighting(c,0);
      if (dark.flags===72 && dark.lamp.some((v,k)=>v!==plain.centre(c)[k])) borrowed++;
      works[c]=8;
      const lit=new Interior({...b,scars,works}).lighting(c,0);
      assert.equal(lit.flags,72); assert.deepEqual([...lit.lamp],[...plain.centre(c)]); hung++;
    }
  }
  console.log('lit by a neighbour',borrowed,'of',hung);
  assert.ok(borrowed>hung*.8);
});

test('actual resident walks from front door up the stairs and back out during evacuation', async () => {
  const {Occupants}=await bundle('occupants.ts');
  const b=buildings.find(q=>q.floors>=4&&Interior.of(q)?.top>=2), i=Interior.of(b), g=new Occupants();
  const record=(phase,start,end,from)=>{const u=Uint32Array.of(123,2,0,b.slot+1,phase,start,end,0,2);new Float32Array(u.buffer)[7]=from;return u;};
  g.sync(b,record(1,0,100,0),0);
  const p=g.people.get(123), [x,z]=i.front();
  const [dx,dz]=[[0,-1],[1,0],[0,1],[-1,0]][b.side];
  assert.ok(Math.hypot(p.x-x-dx*.7,p.z-z-dz*.7)<0.0001);assert.equal(p.y,b.y);
  let rose=false, last=[p.x,p.y,p.z];
  for(let n=1;n<=100;n++){g.update(0,n);const q=[p.x,p.y,p.z];assert.ok(Math.hypot(...q.map((v,k)=>v-last[k]))<2);rose||=p.y>b.y+0.5;last=q;}
  assert.ok(rose);assert.ok(p.y>=b.y+3);
  g.sync(b,record(3,100,200,1),100);assert.deepEqual([p.x,p.y,p.z],last);
  for(let n=101;n<=200;n++){g.update(0,n);const q=[p.x,p.y,p.z];assert.ok(Math.hypot(...q.map((v,k)=>v-last[k]))<2);last=q;}
  assert.ok(Math.hypot(p.x-x-dx*.7,p.z-z-dz*.7)<0.0001);assert.ok(Math.abs(p.y-b.y)<0.0001);
});

test('the indoor renderer does not truncate a building roster with over 400 actual residents', async()=>{
 const {Occupants}=await bundle('occupants.ts'); const b=buildings.find(q=>q.floors>=4&&Interior.of(q)?.top>=2),g=new Occupants();
 const records=new Uint32Array(421*9);for(let n=0;n<421;n++){records.set([n+1,0,0,b.slot+1,0,0,0,0,0],n*9);}
 g.sync(b,records,0);assert.equal(g.people.size,421);assert.equal(g.count,421);assert.equal(new Set(Array.from({length:g.count},(_,i)=>g.words[i*7+4])).size,421);
});

test('domestic tasks use real kitchen, sink, shower and cleaning positions; doors open before an NPC crosses', async()=>{
 const {Occupants}=await bundle('occupants.ts');
 const homes=buildings.filter(b=>b.style<=2&&b.floors>0), found=new Set();
 let opened=0,held=0;
 for(const b of homes){
  const i=Interior.of(b);if(!i)continue;
  for(const s of i.spots())if(['cook','wash','bathe','clean','dishes','laundry','plants'].includes(s.use)){
   found.add(s.use);
   assert.ok(i.route({cell:i.entry,floor:0},s).length,'fixture reachable: '+s.use);
  }
  const target=i.spots().find(s=>s.use==='cook');if(!target)continue;
  const g=new Occupants(), data=Uint32Array.of(981,12,0,b.slot+1,1,0,400,0,target.floor);
  g.sync(b,data,0);const p=g.people.get(981);
  const leaves=g.doors,front=leaves.find(l=>l.front);
  assert.ok(front);
  for(let t=0;t<=400;t++){
   g.update(.1,t);g.swing(leaves,.1,null,new Set(),b.y);
   const gap=Math.hypot(p.x-front.x,p.z-front.z);
   if(gap<.12){assert.ok(front.open>.95,'front door fully open before crossing');opened++;}
   if(gap>.12&&gap<.7&&p.pose===14)held++;
  }
  // A resident cannot teleport from the kitchen to a new home activity.
  const before=[p.x,p.y,p.z];
  const changed=Uint32Array.of(981,15,0,b.slot+1,0,0,0,0,target.floor);
  g.sync(b,changed,401);assert.deepEqual([p.x,p.y,p.z],before);
  for(let t=402;t<=700;t++){const prev=[p.x,p.y,p.z];g.update(.1,t);assert.ok(Math.hypot(p.x-prev[0],p.y-prev[1],p.z-prev[2])<1.0);}
 }
 assert.deepEqual([...found].sort(),['bathe','clean','cook','dishes','laundry','plants','wash']);
 assert.ok(opened>0&&held>0);
});
