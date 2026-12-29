import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../web/src/game.ts',import.meta.url),'utf8');
const start=source.indexOf('let talkingTo = 0'),end=source.indexOf('let checkingTalk',start);
assert.ok(start>=0&&end>start);
const code=ts.transpileModule(source.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve}};
function fixture(controlled=false){
 const cards=[],messages=[],commands=[],errors=[];
 const citizen={name:'Alice Example',state:'Walk',act:'Walk',health:1,friends:[],aim:'home'};
 let nextDescribe, nextCommand;
 const engine={active:true,controlling:controlled,followed_:9,renderer:{occupants:{people:new Map()}},
  describe(){if(nextDescribe){const q=nextDescribe;nextDescribe=null;return q.promise}return Promise.resolve(citizen)},
  command(...args){commands.push(args);if(nextCommand){const q=nextCommand;nextCommand=null;return q.promise}return Promise.resolve(true)}};
 const run=new Function('engine','Subject','say','closeCard','report','who','canSpeak','answer','nameOfBuilding','AIMS','ASK','card',
 'let cardEpoch=0;const beginCard=()=>++cardEpoch;'+code+';return {talk,selectOther:beginCard,get activeTalk(){return talkingTo;}};');
 const api=run(engine,{Citizen:0,Building:1},v=>messages.push(v),()=>{},e=>errors.push(e),async()=>citizen,()=>true,()=> 'Hello',()=>'',{},[['greet','Hello']],name=>cards.push(name));
 return {api,cards,commands,citizen,holdDescribe(){return nextDescribe=deferred()},holdCommand(){return nextCommand=deferred()}};
}
test('a late dialogue lookup cannot overwrite a newer selected card',async()=>{
 const f=fixture(),q=f.holdDescribe(),p=f.api.talk(1);f.api.selectOther();q.resolve(f.citizen);await p;
 assert.deepEqual(f.cards,[]);assert.equal(f.api.activeTalk,0);
});
test('a current ordinary conversation still renders',async()=>{
 const f=fixture();await f.api.talk(1);assert.deepEqual(f.cards,['Alice Example']);assert.equal(f.api.activeTalk,1);
});
test('an outstanding controlled conversation releases its reservation if another card is selected',async()=>{
 const f=fixture(true),q=f.holdCommand(),p=f.api.talk(1);
 await Promise.resolve();assert.equal(f.commands.length,1);
 f.api.selectOther();q.resolve(true);await p;
 assert.deepEqual(f.cards,[]);assert.deepEqual(f.commands,[[25,9,1,1200],[25,9,0]]);
 assert.equal(f.api.activeTalk,0);
});
