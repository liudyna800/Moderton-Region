import assert from 'node:assert/strict';
import test from 'node:test';
import { rolldown } from 'rolldown';

const bundle = await rolldown({ input: new URL('../web/src/bake.ts', import.meta.url).pathname });
const { output } = await bundle.generate({ format: 'esm' });
const { bake } = await import('data:text/javascript;base64,' + Buffer.from(output[0].code).toString('base64'));

function building(style, side = 0, w = 2, d = 2, floors = 8, seed = 42) {
  const count = w * d * 4 * floors;
  return { slot: 17, handle: 17, kind: style, style, x: 6, z: 9, w, d, floors, side, seed, y: 2.4,
    progress: 1, integrity: 1, modules: new Uint8Array(count).fill(1), glass: new Uint8Array(count), scars: new Uint8Array(count) };
}

// Read actual uploaded vertex layout, not a parallel reconstruction of the generator.
function quads(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), out = [];
  for (let p = 0; p + 192 <= v.byteLength; p += 32) {
    const a = [];
    for (let i = 0; i < 6; i++) {
      const k = p + i * 32;
      a.push({ x: v.getFloat32(k, true), y: v.getFloat32(k + 4, true), z: v.getFloat32(k + 8, true),
        nx: v.getInt8(k + 12), ny: v.getInt8(k + 13), nz: v.getInt8(k + 14), flags: v.getInt8(k + 15),
        tag: v.getUint8(k + 19), color: v.getUint32(k + 16, true) & 0xffffff,
        u: v.getFloat32(k + 20, true), t: v.getFloat32(k + 24, true), packed: v.getUint32(k + 28, true) });
    }
    if (!['x','y','z'].every(k => a[0][k] === a[3][k] && a[2][k] === a[4][k])) continue;
    if (!a.every(k => k.tag === a[0].tag && k.nx === a[0].nx && k.ny === a[0].ny && k.nz === a[0].nz)) continue;
    out.push(a);
    p += 160;
  }
  return out;
}
const close = (a, b) => Math.abs(a-b) < .0001;
function facade(bytes, b) {
  const x0 = b.x*12+2.5, z0 = b.z*12+2.5, x1 = (b.x+b.w)*12-2.5, z1 = (b.z+b.d)*12-2.5;
  return quads(bytes).filter(a => {
    const k = a[0], m = k.tag & 31;
    return [0,7,8].includes(m) && !k.ny && (k.nx===127 && close(k.x,x1) || k.nx===-127 && close(k.x,x0) || k.nz===127 && close(k.z,z1) || k.nz===-127 && close(k.z,z0)) &&
      k.y >= b.y-.001 && a[2].y <= b.y+b.floors*3+.001;
  });
}
function panels(bytes, b) {
  const result = new Map();
  for (const a of facade(bytes,b)) {
    const k=a[0], l=a[2], axis=k.nx?'z':'x', origin=(k.nx?b.z:b.x)*12+2.5;
    const cells=(k.nx?b.d:b.w)*2, step=((k.nx?b.d:b.w)*12-5)/cells;
    const start=Math.round((Math.min(k[axis],l[axis])-origin)/step), end=Math.round((Math.max(k[axis],l[axis])-origin)/step);
    const y0=Math.round((k.y-b.y)/3), y1=Math.round((l.y-b.y)/3);
    assert.ok(close(k.t,y0)&&close(l.t,y1), 'one full vertical UV repeat per physical storey');
    assert.ok(close(Math.min(k.u,l.u),start)&&close(Math.max(k.u,l.u),end), 'one horizontal repeat per bay');
    for(let y=y0;y<y1;y++) for(let j=start;j<end;j++){
      const id=[k.nx,k.nz,y,j].join(',');
      assert.ok(!result.has(id), 'no duplicate facade bay: '+id);
      result.set(id,[k.tag,k.flags,k.color,k.packed]);
    }
  }
  return result;
}

test('near and far have the same window bays, floor height, materials and room colours on all four sides', () => {
  let near=0,far=0,bays=0,merged=0;
  for(const style of [0,1,2,3,4,5,6,11,12,15,16,25,26,27,28]) for(let side=0;side<4;side++){
    const b=building(style,side,2,3,style===0?2:8,31+side);
    const {near:n,far:f}=bake({id:1,b,shell:true,rooms:false});
    const nmap=panels(n,b), fmap=panels(f,b);
    assert.ok(nmap.size>0, 'expected facade windows');
    assert.deepEqual(fmap,nmap, 'style '+style+', side '+side);
    near+=n.length/96;far+=f.length/96;bays+=nmap.size;
    merged+=facade(f,b).filter(a=>a[2].t-a[0].t>1.01).length;
  }
  assert.ok(merged>0, 'vertical merging still works');
  assert.ok(far<near*.85, 'distant geometry remains lighter');
  console.log({bays,merged,nearTriangles:near,farTriangles:far});
});

test('the distant shell preserves wear and window states; a visible door has matching trim', () => {
  for(let side=0;side<4;side++){
    const b=building(1,side,2,3,5);
    // Pane state varies independently from storey. No destroyed modules in this fixture.
    for(let i=0;i<b.glass.length;i++) { b.glass[i]=(i%2?1:3)*85; b.modules[i]=1+(i%4)*2; }
    const {near,far}=bake({id:2,b,shell:true,rooms:false});
    const expected=panels(near,b);
    for(const v of expected.values()) if((v[3]>>>28&7)===7) v[3]=(v[3]&0x8fffffff)>>>0;
    assert.deepEqual(panels(far,b),expected);
    const door = bytes=>quads(bytes).filter(a=>a[0].tag===10 && close(a[0].y,b.y)&&close(a[2].y,b.y+2.3)&& (a[0].nx||a[0].nz));
    const a=door(near),f=door(far);
    assert.ok(a.length>0);
    assert.deepEqual(f,a);
  }
});
