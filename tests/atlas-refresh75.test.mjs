import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

// Exercise the real atlas request lifecycle with a normal city snapshot.
const source=readFileSync(new URL('../web/src/atlas.ts',import.meta.url),'utf8');
const code=ts.transpileModule(source.slice(source.indexOf('type Town')).replace('export function atlas','function atlas'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
function fixture(){
 const nodes=new Map(),calls=[],pending=[],updates=[],errors=[],locations=[],towns=[];
 const make=()=>({hidden:false,textContent:'',value:'',style:{},dataset:{},children:[],scrollTop:0,onclick:null,
  setAttribute(){},append(b){this.children.push(b)},replaceChildren(){this.children=[]},querySelectorAll(){return this.children.filter(c=>c.tag==='button')},querySelector(){return this.children.find(c=>c.className==='searchEmpty')},
  getBoundingClientRect(){return {left:10,top:20,width:100,height:100}},getContext(){return new Proxy({measureText:()=>({width:1})},{get:(t,k)=>t[k]??(()=>{})})}});
 const document={getElementById:id=>{if(!nodes.has(id))nodes.set(id,make());return nodes.get(id)},createElement:tag=>({...make(),tag}),hidden:false,pointerLockElement:null};
 const window={setInterval(){},addEventListener(){}};
 const Subject={Territories:1,World:2,City:3,Country:4,Districts:11};
 const engine={active:true,speed:1,renderer:{size:2,politics:1,cells:new Uint32Array(4),setTerritories:grid=>updates.push([...grid])},controls:{enabled:true,reset(){}},describe:(what,id)=>{
  calls.push([what,id]);return new Promise((resolve,reject)=>pending.push({what,id,resolve,reject}));
 }};
 const build=new Function('document','window','Subject','CELL','Path2D','console',code+';return atlas;');
 const map=build(document,window,Subject,12,class{moveTo(){}lineTo(){}},{error:e=>errors.push(e)})(engine,(x,z)=>locations.push([x,z]),id=>towns.push(id),()=>{});
 const el=id=>document.getElementById(id);el('atlas').hidden=false;
 return {map,el,engine,calls,pending,updates,errors,Subject,locations,towns};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));

test('a failed atlas refresh resolves cleanly and reports a retryable map status',async()=>{
 const f=fixture(),query=f.map.refresh();
 f.pending.shift().reject(new Error('Симуляция не отвечает'));
 await query;
 assert.match(f.el('mapStats').textContent,/Не удалось обновить карту/);
 assert.equal(f.updates.length,0);
});

test('a stale atlas response after reset does not request old city rows or show a stale error',async()=>{
 const f=fixture(),query=f.map.refresh();
 f.pending.shift().resolve(new Uint16Array([1,1,0,0]));await settle();
 assert.equal(f.pending[0].what,f.Subject.World);
 f.map.reset();f.pending.shift().resolve({cities:[0],countries:[0],population:120,buildings:40,companies:2});await settle();
 for(const request of f.pending.splice(0))request.resolve(null);await query;
 assert.equal(f.calls.filter(([what])=>what===f.Subject.City||what===f.Subject.Country).length,0);
 f.el('atlas').hidden=false;f.engine.renderer.politics=1;
 const stale=f.map.refresh();f.map.reset();f.pending.shift().reject(new Error('Мир сменился'));await stale;
 assert.doesNotMatch(f.el('mapStats').textContent,/Не удалось/);
});

test('the same atlas can be retried after a failed read and display a current ordinary city',async()=>{
 const f=fixture(),first=f.map.refresh();f.pending.shift().reject(new Error('temporary'));await first;
 const second=f.map.refresh();f.pending.shift().resolve(new Uint16Array([1,1,0,0]));await settle();
 f.pending.shift().resolve({cities:[0],countries:[0],population:120,buildings:40,companies:2});await settle();
 f.pending.shift().resolve({id:0,name:'Джонсон',people:120,country:0,x:6,z:6});
 f.pending.shift().resolve({id:0,name:'Модертон',capital:0});await second;
 assert.match(f.el('mapStats').textContent,/Жителей 120/);
 assert.ok(f.el('places').children.some(b=>b.textContent.includes('Джонсон')));
 assert.equal(typeof f.el('geo').onclick,'function');
});

test('an incomplete map response is reported instead of leaving the atlas stuck loading',async()=>{
 const f=fixture();f.el('mapStats').textContent='Обновляю карту…';
 const work=f.map.refresh();f.pending.shift().resolve(new Uint16Array([1,0,0]));await work;
 assert.match(f.el('mapStats').textContent,/Не удалось обновить карту/);
 assert.equal(f.updates.length,0);assert.equal(f.calls.filter(([what])=>what===f.Subject.World).length,0);
 const retry=f.map.refresh();f.pending.shift().resolve(new Uint16Array([1,1,0,0]));await settle();
 f.pending.shift().resolve({cities:[],countries:[],population:0,buildings:0,companies:0});await retry;
 assert.match(f.el('mapStats').textContent,/Жителей 0/);
});

async function populated(f){
 const query=f.map.refresh();f.pending.shift().resolve(new Uint16Array([1,1,0,0]));await settle();
 f.pending.shift().resolve({cities:[0],countries:[0],population:120,buildings:40,companies:2});await settle();
 f.pending.shift().resolve({id:0,name:'Джонсон',people:120,country:0,x:6,z:6});
 f.pending.shift().resolve({id:0,name:'Модертон',capital:0});await query;
}

test('refresh temporarily disables stale atlas selections, including callbacks queued before refresh',async()=>{
 const f=fixture();await populated(f);
 const button=f.el('places').children.find(b=>b.textContent.includes('Джонсон'));
 const oldClick=f.el('geo').onclick;
 const refresh=f.map.refresh();
 try {
  assert.equal(button.disabled,true);
  assert.equal(f.el('geo').onclick,null);
  button.onclick();oldClick({clientX:35,clientY:45});
  assert.deepEqual(f.locations,[]);assert.equal(f.el('atlas').hidden,false);
 } finally { f.pending.shift().reject(new Error('temporary'));await refresh; }
 await populated(f);f.el('places').children.find(b=>b.textContent.includes('Джонсон')).onclick();
 assert.deepEqual(f.locations,[[6,6]]);assert.deepEqual(f.towns,[0]);
});

test('atlas clicks outside or at a collapsed map neither move camera nor close the atlas',async()=>{
 const f=fixture();await populated(f);
 const geo=f.el('geo');
 geo.onclick({clientX:111,clientY:45});geo.onclick({clientX:9,clientY:45});
 assert.deepEqual(f.locations,[]);assert.equal(f.el('atlas').hidden,false);
 geo.getBoundingClientRect=()=>({left:10,top:20,width:0,height:0});
 geo.onclick({clientX:10,clientY:20});
 assert.deepEqual(f.locations,[]);assert.equal(f.el('atlas').hidden,false);
 geo.getBoundingClientRect=()=>({left:10,top:20,width:100,height:100});
 geo.onclick({clientX:35,clientY:45});
 assert.deepEqual(f.locations,[[6,6]]);assert.deepEqual(f.towns,[0]);assert.equal(f.el('atlas').hidden,true);
});

test('opening and closing the atlas preserves the explicit world overlay setting',async()=>{
 const f=fixture();
 f.map.reset(); // initial city view, borders off
 assert.equal(f.engine.renderer.politics,0);
 for(const expected of [0,1]){
   f.map.open();
   const actual=f.engine.renderer.politics;
   const request=f.pending.shift(); assert.equal(request.what,f.Subject.Territories);
   request.resolve(new Uint16Array([1,1,0,0]));await settle();
   assert.equal(f.pending[0].what,f.Subject.World,'a hidden world overlay must not prevent map rendering');
   f.el('dismiss').onclick();
   f.pending.shift().resolve({cities:[],countries:[],population:0,buildings:0,companies:0});await settle();
   assert.equal(actual,expected);assert.equal(f.engine.renderer.politics,expected);
   assert.match(f.el('show').textContent,expected?/Скрыть/:/Показать/);
   if(expected===0){f.el('layer').onclick();f.pending.shift().resolve(new Uint16Array(4));await settle();}
 }
});
