import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import {readFileSync} from 'node:fs';
import * as helpers from '../web/src/world-download.ts';

const source=readFileSync(new URL('../web/src/game.ts',import.meta.url),'utf8');
const start=source.indexOf('async function save()');
const end=source.indexOf('async function downloadSave()',start);
assert.ok(start>=0&&end>start);
const code=ts.transpileModule(source.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const valid=Uint8Array.from([77,68,82,69,17,0,0,0,99]);
function fixture(snapshot,active=true){
 let saved=valid.slice(),writes=0, messages=[];
 const run=new Function('engine','menuTask','store','say','isWorldBackup',code+';return save;');
 const save=run({active,save:async()=>snapshot},async fn=>fn(),async(mode,fn)=>{assert.equal(mode,'readwrite');return fn({put(bytes,key){assert.equal(key,'main');writes++;saved=bytes.slice()}})},v=>messages.push(v),helpers.isWorldBackup);
 return {save,get saved(){return saved},get writes(){return writes},messages};
}
test('unrelated binary snapshot cannot overwrite an intact local world',async()=>{
 const f=fixture(Uint8Array.from([80,75,3,4,17,0,0,0,1]));
 await assert.rejects(f.save(),/сохранение/i);
 assert.deepEqual(f.saved,valid);assert.equal(f.writes,0);
});
test('short and non-byte snapshots cannot overwrite the slot; valid snapshots still save exactly',async()=>{
 for(const value of [new Uint8Array(2),[...valid],null]){
  const f=fixture(value);await assert.rejects(f.save(),/сохранение/i);assert.equal(f.writes,0);
 }
 const next=valid.slice();next[8]=42;const f=fixture(next);await f.save();assert.deepEqual(f.saved,next);assert.equal(f.writes,1);
});
