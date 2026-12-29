import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import {readFileSync} from 'node:fs';
// Exercise the real view-picker handler: the mobile HUD hides its movement
// controls while picking a camera, so their contacts must be reset first.
const source=readFileSync(new URL('../web/src/game.ts',import.meta.url),'utf8');
const start=source.indexOf("$('#views').onclick = () =>"),end=source.indexOf("$('#hand').onclick",start);
assert.ok(start>=0&&end>start);
const code=ts.transpileModule(source.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
function fixture(phone){
 const nodes=new Map(),calls=[];
 const el=id=>{if(!nodes.has(id))nodes.set(id,{hidden:true,setAttribute(k,v){this[k]=v;}});return nodes.get(id);};
 const controls={stick:{x:.8,y:-.2},lift:1,reset(){calls.push('reset');this.stick.x=this.stick.y=this.lift=0;assert.equal(el('#modes').hidden,true,'reset before hiding held controls');}};
 const group=()=>{el('#modes').hidden=true;};
 new Function('$','engine','phone','group','closeCard',code)(el,{controls},phone,group,()=>{});
 return {controls,calls,el,click:()=>el('#views').onclick()};
}
test('opening the touch camera picker releases held movement before covering the controls',()=>{
 const f=fixture(true);f.click();
 assert.deepEqual(f.controls.stick,{x:0,y:0});assert.equal(f.controls.lift,0);
 assert.equal(f.el('#modes').hidden,false);assert.deepEqual(f.calls,['reset']);
 f.click();assert.equal(f.el('#modes').hidden,true);assert.deepEqual(f.calls,['reset']);
 f.controls.stick.x=.5;f.click();assert.equal(f.controls.stick.x,0);assert.deepEqual(f.calls,['reset','reset']);
});
test('the desktop camera picker keeps its established keyboard input behavior',()=>{
 const f=fixture(false);f.click();assert.equal(f.el('#modes').hidden,false);
 assert.deepEqual(f.controls.stick,{x:.8,y:-.2});assert.equal(f.controls.lift,1);assert.deepEqual(f.calls,[]);
 f.click();assert.equal(f.el('#modes').hidden,true);
});
