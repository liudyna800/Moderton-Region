import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {rolldown} from 'rolldown';
const b=await rolldown({input:'virtual:signals',plugins:[{name:'signal-test',resolveId(id){if(id==='virtual:signals')return id;},load(id){if(id==='virtual:signals')return ['street','signals','models'].map(f=>'export * from '+JSON.stringify(new URL('../web/src/'+f+'.ts',import.meta.url).pathname)).join(';');}}]});
const {output}=await b.generate({format:'esm'});
const s=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
test('signal phases match the Rust core and all approaches have safe clearance',async()=>{
  const rust=await readFile(new URL('../engine/src/signals.rs',import.meta.url),'utf8');
  for(const key of ['SIGNAL_CYCLE','NORTH_SOUTH_GREEN_END','NORTH_SOUTH_AMBER_END','EAST_WEST_GREEN_START','EAST_WEST_GREEN_END','EAST_WEST_AMBER_END','PEDESTRIAN_START','PEDESTRIAN_END']){
    assert.equal(s[key],Number(rust.match(new RegExp('pub const '+key+':u32=(\\d+);'))[1]),key);
  }
  for(let t=0;t<s.SIGNAL_CYCLE;t++){
    const a=s.vehicleSignal(t,false),b=s.vehicleSignal(t,true),p=s.pedestrianSignal(t);
    assert.ok(a==='red'||b==='red');assert.ok(p==='red'||a==='red'&&b==='red');
    assert.equal(s.signalPhase(t,25,27),s.signalPhase(t+s.SIGNAL_CYCLE,25,27));
  }
});
test('each T/cross junction approach has a signal pole on the pavement facing approaching traffic',()=>{
 for(const mask of [7,11,13,14,15]){
  const heads=s.signalsAt(mask|16,6,9);
  assert.equal(heads.length,mask===15?4:3);
  for(const h of heads){
   const x=h.x-6.5*12,z=h.z-9.5*12;
   assert.ok(Math.abs(x)<6&&Math.abs(z)<6);
   assert.ok(!s.carriageway(mask|16,x,z));
   assert.ok(Math.abs(Math.sin(h.yaw)*x+Math.cos(h.yaw)*z-5.65)<1e-6);
  }
 }
 for(const mask of [1,2,3,5,10,12])assert.deepEqual(s.signalsAt(mask|16,6,9),[]);
});
test('signal model contains distinct vehicle and pedestrian lenses',()=>{
 const m=s.trafficSignal(),slots=new Set(m.data.filter((_,i)=>i%8===6));
 for(const slot of [19,20,21,22,23])assert.ok(slots.has(slot));
 assert.ok(m.count/3<220);
});
