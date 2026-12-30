import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const game=readFileSync(new URL('../web/src/game.ts',import.meta.url),'utf8');
const start=game.indexOf('async function ready(');
const end=game.indexOf('// ---- wiring',start);
assert.ok(start>=0&&end>start);
const sync=game.match(/^function syncWorldHud\([^]*?^\}/m)?.[0];
assert.ok(sync,'exercise the real modal/playfield visibility transition');
const code=ts.transpileModule(sync+'\n'+game.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
function fixture(initial,active=true,valid=true){
 const calls=[],stored=[],messages=[],button=[0,1,5,50].map(v=>({dataset:{speed:String(v)},setAttribute(k,value){this.pressed=value}}));
 const data=new Uint8Array(8);data[4]=17;
 const nodes=new Map(),focused=[];
 const $=selector=>{
  if(!nodes.has(selector))nodes.set(selector,{
   hidden:selector==='#atlas',inert:selector==='#worldHud',
   closest(){return this.hidden||this.inert||(selector==='#view' && $('#worldHud').inert)?this:null},
   focus(){focused.push(selector)},
  });
  return nodes.get(selector);
 };
 const engine={active,speed:initial,camera:{},controls:{},renderer:{size:64},onError(){},setMode(){},describe:async()=>({cities:[],frontier:false}),start:async()=>{engine.active=true},discardWorld:()=>{engine.active=false},load:async()=>{calls.push(engine.speed);return valid}};
 const run=new Function('engine','menuTask','store','say','endTalk','known','scripts','invalidateBubbles','Subject','resolveBuildingKind','fillBuildingPicker','$','setup','map','group','closeCard','mark','all','DEFAULT_MOTOR_KINDS','num','CELL','readWorldFile','let frontier=false, motorKinds=[],housingKinds=[],kind=1;'+code+';return {open,ready,importSave};');
 const w=run(engine,async fn=>fn(),async(...args)=>{stored.push(args[0]);return data},m=>messages.push(m),()=>{},new Map(),new Map(),()=>{},{World:0},()=>1,()=>{},$,()=>{},{reset(){}},()=>{},()=>{},()=>{},()=>button,[],String,6,async file=>new Uint8Array(await file.arrayBuffer()));
 return {engine,calls,button,stored,messages,$,focused,...w};
}
test('loading a world while paused stays paused through load and UI initialization',async()=>{
 const f=fixture(0);await f.open();
 assert.deepEqual(f.calls,[0]);assert.equal(f.engine.speed,0);
 assert.equal(f.button[0].pressed,'true');assert.equal(f.button[1].pressed,'false');
});
test('loading while playing retains selected speed but pauses during reconstruction',async()=>{
 const f=fixture(5);await f.open();
 assert.deepEqual(f.calls,[0]);assert.equal(f.engine.speed,5);assert.equal(f.button[2].pressed,'true');
});
test('first load starts at normal speed, and a failed load restores the existing speed',async()=>{
 const f=fixture(1,false);await f.open();assert.deepEqual(f.calls,[0]);assert.equal(f.engine.speed,1);
 const bad=fixture(5,true,false);await bad.open();assert.deepEqual(bad.calls,[0]);assert.equal(bad.engine.speed,5);
});

test('importing a file uses the same paused load lifecycle and never writes browser storage',async()=>{
 const f=fixture(0);await f.importSave(new Blob([new Uint8Array(8)]));
 assert.deepEqual(f.calls,[0]);assert.equal(f.engine.speed,0);assert.deepEqual(f.stored,[]);
 assert.match(f.messages.at(-1),/Слот сохранения не изменён/);
 const bad=fixture(5,true,false);await bad.importSave(new Blob([new Uint8Array(8)]));
 assert.deepEqual(bad.calls,[0]);assert.equal(bad.engine.speed,5);assert.deepEqual(bad.stored,[]);
 assert.match(bad.messages.at(-1),/повреждено/);
 const first=fixture(1,false,false);await first.importSave(new Blob([new Uint8Array(8)]));
 assert.equal(first.engine.active,false,'an unsuccessful first import must not expose a blank world');
 assert.equal(first.engine.speed,1);assert.deepEqual(first.stored,[]);
});

test('ready unlocks and focuses the game only after a successful load',async()=>{
 const good=fixture(0), bad=fixture(0,true,false);
 for(const f of [good,bad]){assert.equal(f.$('#worldHud').inert,true);await f.open();}
 assert.equal(good.$('#menu').hidden,true);
 assert.equal(good.$('#worldHud').inert,false);
 assert.deepEqual(good.focused,['#view']);
 assert.equal(bad.$('#menu').hidden,false);
 assert.equal(bad.$('#worldHud').inert,true);
 assert.deepEqual(bad.focused,[]);
});
