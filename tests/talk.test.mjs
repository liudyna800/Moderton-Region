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

test('speech has one synchronized speaker, stops at the real end, and does not restart on camera approach',async()=>{
 const out=await build({configFile:false,logLevel:'silent',build:{write:false,lib:{entry:'web/src/talk.ts',formats:['es']}}});
 const code=(Array.isArray(out)?out[0]:out).output[0].code;
 const {dialogue,conversationLine,TALK_LINE_TICKS,TALK_LINES}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
 const s=1234,end=s+250,lines=dialogue(31,null,null,'park');
 assert.equal(lines.length,TALK_LINES);
 for(let k=0;k<TALK_LINES;k++)assert.equal(lines[k].who,k%2);
 assert.equal(conversationLine(s-1,s,end),-1);
 assert.equal(conversationLine(s,s,end),0);
 assert.equal(conversationLine(s+36,s,end),1);
 assert.equal(conversationLine(s+TALK_LINE_TICKS*4,s,end),4);
 assert.equal(conversationLine(end,s,end),-1);
 assert.equal(conversationLine(s+999,s,s+1000),-1,'no stale or looping script after the last line');
});

test('residents with an assigned house but no numbered apartment do not claim to be homeless',async()=>{
 const out=await build({configFile:false,logLevel:'silent',build:{write:false,lib:{entry:'web/src/talk.ts',formats:['es']}}});
 const code=(Array.isArray(out)?out[0]:out).output[0].code;
 const {answer}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
 const p={name:'Анна',age:30,aim:'home',act:'Home',joy:.8,hunger:.1,health:1,job:0,spouse:0,children:0,vehicle:0,home:1048599,flat:0,friends:[],shift:8};
 const facts={job:'',family:'',friends:'',aim:'жить спокойно'};
 assert.match(answer('home',p,facts,42),/дом|жильё/);
 assert.doesNotMatch(answer('home',p,facts,42),/трудно|квартира №0/i);
 assert.match(answer('home',{...p,home:0},facts,42),/трудно/);
 assert.match(answer('home',{...p,flat:3},facts,42),/№3/);
});
