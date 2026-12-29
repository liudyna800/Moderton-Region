import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../web/src/game.ts',import.meta.url),'utf8');
const start=source.indexOf('function card(title:'),end=source.indexOf('let tracking',start);
assert.ok(start>=0&&end>start);
const code=ts.transpileModule(source.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
function fixture(action){
 const elements=new Map(),errors=[];
 const document={createElement:()=>({disabled:false})};
 const $=key=>{if(!elements.has(key))elements.set(key,{dataset:{},replaceChildren(...children){this.children=children}});return elements.get(key)};
 const f=new Function('document','$','endTalk','showMetrics','safe','report','let cardKey="",refreshCard;'+code+';return card;');
 f(document,$,()=>{},()=>{},String,e=>errors.push(e))('Town',[],[{label:'City overview',run:action}]);
 return {button:$('#actions').children[0],errors};
}
test('a pending card action cannot issue a duplicate request and becomes usable again',async()=>{
 let finish,calls=0;
 const f=fixture(()=>{calls++;return new Promise(resolve=>{finish=resolve})});
 const first=f.button.onclick();f.button.onclick();
 assert.equal(calls,1);assert.equal(f.button.disabled,true);
 finish();await first;assert.equal(f.button.disabled,false);
});
test('a synchronous action error is reported instead of escaping the event handler',async()=>{
 const err=new Error('request interrupted'); const f=fixture(()=>{throw err});
 await f.button.onclick();assert.deepEqual(f.errors,[err]);assert.equal(f.button.disabled,false);
});
test('an asynchronous action error is reported and the user can retry',async()=>{
 const err=new Error('Симуляция не отвечает');let calls=0;
 const f=fixture(async()=>{if(++calls===1)throw err});
 await f.button.onclick();assert.deepEqual(f.errors,[err]);assert.equal(f.button.disabled,false);
 await f.button.onclick();assert.equal(calls,2);assert.equal(f.button.disabled,false);
});
