import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {rolldown} from 'rolldown';
import ts from 'typescript';
import {readRoadworkReport,roadworkRows,roadworkTarget} from '../web/src/city-hud.ts';
const bundle=await rolldown({input:new URL('../web/src/fleet.ts',import.meta.url).pathname});
const {output}=await bundle.generate({format:'esm'});
const {Fleet,serviceModels,trips,DUTIES,SERVICE_LENGTH,isTrip}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'));
const plot=(cell,x,z,active)=>({cell,x,z,active});
const report={city:0,pending:2,completed:5,plots:[plot(102,78,90,false),plot(103,90,90,true)]};
const report2={city:0,pending:1,completed:6,plots:[plot(104,102,90,true)]};

test('city road queue reads authoritative counts and does not equate next accessible cell with work in progress',()=>{
 assert.equal(readRoadworkReport(report,0),report);
 assert.deepEqual(roadworkTarget(report,true),report.plots[1]);
 assert.deepEqual(roadworkRows(report),[['В очереди','2'],['Построено в текущем проекте','5'],['Следующий участок','Доступен']]);
 const blocked={city:0,pending:1,completed:0,plots:[plot(112,78,102,false)]};
 assert.equal(roadworkTarget(blocked,true),undefined);
 assert.deepEqual(roadworkTarget(blocked),blocked.plots[0]);
 assert.equal(roadworkRows(blocked)[2][1],'Ожидает доступа');
 const empty={city:0,pending:0,completed:3,plots:[]};
 assert.equal(roadworkRows(empty)[2][1],'Нет очереди');
 assert.equal(roadworkTarget(empty),undefined);
});

test('roadworks data rejects foreign or malformed reports and ambiguous active targets',()=>{
 for(const raw of [null,{}, {...report,city:5}, {...report,pending:-1},{...report,pending:0},
  {...report,completed:1.3}, {...report,plots:[plot(1,NaN,1,true)]},
  {...report,plots:[plot(1,1,1,true),plot(1,2,2,false)]},
  {...report,plots:[plot(1,1,1,true),plot(2,2,2,true)]},
  {...report,plots:[plot(1,-1,1,false)]},
  {...report,plots:[plot(1,1,1,'yes')]}]) assert.equal(readRoadworkReport(raw,0),null);
});

test('new road builder duty uses an orange real service van and valid labels in every phase',()=>{
 assert.equal(DUTIES[11],'Дорожная служба');
 assert.equal(SERVICE_LENGTH[11],2.7);
 assert.equal(isTrip(11),true);
 assert.equal(isTrip(12),false);
 assert.equal(isTrip(-1),false);
 assert.equal(isTrip(101),false);
 const models=serviceModels(), labels=['едут на место','строят дорожный участок','собираются обратно','возвращаются','на базе'];
 for(let phase=0;phase<5;phase++){
  const data=new Float32Array([100,120,0,11,phase,0,0,0,0,90,102,0]);
  new Uint32Array(data.buffer)[11]=267;
  const f=new Fleet(new Map());f.apply(data);
  const [t]=trips(data);
  assert.equal(t.id,267);assert.equal(t.duty,11);assert.equal(t.label,'Дорожная служба: '+labels[phase]);
  const batches=f.instances(()=>0,1,0);
  assert.equal(batches.size,phase===1?2:1);assert.ok(batches.has('crewvan'));
  const values=batches.get('crewvan');
  assert.equal(values.length,12);assert.ok(values.every(Number.isFinite));
  assert.ok(values[8]>.9&&values[9]<.5&&values[10]<.1);
  assert.equal(values[11],phase===1?2:1);
  if(phase===1){
   const cones=batches.get('roadcone');assert.equal(cones.length,4*12);
   assert.ok(models.roadcone.data.every(Number.isFinite));
   for(let i=0;i<cones.length;i+=12){
    assert.ok(Math.abs(cones[i]-90)<=4);assert.ok(Math.abs(cones[i+2]-102)<=4);
    assert.ok(cones.slice(i,i+12).every(Number.isFinite));
   }
  }else assert.ok(!batches.has('roadcone'));
  assert.ok(models.crewvan.data.every(Number.isFinite));
 }
 // A future/invalid duty must not produce an undefined model or label.
 const unknown=new Float32Array([100,120,0,12,1,0,0,0,0,90,102,0]);
 const f=new Fleet(new Map());f.apply(unknown);
 assert.equal(trips(unknown).length,0);
 assert.equal(f.instances(()=>0,1,0).size,0);
});

const source=readFileSync(new URL('../web/src/game.ts',import.meta.url),'utf8');
const start=source.indexOf('async function town('),end=source.indexOf('/** Districts are derived',start);
assert.ok(start>=0&&end>start);
const code=ts.transpileModule(source.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
function fixture(roadReport){
 const cards=[],calls=[],locations=[],messages=[];
 const city={id:0,country:0,name:'Джонсон',x:240,z:240,blocks:7,buildings:14,sites:0,people:21};
 const engine={describe:async(subject,id)=>{
  calls.push([subject,id]);
  if(subject===12)return roadReport?roadReport():report;
  if(subject===3)return city;
  return {name:'Страна'};
 }};
 const f=new Function('engine','Subject','card','cityMarket','cityMetrics','num','say','look','state','citizen','townDistricts',
 'readRoadworkReport','roadworkRows','roadworkTarget',
 'let cardEpoch=0;const beginCard=()=>++cardEpoch;'+code+';return {town,townRoadworks,newer:()=>++cardEpoch};');
 return {...f(engine,{City:3,Country:4,Roadworks:12},(title,rows,actions,_conv,detail)=>cards.push({title,rows,actions,detail}),
 ()=>[],()=>[],String,m=>messages.push(m),(x,z)=>locations.push([x,z]),()=>{},()=>{},()=>{},
 readRoadworkReport,roadworkRows,roadworkTarget),cards,calls,locations,messages,last:()=>cards.at(-1)};
}
test('city card lazily opens road queue and location action reads fresh next queued cell',async()=>{
 let value=report;
 const f=fixture(()=>value);
 await f.town(0);
 assert.equal(f.calls.filter(c=>c[0]===12).length,0);
 await f.last().actions.find(a=>a.label==='Дорожные работы').run();
 assert.equal(f.last().title,'Джонсон · Дорожные работы');
 const row=new Map(f.last().rows);assert.equal(row.get('В очереди'),'2');
 value=report2;
 await f.last().actions.find(a=>a.label==='Показать следующий участок').run();
 assert.deepEqual(f.locations,[[102,90]]);
 assert.equal(f.calls.filter(c=>c[0]===12).length,2);
 await f.last().detail.refresh();
 assert.equal(new Map(f.last().rows).get('В очереди'),'1');
 await f.last().actions.find(a=>a.label==='Обзор города').run();
 assert.equal(f.last().title,'Джонсон');
 assert.equal(f.calls.filter(c=>c[0]===12).length,3);
});
test('blocked project can show its real pending plot; stale card and locator cannot change current view',async()=>{
 const blocked={city:0,pending:1,completed:0,plots:[plot(112,78,102,false)]};
 const f=fixture(()=>blocked);await f.townRoadworks(0);
 const locate=f.last().actions.find(a=>a.label==='Показать участок из очереди');
 assert.ok(locate);await locate.run();assert.deepEqual(f.locations,[[78,102]]);
 let finish;
 const g=fixture(()=>new Promise(r=>finish=r));
 const loading=g.townRoadworks(0);g.newer();finish(report);await loading;
 assert.equal(g.cards.length,0);
 let fresh;
 const h=fixture(()=>fresh?new Promise(r=>finish=r):report);
 await h.townRoadworks(0);fresh=true;
 const seeking=h.last().actions.find(a=>a.label==='Показать следующий участок').run();
 h.newer();finish(report2);await seeking;
 assert.deepEqual(h.locations,[]);
});

test('after a temporarily invalid roadworks refresh, the player can return to the city or retry without closing the card',async()=>{
 let current=report;
 const f=fixture(()=>current);
 await f.townRoadworks(0);
 current=null;
 await f.last().detail.refresh();
 assert.equal(f.last().title,'Джонсон · Дорожные работы');
 assert.match(JSON.stringify(f.last().rows),/Не удалось/);
 current=report2;
 await f.last().detail.refresh();
 assert.equal(new Map(f.last().rows).get('В очереди'),'1');
 current=null;
 await f.last().detail.refresh();
 await f.last().actions.find(a=>a.label==='Обзор города').run();
 assert.equal(f.last().title,'Джонсон');
});

test('a rejected roadworks request shows a retryable card rather than leaving dead actions',async()=>{
 let current=report;
 const f=fixture(()=>current instanceof Error?Promise.reject(current):current);
 await f.townRoadworks(0);
 current=new Error('temporary');
 await f.last().detail.refresh();
 assert.match(JSON.stringify(f.last().rows),/Не удалось/);
 current=report2;
 await f.last().detail.refresh();
 assert.equal(new Map(f.last().rows).get('В очереди'),'1');
});
