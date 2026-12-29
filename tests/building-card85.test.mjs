import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../web/src/game.ts',import.meta.url),'utf8');
const start=source.indexOf('async function house('),end=source.indexOf('async function vehicle(',start);
assert.ok(start>=0&&end>start);
const code=ts.transpileModule(source.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const id=2*1048576+7;
function fixture(shape){
 const locations=[],titles=[],messages=[];
 const engine={describe:async()=>({style:21,floors:1,occupants:0,residents:0,workers:0,powered:true,city:0}),renderer:{buildings:new Map(shape?[[7,shape]]:[])}};
 const run=new Function('engine','Subject','look','CELL','PARKS','hash','nameOfBuilding','card','buildingMetrics','num','say','let cardEpoch=0;const beginCard=()=>++cardEpoch;'+code+';return house;');
 const house=run(engine,{Building:0},(x,z)=>locations.push([x,z]),6,['Fountain','Playground','Sports','Pond','Flowers'],x=>x,()=> 'Park',title=>titles.push(title),()=>[],String,m=>messages.push(m));
 return {house,locations,titles,messages};
}
test('a newly assigned park card never uses an old building in the same renderer slot',async()=>{
 const f=fixture({handle:id-1048576,x:30,z:40,w:2,d:2,seed:3});
 await f.house(id,true);
 assert.deepEqual(f.locations,[]);assert.deepEqual(f.titles,['Park']);
});
test('an unstreamed park uses its generic name; current matching geometry still sets theme and focus',async()=>{
 const f=fixture();await f.house(id,true);assert.deepEqual(f.locations,[]);assert.deepEqual(f.titles,['Park']);
 const g=fixture({handle:id,x:10,z:20,w:2,d:4,seed:3});await g.house(id,true);
 assert.deepEqual(g.locations,[[66,132]]);assert.deepEqual(g.titles,['Pond']);
});
