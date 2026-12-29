import assert from 'node:assert/strict';
import test from 'node:test';
import { rolldown } from 'rolldown';
import { digest, fixtures, damagedBuilding } from './wreck-perf.fixture.mjs';
import {createHash} from 'node:crypto';
import {withoutFarParapets} from './parapet-snapshot.fixture.mjs';

const bundle=await rolldown({input:'virtual:door-snapshots',plugins:[{name:'fixture',resolveId:id=>id==='virtual:door-snapshots'?id:null,load:id=>id==='virtual:door-snapshots'?['bake','interior'].map(f=>'export * from '+JSON.stringify(new URL('../web/src/'+f+'.ts',import.meta.url).pathname)).join(';'):null}]});
const {output}=await bundle.generate({format:'esm'});
const {bake,Interior}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));

// Only the flat opaque distant backing triangles are excluded. The digest
// below protects every other old near, far and interior triangle byte-for-byte.
function withoutFarBackings(bytes){
  const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),parts=[];
  for(let o=0;o<bytes.length;o+=96){
    if((d.getUint8(o+19)&31)!==4||(d.getUint32(o+16,true)&0xffffff)!==0x575d62||d.getInt8(o+13)!==0)
      parts.push(bytes.subarray(o,o+96));
  }
  return Buffer.concat(parts);
}

test('visual mesh snapshots are deterministic after local facade trim and closed far-parapet changes',t=>{
  // Concave floor outlines now use the same even/odd fill as local collision.
  // These snapshots include the intentionally changed surface triangles and omit
  // a decorative canopy only when its authored mounting face is absent.
  // 0.1.5: eliminate 62 phantom backing bays at originally open room/landing
  // boundaries. Coarse patch merging removes 28 triangles in total; independently
  // checked that the near/interior and all other far triangles remain identical.
  // 0.1.12: when an existing interior doorway is blocked, keep its wood
  // and jamb visible instead of filling it with a plain rectangular grid.
  // Check the actual new pictures first; then suppress just that visual
  // classification and verify every previous snapshot/digest below.
  const actual=[
    {sha:'d9a2fb25035d7fb728d41983427ad11f3b74616cf2cc14ef1a8260f658cd3816',bytes:2876928},
    {sha:'3e3c8188925bfae00c866434d6901277b6b590a081b9a3db8c649589baf1c632',bytes:12844800},
    {sha:'35cf5bd505ff86104094331a134bb004ded392a8f3224dd7c2aaa64ac87ca62a',bytes:7795776},
    {sha:'1a1e2d30ddefefd22841cb40937d60794588e78ee1c6befe25c2f32371b3c75a',bytes:11458176},
    {sha:'76913d09d2be789a19364baa773165448c86b943cb6b0c990bdb2ac86e21c3ad',bytes:2866944},
    {sha:'f1dfc50057f522c921f0eff073b01fefadacee47a9239975bffc243f81a0a9f7',bytes:4540224},
  ];
  for(let i=0;i<fixtures.length;i++)assert.deepEqual(digest(bake,[fixtures[i]]),actual[i]);
  const original=Interior.prototype.jammedLeaf;
  t.after(()=>{Interior.prototype.jammedLeaf=original;});
  Interior.prototype.jammedLeaf=()=>null;
  const expected=[
    {sha:'f82372605134472bf71e8f28fbac7f173d5ce2f926f556354d632b9c69b456bc',bytes:2861952},
    {sha:'efd95478cd133b1d554118f9a8dd6d53e767d9cafbcc4a9781f9ffe1226e15fa',bytes:12631296},
    {sha:'2e7d556ca4718e3888724d89729efe47d4122e11ecea79c6b49c05e40d45d7aa',bytes:7695744},
    {sha:'dea23c483dcf6590e1cea1594e71d46f4c801d46a96e1b91f60d04613e96090b',bytes:11398272},
    {sha:'58c64212eaa419e01118fa21a458a9a5b2612d9fdbe7c83cdd4e388c982ca78d',bytes:2780544},
    {sha:'a269351ca5eec6c8b42ce24b069886b4cbb2b1e258671cc181259a3784a648b7',bytes:4381824},
  ];
  for(let i=0;i<fixtures.length;i++)assert.deepEqual(digest(bake,[fixtures[i]]),expected[i]);
  const combined={sha:'47df90ace1f2bd1490bbe76f81e0f91d546829e4e2fbf03a5a078896af80048c',bytes:41749632};
  assert.deepEqual(digest(bake,fixtures),combined,'the caches must not change later builds');
  // Protect the new backing layout (excluding old parapet differences) and,
  // independently, all original geometry other than those two LOD features.
  const stable=createHash('sha256'),preserved=createHash('sha256');let bytes=0,preservedBytes=0;
  for(const fixture of fixtures){
    const b=damagedBuilding(...fixture),r=bake({id:1,b,shell:true,rooms:true});
    const far=withoutFarParapets(r.far,b);
    for(const data of [r.near,far,r.wreck]){stable.update(data);bytes+=data.length;}
    for(const data of [r.near,withoutFarBackings(far),r.wreck]){preserved.update(data);preservedBytes+=data.length;}
  }
  assert.equal(stable.digest('hex'),'654fb81393dd2af9c1dc4d9bdea56f09ba5e785d239401e4456ed1b85e98d682');
  assert.equal(bytes,41734272);
  // This digest was produced independently on the untouched 0.1.4 checkout.
  assert.equal(preserved.digest('hex'),'48ba20264eb86ec6d1d371c22930ef0b45ca5e712d377944a505e644a6efd420');
  assert.equal(preservedBytes,41703744);
});
