import { Camera, pixelZoomLimit, type CameraMode } from './camera';
import { INSET, Interior, type Solid } from './interior';
import { Controls } from './controls';
import { clamp, lerp, norm, type Vec3 } from './math';
import { CELL, FRAME_MS, HEADER, LIGHT_WORDS, OCCUPANT_WORDS, type Frame, type FromWorker, type GameEvent, type ToWorker, type WorldOptions } from './protocol';
import { Renderer } from './renderer';
import { Sound } from './audio';
import { Requests } from './lifecycle';

/** `describe` subjects. */
export enum Subject { World, Citizen, Building, City, Country, Company, Cell, Territories, Services, Vehicle, Talks, Districts, Roadworks }
export enum Shot { Drone, Missile, Interceptor, Shell, Bomb }
/** Terrain kinds for `paint`; 255 raises or lowers the ground instead. */
export enum Terrain { Deep, Shallow, Sand, Grass, Forest, Hill, Rock, Snow, Rubble, Scorched, Field }
export enum Setting { AutoGrowth, AutoWar, MaxPeople, YearDays, TermYears }
/** Everything outside a country, such as a strike ordered by the player. */
export const NATURE = -1;

export interface Followed {
  id: number; state: number; x: number; z: number; heading: number; health: number; inside: boolean; driving: boolean;
}
export interface Status {
  tick: number; day: number; hour: number; people: number; outdoors: number; births: number; deaths: number;
  vehicles: number; fps: number; draws: number; triangles: number; simMs: number; ticksPerSecond: number;
}
export interface Hit { x: number; y: number; z: number; cell: number }

const POSSESSED = 4, CORPSE = 5;

/** Entry point of Moderton Engine for Moderton Region: simulation worker + renderer + input + sound. */
export class ModertonEngine {
  readonly camera = new Camera();
  readonly renderer: Renderer;
  readonly sound = new Sound();
  readonly controls: Controls;
  onEvent: (e: GameEvent) => void = () => {};
  onError: (message: string) => void = (m) => console.error(m);
  /** The followed person died or left the world. */
  onLost: () => void = () => {};
  /** The simulation took the controlled person back. */
  onReleased: () => void = () => {};
  status: Status = { tick: 0, day: 0, hour: 0, people: 0, outdoors: 0, births: 0, deaths: 0, vehicles: 0, fps: 0, draws: 0, triangles: 0, simMs: 0, ticksPerSecond: 0 };
  followed: Followed | null = null;

  private worker: Worker | null = null;
  private readonly replies = new Requests();
  private startFailure: ((error: Error) => void) | null = null;
  private animation = 0;
  get active(): boolean { return this.running && this.worker !== null; }
  private readonly queue: Frame[] = [];
  private current: Frame | null = null;
  private alpha = 1;
  private last = 0;
  private lastView = 0;
  private running = false;
  private speedValue = 1;
  private followId = 0;
  private cameraRequest = 0;
  private possessed = false;
  private controlRequest = 0;
  private pendingControl = false;
  private heading = 0;
  private body: { x: number; y: number; z: number; bob: number; eye: number } | null = null;
  /** Last place of the followed person inside a building. */
  private lastSeen: { id: number; x: number; y: number; z: number } | null = null;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.renderer = new Renderer(canvas);
    this.controls = new Controls(this);
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.stop(new Error('Видеокарта сбросила контекст, обновите страницу')); this.onError('Видеокарта сбросила контекст, обновите страницу'); });
  }

  private stop(error: Error): void {
    this.worker?.terminate(); this.worker = null;
    this.running = false; cancelAnimationFrame(this.animation);
    this.startFailure?.(error); this.startFailure = null;
    this.replies.reset(error);
    this.queue.length = 0; this.current = null;
    this.follow(0, false);
  }

  /** Drop a provisional world created only to decode a failed local load. */
  discardWorld(): void { this.stop(new Error('Мир не загружен')); }

  start(options: WorldOptions): Promise<void> {
    this.stop(new Error('Мир сменился'));
    this.status = { tick: 0, day: 0, hour: 0, people: 0, outdoors: 0, births: 0, deaths: 0, vehicles: 0, fps: 0, draws: 0, triangles: 0, simMs: 0, ticksPerSecond: 0 };
    this.alpha = 1;
    return new Promise((resolve, reject) => {
      const worker = (this.worker = new Worker(new URL('./sim.worker.ts', import.meta.url), { type: 'module' }));
      const timeout = setTimeout(() => fail(new Error('Не удалось загрузить симуляцию за 60 секунд')), 60_000);
      this.startFailure = (error) => { clearTimeout(timeout); reject(error); };
      const fail = (error: Error): void => {
        if (this.worker !== worker) return;
        this.stop(error); this.onError(error.message);
      };
      worker.onerror = (e) => fail(new Error(e.message || 'Ошибка симуляции'));
      worker.onmessageerror = () => fail(new Error('Ошибка передачи данных симуляции'));
      worker.onmessage = ({ data: m }: MessageEvent<FromWorker>) => {
        if (this.worker !== worker) return;
        try {
          if (m.type === 'ready') {
            this.renderer.reset(m.size);
            this.camera.x = this.camera.z = (m.size * CELL) / 2;
            this.speed = this.speedValue;
            this.running = true; this.last = performance.now(); this.animation = requestAnimationFrame(this.tick);
            clearTimeout(timeout); this.startFailure = null; resolve();
          } else if (m.type === 'frame') this.queue.push(m);
          else if (m.type === 'reply') this.replies.reply(m.id, m.value);
          else fail(new Error(m.message));
        } catch (e) { fail(e instanceof Error ? e : new Error(String(e))); }
      };
      try { this.send({ type: 'init', options, speed: this.speedValue }); } catch (e) { fail(e instanceof Error ? e : new Error(String(e))); }
    });
  }

  private send(m: ToWorker, transfer: Transferable[] = []): void { this.worker?.postMessage(m, transfer); }
  private ask<T>(make: (id: number) => ToWorker, transfer: Transferable[] = []): Promise<T> {
    if (!this.worker) return Promise.reject(new Error('Симуляция не запущена'));
    return this.replies.ask((id) => this.send(make(id), transfer));
  }

  get speed(): number { return this.speedValue; }
  /** 0 pauses; the simulation runs as fast as it can when the machine is too slow for the value. */
  set speed(v: number) { this.speedValue = clamp(v, 0, 200); this.send({ type: 'speed', value: this.speedValue }); }

  // ---- god powers: everything a game can do to the world -----------------------------------------

  command(...args: number[]): Promise<number> { return this.ask((id) => ({ type: 'command', id, args })); }
  describe<T = any>(what: Subject, key = 0): Promise<T> { return this.ask((id) => ({ type: 'describe', id, what, key })); }
  addCountry(): Promise<number> { return this.command(2); }
  foundCity(country: number, x: number, z: number, people: number): Promise<number> { return this.command(3, country, Math.floor(x / CELL), Math.floor(z / CELL), people); }
  sculpt(x: number, z: number, radius: number, amount: number): Promise<number> { return this.command(4, x, z, radius, 255, amount); }
  paint(x: number, z: number, radius: number, kind: Terrain): Promise<number> { return this.command(4, x, z, radius, kind, 0); }
  road(x0: number, z0: number, x1: number, z1: number): Promise<number> { return this.command(5, ...[x0, z0, x1, z1].map((v) => Math.floor(v / CELL))); }
  removeRoad(x: number, z: number): Promise<number> { return this.command(6, Math.floor(x / CELL), Math.floor(z / CELL)); }
  build(kind: number, x: number, z: number, city = -1, progress = 1): Promise<number> { return this.command(7, kind, Math.floor(x / CELL), Math.floor(z / CELL), city, progress); }
  demolish(building: number, rubble = false): Promise<number> { return this.command(8, building, +rubble); }
  explode(x: number, y: number, z: number, radius: number, power: number): Promise<number> { return this.command(9, x, y, z, radius, power); }
  launch(kind: Shot, from: Vec3, to: Vec3, country = NATURE): Promise<number> { return this.command(10, kind, ...from, ...to, country); }
  war(a: number, b: number, on: boolean): Promise<number> { return this.command(11, a, b, +on); }
  setting(key: Setting, value: number): Promise<number> { return this.command(15, key, value); }
  policy(country: number, tax: number): Promise<number> { return this.command(16, country, 0, tax); }
  ignite(building: number, seconds: number): Promise<number> { return this.command(17, building, seconds); }
  cutPower(building: number, ticks: number): Promise<number> { return this.command(18, building, ticks); }
  /** Registers a new building kind; fields follow `Def::from_fields` in the core. */
  defineBuilding(fields: number[]): Promise<number> { return this.command(19, ...fields); }
  contaminate(x: number, z: number, radius: number): Promise<number> { return this.command(20, x, z, radius); }
  citizenNear(x: number, z: number, radius: number): Promise<number> { return this.command(21, x, z, radius); }

  save(): Promise<Uint8Array> { return this.ask((id) => ({ type: 'save', id })); }
  async load(data: Uint8Array): Promise<boolean> {
    const copy = data.slice().buffer as ArrayBuffer;
    const size = await this.ask<number>((id) => ({ type: 'load', id, data: copy }), [copy]);
    if (!size) return false;
    this.follow(0, false);
    for (const f of this.queue.splice(0)) { this.recycle(f); this.send({ type: 'consumed' }); }
    this.renderer.reset(size);
    if (this.current) this.recycle(this.current);
    this.current = null; this.alpha = 1;
    return true;
  }

  // ---- camera and possession ----------------------------------------------------------------------

  setMode(mode: CameraMode): void {
    ++this.cameraRequest;
    if (mode !== 'person' && this.camera.mode === 'person') this.follow(0);
    this.camera.switchTo(mode, this.renderer.ground, pixelZoomLimit(this.renderer.size * CELL, this.camera.aspect));
  }
  /** The camera may start indoors when nobody is out yet. Ordinary
   * map taps retain the street-only selection used by citizenNear(). */
  async liveNearby(): Promise<boolean> {
    if (!this.active) return false;
    const request = ++this.cameraRequest;
    const id = await this.command(21, this.camera.x, this.camera.z, 3000, 1);
    return request === this.cameraRequest && this.live(id, false);
  }
  /** Looks through the eyes of a citizen; `control` hands the body over to the player. */
  async live(id: number, control: boolean): Promise<boolean> {
    if (!id || !this.active) return false;
    const request = ++this.cameraRequest;
    const worker = this.worker, person = await this.describe(Subject.Citizen, id);
    if (request !== this.cameraRequest || worker !== this.worker || !person || person.state === 'Corpse') return false;
    this.follow(id);
    const activeRequest = this.cameraRequest;
    this.camera.switchTo('person', this.renderer.ground);
    if (control) await this.control(true);
    // A later selection can follow the same ID; identity alone cannot
    // distinguish the new view from this now-obsolete UI action.
    return activeRequest === this.cameraRequest && worker === this.worker && id === this.followId;
  }
  async control(on: boolean): Promise<void> {
    if (!this.followId) return;
    const id = this.followId, worker = this.worker, request = ++this.controlRequest;
    this.pendingControl = on;
    let ok: number;
    try { ok = await this.command(on ? 12 : 13, id); }
    finally { if (request === this.controlRequest) this.pendingControl = false; }
    if (request !== this.controlRequest || worker !== this.worker || id !== this.followId) return;
    this.possessed = on && ok === 1;
    if (this.possessed) {
      // The worker has already confirmed possession. A failed secondary
      // lookup must not reject the camera action and leave the HUD in its
      // previous mode. Without verified keys, keep private access closed.
      const keys = await this.describe(Subject.Citizen, id).catch(() => null);
      if (request !== this.controlRequest || worker !== this.worker || id !== this.followId) return;
      this.keys = keys ?? { home: 0, job: 0, flat: 0 };
    }
    this.body = null;
  }
  get controlling(): boolean { return this.possessed; }
  private follow(id: number, release = true): void {
    ++this.cameraRequest;
    ++this.controlRequest;
    // Worker commands are ordered. Release an in-flight acquisition as
    // well as confirmed control before another view can follow this person.
    if (release && (this.possessed || this.pendingControl)) void this.command(13, this.followId).catch(() => {});
    this.pendingControl = false;
    this.keys = { home: 0, job: 0, flat: 0 };
    this.controls.reset();
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
    this.possessed = false;
    this.body = null;
    this.followId = id;
    this.followed = null;
    this.lastSeen = null;
    this.lastView = 0;
  }

  /** What lies under a canvas point (0..1). */
  pick(u: number, v: number): Hit | null {
    const r = this.renderer, c = this.camera, limit = r.size * CELL;
    const done = (x: number, z: number): Hit | null =>
      x < 0 || z < 0 || x >= limit || z >= limit ? null : { x, y: r.ground(x, z), z, cell: Math.floor(z / CELL) * r.size + Math.floor(x / CELL) };
    const d = c.ray(u, v), o = c.origin(u, v);
    let t = 0;
    for (let k = 0; k < 600; k++) {
      const [x, y, z] = [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t];
      const b = r.cells[Math.floor(z / CELL) * r.size + Math.floor(x / CELL)] ?? 0;
      const gap = y - Math.max(0, r.ground(x, z));
      if (gap < 0.1) return done(x, z);
      if ((b >> 14) & 1 && this.blocked(x, z, y)) return done(x, z);
      t += clamp(gap * 0.4, 0.3, (b >> 14) & 1 ? 1.5 : 12);
      if (t > 9000) break;
    }
    return null;
  }

  /** Whether a standing wall fills this point; destroyed modules let you through. */
  blocked(x: number, z: number, y: number): boolean {
    const r = this.renderer, cx = Math.floor(x / CELL), cz = Math.floor(z / CELL);
    if (!((r.cells[cz * r.size + cx] >> 14) & 1)) return false;
    for (const c of r.buildings.values()) {
      if (cx < c.x || cz < c.z || cx >= c.x + c.w || cz >= c.z + c.d) continue;
      const nx = c.w * 2, nz = c.d * 2, sx = (c.w * CELL - 2 * INSET) / nx, sz = (c.d * CELL - 2 * INSET) / nz;
      const mx = Math.floor((x - c.x * CELL - INSET) / sx), mz = Math.floor((z - c.z * CELL - INSET) / sz), my = Math.floor((y - c.y) / 3);
      if (mx < 0 || mz < 0 || mx >= nx || mz >= nz || my < 0 || my >= c.floors) return false;
      return (c.modules[(my * nz + mz) * nx + mx] & 1) === 1;
    }
    return false;
  }

  /** Flats of strangers and closed offices stay locked; whoever is at home opens. */
  private keys: { home: number; job: number; flat: number } = { home: 0, job: 0, flat: 0 };
  onLocked: () => void = () => {};
  private bars(near: Interior[]): Solid[] {
    const r = this.renderer, shut = r.shut;
    shut.clear();
    for (const i of near) {
      // A demolished building can be replaced in the same slot. A key
      // belongs to the full generation-aware building handle, not the slot.
      const own = this.keys.home !== 0 && this.keys.home === i.b.handle, mine = own ? i.flatUnit(this.keys.flat) : null;
      const level = Math.round((this.body!.y - i.b.y) / 3), closed = ((r.flags[i.b.slot] ?? 0) & 8) !== 0 && (!this.keys.job || this.keys.job !== i.b.handle);
      for (const l of i.leaves(level, level)) {
        const locked = l.front ? closed : l.unit > 0 && !(mine && mine[0] === l.floor && mine[1] === l.unit) && !(r.occupants.place === i.b.slot && r.occupants.answers(l));
        if (locked && l.open < 0.2) shut.add(l);
      }
    }
    return [...shut].map((l) => Interior.bar(l));
  }

  /** Head of a citizen on the screen in CSS pixels, or null when it is out of sight. */
  screen(x: number, y: number, z: number): [number, number, number] | null {
    const v = this.camera.vp, w = v[3] * x + v[7] * y + v[11] * z + v[15];
    if (w <= 0.1) return null;
    const px = (v[0] * x + v[4] * y + v[8] * z + v[12]) / w, py = (v[1] * x + v[5] * y + v[9] * z + v[13]) / w;
    return Math.abs(px) > 1 || Math.abs(py) > 1 ? null : [(px * 0.5 + 0.5) * innerWidth, (0.5 - py * 0.5) * innerHeight, w];
  }
  get followed_(): number { return this.followId; }

  private walk(dt: number): void {
    const f = this.followed!, c = this.camera, k = this.controls, ground = this.renderer.surface;
    if (!this.body) {
      // Taken over indoors, the person stays in the room they were in.
      const p = this.lastSeen?.id === this.followId ? this.lastSeen : null;
      this.body = { x: p?.x ?? f.x, y: p?.y ?? ground(f.x, f.z), z: p?.z ?? f.z, bob: 0, eye: 0 };
      this.lastSeen = null;
    }
    const b = this.body;
    // A floor can fail underneath a stationary player.
    for (const building of this.renderer.buildings.values()) {
      if (b.x < building.x*CELL || b.z < building.z*CELL || b.x > (building.x+building.w)*CELL || b.z > (building.z+building.d)*CELL) continue;
      const inside=Interior.of(building);
      if (inside) b.y=inside.support(b.x,b.z,b.y) ?? b.y;
      break;
    }
    const [mx, mz] = k.move(), len = Math.hypot(mx, mz);
    if (len > 0.05) {
      const speed = (k.held('ShiftLeft') || Math.hypot(k.stick.x, k.stick.y) > 0.95 ? 5.2 : 2.4) * Math.min(1, len), s = Math.sin(c.lookYaw), q = Math.cos(c.lookYaw);
      const near: Interior[] = [];
      for (const o of this.renderer.buildings.values()) {
        if (b.x < o.x * CELL - 3 || b.z < o.z * CELL - 3 || b.x > (o.x + o.w) * CELL + 3 || b.z > (o.z + o.d) * CELL + 3) continue;
        const i = Interior.of(o);
        if (i) near.push(i);
      }
      const bars = this.bars(near), inBar = (x: number, z: number): boolean => bars.some((s) => x > s.x0 - 0.3 && x < s.x1 + 0.3 && z > s.z0 - 0.3 && z < s.z1 + 0.3);
      if (inBar(b.x + s * 0.35, b.z + q * 0.35)) this.onLocked();
      const at = (x: number, z: number): number | null => (this.blocked(x, z, b.y + 1) && !near.some((i) => i.cellAt(x, z) >= 0) ? null : Interior.step(near, x, z, b.y, ground, bars));
      // Someone who starts inside a wall or furniture may always walk out.
      const stuck = at(b.x, b.z) === null;
      const steps = Math.ceil((speed * dt) / 0.1), d = (speed * dt) / steps / len;
      const dx = (s * mz - q * mx) * d, dz = (q * mz + s * mx) * d;
      for (let n = 0; n < steps; n++) {
        const y = at(b.x + dx, b.z);
        if (y !== null || stuck) { b.x += dx; b.y = y ?? b.y; }
        const y2 = at(b.x, b.z + dz);
        if (y2 !== null || stuck) { b.z += dz; b.y = y2 ?? b.y; }
      }
      b.bob += speed * dt * 2.6;
    }
    const limit = this.renderer.size * CELL - 1;
    b.x = clamp(b.x, 1, limit); b.z = clamp(b.z, 1, limit);
    b.eye = b.eye ? lerp(b.eye, b.y, 1 - Math.exp(-dt * 14)) : b.y;
    c.eye = [b.x, b.eye + 1.62 + Math.sin(b.bob) * 0.03, b.z];
  }

  private personCamera(dt: number): void {
    // The frame queue may still describe the previous resident. Never
    // move this body, release control or report death using someone else's frame.
    if (!this.followId || this.current?.follow !== this.followId) return;
    const u = this.current.words, f = new Float32Array(u.buffer, u.byteOffset, HEADER);
    const c = this.camera;
    if (u[15] === 0 || u[15] === CORPSE) {
      this.followed = null; this.onLost();
      return;
    }
    const prev = this.followed;
    const inside = u[21] !== 0;
    this.followed = { id: this.followId, state: u[15], x: f[16], z: f[17], heading: f[18], health: f[20], inside, driving: u[19] > 0 };
    if (this.possessed && u[15] === POSSESSED) return this.walk(this.speedValue ? dt : 0);
    if (this.possessed && this.body) { this.possessed = false; this.body = null; this.onReleased(); }
    // Indoor coordinates in the header are a building reference, not a
    // floor position. Keep the previous camera until the room is streamed.
    const occupant = inside ? this.renderer.occupants.people.get(this.followId) : undefined;
    if (inside && !occupant) return;
    // The header holds the newest position, so it is smoothed instead of interpolated.
    const t = 1 - Math.exp(-dt * 9);
    let turn = f[18] - this.heading;
    turn = Math.atan2(Math.sin(turn), Math.cos(turn));
    if (!prev || !inside && Math.hypot(f[16] - c.eye[0], f[17] - c.eye[2]) > 40) { c.eye = [f[16], 0, f[17]]; c.lookYaw = this.heading = f[18]; turn = 0; }
    if (inside) {
      const p = occupant!;
      const fresh = this.lastSeen?.id !== this.followId;
      turn = Math.atan2(Math.sin(p.heading - this.heading), Math.cos(p.heading - this.heading));
      const t = fresh ? 1 : 1 - Math.exp(-dt * 4), q = fresh ? 1 : 1 - Math.exp(-dt * 10);
      this.heading += turn * t; c.lookYaw += turn * t;
      const height = p.pose === 5 ? 0.35 : p.pose === 7 ? 1.18 : 1.6;
      c.eye = [lerp(c.eye[0], p.x, q), lerp(c.eye[1], p.y + height, q), lerp(c.eye[2], p.z, q)];
      this.lastSeen = { id: this.followId, x: p.x, y: p.y, z: p.z };
      return;
    }
    this.lastSeen = null;
    this.heading += turn * t;
    c.lookYaw += turn * t;
    const x = lerp(c.eye[0], f[16], t), z = lerp(c.eye[2], f[17], t);
    c.eye = [x, this.renderer.surface(x, z) + (u[15] === 5 ? 0.5 : u[19] ? 1.35 : 1.62), z];
  }

  private recycle(f: Frame): void {
    const buffers = [f.words.buffer, f.flags.buffer, f.fleet.buffer] as ArrayBuffer[];
    this.send({ type: 'recycle', buffers }, buffers);
  }

  private take(f: Frame): void {
    const r = this.renderer;
    const previous = this.current;
    this.current = f;
    r.apply(f);
    // Fleet interpolation reads the previous buffer during apply. Release
    // dynamic arrays only after the renderer has moved to the new snapshot.
    if (previous) this.recycle(previous);
    this.send({ type: 'consumed' });
    const at = f.length - f.words[26] * OCCUPANT_WORDS;
    r.syncLights(f.words.subarray(at-f.words[29]*LIGHT_WORDS,at),this.speedValue===0);
    r.syncOccupants(f.words[25]-1,f.words.subarray(at,f.length),f.words[0]);
    for (const e of r.readEvents(f)) { r.effect(e); this.sound.event(e, this.camera); this.onEvent(e); }
    const s = this.status, u = f.words, v = new Float32Array(u.buffer, 0, HEADER);
    s.tick = u[0]; s.day = u[1]; s.hour = v[2]; s.people = u[3]; s.outdoors = u[11]; s.births = u[13]; s.deaths = u[14]; s.vehicles = u[27];
    s.simMs = lerp(s.simMs, f.cost, 0.1);
    s.ticksPerSecond = lerp(s.ticksPerSecond, (f.ticks * 1000) / FRAME_MS, 0.1);
  }

  private view(now: number): void {
    if (now - this.lastView < 80) return;
    this.lastView = now;
    const c = this.camera, person = c.mode === 'person', high = this.renderer.quality === 'high',low=this.renderer.quality==='low';
    let near = high ? 130 : low ? 45 : 75, far = high ? 900 : low ? 480 : 700, x = c.eye[0], z = c.eye[2], dx = 0, dz = 0;
    if (c.mode === 'pixel') { x = c.x; z = c.z; far = c.zoom * Math.hypot(c.aspect, 1.2) * 0.55 + 20; near = c.art.density >= 2 ? 400 : 0; }
    else if (c.mode === 'iso') { x = c.x; z = c.z; near = c.zoom < 260 ? (high?130:low?45:75) : 0; far = Math.min(high?1600:low?850:1150, c.zoom * 1.5 + 60); }
    else { const l = norm([c.dir[0], 0, c.dir[2]]); dx = l[0]; dz = l[2]; if (c.eye[1] - this.renderer.ground(x, z) > 160) near = 0; }
    this.send({ type: 'view', view: { x, z, dx, dz, near, far, follow: person ? this.followId : 0, limit: high ? 60000 : 20000 } });
    if (this.possessed && this.body && this.speedValue !== 0) this.send({ type: 'command', id: 0, args: [14, this.followId, this.body.x, this.body.z, c.lookYaw, 0] });
  }

  private readonly tick = (now: number): void => {
    if (!this.running) return;
    this.animation = requestAnimationFrame(this.tick);
    const dt = Math.min(0.25, (now - this.last) / 1000);
    this.last = now;
    try {
    // Two frames are always kept apart by exactly one interval; a small backlog is caught up smoothly.
    this.alpha += (dt * 1000 * (this.queue.length > 2 ? 1.5 : 1)) / FRAME_MS;
    while (this.queue.length && (this.alpha >= 1 || !this.current)) {
      this.alpha = this.current ? Math.min(this.alpha - 1, 1) : 0;
      this.take(this.queue.shift()!);
      while (this.queue.length > 8) this.take(this.queue.shift()!);
    }
    const alpha = clamp(this.alpha, 0, 1);
    this.controls.update(dt);
    if (this.current) this.renderer.updateOccupants(this.speedValue?dt:0,this.current.words[0]+(this.speedValue?alpha*this.current.ticks:0));
    if (this.camera.mode === 'person') this.personCamera(dt);
    this.view(now);
    const vehicle = this.current?.follow === this.followId ? this.current.words[28] : 0;
    this.renderer.render(this.camera, dt, alpha, this.camera.mode === 'person' ? (vehicle || this.followId) : 0);
    const s = this.status, h = this.renderer.hud;
    s.fps = h.fps; s.draws = h.draws; s.triangles = h.triangles;
    } catch (e) {
      const error = e instanceof Error ? e : new Error(String(e));
      this.stop(error); this.onError(error.message);
    }
  };
}
