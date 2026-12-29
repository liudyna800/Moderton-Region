import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import {rolldown} from 'rolldown';
const base=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:props82',plugins:[{name:'fixture',resolveId(id){if(id==='virtual:props82')return id;},load(id){if(id==='virtual:props82')return ['occupants','mesh'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',base).pathname)).join(';');}}]});
const {output}=await bundle.generate({format:'esm'});
const {Occupants,MeshWriter}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
test('ordinary task props reject non-prop activities and off-screen floors before room checks, preserving every mesh byte',()=>{
 const task=[12,13,14,15,16,17,19,20];
 const uses={12:'cook',13:'wash',14:'bathe',15:'clean',16:'dishes',17:'read',19:'laundry',20:'plants'};
 const groups=[],eye=[0,2,0];let visits=0,expectedChecks=0;
 for(let slot=0;slot<50;slot++){
  const p=new Occupants();p.inside={b:{slot},requiresFit:act=>{visits++;return act===2||act===6||act>=12;},fit:(c,y)=>(c+y)%11!==4};
  for(let j=0;j<108;j++){
   const id=slot*108+j,act=id%12===0?task[Math.floor(id/12)%8]:[0,1,2,3,4,5,6,7,11,18,21,22,23][id%13],floor=id%5;
   const spot={floor,cell:id%16,use:uses[act]??'sit',seated:act===17};
   const person={act,spot,x:(id%7)*3,y:floor*3,z:id%17,heading:id/13,info:id*983,path:id%19===0?[[]]:[],journey:{phase:id%23===0?1:0},unplaced:id%97===0,routeBlocked:id%59===0};
   p.people.set(id,person);
   if(task.includes(act)&&!person.routeBlocked&&!person.unplaced&&!person.journey.phase&&!person.path.length&&floor<=2&&Math.hypot(person.x,person.y-2,person.z)<=14)expectedChecks++;
  }
  groups.push(p);
 }
 const m=new MeshWriter();
 for(const p of groups)p.writeTaskProps(m,0,2,eye,0);
 // Known byte-identical output from the unmodified 0.0.81 writer,
 // covering all eight activities and inactive/out-of-view residents.
 assert.equal(m.count,7470);
 assert.equal(createHash('sha256').update(m.data()).digest('hex'),'2557adebabd326a68cea19a04182cf5bdef3976f91597cb6aa75432313bed975');
 assert.equal(visits,expectedChecks);
 assert.ok(visits>0&&visits<250);
 assert.equal(m.move,null);assert.equal(m.lamp,null);assert.equal(m.flags,0);
});
