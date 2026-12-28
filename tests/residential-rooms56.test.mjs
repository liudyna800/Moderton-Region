import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const base=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:rooms56',plugins:[{name:'rooms56',resolveId(id){if(id==='virtual:rooms56')return id;},load(id){if(id==='virtual:rooms56')return ['occupants','interior'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',base).pathname)).join(';');}}]});
const {output}=await bundle.generate({format:'esm'});
const {Occupants,Interior}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function tower(side){const w=2,d=2,floors=18,n=w*d*4*floors;return {slot:25,handle:26,kind:40,style:2,x:4,z:6,w,d,floors,side,seed:384,y:2,progress:1,integrity:1,modules:new Uint8Array(n).fill(1),glass:new Uint8Array(n),scars:new Uint8Array(n),hurt:false};}
function actor(id,act,flat,floor){return [id,act,flat,26,0,0,0,0,floor]}
for(let side=0;side<4;side++)test('local residential defect preserves other floors and closes only the affected activity room, facing '+side,()=>{
 const b=tower(side),i=Interior.of(b),level=8,other=15;
 assert.equal(i.top,17);const flats=i.flats(),flat=1+flats.findIndex(f=>f[0]===level),upstairs=1+flats.findIndex(f=>f[0]===other);
 assert.ok(flat>0&&upstairs>0);const room=i.activityRoom(101,1,flat,level);assert.ok(room);
 const cell=room.cells.find(c=>i.room(c,level)?.unit>0);assert.ok(cell!==undefined);
 const list=new Uint32Array([...actor(101,1,flat,level),...actor(102,12,upstairs,other)]);
 const original=new Occupants();original.sync(b,list,0);
 const healthy=original.people.get(102).spot;assert.equal(healthy.floor,other);
 const damaged={...b,integrity:.99,hurt:true,scars:b.scars.slice()};damaged.scars[level*i.layer+cell]=2;
 const j=Interior.of(damaged);
 assert.equal(j.fit(cell,level),false);
 const candidate=j.activityRoom(101,1,flat,level);assert.ok(!candidate||candidate.cells.every(c=>j.fit(c,candidate.floor)));
 assert.deepEqual(j.activityRoom(102,12,upstairs,other),i.activityRoom(102,12,upstairs,other));
 assert.ok(j.fit(healthy.cell,healthy.floor));assert.ok(j.route({cell:j.entry,floor:0},{cell:healthy.cell,floor:healthy.floor}).length);
 const fresh=new Occupants();fresh.sync(damaged,list,0);
 for(const [id,p] of fresh.people){assert.ok(j.fit(p.spot.cell,p.spot.floor)||j.cellAt(p.spot.x,p.spot.z)<0,'no domestic activity in damaged room');if(id===101){const r=j.room(p.spot.cell,p.spot.floor);assert.ok(!r||r.unit<=0||r.unit===flats[flat-1][1]&&p.spot.floor===level);}}
 original.sync(damaged,list,1);assert.deepEqual(original.people.get(102).spot,healthy);assert.equal(original.people.size,2);
 assert.ok(original.people.get(101).spot.cell!==cell||original.people.get(101).pose===0,'no ongoing bed activity in closed room');
});
test('a missing landing is never treated as an intact stair connection',()=>{
 const b=tower(0),i=Interior.of(b),level=8,c=i.landing;
 const bad={...b,modules:b.modules.slice(),hurt:true};bad.modules[level*i.layer+c]=128;
 const j=Interior.of(bad),entry={cell:j.entry,floor:0};
 assert.equal(j.present(c,level),false);
 assert.ok(j.route(entry,{cell:j.landing,floor:level-1}).length);
 assert.deepEqual(j.route(entry,{cell:c,floor:level}),[]);
 assert.deepEqual(j.route(entry,{cell:j.landing,floor:level+1}),[]);
 assert.deepEqual(j.route({cell:c,floor:level},{cell:c,floor:level}),[]);
});
