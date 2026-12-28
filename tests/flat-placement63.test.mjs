import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:flat-placement63',plugins:[{name:'flat-placement63',resolveId:id=>id==='virtual:flat-placement63'?id:null,load:id=>id==='virtual:flat-placement63'?['interior','occupants','math'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';'):null}]});
const {output}=await bundle.generate({format:'esm'});
const {Interior,Occupants,hash}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
function building(kind,style,w,d,floors,notch=false){
 const nx=w*2,nz=d*2,layer=nx*nz,seed=[...Array(100).keys()].find(v=>(hash(v)%3===0)===notch);
 const modules=new Uint8Array(layer*floors).fill(1);
 if(notch)for(let y=0;y<floors;y++)for(let z=nz/2;z<nz;z++)for(let x=nx/2;x<nx;x++)modules[y*layer+z*nx+x]=0;
 return {slot:17,handle:18,kind,style,x:4,z:6,w,d,floors,side:0,seed,y:2,progress:1,integrity:1,modules,glass:new Uint8Array(modules.length),scars:new Uint8Array(modules.length)};
}
function roster(b,floors,phase=0){
 const per=b.w*b.d,ids=floors.flatMap(floor=>Array.from({length:per},(_,k)=>({floor,flat:floor*per+k+1})));
 const list=new Uint32Array(ids.length*9),f=new Float32Array(list.buffer);
 for(let k=0;k<ids.length;k++){const {flat,floor}=ids[k],o=k*9;list.set([1000+k,phase===3?8:0,flat,18,phase,100,100,0,floor],o);f[o+7]=.7;}
 return {list,ids};
}
function checkActual(g,i,ids){
 let privateCount=0;
 for(const [k,p] of [...g.people.values()].entries()){
  const {flat,floor}=ids[k],unit=i.flatUnit(flat,floor);
  assert.ok(unit&&!p.unplaced);
  assert.equal(p.spot.floor,floor);
  assert.equal(Math.round((p.y-i.b.y)/3),floor);
  const room=i.room(i.cellAt(p.x,p.z),floor);
  assert.ok(room&&(room.unit===unit[1]||room.unit<=0));
  if(room.unit===unit[1])privateCount++;
 }
 return privateCount;
}
test('stationary and paused residents use their native storey and matching own unit in notched and high-rise layouts',()=>{
 let privateCount=0,total=0;
 for(const b of [building(37,1,3,3,5,true),building(40,2,2,2,18)]){
  const i=Interior.of(b),floors=[1,b.floors-2,b.floors-1];
  for(const phase of [0,3]){
   const {list,ids}=roster(b,floors,phase),g=new Occupants();g.sync(b,list,101);
   assert.equal(g.count,ids.length);privateCount+=checkActual(g,i,ids);total+=ids.length;
   if(phase===3){
    let min=Infinity;
    for(const a of g.people.values())for(const c of g.people.values())if(a!==c&&Math.abs(a.y-c.y)<1.2)min=Math.min(min,Math.hypot(a.x-c.x,a.z-c.z));
    assert.ok(min>=.50);assert.ok([...g.people.values()].every(p=>p.spot.cell!==i.stairs&&p.spot.cell!==i.landing));
   }
  }
 }
 console.log({privateCount,total});assert.ok(privateCount>=total*.8);
});
test('an unavailable native upper floor does not materialize its residents downstairs',()=>{
 const original=building(40,2,2,2,18),g=new Occupants(),n=16*8;
 const b={...original,catalogueFloors:18,floors:8,modules:original.modules.slice(0,n),glass:original.glass.slice(0,n),scars:original.scars.slice(0,n)};
 for(const phase of [0,3]){
  const {list,ids}=roster(original,[14,16],phase);g.clear();g.sync(b,list,101);
  assert.equal(g.people.size,ids.length);assert.equal(g.count,0);
  assert.ok([...g.people.values()].every(p=>p.unplaced));
  g.sync(original,list,120);assert.equal(g.count,ids.length);
  assert.equal(checkActual(g,Interior.of(original),ids),ids.length);
 }
});

test('future ordinary exit reservations hold actual residents in dispersed rooms until their own start',()=>{
 const b=building(40,2,2,2,18),i=Interior.of(b);
 for(const streaming of [true,false]){
  const g=new Occupants(),{list,ids}=roster(b,[2,4,5],3);
  for(let k=0;k<ids.length;k++){
   list[k*9+5]=300+Math.floor(k/4)*200;list[k*9+6]=list[k*9+5]+900;
   new Float32Array(list.buffer)[k*9+7]=.55;
  }
  if(!streaming){const rest=list.slice();for(let k=0;k<ids.length;k++)rest[k*9+4]=0;g.sync(b,rest,99);}
  g.sync(b,list,100);
  const before=[...g.people.values()].map(p=>[p.x,p.y,p.z]);
  assert.equal(g.count,ids.length);
  assert.equal(checkActual(g,i,ids),ids.length);
  assert.ok([...g.people.values()].every(p=>p.routeBlocked&&p.route.length===0));
  for(let t=101;t<300;t++){if(t%10===0)g.sync(b,list,t);else g.update(.1,t);}
  assert.deepEqual([...g.people.values()].map(p=>[p.x,p.y,p.z]),before);
  g.sync(b,list,300);
  assert.deepEqual([...g.people.values()].map(p=>[p.x,p.y,p.z]),before);
  const moving=[...g.people.values()];
  assert.ok(moving.slice(0,4).every(p=>p.route.length&&p.recovery.start>=300));
  assert.ok(moving.slice(4).every(p=>!p.route.length&&p.routeBlocked));
  for(let t=301;t<330;t++)g.update(.1,t);
  assert.deepEqual(moving.slice(4).map(p=>[p.x,p.y,p.z]),before.slice(4));
  assert.ok(moving.slice(0,4).some((p,k)=>Math.hypot(p.x-before[k][0],p.y-before[k][1],p.z-before[k][2])>.05));
 }
});
