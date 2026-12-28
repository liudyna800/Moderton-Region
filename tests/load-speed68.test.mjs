import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const game=readFileSync(new URL('../web/src/game.ts',import.meta.url),'utf8');
const start=game.indexOf('async function ready(');
const end=game.indexOf('// ---- wiring',start);
assert.ok(start>=0&&end>start);
const code=ts.transpileModule(game.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
function fixture(initial,active=true,valid=true){
 const calls=[],button=[0,1,5,50].map(v=>({dataset:{speed:String(v)},setAttribute(k,value){this.pressed=value}}));
 const data=new Uint8Array(8);data[4]=17;
 const el={};
 const engine={active,speed:initial,camera:{},controls:{},renderer:{size:64},onError(){},setMode(){},describe:async()=>({cities:[],frontier:false}),start:async()=>{engine.active=true},load:async()=>{calls.push(engine.speed);return valid}};
 const run=new Function('engine','menuTask','store','say','endTalk','known','scripts','invalidateBubbles','Subject','resolveBuildingKind','fillBuildingPicker','$','setup','map','group','closeCard','mark','all','DEFAULT_MOTOR_KINDS','num','CELL','let frontier=false, motorKinds=[],housingKinds=[],kind=1;'+code+';return {open,ready};');
 const w=run(engine,async fn=>fn(),async()=>data,()=>{},()=>{},new Map(),new Map(),()=>{},{World:0},()=>1,()=>{},()=>el,()=>{},{reset(){}},()=>{},()=>{},()=>{},()=>button,[],String,6);
 return {engine,calls,button,...w};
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
