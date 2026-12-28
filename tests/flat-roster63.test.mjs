import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const root=new URL('../web/src/',import.meta.url);
const bundle=await rolldown({input:'virtual:flat63',plugins:[{name:'flat63',resolveId:id=>id==='virtual:flat63'?id:null,load:id=>id==='virtual:flat63'?['interior','math'].map(f=>'export * from '+JSON.stringify(new URL(f+'.ts',root).pathname)).join(';'):null}]});
const {output}=await bundle.generate({format:'esm'});
const {Interior,hash}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const models=[[0,0,1,1,2],[1,1,2,2,5],[2,2,2,2,12],[30,0,1,1,1],[31,0,1,1,2],[32,0,2,1,2],[33,1,2,2,3],[34,1,2,2,5],[35,1,2,2,9],[36,2,2,2,12],[37,1,3,3,5],[38,1,3,2,7],[39,2,2,2,16],[40,2,2,2,18],[41,2,2,2,14]];
const seeds=[Array.from({length:256},(_,v)=>v).find(v=>hash(v)%3!==0),Array.from({length:256},(_,v)=>v).find(v=>hash(v)%3===0)];
function building([kind,style,w,d,floors],side,seed){
 const nx=w*2,nz=d*2,layer=nx*nz,n=layer*floors,modules=new Uint8Array(n);
 for(let y=0;y<floors;y++)for(let z=0;z<nz;z++)for(let x=0;x<nx;x++)
  modules[y*layer+z*nx+x]=style===1&&floors>2&&hash(seed)%3===0&&x>=nx/2&&z>=nz/2?0:1;
 return {slot:12,handle:12,kind,style,w,d,x:3,z:7,y:2.5,floors,side,seed,progress:1,integrity:1,modules,glass:new Uint8Array(n),scars:new Uint8Array(n)};
}
test('every native flat slot resolves to its authoritative storey in actual catalogue layouts, including notches',()=>{
 let checked=0,priorWrong=0;
 for(const model of models)for(const seed of model[1]===1?seeds:seeds.slice(0,1))for(let side=0;side<4;side++){
  const b=building(model,side,seed),i=Interior.of(b),per=b.w*b.d,flats=i.flats();
  if(b.style===0){assert.deepEqual(i.flatUnit(1),flats[0]??null);continue;}
  for(let index=0;index<b.floors*per;index++){
   const flat=index+1,y=Math.floor(index/per); // World::indoor_floor, World::flat
   const old=flats[index%flats.length];if(old[0]!==y)priorWrong++;
   const unit=i.flatUnit(flat,y);assert.ok(unit,JSON.stringify({model,side,seed,flat,y}));
   assert.equal(unit[0],y);assert.deepEqual(i.flatUnit(flat),unit);
   assert.ok(flats.some(q=>q[0]===unit[0]&&q[1]===unit[1]));
   for(const act of [0,1,8,11,12]){
    const room=i.activityRoom(100+flat,act,flat,y);
    assert.ok(room);assert.equal(room.floor,y);
    assert.ok(room.cells.every(c=>i.room(c,y).unit===unit[1]||i.room(c,y).unit<=0));
   }
   if(flats.length===b.floors*per)assert.deepEqual(unit,old);
   checked++;
  }
 }
 assert.ok(checked>1000);assert.ok(priorWrong>0);console.log({checked,priorWrong});
});
test('an absent displayed upper storey does not wrap private flats or activity into lower homes',()=>{
 for(let side=0;side<4;side++){
  const original=building(models.find(q=>q[0]===40),side,seeds[0]),i=Interior.of(original);
  assert.equal(i.flats().length,72);
  const b={...original,catalogueFloors:18,floors:14,modules:original.modules.slice(0,14*i.layer),glass:original.glass.slice(0,14*i.layer),scars:original.scars.slice(0,14*i.layer)};
  const cut=Interior.of(b);
  for(let index=0;index<72;index++){
   const flat=index+1,y=Math.floor(index/4);
   if(y<14){assert.deepEqual(cut.flatUnit(flat,y),i.flatUnit(flat,y));assert.equal(cut.activityRoom(flat,8,flat,y)?.floor,y);}
   else {assert.equal(cut.flatUnit(flat,y),null);assert.equal(cut.flatUnit(flat),null);assert.equal(cut.activityRoom(flat,8,flat,y),null);}
  }
 }
});
