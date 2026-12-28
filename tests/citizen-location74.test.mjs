import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

// Exercise the exact card action, not a duplicate implementation. The engine
// replies are normal citizen snapshots taken before and after a daily walk.
const source=readFileSync(new URL('../web/src/game.ts',import.meta.url),'utf8');
const start=source.indexOf('async function citizen('),end=source.indexOf('async function house(',start);
assert.ok(start>=0&&end>start);
const code=ts.transpileModule(source.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
function fixture(){
 const people=new Map(),locations=[],messages=[],errors=[];let selected, next;
 const citizen=(id,x,z)=>({id,name:'Житель '+id,city:-1,age:32,rank:0,act:0,aim:0,money:75,skill:.5,friends:[],children:0,x,z});
 people.set(1,citizen(1,10,20));people.set(2,citizen(2,70,80));
 const engine={describe:async(_,id)=>{if(next&&id===1){const promise=next;next=null;return promise;}return people.get(id)??null;}};
 const build=new Function('engine','Subject','say','report','card','look','citizenMetrics','num','percent','RANKS','ACTS','AIMS',
  'let cardEpoch=0;const beginCard=()=>++cardEpoch;'+code+';return {citizen,close:()=>++cardEpoch};');
 const run=build(engine,{Citizen:0,City:1},m=>messages.push(m),e=>errors.push(e),(_,rows,actions)=>{selected=actions.find(a=>a.label==='Где находится').run;},(x,z)=>locations.push([x,z]),()=>[],String,String,[],[],[]);
 return {...run,location:()=>selected,move:(id,x,z)=>people.set(id,citizen(id,x,z)),remove:id=>people.delete(id),defer:promise=>{next=promise;},locations,messages,errors};
}

test('citizen location card action reads the current position rather than the opening snapshot',async()=>{
 const f=fixture();await f.citizen(1);const locate=f.location();
 f.move(1,44,53);await locate();
 f.move(1,68,74);await locate();
 assert.deepEqual(f.locations,[[44,53],[68,74]]);
});

test('a late citizen location result cannot pull the camera away after another card is opened',async()=>{
 const f=fixture();await f.citizen(1);let finish;
 f.defer(new Promise(resolve=>{finish=resolve;}));
 const query=f.location()();await f.citizen(2);
 finish({x:44,z:53});await query;await f.location()();
 assert.deepEqual(f.locations,[[70,80]]);
});

test('location requests for the same card ignore out-of-order replies and a vanished citizen',async()=>{
 const f=fixture();await f.citizen(1);const locate=f.location();let finish;
 f.defer(new Promise(resolve=>{finish=resolve;}));const previous=locate();
 f.move(1,22,33);await locate();finish({x:11,z:21});await previous;
 f.remove(1);await locate();assert.deepEqual(f.locations,[[22,33]]);
 assert.match(f.messages.at(-1),/больше нет/);
});
