/** Technical scene: shows that the engine works. It is neither the game nor an editor. */
import { ModertonEngine, Shot, Subject, type CameraMode, type Quality } from './index';

const $ = <T extends HTMLElement>(q: string): T => document.querySelector<T>(q)!;
const params = new URLSearchParams(location.search);
const num = (k: string, d: number): number => Number(params.get(k) ?? d) || d;
const phone = matchMedia('(pointer: coarse)').matches;

function fail(message: string): void {
  $('#note').textContent = message;
  $('#note').hidden = false;
}

async function main(): Promise<void> {
  const engine = new ModertonEngine($<HTMLCanvasElement>('#view'));
  Object.assign(window, { moderton: engine });
  engine.onError = fail;
  engine.renderer.quality = (params.get('quality') as Quality) ?? (phone ? 'medium' : 'high');
  engine.renderer.adaptive = !params.has('quality');
  await engine.start({ size: num('size', 256), seed: num('seed', 7), countries: num('countries', 3), cities: num('cities', 2), people: num('people', 1500) });
  const city = await engine.describe(Subject.City, 0);
  if (city) { engine.camera.x = city.x; engine.camera.z = city.z; }
  $('#note').hidden = true;

  const mark = (group: string, value: string): void => {
    for (const b of document.querySelectorAll<HTMLButtonElement>(`[data-${group}]`)) b.setAttribute('aria-pressed', String(b.dataset[group] === value));
  };
  const mode = async (m: CameraMode): Promise<void> => {
    if (m === 'person') {
      let id = 0;
      for (const r of [60, 300, 3000]) if (!(id = await engine.citizenNear(engine.camera.x, engine.camera.z, r))) continue; else break;
      if (!(await engine.live(id, false))) return fail('Рядом нет жителей на улице');
    } else engine.setMode(m);
    mark('mode', m);
    $('#body').hidden = m !== 'person';
    $('#body').textContent = 'Управлять самому';
  };
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-mode]')) b.onclick = () => void mode(b.dataset.mode as CameraMode);
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-speed]')) b.onclick = () => { engine.speed = Number(b.dataset.speed); mark('speed', b.dataset.speed!); };
  $('#body').onclick = async () => {
    await engine.control(!engine.controlling);
    $('#body').textContent = engine.controlling ? 'Отпустить жителя' : 'Управлять самому';
  };
  const target = (): [number, number, number] => {
    const h = engine.pick(0.5, 0.5);
    return h ? [h.x, h.y + 4, h.z] : [engine.camera.x, 4, engine.camera.z];
  };
  $('#drone').onclick = () => { const t = target(); for (let k = 0; k < 5; k++) void engine.launch(Shot.Drone, [t[0] - 420, 70, t[2] - 160 + k * 45], [t[0] + k * 9 - 18, t[1], t[2]]); };
  $('#blast').onclick = () => { const t = target(); void engine.explode(t[0], t[1], t[2], 13, 480); };
  $('#war').onclick = async () => {
    const on = $('#war').getAttribute('aria-pressed') !== 'true';
    await engine.war(0, 1, on);
    $('#war').setAttribute('aria-pressed', String(on));
  };
  $('#map').onclick = () => { engine.renderer.politics = engine.renderer.politics ? 0 : 1; $('#map').setAttribute('aria-pressed', String(!!engine.renderer.politics)); };
  engine.controls.onTap = async (u, v) => {
    const h = engine.pick(u, v);
    if (!h) return;
    const id = await engine.citizenNear(h.x, h.z, engine.camera.mode === 'pixel' ? 6 : 4);
    if (id) {
      const p = await engine.describe(Subject.Citizen, id);
      if (p) return info(`${p.name}, ${Math.floor(p.age)} лет. Деньги: ${Math.round(p.money)}. Здоровье: ${Math.round(p.health * 100)}%.`);
    }
    const cell = await engine.describe(Subject.Cell, h.cell);
    if (cell?.building) {
      const b = await engine.describe(Subject.Building, cell.building);
      if (b) info(`Здание №${b.kind}, этажей: ${b.floors}. Внутри: ${b.occupants}. Свет: ${b.powered ? 'есть' : 'нет'}. Целостность: ${Math.round(b.integrity * 100)}%.`);
    }
  };
  let hide = 0;
  const info = (text: string): void => { $('#info').textContent = text; $('#info').hidden = false; clearTimeout(hide); hide = window.setTimeout(() => ($('#info').hidden = true), 6000); };

  const pad = $('#stick');
  const steer = (e: PointerEvent): void => {
    const r = pad.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * 2 - 1, y = (e.clientY - r.top) / r.height * 2 - 1, l = Math.max(1, Math.hypot(x, y));
    engine.controls.stick.x = x / l; engine.controls.stick.y = y / l;
  };
  pad.onpointerdown = (e) => { pad.setPointerCapture(e.pointerId); steer(e); };
  pad.onpointermove = (e) => { if (pad.hasPointerCapture(e.pointerId)) steer(e); };
  pad.onpointerup = pad.onpointercancel = () => { engine.controls.stick.x = engine.controls.stick.y = 0; };

  setInterval(() => {
    const s = engine.status, h = Math.floor(s.hour), m = Math.floor((s.hour % 1) * 60);
    $('#stat').textContent = `День ${s.day}, ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')} · жителей ${s.people.toLocaleString('ru')}, на улице ${s.outdoors.toLocaleString('ru')} · ${Math.round(s.fps)} FPS · расчёт ${s.simMs.toFixed(1)} мс`;
    if (engine.camera.mode === 'person' && !engine.followed && s.tick) $('#body').hidden = true;
  }, 400);
  const start = params.get('mode') as CameraMode | null;
  if (start) await mode(start);
}
main().catch((e) => fail(`Не удалось запустить движок: ${e instanceof Error ? e.message : e}`));
