import test from 'node:test';
import assert from 'node:assert/strict';
import { Requests, intParam, FrameWindow, SnapshotGate } from '../web/src/lifecycle.ts';

test('worker requests resolve independently and stale replies are ignored', async () => {
  const req = new Requests(1000);
  let a, b;
  const first = req.ask(id => a=id), second = req.ask(id => b=id);
  req.reply(b, 2); req.reply(a, 1); req.reply(a, 99);
  assert.deepEqual(await Promise.all([first, second]), [1,2]);
});
test('world reset rejects all requests; old worker replies cannot complete new ones', async () => {
  const req = new Requests(1000);
  let before, after;
  const first = req.ask(id=>before=id);
  const rejected = assert.rejects(first, /Мир сменился/);
  req.reset(new Error('Мир сменился'));
  await rejected;
  const second = req.ask(id=>after=id);
  assert.notEqual(before,after);
  req.reply(before,'old'); req.reply(after,'new');
  assert.equal(await second,'new');
});
test('timeouts and synchronous postMessage errors reject instead of hanging', async () => {
  const req = new Requests(20);
  await assert.rejects(req.ask(()=>{}), /не отвечает/);
  await assert.rejects(req.ask(()=>{throw new Error('clone') }), /clone/);
});
test('invalid URL values cannot make invalid world dimensions or counts', () => {
  assert.equal(intParam(null,256,64,1024),256);
  assert.equal(intParam('NaN',256,64,1024),256);
  assert.equal(intParam('Infinity',256,64,1024),256);
  assert.equal(intParam('  ',256,64,1024),256);
  assert.equal(intParam('-90',256,64,1024),64);
  assert.equal(intParam('1000000',256,64,1024),1024);
  assert.equal(intParam('512.9',256,64,1024),512);
});

test('frame flow control stops at two outstanding frames, then resumes without a backlog', () => {
  const frames = new FrameWindow();
  assert.ok(frames.available);
  frames.sent(); assert.ok(frames.available);
  frames.sent(); assert.equal(frames.available,false);
  frames.consumed(); assert.ok(frames.available);
  frames.sent(); assert.equal(frames.available,false);
  frames.consumed(); frames.consumed(); frames.consumed();
  frames.sent(); frames.sent(); assert.equal(frames.available,false);
});

test('paused transport drains static backlog and sends two quiet snapshots before idling',()=>{
 const g=new SnapshotGate();
 for(let k=0;k<25;k++){assert.ok(g.needed(0));g.sent(0,true);}
 assert.ok(g.needed(0));g.sent(0,false);assert.ok(g.needed(0));g.sent(0,false);
 assert.equal(g.needed(0),false);
 let snapshots=0;for(let k=0;k<100;k++)if(g.needed(0)){snapshots++;g.sent(0,false);}
 assert.equal(snapshots,0);
 g.invalidate();assert.ok(g.needed(0));g.sent(0,false);assert.ok(g.needed(0));g.sent(0,false);assert.equal(g.needed(0),false);
 assert.ok(g.needed(1));g.sent(1,false);assert.ok(g.needed(0));
});
