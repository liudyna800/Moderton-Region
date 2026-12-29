import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import {readFileSync} from 'node:fs';
import {
  readDistrictReport,districtOverviewRows,districtDetailsRows,districtPage,districtPlotCenter,
  DISTRICT_NAMES,DISTRICT_BANDS,
} from '../web/src/city-hud.ts';

const makeBlock=(bx,bz,zone,band,planned=zone)=>({
  bx,bz,x:240+48*bx,z:240+48*bz,zone,band,planned,buildings:2,housing:8,jobs:4,
});
const makeReport=(blocks,city=0)=>({city,blocks,plots:blocks.map((b,i)=>({x:b.x,z:b.z,w:2,d:1,zone:b.zone,band:b.band,occupied:i%2===0})),districts:[...new Set(blocks.map(b=>b.zone))].map(zone=>{
  const selected=blocks.filter(b=>b.zone===zone);
  return {zone,blocks:selected.length,buildings:selected.length*2,housing:selected.length*8,jobs:selected.length*4,residents:selected.length*3};
})});
const report=makeReport([
  makeBlock(0,0,1,1),makeBlock(-1,0,2,2),makeBlock(0,1,3,2),
  makeBlock(2,0,4,3),makeBlock(-2,0,5,3),makeBlock(0,2,6,3),
  makeBlock(1,0,7,2,2),
]);
test('district card reads agreed engine codes and shows actual civilian totals and center/outskirts',()=>{
  assert.equal(readDistrictReport(report,0),report);
  const rows=new Map(districtOverviewRows(report));
  assert.equal(rows.get('Участков'),'7');
  assert.equal(rows.get('Центр города'),'1');
  assert.equal(rows.get('Внутренний пояс'),'3');
  assert.equal(rows.get('Окраины'),'3');
  assert.equal(rows.get('Гражданских зданий в кварталах'),'14');
  assert.equal(rows.get('Жителей с домом в кварталах'),'21');
  for(const name of Object.values(DISTRICT_NAMES))assert.match(rows.get(name),/^1 · своб\. [01]$/);
  assert.equal(rows.get('Застроено'),'4');
  assert.equal(rows.get('Свободно'),'3');
  const mixed=new Map(districtDetailsRows(report.plots.filter(p=>p.zone===7)));
  assert.equal(mixed.get('Участков'),'1');
  assert.equal(mixed.get('Внутренний пояс'),'1');
  assert.equal(mixed.get('Застроено'),'1');
});
test('plot reply must belong to the requested city and contain valid footprints and unique zones',()=>{
  for(const raw of [null,{}, {...report,city:1}, {...report,blocks:[{...report.blocks[0],zone:100}]},
    {...report,blocks:[{...report.blocks[0],x:NaN}]}, {...report,blocks:[report.blocks[0],report.blocks[0]]},
    {...report,districts:[report.districts[0],report.districts[0]]}, {...report,plots:[{...report.plots[0],w:0}]}, {...report,plots:[{...report.plots[0],occupied:1}]}])assert.equal(readDistrictReport(raw,0),null);
});
test('large plot groups are paged and map focus is an actual parcel center',()=>{
  const blocks=Array.from({length:21},(_,i)=>makeBlock(i-10,0,2,i<10?2:3))
    .map(b=>({...b,x:Math.max(1,b.x)})).reverse();
  const r=makeReport(blocks);
  const first=districtPage(r,2,-1),last=districtPage(r,2,999);
  assert.equal(first.visible.length,8);
  assert.equal(first.page,0);
  assert.equal(last.page,2);
  assert.equal(last.visible.length,5);
  assert.equal(first.pages,3);
  assert.ok(first.plots.includes(first.representative));
  assert.ok(first.visible.every(b=>b.band===2));
  assert.equal(districtPage(r,5,0).representative,undefined);
});

const source=readFileSync(new URL('../web/src/game.ts',import.meta.url),'utf8');
const start=source.indexOf('async function town('),end=source.indexOf('async function state(',start);
assert.ok(start>=0&&end>start);
const code=ts.transpileModule(source.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
function fixture(deferred){
  const cards=[],calls=[],locations=[],messages=[];
  const city={id:0,country:0,name:'Модертон',x:240,z:240,blocks:7,buildings:14,sites:0,people:21};
  const engine={describe:async(subject,id)=>{
    calls.push([subject,id]);
    if(subject===11)return deferred?deferred():report;
    if(subject===3)return city;
    return {name:'Страна'};
  }};
  const f=new Function('engine','Subject','card','cityMarket','cityMetrics','num','say','look','state','citizen','readDistrictReport','districtOverviewRows','districtDetailsRows','districtPage','DISTRICT_NAMES','DISTRICT_BANDS','districtPlotCenter','CELL',
    'let cardEpoch=0;const beginCard=()=>++cardEpoch;'+code+';return {town,townDistricts,newer:()=>++cardEpoch};');
  const functions=f(engine,{City:3,Country:4,Districts:11},(title,rows,actions,_conv,detail)=>cards.push({title,rows,actions,detail}),
    ()=>[],()=>[],String,m=>messages.push(m),(x,z)=>locations.push([x,z]),()=>{},()=>{},
    readDistrictReport,districtOverviewRows,districtDetailsRows,districtPage,DISTRICT_NAMES,DISTRICT_BANDS,districtPlotCenter,12);
  return {...functions,cards,calls,locations,messages,last:()=>cards.at(-1)};
}
test('ordinary city and market do not request district reports; district card and map navigation are connected',async()=>{
  const f=fixture();
  await f.town(0);
  assert.ok(!f.calls.some(c=>c[0]===11));
  await f.last().actions.find(a=>a.label==='Участки').run();
  assert.equal(f.last().title,'Модертон · Участки');
  await f.last().actions.find(a=>a.label==='Фермерские участки').run();
  assert.equal(f.last().title,'Модертон · Фермерские участки');
  const b=report.plots.find(b=>b.zone===5);
  const point=districtPlotCenter(b,12);
  f.last().actions.find(a=>a.label==='Показать участок').run();
  assert.deepEqual(f.locations,[point]);
  f.last().actions.find(a=>a.label.startsWith('Участок ')).run();
  assert.deepEqual(f.locations,[point,point]);
  await f.last().actions.find(a=>a.label==='Все участки').run();
  await f.last().actions.find(a=>a.label==='Рынок и ресурсы').run();
  assert.equal(f.last().title,'Модертон · Рынок');
  assert.equal(f.calls.filter(c=>c[0]===11).length,3);
  await f.last().detail.refresh();
  assert.equal(f.calls.filter(c=>c[0]===11).length,3);
});
test('a stale district request cannot replace a newer card, or move its camera',async()=>{
  let finish;
  const f=fixture(()=>new Promise(r=>{finish=r}));
  const pending=f.townDistricts(0);
  f.newer();
  finish(report);
  await pending;
  assert.equal(f.cards.length,0);
  const g=fixture();
  await g.townDistricts(0,5);
  const locate=g.last().actions.find(a=>a.label==='Показать участок');
  const other=g.town(0);
  locate.run();
  await other;
  assert.equal(g.locations.length,0);
});

test('a failed parcel refresh leaves a retryable card, not inert parcel actions',async()=>{
 let current=report;
 const f=fixture(()=>current);
 await f.townDistricts(0,5);
 current=null;
 await f.last().detail.refresh();
 assert.match(JSON.stringify(f.last().rows),/Не удалось/);
 current=report;
 await f.last().detail.refresh();
 assert.equal(f.last().title,'Модертон · Фермерские участки');
 current=null;
 await f.last().detail.refresh();
 await f.last().actions.find(a=>a.label==='Обзор города').run();
 assert.equal(f.last().title,'Модертон');
});
