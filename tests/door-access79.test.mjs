import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
globalThis.matchMedia=()=>({matches:false});
const base=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:access',plugins:[{name:'fixture',resolveId(id){if(id==='virtual:access')return id;},load(id){if(id==='virtual:access')return ['engine','interior'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',base).pathname)).join(';');}}]});
const {output}=await bundle.generate({format:'esm'});
const {ModertonEngine,Interior}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function building(handle,style=1){
 const w=2,d=2,floors=3,n=w*d*4*floors;return {slot:12,handle,kind:style,style,x:4,z:6,w,d,floors,side:0,seed:384,y:2,progress:1,integrity:1,hurt:false,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};
}
function engine(keys,flags=0){
 const f=new Uint8Array(20);f[12]=flags;
 return Object.assign(Object.create(ModertonEngine.prototype),{keys,body:{y:2},renderer:{shut:new Set(),flags:f,occupants:{place:-1}}});
}
test('keys to a demolished home do not open a replacement apartment in its recycled slot',()=>{
 const old=0x100000+12,newId=0x200000+12,i=Interior.of(building(newId));
 const [floor,unit]=i.flatUnit(1);assert.equal(floor,0);
 const l=i.leaves(0,0).find(l=>!l.front&&l.unit===unit);assert.ok(l);l.open=0;
 const e=engine({home:old,flat:1,job:0});e.bars([i]);
 assert.equal(e.renderer.shut.has(l),true,'recycled slot does not inherit home key');
 e.keys.home=newId;e.bars([i]);assert.equal(e.renderer.shut.has(l),false,'current home owner keeps key rights');
});
test('keys to an obsolete workplace do not unlock a new closed shop in the same slot',()=>{
 const old=0x100000+12,newId=0x200000+12,i=Interior.of(building(newId,5));
 const l=i.leaves(0,0).find(l=>l.front);assert.ok(l);l.open=0;
 const e=engine({home:0,flat:0,job:old},8);e.bars([i]);
 assert.equal(e.renderer.shut.has(l),true,'replacement venue is closed to unauthorised residents');
 e.keys.job=newId;e.bars([i]);assert.equal(e.renderer.shut.has(l),false,'current employee retains access');
});
