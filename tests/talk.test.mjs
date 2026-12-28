import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'vite';

test('at least a thousand prepared phrases, none of them left with a template', async () => {
  const out = await build({ configFile: false, logLevel: 'silent', build: { write: false, lib: { entry: 'web/src/talk.ts', formats: ['es'] } } });
  const code = (Array.isArray(out) ? out[0] : out).output[0].code;
  const m = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
  const all = m.allPhrases();
  assert.ok(all.size >= 1000, `${all.size}`);
  for (const p of all) assert.doesNotMatch(p, /[{}|]|undefined/);
  const talk = m.dialogue(5, null, null, 'park');
  assert.ok(talk.length >= 6 && talk[0].who === 0 && talk[1].who === 1);
  console.log('phrases', all.size);
});

test('ambient bubbles require close zoom, both speakers nearby and the same level',async()=>{
 const out=await build({configFile:false,logLevel:'silent',build:{write:false,lib:{entry:'web/src/talk.ts',formats:['es']}}});
 const code=(Array.isArray(out)?out[0]:out).output[0].code;
 const {canHear,hearingDistance}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
 const c={mode:'iso',zoom:100,eye:[0,20,0],x:0,z:0},near=[[2,0,2],[3,0,3]];
 assert.equal(canHear(c),false);
 assert.equal(hearingDistance(c,near),Infinity);
 assert.ok(hearingDistance({...c,zoom:20},near)<7);
 const free={...c,mode:'free',eye:[0,1.6,0]};
 assert.ok(hearingDistance(free,near)<7);
 assert.ok(hearingDistance(free,[[2,0,2],[15,0,2]])>7);
 assert.equal(hearingDistance({...free,eye:[0,10,0]},near),Infinity);
});
