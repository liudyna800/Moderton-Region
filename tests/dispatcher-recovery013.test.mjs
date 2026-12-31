import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import {readFileSync} from 'node:fs';

const source=readFileSync(new URL('../web/src/game.ts',import.meta.url),'utf8');
const start=source.indexOf('async function dispatcher()'),end=source.indexOf("$('#tracking').onclick",start);
assert.ok(start>=0&&end>start);
const code=ts.transpileModule(source.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const summary={rubble:0,dumped:0,rescued:0,treated:2,buried:0,demolished:0,shipments:3};
function fixture(describe) {
 const cards=[],tracked=[],nodes=new Map();
 const run=new Function('engine','Subject','trips','card','group','num','$','followTrip',
   'let cardEpoch=0;const beginCard=()=>++cardEpoch;'+code+';return {dispatcher,close:beginCard};');
 const f=run({describe},{Services:9},()=>[{id:3,duty:1,label:'Скорая'}],(...args)=>cards.push(args),
   ()=>{},String,key=>{if(!nodes.has(key))nodes.set(key,{dataset:{}});return nodes.get(key);},id=>tracked.push(id));
 return {...f,cards,tracked};
}
for(const failure of ['null','rejected']) {
 test('ordinary services card recovers after '+failure+' response',async()=>{
   let fail=false;
   const f=fixture(async()=>{if(fail){if(failure==='rejected')throw Error('interrupted'); return null;}return summary});
   await f.dispatcher();
   const old=f.cards[0][2];
   fail=true;
   await old[0].run();
   assert.equal(f.cards.length,2,'old data must be replaced');
   const retry=f.cards[1][2][0];
   assert.equal(retry.label,'Повторить');
   await old.find(a=>a.label==='Скорая').run();
   assert.deepEqual(f.tracked,[],'outdated card may not follow a trip');
   fail=false;await retry.run();
   assert.equal(f.cards.length,3);
   await retry.run();assert.equal(f.cards.length,3,'outdated retry must not reopen');
   await f.cards[2][2].find(a=>a.label==='Скорая').run();assert.deepEqual(f.tracked,[3]);
 });
}
test('late failed services request does not replace a newer card',async()=>{
 let reject;
 const f=fixture(()=>new Promise((_,r)=>reject=r));
 const p=f.dispatcher();f.close();reject(Error('late response'));await p;
 assert.equal(f.cards.length,0);
});
