import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
globalThis.matchMedia=()=>({matches:false});
const base=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:occupants60',plugins:[{name:'fixture',resolveId(id){if(id==='virtual:occupants60')return id;},load(id){if(id==='virtual:occupants60')return ['renderer','occupants','interior'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',base).pathname)).join(';');}}]});
const {output}=await bundle.generate({format:'esm'});
const {Renderer,Occupants,Interior}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function building(){const w=3,d=2,floors=3,n=w*d*4*floors;return {slot:25,handle:26,kind:5,style:5,x:4,z:6,w,d,floors,side:0,seed:384,y:2,progress:1,integrity:1,hurt:false,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n)};}
function roster(b,ids){const list=new Uint32Array(ids.length*9);ids.forEach((id,k)=>list.set([id,2,0,b.slot+1,0,0,0,0,1],k*9));return list;}
test('same building revision retains actual resident, replaced slot clears actor identity, exited resident disappears',()=>{
 const b=building(),r=Object.assign(Object.create(Renderer.prototype),{buildings:new Map([[b.slot,b]]),occupantGroups:new Map(),focusSlot:-1,noOccupants:new Occupants(),rooms:new Map([[b.slot,{from:0}]])});
 r.syncOccupants(b.slot,roster(b,[101,102]),0);r.updateOccupants(0,0);const g=r.occupants,p=g.people.get(101);assert.ok(Interior.of(b).cellAt(p.x,p.z)>=0);assert.equal(g.count,2);
 const revised={...b,scars:b.scars.slice()};revised.scars[0]=1;r.buildings.set(b.slot,revised);r.syncOccupants(b.slot,roster(b,[101,102]),1);r.updateOccupants(0,1);assert.equal(g.people.get(101),p);
 const next={...b,handle:b.handle+0x100000,x:b.x+20,z:b.z+20};r.buildings.set(b.slot,next);r.syncOccupants(b.slot,roster(next,[101]),2);r.updateOccupants(0,2);const now=g.people.get(101),i=Interior.of(next);
 assert.ok(i.cellAt(now.x,now.z)>=0);assert.notEqual(now,p);assert.equal(g.people.size,1);assert.equal(g.count,1);assert.ok(!g.people.has(102));assert.equal(g.words[4],101);
 r.syncOccupants(b.slot,new Uint32Array(0),3);r.updateOccupants(0,3);assert.equal(r.occupantGroups.size,0);assert.equal(r.occupants.count,0);
});
