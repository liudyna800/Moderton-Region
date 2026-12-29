import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const source=readFileSync(new URL('../web/src/atlas.ts',import.meta.url),'utf8');
const code=ts.transpileModule(source.slice(source.indexOf('type Town')).replace('export function atlas','function atlas'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const CELL=12;
const city={id:0,country:0,name:'Джонсон',people:120,x:4*CELL,z:4*CELL};
const block=(bx,bz,zone,band)=>({bx,bz,zone,band,x:(4+bx*8)*CELL,z:(4+bz*8)*CELL,planned:zone,buildings:1,housing:10,jobs:3});
const plot=(x,z,w,d,zone,band,occupied)=>({x:x*CELL,z:z*CELL,w,d,zone,band,occupied});
const {districtIndex,DISTRICT_TYPES,vacantColor}=new Function('CELL','Subject',code+';return {districtIndex,DISTRICT_TYPES,vacantColor}')(CELL,{Districts:11});

test('parcel raster owns physical plots only, skips street, water and foreign cells, prioritizes occupied use',()=>{
 const n=20, grid=new Uint16Array(n*n).fill(1), terrain=new Uint32Array(n*n).fill(3), at=(x,z)=>z*n+x;
 terrain[at(3,3)]=3|0x1000; terrain[at(4,3)]=1; grid[at(5,3)]=2;
 const index=districtIndex(n,grid,terrain,[{city:0,blocks:[block(0,0,1,1),block(1,0,3,2),block(2,0,4,3)],plots:[
  plot(2,2,5,3,5,1,false),plot(2,2,2,2,2,1,true),
  plot(10,2,2,2,3,2,true),plot(18,18,2,2,4,3,false),
  plot(3,3,1,1,2,1,true), // explicitly street: never retained
  plot(5,3,1,1,2,1,true), // foreign: never retained
 ]}],[city]);
 const parcel=(x,z)=>index.plots[index.cells[at(x,z)]-1];
 assert.equal(parcel(2,2)?.zone,2);
 assert.equal(parcel(2,2)?.occupied,true);
 assert.equal(parcel(4,2)?.zone,5);
 assert.equal(parcel(4,2)?.occupied,false);
 assert.equal(parcel(3,3),undefined);assert.equal(parcel(4,3),undefined);assert.equal(parcel(5,3),undefined);
 assert.equal(parcel(10,3)?.zone,3);assert.equal(parcel(18,18)?.zone,4);
 assert.equal(parcel(0,0),undefined);assert.equal(parcel(8,8),undefined);
 assert.equal(index.plots.length,4);
 for(const p of index.plots) {
  const i=at(Math.floor(p.focusX/CELL),Math.floor(p.focusZ/CELL));
  assert.equal(index.plots[index.cells[i]-1],p);
 }
 // Shared street belongs to one stable belt, independent of report order.
 const bands=()=>districtIndex(n,grid,terrain,[{city:0,blocks:[block(1,0,3,2),block(0,0,1,1)],plots:[]}],[city]);
 const b=bands();
 assert.equal(b.blocks[b.bands[at(8,4)]-1].band,2);
 assert.equal(b.blocks[b.bands[at(7,4)]-1].band,1);
 assert.equal(b.plots.length,0);
});

test('missing plot field previews free block interiors only; explicit empty data is neutral',()=>{
 const n=12, grid=new Uint16Array(n*n).fill(1), terrain=new Uint32Array(n*n).fill(3), i=(x,z)=>z*n+x;
 terrain[i(2,2)]=3|0x4000;terrain[i(3,3)]=3|0x1000;
 const preview=districtIndex(n,grid,terrain,[{city:0,blocks:[block(0,0,2,1)]}],[city]);
 assert.equal(preview.plots.length,1);
 assert.equal(preview.plots[0].fallback,true);
 assert.ok(preview.cells[i(1,1)]);
 assert.equal(preview.cells[i(2,2)],0);assert.equal(preview.cells[i(3,3)],0);assert.equal(preview.cells[i(8,8)],0);
 const empty=districtIndex(n,grid,terrain,[{city:0,blocks:[block(0,0,2,1)],plots:[]}],[city]);
 assert.equal(empty.plots.length,0);
 assert.ok(empty.cells.every(v=>v===0));
});

test('rejects malformed parcels, inaccessible query owner and only colors known city cells',()=>{
 const n=12,grid=new Uint16Array(n*n).fill(1),terrain=new Uint32Array(n*n).fill(3);
 const result=districtIndex(n,grid,terrain,[{city:0,blocks:[block(0,0,2,1)],plots:[
  plot(1,1,0,1,2,1,true),plot(1,1,10000,1,2,1,true),plot(1,1,1,1,99,1,true),
  plot(1,1,1,1,2,9,true),plot(.1,1,1,1,2,1,true),plot(-1,1,1,1,2,1,true),null,
  {...plot(1,1,1,1,2,1,true),occupied:7}
 ]},{city:8,blocks:[block(0,0,2,1)],plots:[plot(1,1,1,1,2,1,true)]}],[city]);
 assert.equal(result.plots.length,0);
 assert.ok(result.cells.every(v=>v===0));
});

function fixture(){
 const n=16,nodes=new Map(),calls=[],pending=[],locations=[],towns=[],pixels=new Map(),attrs=new Map(),errors=[];
 const context=new Proxy({fillStyle:'',measureText:()=>({width:1}),fillRect(x,z){pixels.set(z*n+x,this.fillStyle);}},{get:(t,k)=>t[k]??(()=>{})});
 const make=()=>({hidden:false,textContent:'',value:'',style:{},dataset:{},children:[],scrollTop:0,onclick:null,
  setAttribute(k,v){attrs.set(this.id+':'+k,v)},append(b){this.children.push(b)},replaceChildren(){this.children=[]},
  querySelectorAll(){return this.children.filter(c=>c.tag==='button')},querySelector(){return this.children.find(c=>c.className==='searchEmpty')},
  getBoundingClientRect(){return {left:0,top:0,width:n,height:n}},getContext(){return context}});
 const document={getElementById:id=>{if(!nodes.has(id))nodes.set(id,{...make(),id});return nodes.get(id)},createElement:tag=>({...make(),tag}),hidden:false,pointerLockElement:null};
 const window={setInterval(){},addEventListener(){}};
 const Subject={Territories:7,World:0,City:3,Country:4,Districts:11};
 const terrain=new Uint32Array(n*n).fill(3);terrain[3*n+3]=3|0x1000;
 const grid=new Uint16Array(n*n).fill(1);
 const engine={active:true,speed:1,renderer:{size:n,politics:1,cells:terrain,setTerritories(){}},controls:{enabled:true,reset(){}},describe:(what,id)=>{
  calls.push([what,id]);return new Promise((resolve,reject)=>pending.push({what,id,resolve,reject}));}};
 const build=new Function('document','window','Subject','CELL','Path2D','console',code+';return atlas;');
 const map=build(document,window,Subject,CELL,class{moveTo(){}lineTo(){}},{error:e=>errors.push(e)})(engine,(x,z)=>locations.push([x,z]),id=>towns.push(id),()=>{});
 return {map,el:document.getElementById,engine,calls,pending,pixels,attrs,locations,towns,grid,errors};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));
const report={city:0,blocks:[block(0,0,1,1),block(1,0,4,3)],plots:[plot(1,1,2,2,2,1,true),plot(4,1,2,2,3,1,false),plot(10,1,2,2,4,3,false)]};

async function resolveBase(f){
 const next=(what,value)=>{const r=f.pending.shift();assert.equal(r.what,what);r.resolve(value)};
 next(7,f.grid);await settle();
 next(0,{cities:[0],countries:[0],population:120,buildings:40,companies:2});await settle();
 next(3,city);next(4,{id:0,name:'Модертон',capital:0});await settle();
}
test('normal atlas lazily enables plot layer and renders distinct real occupied and vacant parcels',async()=>{
 const f=fixture(), normal=f.map.refresh();await resolveBase(f);await normal;
 assert.ok(f.el('districtLegend').hidden);
 assert.equal(f.calls.filter(([what])=>what===11).length,0);
 f.el('districtMode').onclick();await resolveBase(f);
 assert.equal(f.pending[0].what,11);f.pending.shift().resolve(report);await settle();
 assert.equal(f.el('districtLegend').hidden,false);
 assert.equal(f.attrs.get('districtMode:aria-pressed'),'true');
 assert.match(f.el('mapStats').textContent,/Участков 3/);
 const n=f.engine.renderer.size;
 assert.equal(f.pixels.get(n+1),DISTRICT_TYPES[2].color);
 assert.equal(f.pixels.get(n+4),vacantColor[3]);
 assert.equal(f.pixels.get(n+10),vacantColor[4]);
 assert.notEqual(f.pixels.get(n+4),DISTRICT_TYPES[3].color);
 // Gap and street cells don't inherit the color of the complete block.
 assert.equal(f.pixels.get(n+3),'#364556');
 assert.equal(f.pixels.get(3*n+3),'#15293eaa');
 const rows=f.el('places').children.filter(b=>b.className==='districtPlace');
 assert.equal(rows.length,3);
 assert.ok(rows.some(b=>b.textContent.includes('Промышленный')&&b.textContent.includes('Окраины')));
 f.el('citySearch').value='окраины';f.el('citySearch').oninput();
 assert.equal(rows.filter(b=>!b.hidden).length,1);
 f.el('geo').onclick({clientX:1.3,clientY:1.6});
 assert.deepEqual(f.locations,[[18,18]]);
 assert.deepEqual(f.towns,[0]);
 assert.equal(f.el('atlas').hidden,true);
});

test('late district report is discarded when switching modes; closed atlas stays cheap',async()=>{
 const f=fixture(), normal=f.map.refresh();await resolveBase(f);await normal;
 const oldclick=f.el('geo').onclick;
 f.el('districtMode').onclick();await resolveBase(f);
 const late=f.pending.shift();assert.equal(late.what,11);
 f.el('territoryMode').onclick();
 assert.equal(f.el('geo').onclick,null);
 oldclick({clientX:1,clientY:1});assert.deepEqual(f.locations,[]);
 await resolveBase(f);await settle();
 const current=f.el('geo').onclick;
 late.resolve(report);await settle();
 assert.equal(f.el('geo').onclick,current);
 assert.equal(f.el('districtLegend').hidden,true);
 assert.doesNotMatch(f.el('mapStats').textContent,/Участков/);
 assert.equal(f.el('places').children.filter(b=>b.className==='districtPlace').length,0);
 // If the user closed while the plot layer was selected, a periodic
 // political-border refresh must not ask for the detailed plot reports.
 f.el('districtMode').onclick();await resolveBase(f);
 const latest=f.pending.shift();latest.resolve(report);await settle();
 f.el('dismiss').onclick();
 const before=f.calls.length, work=f.map.refresh();f.pending.shift().resolve(f.grid);await work;
 assert.deepEqual(f.calls.slice(before),[[7,undefined]]);
});
