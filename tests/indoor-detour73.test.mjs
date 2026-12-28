import assert from 'node:assert/strict';
import test from 'node:test';
import {rolldown} from 'rolldown';
const bundle=await rolldown({input:new URL('../web/src/occupants.ts',import.meta.url).pathname});
const {output}=await bundle.generate({format:'esm'});
const {Occupants}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));

// A cabinet corner leaves a narrow L-shaped region of valid body centres.
// The diagonal shortcut crosses the solid corner but the two orthogonal
// edges are open. This models a floor cell after furniture clearance.
function corridor(step){
 const x0=10,z0=10,y=2;
 const at=(x,z)=>[x0+x*step,y,z0+z*step];
 const open=(x,z)=>{
  const a=(x-x0)/step,b=(z-z0)/step,e=.035;
  return a>=-e&&a<=1+e&&Math.abs(b)<e || Math.abs(a-1)<e&&b>=-e&&b<=1+e || a>=1-e&&a<=4+e&&Math.abs(b-1)<e;
 };
 const g=new Occupants();
 g.inside={b:{y},stairs:2,cellAt:()=>1,clearStanding:(x,z,h)=>h===y&&open(x,z)};
 const [x,h,z]=at(0,0),[tx,ty,tz]=at(4,1);
 const p={x,y:h,z,heading:0,spot:{x:tx,y:ty,z:tz,cell:1,floor:0,use:'work',seated:false},journey:{phase:0},cursor:{waiting:0}};
 g.people.set(1,p);g.traffic.register(1,p);
 return {g,p,at,open};
}
function checkPath(path,at,open){
 assert.ok(path?.length,'an open orthogonal path must be found');
 let prev=at(0,0);
 for(const q of path){
  for(let k=0;k<=20;k++)assert.ok(open(prev[0]+(q[0]-prev[0])*k/20,prev[2]+(q[2]-prev[2])*k/20),'path must stay in body-clear floor');
  prev=q;
 }
}
test('local detour revisits a grid point rejected from an obstructed diagonal',()=>{
 const {g,p,at,open}=corridor(.24);
 const diagonal=at(.5,.5);assert.equal(open(diagonal[0],diagonal[2]),false);
 const path=g.floorDetour(1,p);
 checkPath(path,at,open);assert.deepEqual(path.at(-1),at(4,1));
});

test('blocked route rejoin also explores the same grid point from a different accessible edge',()=>{
 const {g,p,at,open}=corridor(.22);
 const route=[at(4,1),at(2,1)];
 Object.assign(p.cursor,{route,fraction:0,offset:0,tick:0});
 const joined=g.routeDetour(1,p,route,1,false);
 checkPath(joined?.path,at,open);
 assert.ok(joined.fraction>0&&joined.fraction<1);
});
