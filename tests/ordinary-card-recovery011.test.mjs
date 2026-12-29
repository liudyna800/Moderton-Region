import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../web/src/game.ts',import.meta.url),'utf8');
const start=source.indexOf('async function citizen('),end=source.indexOf('/** Road queues',start);
assert.ok(start>=0&&end>start);
const code=ts.transpileModule(source.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
function fixture(describe){
  const cards=[],messages=[],locations=[];
  const engine={describe,renderer:{buildings:new Map()}};
  const run=new Function('engine','Subject','card','say','look','num','percent','nameOfBuilding','buildingMetrics','citizenMetrics','cityMetrics','cityMarket','RANKS','ACTS','AIMS','PARKS','hash','CELL','talk','person','townDistricts','townRoadworks','state',
    'let cardEpoch=0;const beginCard=()=>++cardEpoch;'+code+';return {citizen,house,vehicle,town,close:beginCard};');
  const f=run(engine,{Citizen:1,Building:2,Vehicle:3,City:4,Country:5},
    (...args)=>cards.push(args),x=>messages.push(x),(...args)=>locations.push(args),
    String,String,()=> 'Магазин',()=>[],()=>[],()=>[],()=>[],{}, {},{},[],x=>x,12,()=>{},()=>{},()=>{},()=>{},()=>{});
  return {...f,cards,messages,locations};
}
const objects={
  citizen:{name:'Анна',city:-1,friends:[],age:25},
  house:{style:1,floors:1,occupants:0,residents:0,workers:0,powered:true,city:-1},
  vehicle:{ownerKind:'city',owner:0,passengers:[],parked:true},
  town:{name:'Модертон',country:0},
};
for(const [i,key] of ['citizen','house','vehicle','town'].entries()){
  for(const failure of ['missing','rejected']){
    test(key+' '+failure+' renders retryable current card and recovers',async()=>{
      let fails=false,calls=0;
      const f=fixture(async subject=>{
        calls++;
        if(subject===i+1&&fails){
          if(failure==='rejected')throw new Error('connection interrupted');
          return null;
        }
        return subject===i+1?objects[key]:{name:'Страна'};
      });
      await f[key](123);
      assert.equal(f.cards.length,1);
      fails=true;
      await f.cards[0][4].refresh();
      assert.equal(f.cards.length,2,'old card must not remain with stale data/actions');
      const retry=f.cards[1][2][0];assert.equal(retry.label,'Повторить');
      fails=false;
      await retry.run();
      assert.equal(f.cards.length,3,'retry must really reload');
      const before=calls;await retry.run();
      assert.equal(calls,before,'superseded retry button cannot reopen an old card');
    });
  }
}
test('late failing request cannot replace an already opened different card',async()=>{
  let reject;
  const f=fixture(subject=>subject===2?new Promise((_,r)=>{reject=r}):Promise.resolve(objects.citizen));
  const p=f.house(1);await f.citizen(2);reject(new Error('old request failed'));await p;
  assert.equal(f.cards.length,1);assert.equal(f.cards[0][0],'Анна');
});
