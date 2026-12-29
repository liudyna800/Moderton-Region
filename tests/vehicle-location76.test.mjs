import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

// Evaluate the actual UI action with ordinary passenger-car snapshots.
const source=readFileSync(new URL('../web/src/game.ts',import.meta.url),'utf8');
const start=source.indexOf('async function vehicle('),end=source.indexOf('async function town(',start);
assert.ok(start>=0&&end>start);
const code=ts.transpileModule(source.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
function fixture(){
 const cars=new Map(),locations=[],messages=[],errors=[];let selected,next;
 const car=(id,x,z)=>({id,x,z,ownerKind:'city',owner:0,driver:0,goal:0,passengers:[],parked:false,stalled:false});
 cars.set(1,car(1,10,20));cars.set(2,car(2,70,80));
 const Subject={Vehicle:0,City:1,Citizen:2,Building:3};
 const engine={describe:async(what,id)=>{
  if(what===Subject.City)return{name:'Джонсон'};
  if(what!==Subject.Vehicle)return null;
  if(next&&id===1){const promise=next;next=null;return promise;}
  return cars.get(id)??null;
 }};
 const build=new Function('engine','Subject','say','report','card','look','nameOfBuilding',
  'let cardEpoch=0;const beginCard=()=>++cardEpoch;'+code+';return {vehicle,close:()=>++cardEpoch};');
 const run=build(engine,Subject,m=>messages.push(m),e=>errors.push(e),(_,rows,actions)=>{selected=actions.find(a=>a.label==='Показать на карте').run;},(x,z)=>locations.push([x,z]),()=>undefined);
 return {...run,location:()=>selected,move:(id,x,z)=>cars.set(id,car(id,x,z)),remove:id=>cars.delete(id),defer:p=>{next=p;},locations,messages,errors};
}

test('vehicle card locates the current car after it drives away',async()=>{
 const f=fixture();await f.vehicle(1);const locate=f.location();
 f.move(1,31,45);await locate();
 f.move(1,57,62);await locate();
 assert.deepEqual(f.locations,[[31,45],[57,62]]);
});

test('late location reply from previous vehicle card does not move the camera',async()=>{
 const f=fixture();await f.vehicle(1);let finish;
 f.defer(new Promise(resolve=>{finish=resolve;}));
 const query=f.location()();await f.vehicle(2);
 finish({x:31,z:45});await query;
 await f.location()();assert.deepEqual(f.locations,[[70,80]]);
});

test('repeated car location requests ignore an older reply and handle vanished cars',async()=>{
 const f=fixture();await f.vehicle(1);const locate=f.location();let finish;
 f.defer(new Promise(resolve=>{finish=resolve;}));const previous=locate();
 f.move(1,22,33);await locate();finish({x:11,z:21});await previous;
 f.remove(1);await locate();assert.deepEqual(f.locations,[[22,33]]);
 assert.match(f.messages.at(-1),/больше нет/);
});
