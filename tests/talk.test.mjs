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
