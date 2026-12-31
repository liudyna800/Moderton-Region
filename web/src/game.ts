import { bindStick, bindLift } from './touch-controls';
import { hash } from './math';
import { intParam } from './lifecycle';
import { store } from './world-store';
import { exportWorld, isWorldBackup } from './world-download';
import { readWorldFile } from './world-import';
import { answer, ASK, dialogue, canHear, hearingDistance, conversationLine, TALK_LINE_TICKS, TALK_LINES, type Line, type Topic } from './talk';
import { trips as listTrips } from './fleet';
import { CELL } from './protocol';
import { atlas } from './atlas';
import { watchdogRows, citizenWatchdogRows } from './watchdog-hud';
import { decorate } from './icons';
import { cityMetrics, citizenMetrics, cityMarket, buildingMetrics, readDistrictReport, districtOverviewRows, districtDetailsRows, districtPage, districtPlotCenter, DISTRICT_NAMES, DISTRICT_BANDS, readRoadworkReport, roadworkRows, roadworkTarget, type Metric } from './city-hud';
/** Moderton Region: the god game on top of Moderton Engine. */
import { EventKind, ModertonEngine, Shot, Subject, type CameraMode, type GameEvent, type Hit, type Quality } from './index';
import { Terrain } from './engine';
import { BUILDINGS, DEFAULT_MOTOR_KINDS, DEFAULT_HOUSING_KINDS, resolveBuildingKind, buildingName, fillBuildingPicker } from './building-catalog';

const $ = <T extends HTMLElement>(q: string): T => document.querySelector<T>(q)!;
const all = (q: string): HTMLButtonElement[] => [...document.querySelectorAll<HTMLButtonElement>(q)];
const params = new URLSearchParams(location.search);
const phone = matchMedia('(pointer: coarse)').matches;
const num = (v: number): string => Math.round(v).toLocaleString('ru');
const percent = (v: number): string => `${Math.round(v * 100)}%`;
const safe = (s: unknown): string => String(s ?? '—').replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

let motorKinds: readonly number[] = DEFAULT_MOTOR_KINDS, housingKinds: readonly number[] = DEFAULT_HOUSING_KINDS;
const nameOfBuilding = (b: { kind?: number; style?: number }): string | undefined => buildingName(b, motorKinds, housingKinds);
const ACTS: Record<string, string> = { Home: 'дома', Sleep: 'спит', Work: 'работает', Eat: 'ест', Shop: 'в магазине', Leisure: 'отдыхает', Study: 'учится', Heal: 'лечится', Shelter: 'прячется', Repair: 'чинит окна', Build: 'строит', Visit: 'в гостях', Cook:'готовит еду', Wash:'умывается', Bathe:'моется', Clean:'убирает дома', Dishes:'моет посуду', Read:'читает', Relax:'отдыхает дома', Laundry:'стирает бельё', Plants:'ухаживает за растениями', Walk:'гуляет пешком', Phone:'сидит в телефоне' };
const AIMS: Record<string, string> = { home: 'найти жильё', play: 'играть с друзьями', school: 'закончить школу', rest: 'спокойная старость', job: 'найти работу', car: 'купить машину', love: 'найти любовь', child: 'завести ребёнка', money: 'накопить денег', skill: 'стать мастером', friends: 'чаще видеть друзей' };
const PARKS = ['Парк с фонтаном', 'Детская площадка', 'Спортплощадка', 'Парк с прудом', 'Цветочный сквер'];
const RANKS: Record<string, string> = { Mayor: 'мэр', President: 'президент', Soldier: 'солдат' };

interface Tool { name: string; hint: string; drag?: boolean; use: (h: Hit) => Promise<unknown> | void }
const engine = new ModertonEngine($<HTMLCanvasElement>('#view'));
Object.assign(window, { moderton: engine });
engine.controls.enabled = false;

let hide = 0;
const say = (text: string): void => { $('#note').textContent = text; $('#note').hidden = false; clearTimeout(hide); hide = window.setTimeout(() => ($('#note').hidden = true), 4500); };
engine.onError = (m) => { clearTimeout(hide); $('#note').textContent = m; $('#note').hidden = false; };
const report = (e: unknown): void => { console.error(e); say(e instanceof Error ? e.message : String(e)); };
window.addEventListener('unhandledrejection', (e) => { e.preventDefault(); report(e.reason); });

// ---- tools --------------------------------------------------------------------------------------

let frontier = false;
let kind = 1, tool = '', from: Hit | null = null, last = 0;
const land = (type: Terrain) => (h: Hit) => engine.paint(h.x, h.z, 26, type);
const near = async (h: Hit): Promise<any> => {
  const w = await engine.describe(Subject.World);
  let best: any = null, d = 1e9;
  for (const id of w.cities) { const c = await engine.describe(Subject.City, id), q = Math.hypot(c.x - h.x, c.z - h.z); if (q < d) { d = q; best = c; } }
  return best;
};
const building = async (h: Hit): Promise<number> => (await engine.describe(Subject.Cell, h.cell))?.building ?? 0;
const TOOLS: Record<string, Tool> = {
  pioneers: { name: 'Люди', hint: 'Нажми на сушу, чтобы поселить 24 человека. В городе они присоединятся к жителям.', use: async (h) => {
    const id = await engine.command(23, Math.floor(h.x/CELL), Math.floor(h.z/CELL), 24);
    if (id < 0) return say('Нужна свободная суша под квартал или место внутри города');
    group('');
    say('Прибыли 24 жителя. Стройка идёт сама. Добавить людей можно через «Стройка».');
    void map.refresh();
  } },
  country: { name: 'Страна', hint: 'Нажми на свободную землю: появится страна со столицей', use: async (h) => {
    if (await engine.foundCity(-1, h.x, h.z, frontier ? 24 : 800) >= 0) return;
    const w = await engine.describe(Subject.World);
    say(w.countries.length >= 60 ? 'Больше стран добавить нельзя' : 'Здесь не хватает ровной свободной земли');
  } },
  city: { name: 'Город', hint: 'Нажми на землю: город войдёт в ближайшую страну', use: async (h) => {
    const c = await near(h);
    if (!c) return say('Сначала создай страну');
    if (await engine.foundCity(c.country, h.x, h.z, frontier ? 24 : 600) < 0) say('Здесь не хватает ровной свободной земли');
  } },
  build: { name: 'Здание', hint: 'Выбери здание и нажми на место', use: async (h) => {
    const actualKind = resolveBuildingKind(kind, motorKinds, housingKinds);
    if (actualKind === undefined) return say('Этот тип здания пока недоступен');
    const c = await near(h);
    if (frontier && !c) return say('Сначала высади жителей через «Стройка → Люди»');
    const owner = (await engine.describe(Subject.Cell,h.cell))?.city;
    const id = owner >= 0 ? owner : c?.id ?? -1;
    if (!await engine.build(actualKind, h.x, h.z, id, id >= 0 ? 0.02 : 1)) say(actualKind === 9 ? 'Для ТЭЦ нужен свободный участок у дороги в промышленном районе' : 'Нужен свободный участок рядом с дорогой');
    else if (id>=0) say('Стройплощадка готова. Жители достроят здание.');
  } },
  road: { name: 'Дорога', hint: 'Нажми на начало дороги, затем на конец', use: async (h) => {
    if (!from) { from = h; return say('Теперь нажми на конец дороги'); }
    const a = from; from = null;
    if (!await engine.road(a.x, a.z, h.x, h.z)) say('Дорогу здесь не проложить');
  } },
  remove: { name: 'Снести', hint: 'Нажми на здание или дорогу', use: async (h) => { const b = await building(h); if (b) await engine.demolish(b, true); else await engine.removeRoad(h.x, h.z); } },
  raise: { name: 'Поднять', hint: 'Веди по земле, чтобы поднять её', drag: true, use: (h) => engine.sculpt(h.x, h.z, 30, 1.2) },
  lower: { name: 'Опустить', hint: 'Веди по земле, чтобы опустить её', drag: true, use: (h) => engine.sculpt(h.x, h.z, 30, -1.2) },
  grass: { name: 'Луг', hint: 'Веди по земле', drag: true, use: land(Terrain.Grass) },
  forest: { name: 'Лес', hint: 'Веди по земле', drag: true, use: land(Terrain.Forest) },
  sand: { name: 'Песок', hint: 'Веди по земле', drag: true, use: land(Terrain.Sand) },
  blast: { name: 'Взрыв', hint: 'Нажми на цель', use: (h) => engine.explode(h.x, h.y + 4, h.z, 13, 480) },
  drone: { name: 'Шахеды', hint: 'Нажми на цель: прилетят пять шахедов', use: async (h) => { for (let k = 0; k < 5; k++) await engine.launch(Shot.Drone, [h.x - 420, 70, h.z - 160 + k * 45], [h.x + k * 9 - 18, h.y + 4, h.z]); } },
  missile: { name: 'Ракета', hint: 'Нажми на цель', use: (h) => engine.launch(Shot.Missile, [h.x - 700, 160, h.z - 300], [h.x, h.y + 3, h.z]) },
  fire: { name: 'Пожар', hint: 'Нажми на здание', use: async (h) => { const b = await building(h); if (b) await engine.ignite(b, 60); else say('Здесь нет здания'); } },
  dark: { name: 'Без света', hint: 'Нажми на здание: авария отключит его на два часа', use: async (h) => { const b = await building(h); if (b) { await engine.cutPower(b, 1200); say('Здание осталось без света'); } else say('Здесь нет здания'); } },
};
const GROUPS: Record<string, string[]> = { found: ['country', 'city', 'build', 'road', 'remove'], land: ['raise', 'lower', 'grass', 'forest', 'sand'], harm: ['blast', 'missile', 'drone', 'fire', 'dark'] };

function choose(id: string): void {
  tool = id; from = null;
  const t = TOOLS[id];
  for (const b of all('#tray [data-tool]')) b.setAttribute('aria-pressed', String(b.dataset.tool === id));
  $('#kind').hidden = id !== 'build';
  engine.controls.brush = t?.drag ? (u, v) => { const now = performance.now(), h = engine.pick(u, v); if (h && now - last > 90) { last = now; void t.use(h); } } : null;
  if (t) say(t.hint);
}
function group(id: string): void {
  stopTracking();
  const tray = $('#tray'), open = tray.dataset.group === id && !tray.hidden;
  choose('');
  $('#modes').hidden=true;
  $('#views').setAttribute('aria-pressed','false');
  $('#hand').setAttribute('aria-pressed', String(!id || open));
  tray.hidden = open || !id; tray.dataset.group = id;
  for (const b of all('[data-group]:not(#tray)')) b.setAttribute('aria-pressed', String(!tray.hidden && b.dataset.group === id));
  if (tray.hidden) return;
  closeCard();
  const tools = frontier && id === 'found' ? ['pioneers','build','road','remove','country'] : GROUPS[id];
  $('#tools').innerHTML = tools.map((k) => `<button data-tool="${k}" aria-pressed="false">${TOOLS[k].name}</button>`).join('');
  all('#tools button').forEach(decorate);
  for (const b of all('#tools button')) b.onclick = () => choose(tool === b.dataset.tool ? '' : b.dataset.tool!);
}

// ---- cards --------------------------------------------------------------------------------------

type Row = [string, string];
interface Action { label: string; run: () => unknown }
let cardEpoch = 0, cardKey = '', refreshCard: (() => Promise<void>) | undefined;
interface CardDetail { key: string; metrics?: Metric[]; refresh?: () => Promise<void> }
function beginCard(): number { return ++cardEpoch; }
function closeCard(): void { beginCard(); refreshCard = undefined; cardKey = ''; endTalk(); $('#card').hidden = true; }
$('#updateCard').onclick = async () => {
  const button = $<HTMLButtonElement>('#updateCard'), update = refreshCard;
  if (!update || button.disabled) return;
  const before = cardKey, scroll = $('#card').scrollTop;
  button.disabled = true;
  try { await update(); if (before === cardKey && !$('#card').hidden) $('#card').scrollTop = scroll; }
  catch (e) { report(e); }
  finally { button.disabled = false; }
};
function showMetrics(metrics: Metric[]): void {
  const section = $('#cardMetrics');
  section.replaceChildren(...metrics.map(m => {
    const row = document.createElement('div'); row.className = 'metric';
    const label = document.createElement('span'); label.textContent = m.label;
    const value = document.createElement('strong'); value.textContent = m.value;
    const bar = document.createElement('span'); bar.className = 'metricBar';
    const fill = document.createElement('span'); fill.style.width = `${Math.round(m.fraction * 100)}%`;
    fill.dataset.level = m.fraction < .4 ? 'low' : m.fraction < .75 ? 'mid' : 'high';
    bar.append(fill); row.append(label, value, bar); return row;
  }));
  section.hidden = !metrics.length;
}
function card(title: string, rows: Row[], actions: Action[] = [], conversation = false, detail?: CardDetail): void {
  if (!conversation) endTalk();
  $('#card').dataset.list='false';
  $('#title').textContent = title;
  cardKey = detail?.key ?? ''; refreshCard = detail?.refresh;
  $('#updateCard').hidden = !refreshCard; showMetrics(detail?.metrics ?? []);
  $('#rows').innerHTML = rows.map(([a, b]) => `<dt>${safe(a)}</dt><dd>${safe(b)}</dd>`).join('');
  const box = $('#actions'); $('#card').scrollTop = 0;
  box.replaceChildren(...actions.map((a) => {
    const b = document.createElement('button'); b.textContent = a.label;
    b.onclick = async () => {
      if (b.disabled) return;
      b.disabled = true;
      try { await a.run(); } catch (e) { report(e); }
      finally { b.disabled = false; }
    };
    return b;
  }));
  $('#card').hidden = false;
}
let tracking = 0, trackingEpoch = 0;
const trips = () => listTrips(engine.renderer.fleet.data);
function stopTracking(): void { tracking = 0; trackingEpoch++; $('#tracking').hidden = true; }
/** Keeps the camera over one vehicle until its trip is over. */
function followTrip(id: number): void {
  if (!trips().some((v) => v.id === id)) return say('Этот рейс уже закончился');
  group(''); closeCard(); $('#note').hidden = true;
  engine.setMode('iso'); mark(); engine.camera.zoom = 49; engine.camera.pitch = 1.04;
  tracking = id; const epoch = ++trackingEpoch; $('#tracking').hidden = false;
  const frame = (): void => {
    if (tracking !== id || epoch !== trackingEpoch) return;
    const t = trips().find((v) => v.id === id);
    if (!t) { stopTracking(); say('Рейс закончился'); return; }
    engine.camera.x += (t.x - engine.camera.x) * 0.2; engine.camera.z += (t.z - engine.camera.z) * 0.2;
    $('#tracking').textContent = t.label + '　×';
    requestAnimationFrame(frame);
  };
  frame();
}
async function dispatcher(): Promise<void> {
  group('');
  const token = beginCard();
  const action=(label:string,run:()=>unknown):Action=>({label,run:()=>token===cardEpoch?run():undefined});
  const unavailable = ():void => {
    if(token!==cardEpoch)return;
    card('Службы города',[['Статус','Не удалось загрузить службы города']], [action('Повторить',dispatcher)]);
  };
  try {
    const s = await engine.describe(Subject.Services);
    if (token !== cardEpoch) return;
    if (!s) return unavailable();
    const list = trips().sort((a, b) => a.duty - b.duty);
    card('Службы города', [
      ['Машин на выезде', num(list.length)], ['Завалов осталось', num(s.rubble)], ['Вывезено на свалку', num(s.dumped)], ['Спасено людей', num(s.rescued)],
      ['Получили помощь врачей', num(s.treated)], ['Похоронено', num(s.buried)], ['Разобрано домов', num(s.demolished)], ['Рейсов с материалами', num(s.shipments)],
    ], [action('Обновить',dispatcher), action('Движение NPC', pedestrianWatchdog), ...list.slice(0, 40).map((t) => action(t.label,()=>followTrip(t.id)))]);
    $('#card').dataset.list = 'true'; $('#card').scrollTop = 0;
  } catch { unavailable(); }
}
/** Read only when the player opens or refreshes this card, never per frame. */
async function pedestrianWatchdog(): Promise<void> {
  const token = beginCard();
  const back = { label: 'Службы города', run: () => token === cardEpoch ? dispatcher() : undefined };
  const detail = { key: 'world:watchdog', refresh: () => token === cardEpoch ? pedestrianWatchdog() : Promise.resolve() };
  let rows: Row[] | undefined;
  try {
    const world = await engine.describe(Subject.World);
    rows = watchdogRows(world?.watchdog);
  } catch { /* allow refresh after a dropped worker reply */ }
  if (token !== cardEpoch) return;
  card('Движение NPC · весь мир', rows ?? [['Статус', 'Нет данных контроля движения']], [back], false, detail);
}
$('#tracking').onclick=stopTracking;
$('#dispatch').onclick=()=>void dispatcher();
$('#view').addEventListener('pointerdown',stopTracking);

async function citizen(id: number): Promise<void> {
  const token = beginCard();
  const unavailable = (message: string): void => {
    if (token !== cardEpoch) return;
    card('Житель', [['Статус', message]], [{ label: 'Повторить', run: () => token === cardEpoch ? citizen(id) : undefined }], false,
      { key: 'retry:citizen:'+id, refresh: () => token === cardEpoch ? citizen(id) : Promise.resolve() });
  };
  try {
  const p = await engine.describe(Subject.Citizen, id);
  if (token !== cardEpoch) return;
  if (!p) return unavailable('Этого жителя больше нет');
  const c = p.city >= 0 ? await engine.describe(Subject.City, p.city) : null;
  const named = async (list: number[]): Promise<string> => (await Promise.all(list.filter(Boolean).map((h) => engine.describe(Subject.Citizen, h)))).filter(Boolean).map((q: any) => q.name).join(', ');
  const [family, friends, host] = await Promise.all([named([p.spouse, p.mother, p.father]), named(p.friends), p.host ? engine.describe(Subject.Citizen, p.host) : null]);
  if (token !== cardEpoch) return;
  // This card can stay open while the resident walks across town. Ask for
  // their current position on each click, and ignore replies from old cards
  // or older requests within the same card.
  let locationRequest = 0;
  const locate = async (): Promise<void> => {
    if (token !== cardEpoch) return;
    const request = ++locationRequest;
    try {
      const current = await engine.describe(Subject.Citizen, id);
      if (token !== cardEpoch || request !== locationRequest) return;
      if (!current) return say('Этого жителя больше нет');
      look(current.x, current.z);
    } catch (e) {
      if (token === cardEpoch && request === locationRequest) report(e);
    }
  };
  card(p.name, [['Возраст', `${Math.floor(p.age)}`], ['Город', c?.name ?? 'нет'], ['Занятие', p.state === 'Army' ? 'служит в армии' : RANKS[p.rank] ?? ACTS[p.act] ?? '—'], ['Деньги', num(p.money)], ['Опыт', percent(p.skill)], ['Цель', AIMS[p.aim] ?? '—'], ...(p.watchdog ? citizenWatchdogRows(p.watchdog) : []), ['Семья', family || 'живёт один'], ['Друзья', friends || 'нет'], ...(p.host ? [['В гостях у', host?.name ?? '—'] as Row] : []), ...(p.flat ? [['Квартира', `№${p.flat}`] as Row] : []), ...(p.job ? [['Смена', `с ${p.shift}:00 до ${(p.shift + 8) % 24}:00${p.shift >= 20 ? ', ночная' : ''}`] as Row] : []), ['Детей', `${p.children}`], ['Машина', p.vehicle ? `№${p.vehicle}` : 'нет'], ...(p.riding ? [['В машине', `№${p.riding}`] as Row] : [])],
    [{ label: 'Поговорить', run: () => talk(id) }, { label: 'Смотреть его глазами', run: () => person(id, false) }, { label: 'Управлять им', run: () => person(id, true) }, { label: 'Где находится', run: locate }, ...(p.home ? [{ label: 'Дом жителя', run: () => house(p.home, true) }] : []), ...(p.job ? [{ label: 'Место работы', run: () => house(p.job, true) }] : []), ...(p.vehicle ? [{ label: 'Машина', run: () => vehicle(p.vehicle) }] : [])], false,
    { key: 'citizen:'+id, metrics: citizenMetrics(p), refresh: () => citizen(id) });
  } catch { unavailable('Не удалось загрузить данные. Попробуй ещё раз'); }
}
async function house(id: number, focus = false): Promise<void> {
  const token = beginCard();
  const unavailable = (message: string): void => {
    if (token !== cardEpoch) return;
    card('Здание', [['Статус', message]], [{ label: 'Повторить', run: () => token === cardEpoch ? house(id, focus) : undefined }], false,
      { key: 'retry:house:'+id, refresh: () => token === cardEpoch ? house(id, focus) : Promise.resolve() });
  };
  try {
  const b = await engine.describe(Subject.Building, id);
  if (token !== cardEpoch) return;
  if (!b) return unavailable('Этого здания больше нет');
  // A new building may reuse a slot before its render update arrives.
  // Do not focus or name it using the previous building's geometry.
  const cached = engine.renderer.buildings.get(id & 0xfffff);
  const shape = cached?.handle === id ? cached : undefined;
  if (focus && shape) look((shape.x + shape.w/2)*CELL, (shape.z + shape.d/2)*CELL);
  const rows: Row[] = [['Этажей', `${b.floors}`], ['Внутри людей', `${b.occupants}`], ['Живёт', `${b.residents}`], ['Сотрудников', `${b.workers}`], ['Свет', b.powered ? 'есть' : 'нет']];
  if (b.workers && b.style > 2) rows.push(['Работает ночью', b.nights ? 'да, посменно' : b.locked ? 'нет, закрыто на ключ' : 'нет']);
  if (b.condemned) {
    rows.unshift(['Состояние', 'Опасный, под снос'], ['Городская служба', b.cleanup === 2 ? 'Бригада на месте' : b.cleanup === 1 ? 'Бригада едет' : 'Нет активной бригады']);
  }
  if(b.rubble) rows.unshift(['Завалы', num(b.rubble) + ' (кузов вмещает 10)']);
  else if(b.cleared) rows.unshift(['Завалы','Убраны']);
  if (b.repair) rows.unshift(['Ремонт', ['', 'ждёт вывоза завалов', 'наводят порядок в комнатах', 'чинят проводку и вешают временные лампочки', 'закрывают окна фанерой', 'счищают гарь', 'восстанавливают каркас', 'кладут стены', 'чинят перегородки и полы', 'чинят потолки', 'ждёт новых стёкол'][b.repair]]);
  if (b.repair) {
    const n = Math.max(1, Math.round(b.days));
    rows.splice(1, 0, ['Осталось примерно', `${num(n)} ${n % 10 === 1 && n % 100 !== 11 ? 'день' : n % 10 > 1 && n % 10 < 5 && (n % 100 < 10 || n % 100 > 20) ? 'дня' : 'дней'}`],
      ['Бригада', b.crew ? 'на месте' : 'ждёт следующей смены'], ['Платит', `${['город', b.owner, 'жильцы дома'][b.ownerKind]}, есть ${num(b.funds)}, нужно ${num(b.cost)}`],
      ['Решение владельца', b.choice === 3 ? `отложил восстановление примерно на ${num(Math.max(1, Math.round(b.wait)))} дн.` : b.ownerKind === 0 ? (b.slow > 1.2 ? 'чинить по мере денег в бюджете' : 'чинить сразу') : b.choice === 2 ? 'чинить частями, недостающее добавит город' : 'чинить сразу, денег хватает']);
  }
  if(b.wiring) rows.unshift(['Проводка','Нужен ремонт']);
  if (b.reactor) rows.push(['Температура реактора', `${Math.round(b.reactor.temp)}°`]);
  if (b.style === 29) rows.unshift(['Занято и забронировано', `${b.parking} из 14`]);
  if (b.style === 27 || b.style === 28) rows.unshift(['Машин в наличии', num(b.cars)]);
  const parkName = b.style === 21 && shape ? PARKS[hash(shape.seed) % 5] : null;
  if (b.owner) rows.push(['Владелец', b.owner]);
  if (b.locked) rows.push(['Вход', 'Закрыто']);
  card(parkName ?? nameOfBuilding(b) ?? 'Здание', rows, b.city >= 0 ? [{ label: 'Город', run: () => town(b.city) }] : [], false,
    { key: 'building:'+id, metrics: buildingMetrics(b), refresh: () => house(id) });
  } catch { unavailable('Не удалось загрузить данные. Попробуй ещё раз'); }
}
async function vehicle(id: number): Promise<void> {
  const token = beginCard();
  const unavailable = (message: string): void => {
    if (token !== cardEpoch) return;
    card('Машина', [['Статус', message]], [{ label: 'Повторить', run: () => token === cardEpoch ? vehicle(id) : undefined }], false,
      { key: 'retry:vehicle:'+id, refresh: () => token === cardEpoch ? vehicle(id) : Promise.resolve() });
  };
  try {
  const v = await engine.describe(Subject.Vehicle, id);
  if (token !== cardEpoch) return;
  if (!v) return unavailable('Этой машины больше нет');
  const owner = v.ownerKind === 'citizen' ? await engine.describe(Subject.Citizen, v.owner)
    : v.ownerKind === 'city' ? await engine.describe(Subject.City, v.owner)
    : await engine.describe(Subject.Building, v.owner);
  const [driver, goal, riders] = await Promise.all([
    v.driver ? engine.describe(Subject.Citizen, v.driver) : null,
    v.goal ? engine.describe(Subject.Building, v.goal) : null,
    Promise.all(v.passengers.map((h: number) => engine.describe(Subject.Citizen, h))),
  ]);
  if (token !== cardEpoch) return;
  const rows: Row[] = [['Владелец', owner?.name ?? (owner ? nameOfBuilding(owner) : undefined) ?? 'Муниципалитет'],
    ['Состояние', v.parked ? 'на стоянке' : v.stalled ? 'остановилась вне парковки' : 'в пути'],
    ['Пассажиры', riders.map((p) => p?.name).filter(Boolean).join(', ') || 'нет']];
  if (driver) rows.push(['Водитель', driver.name]);
  if (goal) rows.push(['Куда едет', nameOfBuilding(goal) ?? 'Здание']);
  // The vehicle may move while the card stays open. Read its current
  // location at click time, and discard replies for superseded requests.
  let locationRequest = 0;
  const locate = async (): Promise<void> => {
    if (token !== cardEpoch) return;
    const request = ++locationRequest;
    try {
      const current = await engine.describe(Subject.Vehicle, id);
      if (token !== cardEpoch || request !== locationRequest) return;
      if (!current) return say('Этой машины больше нет');
      look(current.x, current.z);
    } catch (e) {
      if (token === cardEpoch && request === locationRequest) report(e);
    }
  };
  card(`Машина №${id}`, rows, [
    { label: 'Показать на карте', run: locate },
    ...(v.driver ? [{ label: 'О водителе', run: () => citizen(v.driver) }, { label: 'Глазами водителя', run: () => person(v.driver, false) }] : []),
  ], false, { key: 'vehicle:'+id, refresh: () => vehicle(id) });
  } catch { unavailable('Не удалось загрузить данные. Попробуй ещё раз'); }
}
async function town(id: number, market = false): Promise<void> {
  const token = beginCard();
  const unavailable = (message: string): void => {
    if (token !== cardEpoch) return;
    card('Город', [['Статус', message]], [{ label: 'Повторить', run: () => token === cardEpoch ? town(id, market) : undefined }], false,
      { key: 'retry:town:'+id, refresh: () => token === cardEpoch ? town(id, market) : Promise.resolve() });
  };
  try {
  const c = await engine.describe(Subject.City, id);
  if (token !== cardEpoch) return;
  if (!c) return unavailable('Этого города больше нет');
  const country = await engine.describe(Subject.Country, c.country);
  if (token !== cardEpoch) return;
  const rows: Row[] = market ? cityMarket(c) : [['Страна', country?.name ?? '—'], ['Кварталов', num(c.blocks)], ['Зданий', num(c.buildings)], ['Строится', num(c.sites)], ['Мэр', c.mayorName || 'не выбран'], ['Жителей', num(c.people)], ['Без работы', num(c.jobless)], ['Без дома', num(c.homeless)], ['Зданий без света', num(c.dark)], ['Бюджет', num(c.cash)]];
  card(market ? c.name+' · Рынок' : c.name, rows,
    [{ label: market ? 'Обзор города' : 'Рынок и ресурсы', run: () => town(id, !market) }, { label: 'Участки', run: () => townDistricts(id) }, { label: 'Дорожные работы', run: () => townRoadworks(id) }, { label: 'Показать на карте', run: () => look(c.x, c.z) }, { label: 'Страна', run: () => state(c.country) }, ...(c.mayor ? [{ label: 'О мэре', run: () => citizen(c.mayor) }] : [])], false,
    { key: (market ? 'market:' : 'city:')+id, metrics: market ? [] : cityMetrics(c), refresh: () => town(id, market) });
  } catch { unavailable('Не удалось загрузить данные. Попробуй ещё раз'); }
}
/** Road queues are requested only when visiting/refreshing the city card,
 * never every simulation tick or animation frame. */
async function townRoadworks(id:number):Promise<void> {
  const token=beginCard();
  const [cityResult,reportResult]=await Promise.allSettled([
    engine.describe(Subject.City,id),
    engine.describe(Subject.Roadworks,id),
  ]);
  if(token!==cardEpoch)return;
  const c=cityResult.status==='fulfilled'?cityResult.value:null;
  const queue=readRoadworkReport(reportResult.status==='fulfilled'?reportResult.value:null,id);
  const action=(label:string,run:()=>unknown):Action=>({label,run:()=>token===cardEpoch?run():undefined});
  // A failed refresh has already invalidated the previous card's actions.
  // Replace the outdated snapshot with a usable retry/back card.
  if(!c||!queue) {
    card(c?c.name+' · Дорожные работы':'Дорожные работы',[
      ['Статус',cityResult.status==='fulfilled'&&!c?'Город больше не существует':'Не удалось загрузить дорожные работы'],
    ],[action('Повторить',()=>townRoadworks(id)),...(c?[action('Обзор города',()=>town(id))]:[])],false,
    {key:'roadworks:'+id,refresh:()=>townRoadworks(id)});
    return;
  }
  const actions:Action[]=[];
  const active=roadworkTarget(queue,true);
  const available=roadworkTarget(queue);
  if(available) actions.push(action(active?'Показать следующий участок':'Показать участок из очереди',async()=>{
    // The queue can advance while this snapshot is displayed. Navigate to
    // an actual current queued cell, not a completed construction site.
    const current=readRoadworkReport(await engine.describe(Subject.Roadworks,id),id);
    if(token!==cardEpoch)return;
    if(!current)return say('Не удалось обновить дорожные работы');
    const target=roadworkTarget(current);
    if(!target)return townRoadworks(id);
    look(target.x,target.z);
  }));
  actions.push(action('Обзор города',()=>town(id)),action('Участки',()=>townDistricts(id)));
  card(c.name+' · Дорожные работы',roadworkRows(queue),actions,false,
    { key:'roadworks:'+id,refresh:()=>townRoadworks(id) });
}
/** Districts are derived by the simulation, without changing old saved cities. */
async function townDistricts(id: number, zone = 0, requestedPage = 0): Promise<void> {
  const token = beginCard();
  const [cityResult,reportResult] = await Promise.allSettled([
    engine.describe(Subject.City, id),
    engine.describe(Subject.Districts, id),
  ]);
  if (token !== cardEpoch) return;
  const c=cityResult.status==='fulfilled'?cityResult.value:null;
  const report=readDistrictReport(reportResult.status==='fulfilled'?reportResult.value:null,id);
  // An old button can still be visible while the next card loads. It must
  // not move the camera or open a new card over that more recent request.
  const action=(label:string,run:()=>unknown):Action=>({label,run:()=>token===cardEpoch?run():undefined});
  if (!c||!report) {
    card(c?c.name+' · Участки':'Участки',[
      ['Статус',cityResult.status==='fulfilled'&&!c?'Город больше не существует':'Не удалось загрузить участки города'],
    ],[action('Повторить',()=>townDistricts(id,zone,requestedPage)),...(c?[action('Обзор города',()=>town(id))]:[])],false,
    {key:'district:'+id+':'+zone+':'+requestedPage,refresh:()=>townDistricts(id,zone,requestedPage)});
    return;
  }
  const overview=action('Все участки',()=>townDistricts(id));
  const city=action('Обзор города',()=>town(id));
  const market=action('Рынок и ресурсы',()=>town(id,true));
  const active=[...new Set(report.plots.map(p=>p.zone))].sort((a,b)=>a-b);
  if (!active.includes(zone)) {
    card(c.name+' · Участки',districtOverviewRows(report),[
      ...active.map(s=>action(DISTRICT_NAMES[s],()=>townDistricts(id,s))),
      city,market,
    ],false,{key:'districts:'+id,refresh:()=>townDistricts(id)});
    return;
  }
  const {plots,visible,page,pages,representative}=districtPage(report,zone,requestedPage);
  const actions:Action[]=[];
  if (representative) actions.push(action('Показать участок',()=>look(...districtPlotCenter(representative,CELL))));
  actions.push(overview,city);
  if (page>0) actions.push(action('← Участки',()=>townDistricts(id,zone,page-1)));
  if (page+1<pages) actions.push(action('Участки →',()=>townDistricts(id,zone,page+1)));
  visible.forEach((p,i)=>actions.push(action(
    'Участок '+(page*8+i+1)+' · '+(p.occupied?'занят':'свободен')+' · '+DISTRICT_BANDS[p.band],
    ()=>look(...districtPlotCenter(p,CELL)))));
  const rows=districtDetailsRows(plots);
  if (pages>1) rows.push(['Список участков',String(page+1)+' / '+String(pages)]);
  card(c.name+' · '+DISTRICT_NAMES[zone],rows,actions,false,
    {key:'district:'+id+':'+zone+':'+page,refresh:()=>townDistricts(id,zone,page)});
}

async function state(id: number): Promise<void> {
  const token = beginCard();
  const c = await engine.describe(Subject.Country, id), w = await engine.describe(Subject.World);
  if (!c) return;
  const others = (await Promise.all(w.countries.filter((k: number) => k !== id).map((k: number) => engine.describe(Subject.Country, k)))) as any[];
  if (token !== cardEpoch) return;
  const enemies = others.filter((o) => c.war.includes(o.id));
  card(c.name, [['Президент', c.presidentName || 'не выбран'], ['Казна', num(c.cash)], ['Налог', percent(c.tax)], ['Воюет с', enemies.map((o) => o.name).join(', ') || 'ни с кем']],
    others.map((o) => { const on = c.war.includes(o.id); return { label: `${on ? 'Мир с' : 'Война с'}: ${o.name}`, run: async () => { await engine.war(id, o.id, !on); await state(id); } }; }));
}
// Keep the whole playfield (including dynamically created HUD buttons) out
// of pointer, keyboard and accessibility navigation while a sheet is open.
function syncWorldHud(focus: string): void {
  const menu=$('#menu'), atlas=$('#atlas'), hud=$('#worldHud');
  hud.inert=!menu.hidden || !atlas.hidden;
  const target=$(focus);
  if (!target.hidden && !target.closest('[hidden],[inert]')) target.focus({preventScroll:true});
}
const map = atlas(engine, look, town, state, open => syncWorldHud(open ? '#dismiss' : '#states'));

// ---- camera -------------------------------------------------------------------------------------

function mark(): void {
  engine.controls.reset(); $('#knob').style.transform = '';
  const m = engine.camera.mode;
  for (const b of all('[data-mode]')) b.setAttribute('aria-pressed', String(b.dataset.mode === m));
  $('#body').hidden = m !== 'person';
  $('#body').textContent = engine.controlling ? 'Отпустить жителя' : 'Управлять самому';
  document.body.dataset.view = m === 'person' ? (engine.controlling ? 'walk' : 'watch') : m;
}
async function person(id: number | null, control: boolean): Promise<void> {
  endTalk();
  const found = await (id === null ? engine.liveNearby() : engine.live(id, control));
  if (!found) return say('Не удалось найти жителя рядом');
  group(''); closeCard(); mark();
  if (control && !engine.controlling) say('Сейчас им нельзя управлять: он ранен, погиб или на выезде. Можно смотреть его глазами');
  else if (control) say(phone ? 'Слева джойстик, справа веди пальцем, чтобы осмотреться' : 'WASD — идти, Shift — бежать, мышь — смотреть');
}
async function mode(m: CameraMode): Promise<void> {
  if (m === 'person') return person(null, false);
  engine.setMode(m);
  mark();
}
function look(x: number, z: number): void {
  const c = engine.camera;
  if (c.mode === 'person' || c.mode === 'free') engine.setMode('iso');
  c.x = x; c.z = z; mark();
}

// ---- worlds -------------------------------------------------------------------------------------

let busy = false;
async function menuTask(action: () => Promise<void>): Promise<void> {
  if (busy) return;
  busy = true; $('#menu').setAttribute('inert','');
  engine.controls.reset();
  try { await action(); } catch (e) { report(e); }
  finally { busy = false; $('#menu').removeAttribute('inert'); }
}
async function save(): Promise<void> {
  await menuTask(async () => {
    if (!engine.active) return say('Сначала запусти мир');
    const data = await engine.save();
    if (!isWorldBackup(data)) throw new Error('Симуляция вернула пустое или повреждённое сохранение');
    await store('readwrite', (s) => s.put(data, 'main'));
    say('Мир сохранён');
  });
}
async function downloadSave(): Promise<void> {
  await menuTask(async () => {
    const ok = await exportWorld(engine.active, () => engine.save(), () => store('readonly', s => s.get('main')));
    say(ok ? 'Сохранение подготовлено к скачиванию' : 'Сохранённого мира нет');
  });
}
async function world(seed: number, countries: number, size?: number): Promise<void> {
  engine.onError('Создаю мир…');
  endTalk();
  const opt = (k: string, d: number, min: number, max: number): number => intParam(params.get(k), d, min, max);
  const requested = size ?? opt('size', 256, 64, 1024);
  const tiles = Math.round(requested / 32) * 32;
  // Do not inherit fast-forward from the old world during initialization.
  speed(0);
  await engine.start({ size: tiles, seed, countries, cities: opt('cities', 2, 1, 8), people: opt('people', phone ? 900 : 1500, 1, 20000) });
  if (size) await engine.command(22);
  await ready();
}
async function ready(initialSpeed = 1): Promise<void> {
  endTalk(false); known.clear(); scripts.clear(); invalidateBubbles();
  const w = await engine.describe(Subject.World), c = w.cities.length ? await engine.describe(Subject.City, w.cities[0]) : null;
  frontier = w.frontier;
  motorKinds = w.motorKinds ?? DEFAULT_MOTOR_KINDS;
  housingKinds = w.housingKinds ?? [];
  if (resolveBuildingKind(kind, motorKinds, housingKinds) === undefined) kind = 1;
  fillBuildingPicker($<HTMLSelectElement>('#kind'), kind, motorKinds, housingKinds);
  setup(false);
  $('#save').hidden=false;
  engine.setMode(frontier ? 'pixel' : 'iso');
  engine.camera.zoom=frontier ? 420 : 260;
  if (c) { engine.camera.x = c.x; engine.camera.z = c.z; }
  map.reset(); group(''); closeCard(); speed(initialSpeed); mark();
  if (frontier && !c) {
    const cell=await engine.command(24);
    if (cell>=0) {
      engine.camera.x=(cell%engine.renderer.size+0.5)*CELL;
      engine.camera.z=(Math.floor(cell/engine.renderer.size)+0.5)*CELL;
    }
    group('found'); choose('pioneers');
  }
  $('#note').hidden = true; $('#menu').hidden = true; engine.controls.enabled = true; syncWorldHud('#view');
}
async function open(): Promise<void> {
  await menuTask(async () => {
    const data = await store('readonly', (s) => s.get('main'));
    if (!data) return say('Сохранённого мира нет');
    await loadWorld(data);
  });
}
async function loadWorld(data: unknown, fromFile = false): Promise<void> {
  if (!(data instanceof Uint8Array) || data.length < 8) return say('Сохранение повреждено');
  engine.onError('Загружаю мир…');
  endTalk();
  const wasActive = engine.active;
  const previousSpeed = wasActive ? engine.speed : 1;
  let loaded = false;
  // Reconstruct the loaded world without advancing its clock. Keep the
  // user's chosen simulation speed (including pause) when reloading.
  speed(0);
  try {
    if (!engine.active) await engine.start({ size: 64, seed: 1, countries: 0, cities: 0, people: 0 });
    if (!await engine.load(data)) return say('Сохранение повреждено или сделано в несовместимой версии');
    await ready(previousSpeed);
    loaded = true;
  } finally {
    if (!wasActive && !loaded && engine.active) engine.discardWorld();
    if (engine.speed !== previousSpeed) speed(previousSpeed);
  }
  if (data[4] === 15 || data[4] === 16) {
    const world = await engine.describe(Subject.World);
    if (world.towed > 0) return say(`Машин перемещено на стоянки при загрузке — ${num(world.towed)}`);
  }
  if (fromFile) say('Мир открыт из файла. Слот сохранения не изменён');
}
async function importSave(file: File): Promise<void> {
  await menuTask(async () => {
    // Loading a file does not replace the saved browser slot; the user can
    // explicitly save the imported world there afterwards.
    const data = await readWorldFile(file);
    await loadWorld(data, true);
  });
}
const speed = (v: number): void => { engine.speed = v; for (const b of all('[data-speed]')) b.setAttribute('aria-pressed', String(Number(b.dataset.speed) === v)); };

// ---- wiring -------------------------------------------------------------------------------------

async function news(e: GameEvent): Promise<void> {
  if ([EventKind.CityFounded, EventKind.CityCaptured, EventKind.CountryFell].includes(e.kind)) void map.refresh();
  const name = async (what: Subject, id: number): Promise<string> => (await engine.describe(what, id))?.name ?? '';
  if (e.kind === EventKind.WarDeclared) say(`Война: ${await name(Subject.Country, e.a)} и ${await name(Subject.Country, e.b)}`);
  else if (e.kind === EventKind.Peace) say(`Мир: ${await name(Subject.Country, e.a)} и ${await name(Subject.Country, e.b)}`);
  else if (e.kind === EventKind.CityCaptured) say(`Захвачен город ${await name(Subject.City, e.a)}`);
  else if (e.kind === EventKind.CityFounded) say(`Основан город ${await name(Subject.City, e.a)}`);
  else if (e.kind === EventKind.Meltdown) say('Авария на АЭС: реактор расплавился');
}
// ---- conversations --------------------------------------------------------------------------------

const bubbles = document.createElement('div');
bubbles.id = 'bubbles'; document.body.append(bubbles);
const known = new Map<number, Promise<any>>();
const who = (id: number): Promise<any> => { let p = known.get(id); if (!p) { if (known.size > 200) known.clear(); known.set(id, (p = engine.describe(Subject.Citizen, id).catch((e) => { known.delete(id); throw e; }))); } return p; };
const scripts = new Map<string, { lines: Line[]; end: number }>();
let listening = false, bubbleEpoch = 0;
const canSpeak = (p: any): boolean => !!p && p.health > 0 && !['Corpse','Hurt','Transit'].includes(p.state) && !['Sleep','Shelter','Bathe','Wash','Cook','Clean','Laundry','Dishes','Phone'].includes(p.act);
function invalidateBubbles(): void { bubbleEpoch++; bubbles.replaceChildren(); }

async function listen(): Promise<void> {
  const c = engine.camera, walk = c.mode === 'person' || c.mode === 'free';
  if (!engine.active || busy || document.hidden || !$('#menu').hidden) { if(bubbles.childElementCount||listening)invalidateBubbles(); return; }
  if (!canHear(c)) { if(bubbles.childElementCount||listening)invalidateBubbles(); return; }
  if (listening) return;
  listening = true;
  const epoch = bubbleEpoch;
  try {
    const shown:HTMLElement[]=[],tick=engine.status.tick;
    type Conversation={a:number;b:number;start:number;end:number;place:string;at:number[][];inside:boolean};
    const x=walk?c.eye[0]:c.x,z=walk?c.eye[2]:c.z,n=engine.renderer.size,cx=Math.floor(x/CELL),cz=Math.floor(z/CELL);
    const cell=cx>=0&&cz>=0&&cx<n&&cz<n?cz*n+cx+1:0;
    const raw=(cell?await engine.describe(Subject.Talks,cell):[]) as [number,number,number,number,number,number,number,string,number][];
    // A world reset or camera invalidation can occur while the worker answers.
    if(epoch!==bubbleEpoch)return;
    const list:Conversation[]=raw.map(([a,b,start,ax,az,bx,bz,place,end])=>({a,b,start,end,place,inside:false,at:[[ax,engine.renderer.surface(ax,az),az],[bx,engine.renderer.surface(bx,bz),bz]]}));
    const inside=engine.renderer.occupants;
    if(walk)for(const [a,b,start] of inside.chats(inside.talkTick)){
      const p=inside.people.get(a),q=inside.people.get(b);
      if(p&&q&&Math.abs(p.y+1.6-c.eye[1])<1.6)list.push({a,b,start,end:start+TALK_LINE_TICKS*TALK_LINES,place:'',inside:true,at:[[p.x,p.y,p.z],[q.x,q.y,q.z]]});
    }
    const near=list.map(t=>({...t,d:hearingDistance(c,t.at)})).filter(t=>t.a!==t.b&&t.a>0&&t.b>0&&t.d<=7&&t.a!==talkingTo&&t.b!==talkingTo&&conversationLine(t.inside?inside.talkTick:tick,t.start,t.end)>=0).sort((p,q)=>p.d-q.d).slice(0,4);
    // Keep text tied to the simulation turn, not the time the camera happened
    // to arrive. Fetch details asynchronously, then check live render state again.
    for(const t of near){
      const key=`${t.a}:${t.b}:${t.start}`;
      if(!scripts.has(key)){
        if(scripts.size>60)for(const [k,s] of scripts)if(s.end<tick||scripts.size>60)scripts.delete(k);
        const [p,q]=await Promise.all([engine.describe(Subject.Citizen,t.a),engine.describe(Subject.Citizen,t.b)]);
        if(epoch!==bubbleEpoch)return;
        if(!canSpeak(p)||!canSpeak(q))continue;
        scripts.set(key,{lines:dialogue(t.a*31+t.b+t.start,p,q,t.place),end:t.end});
      }
    }
    const ids=new Set<number>();for(const t of near)if(!t.inside){ids.add(t.a);ids.add(t.b);}
    const visual=engine.renderer.conversationActors(ids),liveTick=engine.status.tick;
    const indoorPairs=new Set(inside.chats(inside.talkTick).map(([a,b,start])=>`${a}:${b}:${start}`));
    for(const t of near){
      const key=`${t.a}:${t.b}:${t.start}`,s=scripts.get(key);
      if(!s)continue;
      const k=conversationLine(t.inside?inside.talkTick:liveTick,t.start,t.end),line=s.lines[k];if(!line)continue;
      let at:number[][],head:number;
      if(t.inside){
        if(!indoorPairs.has(key))continue;
        const p=inside.people.get(t.a),q=inside.people.get(t.b);if(!p||!q)continue;
        at=[[p.x,p.y,p.z],[q.x,q.y,q.z]];
        const actor=line.who===0?p:q;
        head=actor.pose===7?(actor.info&0x40000000?1.18:1.57):(actor.info&0x40000000?1.35:1.95);
      }else{
        const p=visual.get(t.a),q=visual.get(t.b);if(!p||!q)continue;
        const actor=line.who===0?p:q;
        if(!actor.speaking)continue;
        at=[p.at,q.at];head=actor.head;
      }
      if(hearingDistance(engine.camera,at)>7)continue;
      const [x,y,z]=at[line.who],p=engine.screen(x,y+head,z);if(!p)continue;
      const el=document.createElement('p');el.textContent=line.text;el.style.left=`${p[0]}px`;el.style.top=`${p[1]}px`;shown.push(el);
    }
    if (epoch === bubbleEpoch && !busy && !document.hidden && $('#menu').hidden && engine.active && canHear(engine.camera)) bubbles.replaceChildren(...shown);
  } catch { if(epoch===bubbleEpoch)bubbles.replaceChildren(); } finally { listening = false; }
}
setInterval(() => void listen(), 250);

let talkingTo = 0, speaker = 0, talkSerial = 0;
function endTalk(notify = true): void {
  talkSerial++;
  if (notify && speaker && engine.active) void engine.command(25, speaker, 0).catch(() => {});
  talkingTo = speaker = 0;
}
async function talk(id: number, topic: Topic = 'greet', said: Row[] = []): Promise<void> {
  const cardToken = beginCard();
  const me = engine.controlling ? engine.followed_ : 0;
  if (me === id) return say('Нельзя разговаривать с собой');
  if (talkingTo !== id) endTalk();
  const token = ++talkSerial;
  const stale = (): boolean => {
    if (token !== talkSerial) return true;
    if (cardToken === cardEpoch) return false;
    endTalk();
    return true;
  };
  const p = await engine.describe(Subject.Citizen, id);
  if (stale()) return;
  if (!p || p.state === 'Corpse' || p.health <= 0) { closeCard(); return say('С ним уже не поговорить'); }
  if (p.state === 'Hurt' || p.state === 'Transit') { closeCard(); return say('Сейчас он не может разговаривать'); }
  if (p.act === 'Sleep') return say(`${p.name} спит, не стоит будить`);
  if (p.act === 'Shelter') return say(`${p.name} прячется, сейчас не до разговоров`);
  if (me) {
    const inside = engine.renderer.occupants.people.get(id);
    if (!inside) {
      const ok = await engine.command(25, me, id, 1200);
      if (token !== talkSerial || cardToken !== cardEpoch) {
        if (ok) void engine.command(25, me, 0).catch(report);
        if (token === talkSerial) endTalk(!ok);
        return;
      }
      if (!ok) { closeCard(); return say('Подойди ближе: житель ушёл или не может говорить'); }
      speaker = me;
    }
  }
  talkingTo = id;
  const names = async (l: number[]): Promise<string> => (await Promise.all(l.filter(Boolean).map(who))).filter(Boolean).map((q: any) => q.name).join(', ');
  const [job, family, friends] = await Promise.all([p.job ? engine.describe(Subject.Building, p.job) : null, names([p.spouse, p.mother, p.father]), names(p.friends)]);
  const current = await engine.describe(Subject.Citizen,id);
  if (stale()) return;
  if (!canSpeak(current)) { closeCard(); return say('Разговор прерван: житель недоступен'); }
  const reply = answer(topic, current, { job: job ? nameOfBuilding(job) ?? 'завод' : '', family, friends, aim: AIMS[p.aim] ?? 'жить спокойно' }, Math.floor(performance.now()));
  const rows: Row[] = [...said, ['Ты', ASK.find((a) => a[0] === topic)![1]], [p.name.split(' ')[0], reply]].slice(-8) as Row[];
  card(p.name, rows, topic === 'bye' ? [{ label: 'О жителе', run: () => citizen(id) }] : ASK.map(([t, label]) => ({ label, run: () => talk(id, t, rows) })), true);
  if (topic === 'bye') endTalk();
}

let checkingTalk = false;
async function checkTalk(): Promise<void> {
  if (checkingTalk || !talkingTo || !engine.active || busy) return;
  checkingTalk = true;
  const id = talkingTo, token = talkSerial;
  try {
    const p = await engine.describe(Subject.Citizen,id);
    if (id !== talkingTo || token !== talkSerial) return;
    const eye = engine.camera.eye;
    const indoors = engine.renderer.occupants.people.get(id);
    const near = indoors ? Math.abs(indoors.y + 1.6-eye[1]) < 2 && Math.hypot(indoors.x-eye[0],indoors.z-eye[2]) < 7 : Math.hypot(p?.x-eye[0],p?.z-eye[2]) < 7;
    if (!canSpeak(p) || engine.controlling && !near) { closeCard(); say('Разговор прерван: житель ушёл или недоступен'); }
  } catch { /* failed request must not revive a stale conversation */ }
  finally { checkingTalk = false; }
}
setInterval(() => void checkTalk(), 350);
engine.onEvent = (e) => {
  if (e.kind === EventKind.Death) {
    // Never leave a previous speaker's bubble visible over a newly dead resident.
    known.delete(e.a); scripts.clear(); invalidateBubbles();
    if (talkingTo) void checkTalk();
  }
  void news(e);
};
engine.onLost = () => { closeCard(); invalidateBubbles(); engine.setMode('iso'); mark(); say('Этого жителя больше нет, камера вернулась к городу'); };
let knocked = 0;
engine.onLocked = () => { if (performance.now() - knocked > 4000) { knocked = performance.now(); say('Дверь закрыта на ключ'); } };
engine.onReleased = () => { closeCard(); invalidateBubbles(); mark(); say('Управление прервано: житель ранен или его забрали'); };
engine.controls.onTap = async (u, v) => {
  if (!engine.active || busy || !$('#menu').hidden) return;
  const h = engine.pick(u, v);
  if (!h) return;
  if (TOOLS[tool]) return void TOOLS[tool].use(h);
  const tapToken = beginCard();
  if (engine.controlling) {
    const c = engine.camera.eye, inside = engine.renderer.occupants;
    let id = await engine.citizenNear(h.x, h.z, 2.5), best = 4;
    if (tapToken !== cardEpoch) return;
    if (id === engine.followed_ || Math.hypot(h.x - c[0], h.z - c[2]) > 7) id = 0;
    if (!id) for (const [k, p] of inside.people) { const d = Math.hypot(p.x - c[0] - engine.camera.dir[0] * 1.5, p.z - c[2] - engine.camera.dir[2] * 1.5); if (Math.abs(p.y + 1.6 - c[1]) < 1.2 && d < best && k !== engine.followed_) { best = d; id = k; } }
    if (id) void talk(id);
    return;
  }
  const unit=trips().find(t=>Math.hypot(t.x-h.x,t.z-h.z)<4);
  if(unit) return followTrip(unit.id);
  const car = engine.renderer.vehicleAt(h.x, h.z);
  if (car) return vehicle(car);
  if (engine.renderer.politics) {
    const cell = await engine.describe(Subject.Cell, h.cell);
    if (tapToken !== cardEpoch) return;
    if (cell?.city >= 0) return town(cell.city);
  }
  const id = await engine.citizenNear(h.x, h.z, engine.camera.mode === 'pixel' ? 3 : 2.5);
  if (tapToken !== cardEpoch) return;
  if (id) return citizen(id);
  const cell = await engine.describe(Subject.Cell, h.cell);
  if (tapToken !== cardEpoch) return;
  if (cell?.building) return house(cell.building);
  if (cell?.city >= 0) return town(cell.city);
  closeCard();
};
for (const b of all('[data-mode]')) b.onclick = () => { group(''); void mode(b.dataset.mode as CameraMode); };
for (const b of all('[data-speed]')) b.onclick = () => speed(Number(b.dataset.speed));
for (const b of all('[data-group]')) b.onclick = () => group(b.dataset.group!);
$('#body').onclick = async () => { const b = $<HTMLButtonElement>('#body'); if (b.disabled) return; b.disabled = true; try { endTalk(); await engine.control(!engine.controlling); mark(); } catch (e) { report(e); } finally { b.disabled = false; } };
all('#groups button, #modes button, #layer, #dispatch, #open').forEach(decorate);
$('#states').onclick = () => { group(''); closeCard(); map.open(); };
$('#views').onclick = () => {
  const open = $('#modes').hidden;
  group(''); closeCard();
  if (open && phone) engine.controls.reset(); // cancel held touch input before hiding the walk/flight controls
  $('#modes').hidden=!open;
  $('#views').setAttribute('aria-pressed',String(open));
  $('#hand').setAttribute('aria-pressed',String(!open));
};
$('#hand').onclick = () => { group(''); closeCard(); $('#note').hidden=true; };

$('#close').onclick = () => { closeCard(); };
$('#open').onclick = () => { stopTracking(); closeCard(); engine.controls.enabled = false; engine.controls.reset(); if (document.pointerLockElement === engine.canvas) document.exitPointerLock(); $('#knob').style.transform = ''; $('#menu').hidden = false; $('#back').hidden = !engine.active; syncWorldHud(engine.active ? '#back' : '#fresh'); };
$('#back').onclick = () => { $('#menu').hidden = true; engine.controls.enabled = true; syncWorldHud('#open'); };
$('#save').onclick = () => void save();
$('#downloadSave').onclick = () => void downloadSave();
$('#load').onclick = () => void open();
const saveFile = $<HTMLInputElement>('#saveFile');
$('#importSave').onclick = () => { if (!busy) saveFile.click(); };
saveFile.onchange = () => {
  const file = saveFile.files?.[0];
  saveFile.value = ''; // selecting the same backup again must fire change
  if (file) void importSave(file);
};
let size=256;
const seed=$<HTMLInputElement>('#seed');
const randomSeed=()=>Math.floor(Math.random()*1e6)+1;
function setup(on:boolean):void {
  $('#setup').hidden=!on; $('#starts').hidden=on; $('#back').hidden=on || !engine.active;
}
function selectSize(n:number):void {
  size=n;
  for (const b of all('[data-size]')) b.setAttribute('aria-pressed',String(Number(b.dataset.size)===n));
  $('#tip').textContent=n>=512 ? 'Большие миры требуют больше памяти. На телефоне лучше начать со средней карты.' : 'Одинаковый размер и код дают тот же рельеф. Изменить его можно в разделе «Земля».';
}
for (const b of all('[data-size]')) b.onclick=()=>selectSize(Number(b.dataset.size));
$('#roll').onclick=()=>{seed.value=String(randomSeed());};
$('#scratch').onclick=()=>{seed.value=String(randomSeed());selectSize(size);setup(true);};
$('#cancel').onclick=()=>setup(false);
async function launch(fresh:boolean):Promise<void> {
  if(fresh && (!seed.value || !seed.reportValidity())) return say('Введи целый код от 1 до 2147483647');
  await menuTask(() => world(fresh?Number(seed.value):randomSeed(),fresh?0:Number($<HTMLSelectElement>('#count').value),fresh?size:undefined));
}
$('#create').onclick=()=>void launch(true);
$('#fresh').onclick=()=>void launch(false);
fillBuildingPicker($<HTMLSelectElement>('#kind'), kind);
$('#kind').onchange = () => { kind = Number($<HTMLSelectElement>('#kind').value); if (tool === 'build') say(`${BUILDINGS[kind]}: нажми на свободное место рядом с дорогой`); };

const pad = $('#stick'), knob = $('#knob');
const steer = (x: number, y: number): void => { engine.controls.stick.x = x; engine.controls.stick.y = y; knob.style.transform = `translate(${x * 34}px,${y * 34}px)`; };
const cancelStick = bindStick(pad, steer);
const cancelLift = bindLift($('#rise'), $('#sink'), v => { engine.controls.lift = v; });
engine.controls.onReset = () => { cancelStick(); cancelLift(); };
for (const e of ['gesturestart', 'dblclick']) document.addEventListener(e, (x) => x.preventDefault());

setInterval(() => {
  const s = engine.status, m = Math.floor((s.hour % 1) * 60);
  $('#fleetCount').textContent=String(trips().length);
  if (s.tick) $('#stat').textContent = `День ${s.day}, ${String(Math.floor(s.hour)).padStart(2, '0')}:${String(m).padStart(2, '0')} · жителей ${num(s.people)} · машин ${num(s.vehicles)} · ${Math.round(s.fps)} FPS`;
}, 400);

const qualityControl = $<HTMLSelectElement>('#quality');
const qualityChoices = ['auto', 'low', 'medium', 'high'] as const;
const qualityChoice = (value: unknown): typeof qualityChoices[number] => qualityChoices.includes(value as typeof qualityChoices[number]) ? value as typeof qualityChoices[number] : 'auto';
let savedQuality = 'auto';
try { savedQuality = localStorage.getItem('moderton-quality') ?? 'auto'; } catch { /* private browsing */ }
function applyQuality(value: typeof qualityChoices[number], storeChoice = false): void {
  qualityControl.value = value;
  engine.renderer.quality = value === 'auto' ? (phone ? 'medium' : 'high') : value as Quality;
  engine.renderer.adaptive = value === 'auto';
  engine.renderer.hud.scale = 1;
  $('#qualityHint').textContent = value === 'auto' ? 'Авто: качество подстраивается под устройство.' : 'Выбран уровень графики; разрешение подстраивается под FPS.';
  if (storeChoice) try { localStorage.setItem('moderton-quality', value); } catch { /* private browsing */ }
}
qualityControl.onchange = () => applyQuality(qualityChoice(qualityControl.value), true);
applyQuality(qualityChoice(params.get('quality') ?? savedQuality));
if (params.has('seed') || params.has('mode')) {
  const m = params.get('mode') as CameraMode;
  void menuTask(async () => { await world(intParam(params.get('seed'), 7, 1, 2147483647), intParam(params.get('countries'), 3, 0, 5)); await mode(['iso','free','pixel','person'].includes(m) ? m : 'iso'); });
}
