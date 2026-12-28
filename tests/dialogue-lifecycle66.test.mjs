import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

// Execute the actual ordinary dialogue listener in isolation, using deferred
// worker responses to control the order of a world/camera invalidation.
const game=readFileSync(new URL('../web/src/game.ts',import.meta.url),'utf8');
const start=game.indexOf("const bubbles = document.createElement('div');");
const end=game.indexOf('setInterval(() => void listen(), 250);',start);
assert.ok(start>=0&&end>start);
const code=ts.transpileModule(game.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve}}
function fixture(){
 const raw=deferred(),person=deferred(),calls=[];
 const bubble={replaceChildren(){},childElementCount:0},document={createElement:()=>bubble,body:{append(){}},hidden:false};
 const engine={active:true,status:{tick:100},camera:{mode:'free',eye:[0,1.6,0]},renderer:{size:100,surface:()=>0,occupants:{chats:()=>[],talkTick:100},conversationActors:()=>new Map()},describe(kind,id){calls.push([kind,id]);return kind===1?raw.promise:person.promise},screen:()=>null};
 const run=new Function('document','engine','Subject','$','canHear','hearingDistance','conversationLine','dialogue','CELL','TALK_LINE_TICKS','TALK_LINES', 'let talkingTo=0,busy=false;'+code+';return {listen,invalidateBubbles,scripts};');
 const w=run(document,engine,{Talks:1,Citizen:2},()=>({hidden:true}),()=>true,()=>2,()=>0,()=>[{who:0,text:'Привет'}],6,36,8);
 return {...w,raw,person,calls,document};
}
const nearby=[[1,2,90,1,1,2,2,'park',200]],speaker={health:1,state:'Walk',act:'Walk'};
test('invalidated pending citizen details cannot repopulate old dialogue scripts', async()=>{
 const f=fixture(),pending=f.listen();
 f.raw.resolve(nearby);await Promise.resolve();
 assert.equal(f.calls.length,3);
 f.invalidateBubbles();f.scripts.clear();f.person.resolve(speaker);
 await pending;
 assert.equal(f.scripts.size,0);
});
test('an invalidated nearby-dialogue query cannot start new citizen detail requests',async()=>{
 const f=fixture(),pending=f.listen();
 f.invalidateBubbles();f.raw.resolve(nearby);f.person.resolve(speaker);
 await pending;
 assert.equal(f.calls.length,1);
 assert.equal(f.scripts.size,0);
});

test('ordinary completed dialogue still caches its own current script',async()=>{
 const f=fixture(),pending=f.listen();
 f.raw.resolve(nearby);f.person.resolve(speaker);
 await pending;
 assert.equal(f.calls.length,3);
 assert.equal(f.scripts.size,1);
});
test('hiding and reopening the scene invalidates unfinished ambient dialogue',async()=>{
 const f=fixture(),pending=f.listen();
 f.document.hidden=true;await f.listen();
 f.document.hidden=false;f.raw.resolve(nearby);f.person.resolve(speaker);
 await pending;
 assert.equal(f.calls.length,1);
 assert.equal(f.scripts.size,0);
});
