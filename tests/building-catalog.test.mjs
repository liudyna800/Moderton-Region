import test from 'node:test';
import assert from 'node:assert/strict';
import { BUILDINGS, BUILDING_GROUPS, DEFAULT_HOUSING_KINDS, resolveBuildingKind, buildingName, fillBuildingPicker } from '../web/src/building-catalog.ts';
test('every building key occurs exactly once in the grouped menu; twelve new homes have distinct names', () => {
  const keys=BUILDING_GROUPS.flatMap(g=>g.keys);
  assert.deepEqual([...keys].sort((a,b)=>a-b),Array.from({length:42},(_,k)=>k));
  assert.equal(new Set(BUILDINGS.slice(30)).size,12);
  for(const key of DEFAULT_HOUSING_KINDS){
    assert.equal(resolveBuildingKind(key),key);
    assert.equal(buildingName({kind:key,style:1}),BUILDINGS[key]);
  }
});
test('legacy custom worlds keep their motor mapping and unavailable housing entries never alias custom kinds',()=>{
  const motor=[40,42,44], housing=[];
  assert.equal(resolveBuildingKind(27,motor,housing),40);
  assert.equal(resolveBuildingKind(29,motor,housing),44);
  assert.equal(resolveBuildingKind(30,motor,housing),undefined);
  assert.equal(resolveBuildingKind(40,motor,housing),undefined);
  assert.equal(buildingName({kind:40,style:27},motor,housing),'Автозавод');
  assert.equal(buildingName({kind:30,style:1},motor,housing),'Многоэтажка');
  assert.equal(resolveBuildingKind(-1),undefined);
  assert.equal(resolveBuildingKind(42),undefined);
});
test('cards and construction use authoritative actual housing mapping, not render styles',()=>{
  const kinds=Array.from({length:12},(_,i)=>50+i);
  assert.equal(resolveBuildingKind(35,[27,28,29],kinds),55);
  assert.equal(buildingName({kind:55,style:1},[27,28,29],kinds),BUILDINGS[35]);
  assert.equal(buildingName({kind:61,style:2},[27,28,29],kinds),BUILDINGS[41]);
});
test('native picker creates labelled groups and no invalid options in a legacy world',()=>{
  class Node {
    constructor(tag){this.tag=tag;this.children=[];}
    replaceChildren(){this.children=[];}
    append(x){this.children.push(x);}
    get childElementCount(){return this.children.length;}
  }
  globalThis.document={createElement:tag=>new Node(tag)};
  try{
    const select=new Node('select');fillBuildingPicker(select,35);
    const options=select.children.flatMap(g=>g.children);
    assert.equal(options.length,42);
    assert.equal(options.find(o=>o.selected).value,'35');
    assert.ok(select.children.every(g=>g.label&&g.childElementCount>0));
    fillBuildingPicker(select,1,[27,28,29],[]);
    assert.equal(select.children.flatMap(g=>g.children).length,30);
    assert.ok(select.children.every(g=>g.childElementCount>0));
  }finally{delete globalThis.document;}
});
