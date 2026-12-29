import assert from 'node:assert/strict';
import test from 'node:test';
import { rolldown } from 'rolldown';

globalThis.matchMedia = () => ({ matches: false });
globalThis.document = { pointerLockElement: null };
const bundle = await rolldown({ input: new URL('../web/src/engine.ts', import.meta.url).pathname });
const { output } = await bundle.generate({ format: 'esm' });
const { ModertonEngine } = await import('data:text/javascript;base64,' + Buffer.from(output[0].code).toString('base64'));

function engine() {
  return Object.assign(Object.create(ModertonEngine.prototype), {
    running: true, worker: {}, cameraRequest: 0, controlRequest: 0, followId: 0, lastView: 0,
    camera: {
      mode: 'iso', x: 34, z: 50, eye: [34, 5, 50], dir: [0, 0, 1], lookYaw: 0,
      switchTo(mode) { this.mode = mode; }
    },
    renderer: { ground: () => 0 },
    controls: { reset() {} },
    describe: async () => ({ state: 'Inside' })
  });
}

test('a late citizen lookup cannot undo the next camera choice', async () => {
  const e = engine();
  const pending = Promise.withResolvers();
  e.command = (...args) => {
    assert.deepEqual(args, [21, 34, 50, 3000, 1]);
    return pending.promise;
  };
  const lookup = e.liveNearby();
  e.setMode('pixel');
  pending.resolve(8);
  assert.equal(await lookup, false);
  assert.equal(e.camera.mode, 'pixel');
  assert.equal(e.followed_, 0);
});

test('switching residents ignores a delayed description and death frames of the previous resident', async () => {
  const e = engine();
  const pending = Promise.withResolvers();
  e.describe = (_, id) => id === 8 ? pending.promise : { state: 'Inside' };
  const old = e.live(8, false);
  assert.equal(await e.live(9, false), true);
  pending.resolve({ state: 'Moving' });
  assert.equal(await old, false);
  assert.equal(e.followed_, 9);
  let lost = 0;
  e.onLost = () => lost++;
  e.current = { words: new Uint32Array(64), follow: 8 };
  e.current.words[15] = 5;
  e.personCamera(0.016);
  assert.equal(lost, 0);
  e.current.follow = 9;
  e.current.words[15] = 0;
  e.personCamera(0.016);
  assert.equal(lost, 1);
});

test('paused first person requests frames but does not publish body movement', async () => {
  const e = engine();
  await e.live(8, false);
  const sent = [];
  e.send = m => sent.push(m);
  e.possessed = true;
  e.body = { x: 35, z: 49 };
  e.speedValue = 0;
  e.view(100);
  assert.deepEqual(sent.map(m => m.type), ['view']);
  assert.equal(sent[0].view.follow, 8);
  e.speedValue = 1;
  e.view(200);
  assert.deepEqual(sent[2].args, [14, 8, 35, 49, 0, 0]);
});

test('a pending possession cannot take over when the same resident is selected again merely to watch', async () => {
  const e = engine();
  await e.live(8, false);
  const pending = Promise.withResolvers(), commands = [];
  e.command = (...args) => { commands.push(args); return args[0] === 12 ? pending.promise : Promise.resolve(1); };
  const acquire = e.control(true);
  e.setMode('iso');
  await e.live(8, false);
  pending.resolve(1);
  await acquire;
  assert.equal(e.controlling, false);
  assert.deepEqual(commands, [[12, 8], [13, 8]], 'release queued before a new camera selection');
});

test('late possession key lookup cannot overwrite a newer view of the same resident', async () => {
  const e = engine();
  await e.live(8, false);
  const pendingKeys = Promise.withResolvers(), commands = [];
  e.command = async (...args) => { commands.push(args); return 1; };
  e.describe = () => pendingKeys.promise;
  const acquire = e.control(true);
  await Promise.resolve();
  assert.equal(e.controlling, true);
  e.setMode('iso');
  e.describe = async () => ({ state: 'Inside' });
  await e.live(8, false);
  pendingKeys.resolve({ home: 22, job: 23, flat: 4 });
  await acquire;
  assert.equal(e.controlling, false);
  assert.deepEqual(e.keys, { home: 0, job: 0, flat: 0 });
  assert.deepEqual(commands, [[12, 8], [13, 8]]);
});

test('a superseded live request cannot report success after the same resident is reselected', async () => {
  const e = engine();
  const pending = Promise.withResolvers();
  e.command = (...args) => args[0] === 12 ? pending.promise : Promise.resolve(1);
  const old = e.live(8, true);
  await Promise.resolve();
  assert.equal(e.pendingControl, true);
  e.setMode('iso');
  assert.equal(await e.live(8, false), true);
  pending.resolve(1);
  assert.equal(await old, false, 'stale UI action must not announce control or close a new card');
  assert.equal(e.controlling, false);
});

test('an indoor camera waits for room placement instead of dropping to ground zero', async () => {
  const e = engine();
  await e.live(8, false);
  e.heading = 0;
  e.renderer.occupants = { people: new Map() };
  e.current = { words: new Uint32Array(64), follow: 8 };
  const u = e.current.words, f = new Float32Array(u.buffer);
  u[15] = 1; u[21] = 1; f[16] = 50; f[17] = 80;
  const before = [...e.camera.eye];
  e.personCamera(0.016);
  assert.deepEqual(e.camera.eye, before, 'do not point the camera below the map before the room has streamed');
  e.renderer.occupants.people.set(8, { x: 51, y: 18, z: 81, heading: 0, pose: 0 });
  e.personCamera(0.016);
  assert.deepEqual(e.camera.eye, [51, 19.6, 81]);
});

test('a successful control acquisition remains usable when the following key lookup fails', async () => {
  const e=engine();
  e.command=async (...args)=>{assert.deepEqual(args,[12,8]);return 1;};
  // The resident lookup succeeds and the command acquires the body, but
  // the independent description of the house keys times out.
  let calls=0;
  e.describe=async()=>{if(++calls===1)return {state:'Moving'};throw new Error('temporary key lookup failure');};
  assert.equal(await e.live(8,true),true);
  assert.equal(e.camera.mode,'person');
  assert.equal(e.controlling,true);
  assert.deepEqual(e.keys,{home:0,job:0,flat:0},'unverified permissions stay closed');
  assert.equal(e.pendingControl,false);
  // The on-screen control toggle releases and reacquires the same body,
  // making a fresh permission lookup instead of caching the failure.
  const commands=[];
  e.command=async(...args)=>{commands.push(args);return 1;};
  e.describe=async()=>({home:22,job:23,flat:4});
  await e.control(false);
  assert.equal(e.controlling,false);
  await e.control(true);
  assert.equal(e.controlling,true);
  assert.deepEqual(e.keys,{home:22,job:23,flat:4});
  assert.deepEqual(commands,[[13,8],[12,8]]);
});
test('a delayed failed key lookup for prior control cannot reject the new view',async()=>{
  const e=engine(); await e.live(8,false);
  const pending=Promise.withResolvers();
  e.command=async()=>1;e.describe=()=>pending.promise;
  const old=e.control(true);
  await Promise.resolve();
  assert.equal(e.controlling,true);
  e.setMode('pixel');
  pending.reject(new Error('world changed'));
  await old;
  assert.equal(e.camera.mode,'pixel');
  assert.equal(e.controlling,false);
  assert.deepEqual(e.keys,{home:0,job:0,flat:0});
});
