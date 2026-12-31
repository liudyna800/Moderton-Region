import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import { readFileSync } from 'node:fs';
import { watchdogRows, citizenWatchdogRows } from '../web/src/watchdog-hud.ts';

const totals = { tracked: 240, stalled: 17, localSteps: 63, reroutes: 8 };
test('watchdog HUD shows world measurements, including real zero counts', () => {
  assert.deepEqual(watchdogRows(totals).slice(0, 4).map(([, value]) => value), ['240', '17', '63', '8']);
  assert.deepEqual(watchdogRows({ tracked: 0, stalled: 0, localSteps: 0, reroutes: 0 }).slice(0, 4).map(([, value]) => value), ['0', '0', '0', '0']);
  for (const invalid of [undefined, null, [], {}, { ...totals, stalled: 241 }, { ...totals, reroutes: NaN }, { ...totals, tracked: '240' }])
    assert.equal(watchdogRows(invalid), undefined);
});

test('resident row converts the exported tick count and preserves the real stage', () => {
  const stage = { stalledTicks: 73, stage: 2, recoveries: 6 };
  assert.match(citizenWatchdogRows(stage)[0][1], /Поиск другого пути · 7,3 с без продвижения/);
  assert.deepEqual(citizenWatchdogRows(stage)[1], ['Вмешательств', '6']);
  for (const invalid of [undefined, {}, { ...stage, stage: 5 }, { ...stage, stalledTicks: -1 }, { ...stage, recoveries: '6' }])
    assert.deepEqual(citizenWatchdogRows(invalid), []);
});

// Open and refresh the exact card actions used by game.ts.
const source = readFileSync(new URL('../web/src/game.ts', import.meta.url), 'utf8');
const start = source.indexOf('async function dispatcher()'), end = source.indexOf("$('#tracking').onclick", start);
assert.ok(start >= 0 && end > start);
const code = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
function fixture(describeWorld) {
  const calls = [], cards = [];
  const run = new Function('engine', 'Subject', 'trips', 'card', 'group', 'num', '$', 'followTrip', 'watchdogRows',
    'let cardEpoch=0;const beginCard=()=>++cardEpoch;' + code + ';return {dispatcher,close:beginCard};');
  const state = run({ describe: async subject => {
    calls.push(subject);
    return subject === 0 ? describeWorld() : { rubble: 0, dumped: 0, rescued: 0, treated: 0, buried: 0, demolished: 0, shipments: 0 };
  } }, { World: 0, Services: 8 }, () => [], (...args) => cards.push(args), () => {}, String, () => ({ dataset: {} }), () => {}, watchdogRows);
  return { ...state, calls, cards, latest: () => cards.at(-1) };
}
const open = f => f.latest()[2].find(a => a.label === 'Движение NPC').run();

test('global report is queried only when opened or refreshed, and missing data is not a zero', async () => {
  let result = { watchdog: totals };
  const f = fixture(() => result);
  await f.dispatcher();
  assert.deepEqual(f.calls, [8], 'existing service card does not fetch or poll full world stats');
  await open(f);
  assert.equal(f.latest()[0], 'Движение NPC · весь мир');
  assert.equal(new Map(f.latest()[1]).get('Без продвижения ≥ 5 с'), '17');
  assert.deepEqual(f.calls, [8, 0]);
  const stale = f.latest()[4].refresh;
  result = undefined;
  await stale();
  assert.deepEqual(f.latest()[1], [['Статус', 'Нет данных контроля движения']]);
  await stale();
  assert.deepEqual(f.calls, [8, 0, 0], 'an old refresh closure cannot reopen a superseded card');
  result = { watchdog: { ...totals, stalled: 12 } };
  await f.latest()[4].refresh();
  assert.equal(new Map(f.latest()[1]).get('Без продвижения ≥ 5 с'), '12');
  await f.latest()[2][0].run();
  assert.equal(f.latest()[0], 'Службы города');
});

test('an abandoned diagnostics request cannot replace a newer card', async () => {
  let finish;
  const f = fixture(() => new Promise(resolve => { finish = resolve; }));
  await f.dispatcher();
  const pending = open(f);
  f.close();
  finish({ watchdog: totals });
  await pending;
  assert.equal(f.cards.length, 1);
});
