import { fireVents, type Building } from './buildings';
import { Interior } from './interior';
import { hash, lerp, rand, type Vec3 } from './math';
import { ModelWriter } from './models';
import { CELL } from './protocol';

/** Words per row: x, z, yaw, kind, phase, load, timer, nozzle x, z, target x, z, id. */
export const STRIDE = 12;
export const enum Duty { Fire, Medic, Morgue, Police, Demolish, Haul, Loader, Supply, Repair, Funeral, Crane, RoadBuild }
const enum Phase { Out, Work, Board, Back, Unload }
/** Kinds of rows that are not vehicles. */
const RUBBLE = 101, PLANKS = 102, STRETCHER = 103, HEAP = 200, PALLETS = 201, INDOORS = 300, HOSE = 301;

export const DUTIES = ['Пожарные', 'Скорая помощь', 'Скорая, перевозка погибшего', 'Полиция', 'Экскаватор', 'Вывоз завалов', 'Погрузчик', 'Доставка материалов', 'Бригада строителей', 'Похоронная служба', 'Подъёмный кран', 'Дорожная служба'];
const AT_WORK = ['тушат и спасают', 'помогают пострадавшему', 'забирают погибшего', 'оцепление', 'разбирает дом', 'грузят завал', 'грузит завал', 'выгружают материалы', 'ремонтируют', 'забирают погибшего', 'поднимает материалы', 'строят дорожный участок'];

export interface Trip { id: number; duty: Duty; x: number; z: number; label: string }

const PAINT: Vec3[] = [[0.62, 0.03, 0.025], [0.86, 0.87, 0.86], [0.86, 0.87, 0.86], [0.82, 0.84, 0.87], [0.86, 0.5, 0.05], [0.85, 0.42, 0.04], [0.88, 0.6, 0.06], [0.16, 0.3, 0.5], [0.8, 0.8, 0.77], [0.025, 0.026, 0.03], [0.85, 0.55, 0.04], [0.98, 0.36, 0.055]];
const STONE: Vec3[] = [[0.47, 0.44, 0.4], [0.39, 0.37, 0.35], [0.5, 0.33, 0.26]];
const WOOD: Vec3 = [0.6, 0.43, 0.25], WATER: Vec3 = [0.72, 0.84, 0.92];

/** Side view drawn as a polygon of [z, y] and pulled out to a width; `lean` narrows it towards the top. */
function prism(m: ModelWriter, pts: [number, number][], half: number, lean = 0): void {
  const low = Math.min(...pts.map((p) => p[1])), high = Math.max(...pts.map((p) => p[1]));
  const at = (p: [number, number], s: number): Vec3 => [s * (half - (lean * (p[1] - low)) / (high - low || 1)), p[1], p[0]];
  const area = pts.reduce((v, p, k) => { const q = pts[(k + 1) % pts.length]; return v + p[0] * q[1] - q[0] * p[1]; }, 0);
  const list = area > 0 ? pts : [...pts].reverse();
  for (let k = 1; k + 1 < list.length; k++) {
    m.tri(at(list[0], 1), at(list[k + 1], 1), at(list[k], 1));
    m.tri(at(list[0], -1), at(list[k], -1), at(list[k + 1], -1));
  }
  list.forEach((p, k) => { const q = list[(k + 1) % list.length]; m.quad(at(p, -1), at(p, 1), at(q, 1), at(q, -1)); });
}
type Box = [number, number, number, number, number, number];
const box = (m: ModelWriter, slot: number, ...b: Box): void => { m.slot = slot; m.box(...b); };
/** The same box on both sides. */
const pair = (m: ModelWriter, slot: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void => { box(m, slot, x0, y0, z0, x1, y1, z1); box(m, slot, -x1, y0, z0, -x0, y1, z1); };
/** A pane slightly in front of a slanted face between two points of the side view. */
function pane(m: ModelWriter, a: [number, number], b: [number, number], half: number): void {
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]), nz = (b[1] - a[1]) / l * 0.015, ny = -(b[0] - a[0]) / l * 0.015;
  m.slot = 13;
  m.quad([-half, a[1] + ny, a[0] + nz], [half, a[1] + ny, a[0] + nz], [half, b[1] + ny, b[0] + nz], [-half, b[1] + ny, b[0] + nz]);
}
function wheels(m: ModelWriter, half: number, r: number, at: number[], width = 0.13): void {
  for (const z of at) for (const s of [-1, 1]) {
    m.slot = 5; m.wheel(s * (half - width), r, z, r, width);
    m.slot = 9; m.wheel(s * (half - width + 0.015), r, z, r * 0.5, width);
  }
}
function lights(m: ModelWriter, half: number, front: number, back: number, y: number): void {
  pair(m, 7, half - 0.34, y, front - 0.04, half - 0.08, y + 0.17, front + 0.02);
  pair(m, 18, half - 0.2, y + 0.05, back - 0.02, half - 0.04, y + 0.3, back + 0.04);
}
/** Forward-control lorry cab, 1.9 m long, nose at `front`. */
function cab(m: ModelWriter, front: number, half: number, top: number): void {
  const back = front - 1.85;
  m.slot = 2; prism(m, [[back, 0.62], [front - 0.02, 0.5], [front, 1.25], [front - 0.28, top - 0.12], [front - 0.5, top], [back, top]], half, 0.07);
  pane(m, [front, 1.36], [front - 0.26, top - 0.2], half - 0.16);
  pair(m, 13, half - 0.05, 1.42, front - 1.25, half - 0.03, top - 0.28, front - 0.42);
  pair(m, 5, half - 0.01, 1.5, front - 0.22, half + 0.16, 1.95, front - 0.14);
  box(m, 5, -half + 0.05, 0.36, front - 0.1, half - 0.05, 0.6, front + 0.08);
  box(m, 5, -half + 0.3, 0.8, front - 0.03, half - 0.3, 1.12, front + 0.02);
}

function fireEngine(): ModelWriter {
  const m = new ModelWriter();
  box(m, 5, -0.95, 0.4, -3.7, 0.95, 0.72, 3.4);
  wheels(m, 1.2, 0.48, [2.45, -1.9], 0.15);
  cab(m, 3.75, 1.2, 2.75);
  m.slot = 2; m.box(-1.2, 0.72, -3.7, 1.2, 2.72, 1.85, 0.03, 0);
  // Roller shutters, stripe, ladder.
  for (const z of [-3.45, -0.95, 0.5]) pair(m, 9, 1.17, 0.95, z, 1.215, 2.3, z + (z < -1 ? 1.0 : 1.2));
  pair(m, 10, 1.19, 0.74, -3.7, 1.21, 0.9, 1.85);
  box(m, 9, -0.95, 0.9, -3.72, 0.95, 2.4, -3.69);
  for (const x of [-0.3, 0.3]) box(m, 9, x - 0.035, 2.86, -3.6, x + 0.035, 2.95, 1.7);
  for (let z = -3.5; z < 1.7; z += 0.38) box(m, 9, -0.3, 2.88, z, 0.3, 2.92, z + 0.05);
  pair(m, 9, 0.7, 2.7, -3.2, 0.76, 2.86, -3.1); pair(m, 9, 0.7, 2.7, 1.2, 0.76, 2.86, 1.3);
  pair(m, 15, 0.35, 2.75, 2.75, 0.95, 2.9, 2.97);
  lights(m, 1.18, 3.76, -3.7, 0.72);
  return m;
}
/** Panel van: ambulance or builders' van. */
function van(kind: 'ambulance' | 'crew'): ModelWriter {
  const m = new ModelWriter(), top = kind === 'ambulance' ? 2.55 : 2.35;
  box(m, 5, -0.85, 0.28, -2.75, 0.85, 0.5, 2.6);
  wheels(m, 1.0, 0.35, [1.85, -1.75]);
  m.slot = 2;
  prism(m, [[-2.85, 0.42], [2.78, 0.42], [2.85, 0.95], [2.72, 1.12], [2.05, 1.32], [1.25, top - 0.12], [0.95, top], [-2.85, top]], 1.0, 0.1);
  pane(m, [2.02, 1.38], [1.29, top - 0.18], 0.8);
  pair(m, 13, 0.93, 1.3, 0.55, 0.965, 1.95, 1.4);
  box(m, 13, -0.7, 1.45, -2.87, -0.08, 2.05, -2.845); box(m, 13, 0.08, 1.45, -2.87, 0.7, 2.05, -2.845);
  box(m, 5, -0.96, 0.35, 2.74, 0.96, 0.62, 2.9); box(m, 5, -0.96, 0.35, -2.92, 0.96, 0.58, -2.82);
  pair(m, 5, 0.98, 1.3, 1.45, 1.2, 1.55, 1.55);
  if (kind === 'ambulance') {
    pair(m, 14, 0.985, 0.95, -2.8, 1.0, 1.15, 0.5); pair(m, 17, 0.99, 0.75, -2.8, 1.004, 0.93, 2.6);
    pair(m, 14, 0.945, 1.72, -1.35, 0.97, 1.86, -0.75); pair(m, 14, 0.945, 1.49, -1.12, 0.97, 2.09, -0.98);
    pair(m, 15, 0.3, top, 0.55, 0.8, top + 0.13, 0.8); box(m, 15, -0.8, top, -2.7, 0.8, top + 0.1, -2.55);
  } else {
    pair(m, 17, 0.985, 0.9, -2.8, 1.0, 1.05, 2.5);
    for (const x of [-0.55, -0.15]) box(m, 9, x - 0.03, top + 0.12, -2.6, x + 0.03, top + 0.2, 0.9);
    for (let z = -2.5; z < 0.9; z += 0.4) box(m, 9, -0.55, top + 0.14, z, -0.15, top + 0.18, z + 0.04);
    for (const z of [-2.2, 0.4]) box(m, 5, -0.8, top, z, 0.8, top + 0.12, z + 0.06);
    box(m, 16, 0.35, top, 0.6, 0.6, top + 0.16, 0.8);
  }
  lights(m, 0.98, 2.84, -2.86, 0.72);
  return m;
}
/** Saloon car; the hearse has a long glazed back. */
function saloon(hearse: boolean): ModelWriter {
  const m = new ModelWriter(), back = hearse ? -2.75 : -2.25, front = 2.3, roof = hearse ? 1.55 : 1.45;
  box(m, 5, -0.8, 0.22, back + 0.1, 0.8, 0.4, front - 0.1);
  wheels(m, 0.92, 0.33, [1.45, hearse ? -1.7 : -1.35]);
  m.slot = 2; prism(m, [[back, 0.34], [front, 0.34], [front + 0.02, 0.68], [front - 0.25, 0.8], [0.95, 0.93], [back + 0.1, 0.98], [back, 0.7]], 0.92, 0.05);
  const glass: [number, number][] = hearse ? [[back + 0.12, 0.96], [1.05, 0.92], [0.35, roof - 0.03], [back + 0.45, roof - 0.03]] : [[-1.85, 0.96], [1.05, 0.92], [0.3, roof - 0.03], [-1.05, roof - 0.03]];
  m.slot = 13; prism(m, glass, 0.83, 0.15);
  m.slot = 2; m.box(-0.68, roof - 0.05, (hearse ? back + 0.4 : -1.1), 0.68, roof, 0.36, 0.04, 0.05);
  for (const z of hearse ? [-0.35, -1.5] : [-0.35]) pair(m, 2, 0.7, 0.94, z, 0.835, roof - 0.04, z + 0.09);
  if (!hearse) {
    pair(m, 15, 0.12, roof, -0.45, 0.6, roof + 0.13, -0.2);
    pair(m, 14, 0.915, 0.62, -1.9, 0.93, 0.74, 1.9);
  }
  lights(m, 0.9, front, back, 0.56);
  return m;
}
function lorry(bed: boolean): ModelWriter {
  const m = new ModelWriter();
  box(m, 5, -0.5, 0.55, -3.3, 0.5, 0.85, 3.0);
  wheels(m, 1.17, 0.47, [2.15, -1.35, -2.35], 0.15);
  cab(m, 3.4, 1.15, 2.6);
  box(m, 16, -0.2, 2.6, 2.3, 0.2, 2.74, 2.5);
  pair(m, 9, 0.6, 0.5, 0.25, 1.05, 0.95, 1.25);
  if (bed) {
    box(m, 9, -1.17, 0.95, -3.3, 1.17, 1.1, 1.4);
    pair(m, 2, 1.12, 1.1, -3.3, 1.17, 1.45, 1.4); box(m, 2, -1.17, 1.1, 1.3, 1.17, 2.0, 1.4);
  }
  pair(m, 5, 0.7, 0.35, -3.32, 1.1, 0.75, -3.24);
  lights(m, 1.13, 3.42, -3.3, 0.68);
  return m;
}
/** Chassis of the mobile crane with its outriggers; the boom is drawn separately. */
function craneTruck(): ModelWriter {
  const m = new ModelWriter();
  box(m, 5, -0.6, 0.5, -4.1, 0.6, 0.9, 3.6);
  wheels(m, 1.2, 0.5, [2.6, 1.4, -1.9, -3.0], 0.16);
  cab(m, 4.1, 1.2, 2.55);
  box(m, 2, -1.2, 0.9, -4.1, 1.2, 1.2, 2.2);
  box(m, 16, -0.2, 2.55, 3.0, 0.2, 2.7, 3.2);
  // Retracted cross-beams stay inside the chassis on the way to a site.
  for (const z of [-3.9, 0.4]) pair(m, 9, 0.85, 0.95, z, 1.2, 1.08, z + 0.22);
  lights(m, 1.18, 4.12, -4.1, 0.95);
  return m;
}
/** Supports only when working, inside the reserved vehicle strip. */
function craneFeet(): ModelWriter {
  const m = new ModelWriter();
  for (const z of [-3.9, 0.4]) {
    pair(m, 9, 1.06, 0.1, z + 0.04, 1.2, 1.0, z + 0.16);
    pair(m, 5, 0.97, 0, z - 0.08, 1.23, 0.1, z + 0.28);
  }
  return m;
}
/** Tipping body, hinged at the origin above the back axle. */
function tub(): ModelWriter {
  const m = new ModelWriter();
  box(m, 9, -1.1, 0, 0, 1.1, 0.1, 4.5);
  m.slot = 2;
  for (const s of [-1, 1]) m.box(s * 1.13 - 0.05, 0, 0, s * 1.13 + 0.05, 1.0, 4.5);
  m.box(-1.13, 0, 4.4, 1.13, 1.3, 4.5); m.box(-1.13, 0, -0.05, 1.13, 0.85, 0.03);
  for (let z = 0.4; z < 4.3; z += 0.75) pair(m, 2, 1.17, 0.05, z, 1.24, 0.95, z + 0.1);
  m.box(-1.0, 1.25, 4.4, 1.0, 1.32, 5.0);
  return m;
}
/** Skid-steer loader without its arms. */
function skid(): ModelWriter {
  const m = new ModelWriter();
  wheels(m, 0.85, 0.38, [0.55, -0.55], 0.14);
  m.slot = 2; prism(m, [[-1.4, 0.4], [0.95, 0.35], [0.95, 0.75], [-0.4, 1.0], [-1.4, 1.35]], 0.56);
  box(m, 13, -0.48, 0.95, -0.55, 0.48, 1.85, 0.6); box(m, 2, -0.56, 1.85, -0.7, 0.56, 1.95, 0.72);
  for (const z of [-0.62, 0.6]) pair(m, 5, 0.47, 0.8, z, 0.56, 1.87, z + 0.09);
  box(m, 16, -0.1, 1.95, -0.6, 0.1, 2.1, -0.42);
  pair(m, 7, 0.32, 1.7, 0.7, 0.5, 1.83, 0.75);
  return m;
}
/** Arms and bucket of the skid-steer, hinged at the origin. */
function bucket(): ModelWriter {
  const m = new ModelWriter();
  pair(m, 2, 0.6, -0.08, 0, 0.72, 0.1, 2.0);
  box(m, 9, -0.85, -0.3, 2.0, 0.85, 0.25, 2.07); box(m, 9, -0.85, -0.3, 2.0, 0.85, -0.24, 2.75);
  pair(m, 9, 0.8, -0.3, 2.0, 0.85, 0.1, 2.6);
  return m;
}
function excavator(): ModelWriter {
  const m = new ModelWriter();
  for (const s of [-1, 1]) {
    m.slot = 5; prism2(m, [[-1.75, 0.1], [1.75, 0.1], [2.0, 0.42], [1.7, 0.78], [-1.7, 0.78], [-2.0, 0.42]], s * 0.95, 0.24);
  }
  box(m, 9, -0.7, 0.5, -0.8, 0.7, 0.95, 0.8);
  m.slot = 2; prism(m, [[-1.9, 0.98], [1.0, 0.98], [1.0, 1.35], [0.2, 1.75], [-1.7, 1.85], [-1.95, 1.6]], 1.15, 0.04);
  box(m, 13, -1.08, 1.4, -0.35, -0.2, 2.6, 1.05); box(m, 2, -1.12, 2.6, -0.4, -0.16, 2.7, 1.1);
  for (const z of [-0.4, 1.0]) for (const x of [-1.12, -0.24]) box(m, 5, x, 1.4, z, x + 0.08, 2.62, z + 0.08);
  box(m, 16, -0.75, 2.7, -0.2, -0.55, 2.85, 0);
  return m;
}
function prism2(m: ModelWriter, pts: [number, number][], x: number, half: number): void {
  const from = m.data.length;
  prism(m, pts, half);
  for (let k = from; k < m.data.length; k += 8) m.data[k] += x;
}
/** One metre along z, square and one metre thick: beams, boards, hoses and boxes. */
function beam(): ModelWriter { const m = new ModelWriter(); m.slot = 2; m.box(-0.5, -0.5, 0, 0.5, 0.5, 1); return m; }
/** Small temporary work-site cone. Purely visual: no extra vehicle body or
 * permanent road tile is created by the renderer. */
function roadCone(): ModelWriter {
  const m=new ModelWriter();
  m.slot=5;m.box(-.24,0,-.24,.24,.055,.24);
  m.slot=2;m.loft(0,0,[[.17,.17,.055],[.13,.13,.24]],8);
  m.slot=10;m.loft(0,0,[[.13,.13,.24],[.102,.102,.35]],8);
  m.slot=2;m.loft(0,0,[[.102,.102,.35],[.045,.045,.60],[0,0,.61]],8);
  return m;
}
function pallet(): ModelWriter {
  const m = new ModelWriter();
  m.slot = 2;
  for (const x of [-0.5, -0.05, 0.4]) m.box(x, 0, -0.6, x + 0.1, 0.1, 0.6);
  for (let z = -0.6; z < 0.5; z += 0.27) m.box(-0.5, 0.1, z, 0.5, 0.13, z + 0.16);
  for (let k = 0; k < 4; k++) { m.slot = k % 2 ? 10 : 2; m.box(-0.46, 0.14 + k * 0.17, -0.56, 0.46, 0.29 + k * 0.17, 0.56, 0.01, 0.01); }
  return m;
}

const VEHICLE = ['engine', 'ambulance', 'ambulance', 'patrol', 'excavator', 'lorry', 'skid', 'flatbed', 'crewvan', 'hearse', 'cranetruck', 'crewvan'];
/** Rendered bodies must fit the civilian service collision dimensions
 * (engine/src/services.rs, half; 1.55m pedestrian clearance minus .32m body radius).
 * Trim only models that exceed their bounds, and transform lighting normals
 * once during creation rather than rescale every rendered frame. */
export const SERVICE_WIDTH = 1.23;
export const SERVICE_LENGTH = [4.2, 2.7, 2.7, 2.7, 2.2, 4.2, 1.9, 4.2, 2.7, 2.7, 4.2, 2.7] as const;
function fitBody(m: ModelWriter, length: number): ModelWriter {
  let width = 0, depth = 0;
  for (let i = 0; i < m.data.length; i += 8) {
    width = Math.max(width, Math.abs(m.data[i]));
    depth = Math.max(depth, Math.abs(m.data[i + 2]));
  }
  const sx = Math.min(1, SERVICE_WIDTH / (width || 1)), sz = Math.min(1, length / (depth || 1));
  if (sx === 1 && sz === 1) return m;
  for (let i = 0; i < m.data.length; i += 8) {
    m.data[i] *= sx; m.data[i + 2] *= sz;
    const x = m.data[i + 3] / sx, y = m.data[i + 4], z = m.data[i + 5] / sz, n = Math.hypot(x, y, z) || 1;
    m.data[i + 3] = x / n; m.data[i + 4] = y / n; m.data[i + 5] = z / n;
  }
  return m;
}
export function serviceModels(): Record<string, ModelWriter> {
  const models = {
    engine: fireEngine(), ambulance: van('ambulance'), crewvan: van('crew'), patrol: saloon(false), hearse: saloon(true),
    cranetruck: craneTruck(), craneFeet: craneFeet(), lorry: lorry(false), flatbed: lorry(true), tub: tub(), skid: skid(), bucket: bucket(), excavator: excavator(), beam: beam(), pallet: pallet(), roadcone: roadCone(),
  };
  for (const [kind, half] of new Map(VEHICLE.map((name, duty) => [name, SERVICE_LENGTH[duty]]))) {
    fitBody(models[kind as keyof typeof models], half);
  }
  fitBody(models.tub, Infinity); // Tipper is hinged off-centre; only its width is at issue.
  return models;
}

export const isTrip = (kind: number): boolean => Number.isInteger(kind) && kind >= 0 && kind < DUTIES.length;
export function trips(data: Float32Array): Trip[] {
  const ids = new Uint32Array(data.buffer, data.byteOffset, data.length), out: Trip[] = [];
  for (let i = 0; i < data.length; i += STRIDE) {
    const duty = data[i + 3], phase = data[i + 4], load = data[i + 5];
    if (!isTrip(duty)) continue;
    const state = phase === Phase.Work ? AT_WORK[duty] : phase === Phase.Out ? 'едут на место' : phase === Phase.Board ? 'собираются обратно'
      : phase === Phase.Unload ? (duty === Duty.Haul ? 'разгружаются на свалке' : 'на базе') : duty === Duty.Haul && load ? 'едут на свалку' : duty === Duty.Medic && load ? 'везут в больницу' : 'возвращаются';
    out.push({ id: ids[i + 11], duty, x: data[i], z: data[i + 1], label: `${DUTIES[duty]}: ${state}${duty === Duty.Haul || duty === Duty.Supply ? ` (кузов ${Math.min(10, load)}/10)` : ''}` });
  }
  return out;
}

/** Instances of vehicles, their moving parts and cargo, and everything people carry. */
export class Fleet {
  data: Float32Array = new Float32Array(0);
  private last = new Map<number, [number, number, number]>();
  private readonly lists = new Map<string, number[]>();
  /** Workers inside houses, laid out like `Occupants`. */
  readonly words = new Uint32Array(300 * 7);
  private readonly floats = new Float32Array(this.words.buffer);
  count = 0;
  /** Ends of the jets of water with their nozzles, and the number of hoses on every burning house. */
  spray: number[][] = [];
  readonly wet = new Map<number, number>();
  private round = 0;
  private readonly walks = new Map<number, { from: number; to: number; slot: number; line: Vec3[]; sums: number[]; seen: number }>();
  constructor(private readonly buildings: Map<number, Building>) {}
  private readonly plans = new Map<number, { handle: number; rooms: Interior | null; at: number }>();
  /** Rooms stay where they are during a repair, so the plan is looked up anew only every few seconds. */
  private plan(b: Building, clock: number): Interior | null {
    let p = this.plans.get(b.slot);
    if (!p || p.handle !== b.handle || clock - p.at > 15 || clock < p.at) this.plans.set(b.slot, (p = { handle: b.handle, rooms: Interior.of(b), at: clock }));
    return p.rooms;
  }
  private house(slot: number): Building | undefined { return this.buildings.get(slot); }

  apply(next: Float32Array): void {
    const ids = this.ids(this.data);
    this.last.clear();
    for (let i = 0; i < this.data.length; i += STRIDE) this.last.set(ids[i + 11] * 2 + +isTrip(this.data[i + 3]), [this.data[i], this.data[i + 1], this.data[i + 2]]);
    this.data = next;
  }
  private ids(d: Float32Array): Uint32Array { return new Uint32Array(d.buffer, d.byteOffset, d.length); }
  private put(name: string, x: number, y: number, z: number, yaw: number, w: number, h: number, l: number, c: Vec3, pitch = 0, on = 1): void {
    let list = this.lists.get(name);
    if (!list) this.lists.set(name, (list = []));
    list.push(x, y, z, yaw, w, h, l, pitch, c[0], c[1], c[2], on);
  }
  /** A bar from one point to another. */
  private bar(a: Vec3, b: Vec3, w: number, h: number, c: Vec3): void {
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], flat = Math.hypot(dx, dz);
    this.put('beam', a[0], a[1], a[2], Math.atan2(dx, dz), w, h, Math.hypot(flat, dy), c, -Math.atan2(dy, flat));
  }

  instances(ground: (x: number, z: number) => number, alpha: number, clock: number): Map<string, number[]> {
    this.lists.clear(); this.count = 0; this.spray = []; this.wet.clear(); this.round++;
    const d = this.data, ids = this.ids(d);
    for (let i = 0; i < d.length; i += STRIDE) {
      const kind = d[i + 3], id = ids[i + 11], old = this.last.get(id * 2 + +isTrip(kind));
      let x = d[i], z = d[i + 1], yaw = d[i + 2];
      if (old && Math.hypot(old[0] - x, old[1] - z) < 12) {
        yaw = old[2] + Math.atan2(Math.sin(yaw - old[2]), Math.cos(yaw - old[2])) * alpha;
        x = lerp(old[0], x, alpha); z = lerp(old[1], z, alpha);
      }
      const sin = Math.sin(yaw), cos = Math.cos(yaw), y = ground(x, z);
      const local = (a: number, b: number): [number, number] => [x + cos * a + sin * b, z - sin * a + cos * b];
      if (kind === INDOORS) { this.indoors(d, i, id, alpha, clock); continue; }
      if (kind === HOSE) { this.hose(d, i, x, y, z, clock, ground); continue; }
      if (isTrip(kind)) this.vehicle(d, i, x, y + 0.07, z, yaw, local, alpha, clock, ground);
      else if (kind === RUBBLE) this.put('chunk', x, y + 1.15, z, yaw + id, 0.42, 0.34, 0.36, STONE[id % 3]);
      else if (kind === PLANKS) { const [a, b] = local(-0.65, 0); for (let k = 0; k < 2; k++) this.put('beam', a, y + 1.1 + k * 0.05, b, yaw + Math.PI / 2, 0.2, 0.04, 1.3, WOOD); }
      else if (kind === STRETCHER) {
        const [a, b] = local(0, -1.0);
        this.put('beam', a, y + 0.78, b, yaw, 0.56, 0.06, 2.0, [0.85, 0.45, 0.08]);
        if (d[i + 4] !== Duty.Medic) this.put('beam', a, y + 0.98, b, yaw, 0.5, 0.36, 1.95, [0.05, 0.055, 0.07]);
      } else if (kind === HEAP) {
        const left = d[i + 5], n = Math.min(70, Math.ceil(left * 2.5)), size = Math.min(1, 0.35 + left / 45);
        for (let k = 0; k < n; k++) {
          const s = hash(id + k * 7919), r = Math.sqrt(rand(s)), g = rand(s + 1) * 6.283, [a, b] = local(Math.cos(g) * r * 0.9 * size + 0.2, Math.sin(g) * r * 2.1 * size);
          const big = 0.25 + rand(s + 2) * 0.6;
          this.put(k % 5 === 4 ? 'beam' : 'chunk', a, ground(a, b) + 0.12 + (1 - r) * 1.25 * size, b, rand(s + 3) * 6.283, k % 5 === 4 ? 0.08 : big, k % 5 === 4 ? 0.08 : big * 0.7, k % 5 === 4 ? 1.1 : big, k % 5 === 4 ? WOOD : STONE[s % 3], rand(s + 4) - 0.5);
        }
      } else if (kind === PALLETS) {
        for (let k = 0, n = Math.min(12, Math.ceil(d[i + 5])); k < n; k++) { const [a, b] = local((k % 2) * 1.15 - 0.5, (Math.floor(k / 2) % 3) * 1.35 - 1.35); this.put('pallet', a, ground(a, b) + 0.05 + Math.floor(k / 6) * 0.82, b, yaw, 1, 1, 1, WOOD); }
      }
    }
    for (const [id, w] of this.walks) if (w.seen !== this.round) this.walks.delete(id);
    return this.lists;
  }

  private vehicle(d: Float32Array, i: number, x: number, y: number, z: number, yaw: number, local: (a: number, b: number) => [number, number], alpha: number, clock: number, ground: (x: number, z: number) => number): void {
    const duty = d[i + 3] as Duty, phase = d[i + 4] as Phase, load = d[i + 5], timer = d[i + 6] + alpha, paint = PAINT[duty];
    // Beacons: emergencies on the way, slow machines while they work.
    const urgent = duty === Duty.Fire || duty === Duty.Police ? phase < Phase.Back : duty === Duty.Medic ? phase < Phase.Back || load > 0 : duty >= Duty.Demolish && duty !== Duty.Funeral && phase === Phase.Work;
    this.put(VEHICLE[duty], x, y, z, yaw, 1, 1, 1, paint, 0, urgent ? 2 : 1);
    if (duty === Duty.RoadBuild) {
      // The engine exports the actual queued target in aim x/z. Show a
      // few temporary cones only after the service vehicle arrives, and
      // remove them automatically when the crew boards/returns. Asphalt
      // still appears exclusively through an authoritative terrain update.
      const tx=d[i+9], tz=d[i+10];
      if(phase===Phase.Work && Number.isFinite(tx) && Number.isFinite(tz) && tx>=0 && tz>=0
          && Math.hypot(tx-x,tz-z)<=CELL*8) {
        for(const dx of [-3.8,3.8]) for(const dz of [-3.8,3.8]) {
          const px=tx+dx,pz=tz+dz;
          this.put('roadcone',px,ground(px,pz)+.04,pz,0,1,1,1,paint);
        }
      }
    } else if (duty === Duty.Haul) {
      const tip = phase === Phase.Unload && load > 0 ? -0.85 * Math.min(1, timer / 22) : 0, s = Math.sin(-tip), c = Math.cos(tip);
      const [hx, hz] = local(0, -3.25);
      this.put('tub', hx, y + 1.0, hz, yaw, 1, 1, 1, paint, tip);
      const slide = phase === Phase.Unload ? Math.max(0, timer - 20) / 38 : 0;
      for (let k = 0; k < Math.min(12, load) * 3; k++) {
        const r = hash(k * 31 + 5), along = 0.5 + rand(r) * 3.5 - slide * 5.5, across = (rand(r + 1) - 0.5) * 1.7, up = 0.25 + (k / 36) * 0.85, size = 0.5 + rand(r + 2) * 0.45;
        const on = along > 0, [a, b] = local(across, -3.25 + (on ? along * c - up * s : along * 0.35 - 0.3));
        this.put('chunk', a, on ? y + 1.0 + along * s + up * c : Math.max(ground(a, b) + 0.15, y + 0.9 + along), b, yaw + k, size, size * 0.7, size, STONE[k % 3], tip);
      }
    } else if (duty === Duty.Loader) {
      const lift = phase !== Phase.Work ? -0.12 : load ? -0.75 : 0.16, dump = load && timer < 14 ? 0 : 0;
      const [a, b] = local(0, -0.75);
      this.put('bucket', a, y + 1.0, b, yaw, 1, 1, 0.9, paint, lift + dump);
      if (load) { const [p, q] = local(0, 1.0); for (let k = 0; k < 5; k++) this.put('chunk', p + (rand(k) - 0.5) * 0.9, y + 2.25 + (k % 2) * 0.15, q + (rand(k + 9) - 0.5) * 0.4, yaw + k, 0.5, 0.35, 0.45, STONE[k % 3]); }
    } else if (duty === Duty.Supply || duty === Duty.Repair) {
      if (duty === Duty.Supply) for (let k = 0; k < load; k++) { const [a, b] = local((k % 2) * 1.1 - 0.55, -2.6 + Math.floor((k % 6) / 2) * 1.35); this.put('pallet', a, y + 1.1 + Math.floor(k / 6) * 0.82, b, yaw, 1, 1, 1, WOOD); }
      else if (phase === Phase.Work) { const [a, b] = local(-0.3, -4.0); for (let k = 0; k < Math.min(6, load); k++) this.put('beam', a, y + 0.1 + k * 0.05, b, yaw, 0.6, 0.04, 1.1, WOOD); }
      if (duty === Duty.Repair && d[i + 7]) {
        // Pressure washer against the soot.
        const hx = d[i + 7], hz = d[i + 8], hy = ground(hx, hz), a = Math.atan2(d[i + 9] - x, d[i + 10] - z), up = 1.4 + Math.sin(clock * 1.3) * 1.1;
        this.bar([hx, hy + 1.2, hz], [hx + Math.sin(a) * 2.2, hy + 1.2 + up, hz + Math.cos(a) * 2.2], 0.1, 0.1, WATER);
      }
    } else if (duty === Duty.Crane) {
      // The boom rises to the storey under repair and carries a pallet up and down.
      const work = phase === Phase.Work, high = work ? 4 + load * 3 : 0, turnTo = work ? Math.atan2(d[i + 9] - x, d[i + 10] - z) : yaw;
      const [px, pz] = local(0, -1.6), swing = work ? turnTo + Math.sin(clock * 0.18) * 0.35 : yaw, s = Math.sin(swing), c = Math.cos(swing);
      this.put('beam', px - s * 1.4, y + 1.75, pz - c * 1.4, swing, 1.7, 1.1, 2.6, paint);
      if (work) this.put('craneFeet', x, y, z, yaw, 1, 1, 1, paint);
      const reach = work ? 5.2 : 5.55, top = work ? high + 3.2 : 0.55, tip: Vec3 = [px + s * reach, y + 2.0 + top, pz + c * reach];
      const mid: Vec3 = [lerp(px, tip[0], 0.55), lerp(y + 2.2, tip[1], 0.55), lerp(pz, tip[2], 0.55)];
      this.bar([px, y + 2.2, pz], mid, 0.5, 0.55, paint); this.bar(mid, tip, 0.34, 0.38, paint);
      if (work) {
        const lift = 0.5 - Math.cos(clock * 0.36) * 0.5, hook = lerp(1.6, high, lift);
        this.bar(tip, [tip[0], y + hook, tip[2]], 0.05, 0.05, [0.12, 0.12, 0.13]);
        this.put('pallet', tip[0], y + hook - 1.1, tip[2], swing, 0.9, 1, 0.9, WOOD);
        for (const a of [-0.4, 0.4]) this.bar([tip[0], y + hook, tip[2]], [tip[0] + c * a, y + hook - 0.35, tip[2] - s * a], 0.03, 0.03, [0.12, 0.12, 0.13]);
      }
    } else if (duty === Duty.Demolish) {
      // Boom, stick and hammer swing while the crew takes the house down.
      const work = phase === Phase.Work && timer > 200, t = work ? Math.sin(clock * 0.7) : 0, reach = phase === Phase.Work ? 1 : 0;
      const at = (f: number, h: number): Vec3 => { const [a, b] = local(0.3, f); return [a, y + h, b]; };
      // Fold both articulated sections for transport, instead of projecting
      // the hammer two metres ahead of the collision body at every turn.
      const p = at(0.8, 1.5),
        q = reach ? at(3.2, 4.8 + t * 0.5) : at(1.45, 3.5),
        e = reach ? at(5.2 + t * 0.35, 3.4 + t * 0.9) : at(1.72, 1.75);
      this.bar(p, q, 0.34, 0.42, paint); this.bar(q, e, 0.26, 0.32, paint);
      this.bar(e, [e[0], e[1] - 0.9, e[2]], 0.7, 0.45, [0.2, 0.2, 0.21]);
    }
  }

  /** Hose from the engine to a firefighter and the jet of water into the fire. */
  private hose(d: Float32Array, i: number, x: number, y: number, z: number, clock: number, ground: (x: number, z: number) => number): void {
    const b = this.house(d[i + 4]), ex = d[i + 5], ez = d[i + 6], yaw = d[i + 7], HOSE: Vec3 = [0.62, 0.16, 0.08];
    const sx = ex - Math.sin(yaw) * 2.2, sz = ez - Math.cos(yaw) * 2.2, far = Math.hypot(x - sx, z - sz);
    // It lies on the ground in loose bends.
    let prev: Vec3 = [sx, ground(sx, sz) + 0.9, sz];
    for (let k = 1; k <= 14; k++) {
      const t = k / 14, bend = Math.sin(t * Math.PI) * Math.sin(t * 9 + ex) * Math.min(1.1, far * 0.12), px = lerp(sx, x, t) - ((z - sz) / (far || 1)) * bend, pz = lerp(sz, z, t) + ((x - sx) / (far || 1)) * bend;
      const next: Vec3 = [px, ground(px, pz) + (k === 14 ? 1.15 : 0.09), pz];
      this.bar(prev, next, 0.085, 0.085, HOSE);
      prev = next;
    }
    if (!b) return;
    const goal = aim(b, x, z), from: Vec3 = [x + Math.sin(d[i + 2]) * 0.55, y + 1.2, z + Math.cos(d[i + 2]) * 0.55], reach = Math.hypot(goal[0] - from[0], goal[2] - from[2]);
    let at = from;
    const rise = Math.min(2.6, 0.5 + reach * 0.12);
    for (let k = 1; k <= 10; k++) {
      const t = k / 10, wave = Math.sin(clock * 11 + k * 1.3) * 0.02 * k;
      const next: Vec3 = [lerp(from[0], goal[0], t) + wave, lerp(from[1], goal[1], t) + Math.sin(t * Math.PI) * rise, lerp(from[2], goal[2], t) + wave];
      this.bar(at, next, 0.04 + t * 0.12, 0.04 + t * 0.12, WATER);
      at = next;
    }
    this.spray.push([goal[0], goal[1], goal[2], from[0], from[1], from[2]]);
    this.wet.set(b.slot, (this.wet.get(b.slot) ?? 0) + 1);
  }

  /** Somebody at work inside a house: through the door, along the corridors and up the stairs to the bay. */
  private indoors(d: Float32Array, i: number, id: number, alpha: number, clock: number): void {
    const b = this.house(d[i + 4]), rooms = b && this.plan(b, clock);
    if (!b || !rooms) return;
    const from = d[i + 5], to = d[i + 6], go = d[i + 7], mode = d[i + 8] % 4, duty = Math.floor(d[i + 8] / 4), carry = d[i + 9], look = d[i + 10];
    let walk = this.walks.get(id);
    if (!walk || walk.from !== from || walk.to !== to || walk.slot !== b.slot) {
      const line = way(rooms, b, from, to, [d[i], d[i + 1]]), sums = [0];
      for (let k = 1; k < line.length; k++) sums.push(sums[k - 1] + Math.hypot(line[k][0] - line[k - 1][0], line[k][1] - line[k - 1][1], line[k][2] - line[k - 1][2]));
      this.walks.set(id, (walk = { from, to, slot: b.slot, line, sums, seen: 0 }));
    }
    walk.seen = this.round;
    const { line, sums } = walk, total = sums[sums.length - 1], s = Math.min(1, (d[i + 2] + (mode ? 0 : alpha)) / Math.max(1, go)) * total;
    let k = 1;
    while (k < line.length - 1 && sums[k] < s) k++;
    const p = line[Math.min(k, line.length - 1)], q = line[Math.max(0, k - 1)], part = clampUnit((s - (sums[k - 1] ?? 0)) / ((sums[k] ?? 0) - (sums[k - 1] ?? 0) || 1));
    let x = lerp(q[0], p[0], part), z = lerp(q[2], p[2], part), yaw = Math.atan2(p[0] - q[0], p[2] - q[2]);
    const y = lerp(q[1], p[1], part);
    if (mode && to >= 0) {
      // At the damaged wall, a step to the side now and then.
      const cell = to % rooms.layer, floor = Math.floor(to / rooms.layer), side = [0, 1, 2, 3].find((n) => rooms.breached(cell, floor, n)) ?? [0, 1, 2, 3].find((n) => !rooms.planned(rooms.next(cell, n), floor)) ?? id % 4;
      const [dx, dz] = [[0, -1], [1, 0], [0, 1], [-1, 0]][side], step = Math.round(Math.sin(clock * 0.11 + id)) * 0.7, near = (side % 2 ? rooms.sx : rooms.sz) / 2 - 0.95;
      x += dx * near - dz * step; z += dz * near + dx * step; yaw = Math.atan2(dx, dz);
    }
    const pose = carry ? 9 : mode === 2 ? 11 : mode ? 10 : 8, o = this.count * 7, move = mode || walk.line.length < 2 ? 0 : 0.012;
    if (o + 7 <= this.words.length) {
      this.floats.set([x, z, x + Math.sin(yaw) * move, z + Math.cos(yaw) * move], o);
      this.words[o + 4] = id;
      this.words[o + 5] = ((Math.round((yaw / 6.2831853) * 256) & 255) | pose << 8 | (look & 0xfff) << 12 | duty << 24 | (look >> 12 & 1) << 31) >>> 0;
      this.floats[o + 6] = y;
      this.count++;
    }
    const fx = x + Math.sin(yaw) * 0.42, fz = z + Math.cos(yaw) * 0.42;
    if (carry === 1) this.put('chunk', fx, y + 1.1, fz, yaw + id, 0.42, 0.34, 0.36, STONE[id % 3]);
    else if (carry === 2) for (let n = 0; n < 2; n++) this.put('beam', fx - Math.cos(yaw) * 0.6, y + 1.05 + n * 0.05, fz + Math.sin(yaw) * 0.6, yaw + Math.PI / 2, 0.2, 0.04, 1.2, WOOD);
    if (mode === 2) {
      const a: Vec3 = [x + Math.sin(yaw) * 0.5, y + 1.2, z + Math.cos(yaw) * 0.5], sweep = Math.sin(clock * 1.1 + id) * 0.8, e: Vec3 = [x + Math.sin(yaw) * 2.1 + Math.cos(yaw) * sweep, y + 1.3 + Math.cos(clock * 0.8) * 0.7, z + Math.cos(yaw) * 2.1 - Math.sin(yaw) * sweep];
      this.bar(a, e, 0.07, 0.07, WATER);
      this.spray.push([...e, ...a]);
      if (duty === Duty.Fire) this.wet.set(b.slot, (this.wet.get(b.slot) ?? 0) + 1);
    }
  }
}

const clampUnit = (v: number): number => Math.max(0, Math.min(1, v));
/** Where the jet goes: the burning window nearest to the firefighter, or the facade in front of the fire. */
function aim(b: Building, x: number, z: number): Vec3 {
  const vents = fireVents(b), facing = vents.filter((v) => (x - v[0]) * v[3] + (z - v[2]) * v[4] > 0.5);
  const v = facing.sort((p, q) => Math.hypot(p[0] - x, p[2] - z) - Math.hypot(q[0] - x, q[2] - z))[0];
  if (v) return [v[0], v[1] + 0.3, v[2]];
  // The fire is on the far side: over the near wall or through a window on its storey.
  const cx = (b.x + b.w / 2) * CELL, cz = (b.z + b.d / 2) * CELL, hx = b.w * CELL / 2 - 2.4, hz = b.d * CELL / 2 - 2.4;
  return [Math.max(cx - hx, Math.min(cx + hx, x)), vents[0][1] + 0.3, Math.max(cz - hz, Math.min(cz + hz, z))];
}
/** Way of a worker between two bays, -1 is the street. Where the stairs are gone it leads up the scaffolding. */
function way(rooms: Interior, b: Building, from: number, to: number, gate: [number, number]): Vec3[] {
  const spot = (k: number): { cell: number; floor: number } => (k < 0 ? { cell: rooms.entry, floor: 0 } : { cell: k % rooms.layer, floor: Math.floor(k / rooms.layer) });
  const street: Vec3 = [gate[0], b.y + 0.12, gate[1]], [fx, fz] = rooms.front(), door: Vec3 = [fx, b.y, fz];
  const centre = (k: number): Vec3 => { const p = spot(k), [x, z] = rooms.centre(p.cell); return [x, b.y + p.floor * 3, z]; };
  const line: Vec3[] = from < 0 ? [street, door] : [centre(from)], inner = rooms.route(spot(from), spot(to));
  if (inner.length) line.push(...inner);
  else {
    // Outside along the facade, then up.
    const out = (k: number): Vec3[] => {
      const p = spot(k), side = [0, 1, 2, 3].find((s) => !rooms.planned(rooms.next(p.cell, s), p.floor)) ?? b.side, [dx, dz] = [[0, -1], [1, 0], [0, 1], [-1, 0]][side], c = centre(k), o = (side % 2 ? rooms.sx : rooms.sz) / 2 + 0.8;
      return [c, [c[0] + dx * o, c[1] + 0.3, c[2] + dz * o], [c[0] + dx * o, b.y, c[2] + dz * o]];
    };
    if (from >= 0) line.push(...out(from).slice(1));
    if (to >= 0) line.push(...out(to).reverse());
  }
  if (to < 0) line.push(door, street);
  return line;
}
