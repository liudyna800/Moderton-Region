import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const source=readFileSync(new URL('../web/src/game.ts',import.meta.url),'utf8');
const start=source.indexOf('let tracking = 0'),end=source.indexOf('async function dispatcher()',start);
assert.ok(start>=0&&end>start);
const code=ts.transpileModule(source.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
function fixture(){
 let queue=[],fleet=[{id:9,x:100,z:20,label:'Доставка материалов'}],nodes=new Map(),messages=[];
 const engine={renderer:{fleet:{data:[]}},camera:{x:0,z:0},setMode(){}};
 const build=new Function('engine','listTrips','$','say','mark','closeCard','requestAnimationFrame',code+";function group(){stopTracking();}return {followTrip,stopTracking};");
 const f=build(engine,()=>fleet,sel=>{if(!nodes.has(sel))nodes.set(sel,{});return nodes.get(sel);},m=>messages.push(m),()=>{},()=>{},fn=>queue.push(fn));
 return {...f,engine,frame(){const current=queue;queue=[];for(const cb of current)cb();},pending:()=>queue.length,remove(){fleet=[]},messages};
}
test('reselecting the same civilian delivery trip cannot revive a previous animation loop',()=>{
 const f=fixture();f.followTrip(9);f.followTrip(9);
 assert.equal(f.pending(),2);const before=f.engine.camera.x;
 f.frame();
 assert.equal(f.pending(),1);
 assert.equal(f.engine.camera.x,before+(100-before)*.2);
 f.remove();f.frame();assert.equal(f.pending(),0);assert.equal(f.messages.length,1);
});
test('stopping and restarting the same trip leaves just the current camera callback',()=>{
 const f=fixture();f.followTrip(9);f.stopTracking();f.followTrip(9);
 f.frame();assert.equal(f.pending(),1);
 f.stopTracking();f.frame();assert.equal(f.pending(),0);
});
