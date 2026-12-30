import { daylight, type Daylight } from './daylight';
import { bake, type Baked, type Order } from './bake';
import { sameBuildingPicture, sameBuildingTopology, sameMeshLayout } from './mesh-cache';
import { Fleet, serviceModels } from './fleet';
import { Interior, type Leaf } from './interior';
import { Occupants } from './occupants';
import { OccupantBatch } from './occupant-render';
import { RoomLights } from './room-lights';
import { CitizenMotion } from './citizen-motion';
import { ActorBatch, indexActorVertices } from './actor-render';
import { SOUND } from './protocol';
import { carriageway, KERB, lampAt, signalsAt, writeStreets } from './street';
import { fireVents, smokeSources, type Building } from './buildings';
import type { Camera } from './camera';
import { Program, texture, type GL } from './gl';
import { clamp, hash, lerp, lookTo, mul, ortho, rand, visible, boxVisibility, type Mat4, type Vec3 } from './math';
import { MeshWriter } from './mesh';
import { DoorMesh } from './door-mesh';
import { meshSpans, visibleSpans,visibleStatic } from './render-spans';
import { modelRadius, propSpans, streetSpans, visibleProps, visibleStreets } from './static-culling';
import * as models from './models';
import { P, Particles } from './particles';
import { AGENT_WORDS, OCCUPANT_WORDS, CELL, CHUNK, DEBRIS_WORDS, EVENT_WORDS, EventKind, HEADER, PROJECTILE_WORDS, type Frame, type GameEvent } from './protocol';
import * as S from './shaders';

export type Quality = 'low' | 'medium' | 'high';
const PROFILE = {
  low: { shadows: false, trees: 260, near: 45, scale: 1, detail: 300 },
  medium: { shadows: true, trees: 420, near: 80, scale: 1.2, detail: 420 },
  high: { shadows: true, trees: 700, near: 130, scale: 1.5, detail: 650 },
};
const MOBILE = matchMedia('(pointer:coarse)').matches;
const SHADOW = MOBILE ? 1024 : 2048;

interface Model { vao: WebGLVertexArrayObject; count: number }
interface BuildingRange {slot:number; nearAt:number; nearCount:number; farAt:number; farCount:number; x0:number; z0:number; x1:number; z1:number; y0:number; y1:number; nearClip?:Float32Array; farClip?:Float32Array;}
interface Chunk {
  x: number; z: number; lo: number; hi: number;
  vao: WebGLVertexArrayObject | null; vbo: WebGLBuffer | null; count: number; farAt: number; farCount: number;
  street: { vao: WebGLVertexArrayObject; vbo: WebGLBuffer; count: number; spans:Float32Array } | null;
  dirty: boolean; slots: Set<number>; ranges: BuildingRange[]; uploaded: Map<number,NonNullable<Building['mesh']>>; propsDirty: boolean; streetDirty: boolean; received: boolean;
  props: { model: Model; count: number; data: Float32Array; spans:Float32Array; vbo: WebGLBuffer; vao: WebGLVertexArrayObject; at:number; far?: { model: Model; vao: WebGLVertexArrayObject; at:number } }[];
}
export interface Hud { fps: number; draws: number; triangles: number; scale: number }

export class Renderer {
  readonly gl: GL;
  readonly particles: Particles;
  size = 0;
  heights = new Float32Array(0);
  cells = new Uint32Array(0);
  readonly buildings = new Map<number, Building>();
  readonly fleet = new Fleet(this.buildings);
  flags: Uint8Array = new Uint8Array(0);
  quality: Quality = 'high';
  /** Lets the renderer lower `quality` when a smaller resolution is not enough. */
  adaptive = true;
  politics = 0;
  private territory!: WebGLTexture;
  setTerritories(grid: Uint16Array): void {
    const gl = this.gl;
    this.bind(7, this.territory);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.size, this.size, gl.RED_INTEGER, gl.UNSIGNED_SHORT, grid);
  }

  /** People are drawn slightly larger in the pixel view, or they would be lost between the houses. */
  private big = 1;
  private readonly noOccupants = new Occupants();
  private readonly occupantGroups = new Map<number, Occupants>();
  private focusSlot = -1;
  get occupants(): Occupants { return this.occupantGroups.get(this.focusSlot) ?? this.noOccupants; }
  syncOccupants(slot:number, list:Uint32Array,tick:number):void {
    this.focusSlot=slot;
    const groups=new Map<number,number[]>();
    for(let k=0;k<list.length;k+=OCCUPANT_WORDS){const at=list[k+3]-1;let g=groups.get(at);if(!g)groups.set(at,g=[]);for(let j=0;j<OCCUPANT_WORDS;j++)g.push(list[k+j]);}
    for(const k of this.occupantGroups.keys())if(!groups.has(k))this.occupantGroups.delete(k);
    for(const [at,data] of groups){let g=this.occupantGroups.get(at);if(!g)this.occupantGroups.set(at,g=new Occupants());g.sync(this.buildings.get(at),Uint32Array.from(data),tick,false,!!((this.flags?.[at]??0)&2));}
  }
  updateOccupants(dt:number,tick:number):void {
    for(const [slot,g] of this.occupantGroups){const r=this.rooms.get(slot);g.update(dt,tick,!!r,r?[r.from,r.from+2]:undefined,this.roomLights?.mask(slot));}
  }
  // Existing near/far person model and powered/unpowered lamp combinations.
  private readonly indoorBatches = Array.from({length:4},()=>new OccupantBatch());
  private readonly occupantGpu = new Map<number,{vao:WebGLVertexArrayObject;words:WebGLBuffer;motion:WebGLBuffer|null}>();
  /** Rooms of the buildings next to the camera. */
  private readonly rooms = new Map<number, { b: Building; from: number; vao: WebGLVertexArrayObject; vbo: WebGLBuffer; count: number; spans: Float32Array }>();
  private readonly open = new Int32Array(4).fill(-1);
  private readonly from = new Int32Array(4);
  /** Pressure fronts on screen: centre and radius, zero when idle. */
  private readonly waves = new Float32Array(16);
  private readonly waveReach = new Float32Array(4);
  private nextWave = 0;
  private lastFrame = -1e9;
  private frameMs = 0;
  hud: Hud = { fps: 0, draws: 0, triangles: 0, scale: 1 };
  hour = 12;
  private night = 0;
  private words: Uint32Array = new Uint32Array(HEADER);
  private floats: Float32Array = new Float32Array(this.words.buffer);
  private alpha = 0;
  private clock = 0;
  private readonly programs: Record<string, Program> = {};
  private readonly models: Record<string, Model & { data: Float32Array; vbo: WebGLBuffer; ibo?: WebGLBuffer; radius:number }> = {};
  private chunks: Chunk[] = [];
  private per = 0;
  private cellTex!: WebGLTexture; private heightTex!: WebGLTexture; private flagTex!: WebGLTexture;
  private roomMeta!: WebGLTexture; private roomBits!: WebGLTexture;
  private roomLights = new RoomLights();
  private readonly shadowTex: WebGLTexture; private readonly shadowFbo: WebGLFramebuffer;
  private readonly agentVbo: WebGLBuffer; private readonly propVbo: WebGLBuffer;
  private readonly motionVbo:WebGLBuffer;
  private fullActorsUploaded=false;
  private readonly citizenMotion=new CitizenMotion();
  private actorMotion: Float32Array = new Float32Array(0);
  private readonly actorPasses: { batch: ActorBatch; words: WebGLBuffer; motion: WebGLBuffer; uploaded: boolean }[];
  private frameTicks=0;
  private get poseTime():number{return ((this.words[0]%3600000)+this.alpha*this.frameTicks)/10;}
  private readonly grids: { vao: WebGLVertexArrayObject; count: number }[] = [];
  private readonly quad: WebGLVertexArrayObject; private readonly empty: WebGLVertexArrayObject;
  private readonly writer = new MeshWriter();
  private readonly agentVaos = new Map<string, WebGLVertexArrayObject>();
  private readonly propVaos = new Map<string, WebGLVertexArrayObject>();
  private readonly flashes = new Float32Array(24);
  private readonly flashLife = new Float32Array(6);
  private low: { fbo: WebGLFramebuffer; tex: WebGLTexture; depth: WebGLTexture; w: number; h: number } | null = null;
  private readonly smokers = new Map<number, [number, number, number, number][]>();
  private smokeAt = 0;
  private slow = 0;
  private readonly countries = new Float32Array(192);
  private readonly uniforms = new Float32Array(192);
  private propData = new Float32Array(4096 * 12);

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance', stencil: false });
    if (!gl) throw new Error('WebGL2 не поддерживается этим браузером');
    this.gl = gl;
    const add = (name: string, vs: string, fs: string): void => { this.programs[name] = new Program(gl, vs, fs); };
    add('terrain', S.TERRAIN_VS, S.TERRAIN_FS); add('street', S.STREET_VS, S.TERRAIN_FS); add('water', S.WATER_VS, S.WATER_FS);
    add('building', S.BUILDING_VS, S.BUILDING_FS); add('buildingShadow', S.BUILDING_VS, S.EMPTY_FS);
    add('agent', S.AGENT_VS, S.SHADE_FS); add('agentShadow', S.AGENT_VS, S.EMPTY_FS);
    add('prop', S.PROP_VS, S.SHADE_FS); add('propShadow', S.PROP_VS, S.EMPTY_FS);
    add('sky', S.SKY_VS, S.SKY_FS); add('particle', S.PARTICLE_VS, S.PARTICLE_FS);
    add('blit', S.SKY_VS, S.BLIT_FS);

    this.particles = new Particles(gl);
    this.empty = gl.createVertexArray()!;
    this.quad = gl.createVertexArray()!;
    gl.bindVertexArray(this.quad);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    for (const step of [1, 2, 4]) this.grids.push(this.grid(step));
    const build = { ...serviceModels(), person: models.person(), personFar: models.personFar(), car: models.car(), tank: models.tank(), drone: models.drone(), missile: models.missile(), chunk: models.chunk(), broadleaf: models.broadleaf(), conifer: models.conifer(), broadleafFar: models.broadleafFar(), coniferFar: models.coniferFar(), lamp: models.lamp(), signal:models.trafficSignal() };
    for (const [name, m] of Object.entries(build)) {
      const vbo = gl.createBuffer()!, data = new Float32Array(m.data);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      const indexed = ['person', 'personFar', 'car'].includes(name) ? indexActorVertices(data) : undefined;
      gl.bufferData(gl.ARRAY_BUFFER, indexed?.vertices ?? data, gl.STATIC_DRAW);
      let ibo: WebGLBuffer | undefined;
      if (indexed) {
        ibo = gl.createBuffer()!;
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indexed.indices, gl.STATIC_DRAW);
      }
      this.models[name] = { vao: this.empty, count: m.count, data, vbo, ibo, radius:modelRadius(data) };
    }
    this.agentVbo = gl.createBuffer()!;
    this.motionVbo=gl.createBuffer()!;
    this.propVbo = gl.createBuffer()!;
    this.actorPasses = Array.from({length: 2}, () => ({ batch: new ActorBatch(), words: gl.createBuffer()!, motion: gl.createBuffer()!, uploaded: false }));

    this.shadowTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, SHADOW, SHADOW);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    this.shadowFbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.shadowTex, 0);
    gl.drawBuffers([gl.NONE]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    for (let k = 0; k < 64; k++) {
      const h = (k * 0.618034) % 1;
      const c = [0, 1, 2].map((i) => clamp(Math.abs(((h + (3 - i) / 3) % 1) * 6 - 3) - 1, 0, 1) * 0.62 + 0.2);
      this.countries.set(c, k * 3);
      this.uniforms.set(c.map((v) => v * 0.42 + 0.12), k * 3);
    }
  }

  private grid(step: number): { vao: WebGLVertexArrayObject; count: number } {
    const gl = this.gl, n = CHUNK / step, v: number[] = [], idx: number[] = [];
    for (let z = 0; z <= n; z++) for (let x = 0; x <= n; x++) v.push(x * step, z * step, 0);
    const w = n + 1;
    // The diagonal matches `Map::ground` in the core.
    for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
      const a = z * w + x, b = a + 1, c = a + w, d = c + 1;
      idx.push(a, c, d, a, d, b);
    }
    // Skirts hide the cracks between levels of detail.
    const rim: number[] = [];
    for (let k = 0; k < n; k++) rim.push(k);
    for (let k = 0; k < n; k++) rim.push(k * w + n);
    for (let k = n; k > 0; k--) rim.push(n * w + k);
    for (let k = n; k > 0; k--) rim.push(k * w);
    const base = v.length / 3;
    for (const r of rim) v.push(v[r * 3], v[r * 3 + 1], 1);
    for (let k = 0; k < rim.length; k++) {
      const j = (k + 1) % rim.length;
      idx.push(rim[k], rim[j], base + j, rim[k], base + j, base + k);
    }
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, count: idx.length };
  }

  // ---- world data ---------------------------------------------------------------------------

  reset(size: number): void {
    const gl = this.gl;
    for (const c of this.chunks) this.freeChunk(c);
    for (const t of [this.cellTex, this.heightTex, this.flagTex, this.territory, this.roomMeta, this.roomBits]) if (t) gl.deleteTexture(t);
    this.fleet.apply(new Float32Array(0));
    this.words = new Uint32Array(HEADER); this.floats = new Float32Array(this.words.buffer);this.citizenMotion.clear();this.frameTicks=0;
    this.flags = new Uint8Array(0);
    this.flashes.fill(0); this.flashLife.fill(0);
    this.size = size;
    this.per = Math.ceil(size / CHUNK);
    this.heights = new Float32Array((size + 1) * (size + 1));
    this.cells = new Uint32Array(size * size);
    for (const b of this.buildings.values()) this.freeWreck(b);
    this.buildings.clear();
    this.waiting.clear(); this.baking.clear(); this.bakingSlots.clear();
    this.occupantGroups.clear(); this.noOccupants.clear(); this.focusSlot=-1;
    for (const r of this.rooms.values()) { gl.deleteBuffer(r.vbo); gl.deleteVertexArray(r.vao); }
    this.rooms.clear();this.doorMesh.clear();
    this.smokers.clear();
    this.falling.length=0;
    this.territory = texture(gl, gl.R16UI, size, size, gl.NEAREST);
    this.cellTex = texture(gl, gl.RGBA8UI, size, size, gl.NEAREST);
    this.heightTex = texture(gl, gl.R32F, size + 1, size + 1, gl.NEAREST);
    this.flagTex = texture(gl, gl.R8UI, 1024, 64, gl.NEAREST);
    this.roomMeta=texture(gl,gl.RGBA32UI,1024,64,gl.NEAREST);
    this.roomBits=texture(gl,gl.R32UI,1024,1024,gl.NEAREST);
    this.roomLights=new RoomLights();
    this.chunks = [];
    for (let z = 0; z < this.per; z++) for (let x = 0; x < this.per; x++) {
      this.chunks.push({ x, z, lo: 0, hi: 0, vao: null, vbo: null, count: 0, farAt: 0, farCount: 0, dirty: false, slots: new Set(), ranges: [], uploaded: new Map(), propsDirty: true, streetDirty: true, received: false, props: [], street: null });
    }
  }

  private freeChunk(c: Chunk): void {
    const gl = this.gl;
    if (c.vao) gl.deleteVertexArray(c.vao);
    if (c.vbo) gl.deleteBuffer(c.vbo);
    this.freeProps(c);
  }
  private freeProps(c: Chunk): void {
    for (const p of c.props) { this.gl.deleteBuffer(p.vbo); this.gl.deleteVertexArray(p.vao); if (p.far) this.gl.deleteVertexArray(p.far.vao); }
    c.props = [];
    if (c.street) { this.gl.deleteBuffer(c.street.vbo); this.gl.deleteVertexArray(c.street.vao); c.street = null; }
  }

  /** Same surface as the terrain mesh, for cameras and picking. */
  ground = (x: number, z: number): number => {
    const n = this.size;
    if (!n) return 0;
    const gx = clamp(x / CELL, 0, n - 0.001), gz = clamp(z / CELL, 0, n - 0.001);
    const xi = Math.floor(gx), zi = Math.floor(gz), fx = gx - xi, fz = gz - zi, w = n + 1, h = this.heights;
    const a = h[zi * w + xi], b = h[zi * w + xi + 1], c = h[(zi + 1) * w + xi], d = h[(zi + 1) * w + xi + 1];
    return fx >= fz ? a + (b - a) * fx + (d - b) * fz : a + (d - c) * fx + (c - a) * fz;
  };

  /** Height a person stands at outdoors: the terrain, or the pavement above it. */
  surface = (x: number, z: number): number => {
    const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL), f = ((this.cells[cz * this.size + cx] ?? 0) >> 8) & 255;
    return this.ground(x, z) + (f & 16 && !carriageway(f, x - (cx + 0.5) * CELL, z - (cz + 0.5) * CELL) ? KERB : 0);
  };

  apply(f: Frame): void {
    const gl = this.gl;
    this.fleet.apply(f.fleet);
    this.words = f.words;this.frameTicks=f.ticks;
    this.floats = new Float32Array(f.words.buffer);
    this.hour = this.floats[2];
    if (f.chunks) this.applyChunks(f.chunks);
    if (f.buildings) this.applyBuildings(f.buildings);
    const flagsChanged=f.flags.length!==this.flags.length || f.flags.some((v,k)=>v!==this.flags[k]);
    this.flags = f.flags;
    if (f.flags.length && flagsChanged) {
      gl.bindTexture(gl.TEXTURE_2D, this.flagTex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      const rows = Math.ceil(f.flags.length / 1024);
      const padded = new Uint8Array(rows * 1024);
      padded.set(f.flags);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1024, Math.min(rows, 64), gl.RED_INTEGER, gl.UNSIGNED_BYTE, padded);
    }
    // Advance motion even if no pass ultimately needs the full instance set.
    // The latest frame remains owned until the next apply. Most street views
    // use the much smaller packed batches for both the eye and the shadow.
    this.actorMotion=this.citizenMotion.update(this.words,this.alpha);
    this.fullActorsUploaded=false;
    for (const pass of this.actorPasses) { pass.batch.invalidate(); pass.uploaded = false; }
  }

  private applyChunks(data: Uint32Array): void {
    const gl = this.gl, floats = new Float32Array(data.buffer, data.byteOffset, data.length), n = this.size, w = n + 1;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    let at = 1;
    for (let k = 0; k < data[0]; k++) {
      const c = this.chunks[data[at++]];
      const x0 = c.x * CHUNK, z0 = c.z * CHUNK;
      const cells = data.subarray(at, at + CHUNK * CHUNK);
      let cellChanged = !c.received, heightChanged = !c.received, propsChanged = false;
      for (let z = 0; z < CHUNK; z++) for (let x = 0; x < CHUNK; x++) {
        const v = cells[z * CHUNK + x], i = (z0 + z) * n + x0 + x, old = this.cells[i], diff = old ^ v;
        if (!diff) continue;
        cellChanged = true;
        // Lamps going dark must not rebuild the forest, and rubble must not
        // reconstruct a street whose road mask and heights haven't changed.
        if (diff & 0x5fff) propsChanged = true;
        if (((old | v) & 0x1000) && (diff & 0x1f00)) c.streetDirty = true;
        if (diff & 0x1000) {
          // Kerb endcaps depend on the adjacent road even across chunks.
          if (x === 0 && c.x > 0) this.chunks[c.z * this.per + c.x - 1].streetDirty = true;
          if (x === CHUNK - 1 && c.x + 1 < this.per) this.chunks[c.z * this.per + c.x + 1].streetDirty = true;
          if (z === 0 && c.z > 0) this.chunks[(c.z - 1) * this.per + c.x].streetDirty = true;
          if (z === CHUNK - 1 && c.z + 1 < this.per) this.chunks[(c.z + 1) * this.per + c.x].streetDirty = true;
        }
        this.cells[i] = v;
      }
      if (cellChanged) {
        gl.bindTexture(gl.TEXTURE_2D, this.cellTex);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, x0, z0, CHUNK, CHUNK, gl.RGBA_INTEGER, gl.UNSIGNED_BYTE, new Uint8Array(data.buffer, data.byteOffset + at * 4, CHUNK * CHUNK * 4));
      }
      at += CHUNK * CHUNK;
      const side = CHUNK + 1, h = floats.subarray(at, at + side * side);
      c.lo = 1e9; c.hi = -1e9;
      for (let z = 0; z < side; z++) for (let x = 0; x < side; x++) {
        const v = h[z * side + x], i = (z0 + z) * w + x0 + x;
        if (this.heights[i] !== v) {
          heightChanged = propsChanged = true;
          // The surrounding cells use this corner. Mark neighbours too:
          // the first packet that changes a shared vertex updates heights
          // before the next chunk gets its copy of the same value.
          for (let dz = -1; dz <= 0; dz++) for (let dx = -1; dx <= 0; dx++) {
            const cx = x0 + x + dx, cz = z0 + z + dz;
            if (cx < 0 || cz < 0 || cx >= n || cz >= n) continue;
            const owner = this.chunks[Math.floor(cz / CHUNK) * this.per + Math.floor(cx / CHUNK)];
            owner.propsDirty = true;
            if (this.cells[cz * n + cx] & 0x1000) owner.streetDirty = true;
          }
          this.heights[i] = v;
        }
        c.lo = Math.min(c.lo, v); c.hi = Math.max(c.hi, v);
      }
      if (heightChanged) {
        gl.bindTexture(gl.TEXTURE_2D, this.heightTex);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, x0, z0, side, side, gl.RED, gl.FLOAT, h);
      }
      if (propsChanged) c.propsDirty = true;
      c.received = true;
      at += side * side;
    }
  }

  private falling: {x:number; y:number; z:number; scale:number; start:number; duration:number; spin:number}[] = [];

  /** Compare snapshots, so loading a damaged world does not replay the collapse. */
  private releaseSlabs(old:Building, b:Building):void {
    if (old.handle!==b.handle || old.floors!==b.floors || !b.scars.some(v=>v>1)) return;
    const before=Interior.of(old), after=Interior.of(b);
    if (!before || !after) return;
    for(let y=1;y<=b.floors;y++) for(let c=0;c<after.layer;c++){
      if (this.falling.length>=320) return;
      if (after.slab(c,y)!==2 || before.slab(c,y)===2) continue;
      const [cx,cz]=after.centre(c);
      let below=y-1;
      while (after.slab(c,below)===2) below--;
      const duration=Math.sqrt(2*((y-below)*3-.15)/9.81);
      for(let j=0;j<8;j++){
        const seed=hash(b.seed+c*4099+y*131+j);
        const x=cx+(rand(seed)-.5)*after.sx*.5, z=cz+(rand(seed+1)-.5)*after.sz*.5;
        const start=this.clock+.2*rand(seed+2);
        this.falling.push({x,z,y:b.y+y*3,scale:.29+rand(seed+3)*.67,start,duration,spin:rand(seed+4)*8-4});
        if (j%2===0) this.particles.emit(P.Dust,start+duration,x,b.y+below*3+.15,z,0,1,0,1.2,1.1);
      }
    }
  }

  private applyBuildings(d: Uint32Array): void {
    const f = new Float32Array(d.buffer);
    let at = 1;
    for (let k = 0; k < d[0]; k++) {
      const slot = d[at];
      const old = this.buildings.get(slot);

      const alive = d[at + 1] === 1;
      if (alive) {
        const total = d[at + 6] * 2 * d[at + 7] * 2 * d[at + 8];
        const extra = d[at + 16];
        const b: Building = {
          slot, level: extra & 31, cleared: Math.min(1, (extra & 31) / 28), tidy: ((extra >>> 5) & 7) / 4, kind: d[at + 2], style: d[at + 3], x: d[at + 4], z: d[at + 5], w: d[at + 6], d: d[at + 7], floors: d[at + 8], side: d[at + 9] & 3, parkingEntrance: (d[at + 9] << 8) >> 16,
          seed: d[at + 10], y: f[at + 11], progress: f[at + 12], handle: d[at + 14], integrity: f[at + 15],
          modules: new Uint8Array(d.buffer, (at + 17) * 4, total).slice(),
          glass: new Uint8Array(d.buffer, (at + 17 + Math.ceil(total / 4)) * 4, total).slice(),
          scars: new Uint8Array(d.buffer, (at + 17 + Math.ceil(total / 4) * 2) * 4, total).slice(),
        };
        if (extra >>> 16) b.works = new Uint8Array(d.buffer, (at + 17 + Math.ceil(total / 4) * 3) * 4, total).slice();
        const removed = (extra >>> 8) & 255;
        if(removed){
          b.catalogueFloors=b.floors;
          b.floors=Math.max(1,b.floors-removed);
          const keep=b.w*b.d*4*b.floors;
          for(const key of ['modules','glass','scars'] as const) b[key]=b[key].subarray(0,keep);
        }
        at += 17 + Math.ceil(total / 4) * (extra >>> 16 ? 4 : 3);
        // Preserve the slot's packed buffer and in-flight job if the
        // simulation merely repeated an unchanged building record.
        b.hurt = b.scars.some((s) => s > 1);
        const same = !!old && sameBuildingPicture(old,b);
        if (same) continue; // Preserve interior identity and every pending bake.
        const current = old?.handle === b.handle;
        const c = this.chunkOf(b);
        if (old) {
          this.waiting.delete(old);
          const previous=this.chunkOf(old);
          if (previous!==c || !current) { previous.slots.delete(slot); previous.dirty=true; }
        }
        if (current && old) {
          b.mesh = old.mesh; b.open = old.open; b.detail = old.detail; b.asked = old.asked;
          if (b.hurt) { b.wreck = old.wreck; old.wreck = undefined; }
          this.releaseSlabs(old,b);
          b.shellDue = true;
          b.roomsDue = b.hurt;
        } else {
          b.shellDue=true; b.roomsDue=b.hurt;
        }
        if (b.shellDue || b.roomsDue) this.waiting.add(b);
        if (old) this.freeWreck(old);
        this.buildings.set(slot,b);
        c.slots.add(slot);
        // A shell update marks this chunk only when the replacement
        // vertices arrive. Never repack the unchanged old picture twice.
        this.smokers.delete(slot);
        const smoke = smokeSources(b);
        if (smoke.length) this.smokers.set(slot,smoke);
      } else {
        if (old) {
          this.waiting.delete(old);
          const c=this.chunkOf(old); c.slots.delete(slot); c.dirty=true;
          this.buildings.delete(slot); this.smokers.delete(slot); this.freeWreck(old);
        }
        at += 17;
      }
    }
  }
  private freeWreck(b: Building): void {
    if (!b.wreck) return;
    this.gl.deleteBuffer(b.wreck.vbo); this.gl.deleteVertexArray(b.wreck.vao);
    b.wreck = undefined;
  }
  private chunkOf(b: Building): Chunk { return this.chunks[Math.floor(b.z / CHUNK) * this.per + Math.floor(b.x / CHUNK)]; }

  /** Turns simulation events into light, fire and dust. */
  effect(e: GameEvent): void {
    const p = this.particles, t = this.clock, r = (): number => Math.random() * 2 - 1;
    if (e.kind === EventKind.Explosion) {
      p.explosion(t, e.x, e.y, e.z, e.a);
      this.flash(e.x, e.y + 2, e.z, e.a * 2.2);
      this.waveReach[this.nextWave] = e.a * (2 + Math.min(1, e.b / 400));
      this.waves.set([e.x, e.y, e.z, 1], this.nextWave * 4);
      this.nextWave = (this.nextWave + 1) % 4;
    } else if (e.kind === EventKind.Glass) {
      for (let k = 0; k < Math.min(60, e.a * 2); k++) p.emit(P.Glass, t, e.x + r() * 6, e.y + Math.random() * 8, e.z + r() * 6, r() * 5, r() * 2, r() * 5, 2 + Math.random(), 0.12, e.y - 2.9);
    } else if (e.kind === EventKind.Collapse) {
      for (let k = 0; k < Math.min(40, 6 + e.a * 2); k++) p.emit(P.Dust, t, e.x + r() * 7, e.y + Math.random() * 4, e.z + r() * 7, r() * 7, Math.random() * 3, r() * 7, 2.5 + Math.random() * 3, 2.2);
    } else if (e.kind === EventKind.Shot) {
      const y = this.ground(e.a, e.b) + 1.2, d: Vec3 = [e.a - e.x, y - e.y, e.b - e.z], l = Math.hypot(...d) || 1, v = 180;
      p.emit(P.Tracer, t, e.x, e.y, e.z, (d[0] / l) * v, (d[1] / l) * v, (d[2] / l) * v, Math.max(0.08, l / v), 0.07);
      p.emit(P.Fire, t, e.x + (d[0] / l) * 0.9, e.y, e.z + (d[2] / l) * 0.9, 0, 0, 0, 0.09, e.c ? 1.4 : 0.22);
      if (e.c) this.flash(e.x, e.y + 1, e.z, 6);
    } else if (e.kind === EventKind.Intercept) {
      p.explosion(t, e.x, e.y, e.z, e.a ? 6 : 2.5);
      if (e.a) this.flash(e.x, e.y, e.z, 14);
    } else if (e.kind === EventKind.Meltdown) {
      for (let k = 0; k < 90; k++) p.emit(P.Smoke, t + k * 0.12, e.x + r() * 6, e.y + 5, e.z + r() * 6, r() * 5, 14 + Math.random() * 10, r() * 5, 14, 9);
      this.flash(e.x, e.y + 20, e.z, 90);
    }
  }
  private flash(x: number, y: number, z: number, power: number): void {
    let k = 0;
    for (let i = 1; i < 6; i++) if (this.flashLife[i] < this.flashLife[k]) k = i;
    this.flashes.set([x, y, z, power], k * 4);
    this.flashLife[k] = 1;
  }

  // ---- frame ----------------------------------------------------------------------------------

  /** `alpha` is the position between the previous and the current simulation frame. */
  private lapse = 0;
  render(cam: Camera, dt: number, alpha: number, hide: number): void {
    this.lapse = dt;
    this.alpha = alpha;
    this.clock += dt;
    const gl = this.gl;
    const now = performance.now(), took = now - this.lastFrame;
    this.lastFrame = now;
    // Averaging durations, not rates: a few quick frames must not hide the slow ones.
    if (took < 5000) this.frameMs = lerp(this.frameMs || took, took, 0.1);
    this.hud.fps = this.frameMs ? 1000 / this.frameMs : 0;
    this.hud.draws = 0; this.hud.triangles = 0;
    // Resolution follows the frame rate, so weak machines stay smooth.
    this.slow = clamp(this.slow + (dt > 0.0235 ? Math.min(8, dt / 0.0235) : -0.4), -60, 40);
    if (this.slow >= 40) {
      if (this.hud.scale > 0.71 || this.quality === 'low') this.hud.scale = Math.max(0.6, this.hud.scale - 0.1);
      else if (this.adaptive) { this.quality = this.quality === 'high' ? 'medium' : 'low'; this.hud.scale = 1; }
      this.slow = 0;
    }
    else if (this.slow <= -60) { this.hud.scale = Math.min(1, this.hud.scale + 0.05); this.slow = 0; }
    const px = cam.mode === 'pixel' ? devicePixelRatio : Math.min(devicePixelRatio, PROFILE[this.quality].scale) * this.hud.scale;
    const w = Math.max(1, Math.round(this.canvas.clientWidth * px)), h = Math.max(1, Math.round(this.canvas.clientHeight * px));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    cam.width = w; cam.height = h;
    cam.update(this.ground);
    for (let k = 0; k < 6; k++) { this.flashLife[k] = Math.max(0, this.flashLife[k] - dt * 3); this.flashes[k * 4 + 3] *= Math.exp(-dt * 6); if (!this.flashLife[k]) this.flashes[k * 4 + 3] = 0; }
    for (let k = 0; k < 4; k++) {
      const at = k * 4 + 3;
      if (this.waves[at] > 0) this.waves[at] += dt * SOUND;
      if (this.waves[at] > this.waveReach[k]) this.waves[at] = 0;
    }
    this.smoke(cam.eye);
    this.particles.flush();
    if (!this.size) { gl.clearColor(0.05, 0.08, 0.12, 1); gl.clear(gl.COLOR_BUFFER_BIT); return; }
    this.enter(cam);
    this.rebuild(cam);
    if (cam.mode === 'pixel') this.renderPixel(cam, hide);
    else this.render3d(cam, hide, null, cam.width, cam.height);
  }

  private smoke(eye: Vec3): void {
    if (this.clock < this.smokeAt) return;
    this.smokeAt = this.clock + 0.25;
    for (const [slot, list] of this.smokers) {
      if (!((this.flags[slot] ?? 0) & 1)) continue;
      for (const [x, y, z, s] of list) if(Math.hypot(x-eye[0],z-eye[2])<(this.quality==='low'?180:450)) this.particles.emit(s > 0 ? P.Smoke : P.Steam, this.clock, x + Math.random() - 0.5, y, z + Math.random() - 0.5, Math.random(), 4.5, Math.random() - 0.5, 7, Math.abs(s) * 1.5);
    }
    for (const [x, y, z, a, , c] of this.fleet.spray) {
      const l = Math.hypot(x - a, z - c) || 1;
      for (let k = 0; k < 3; k++) this.particles.emit(P.Steam, this.clock + k * 0.08, x + Math.random() - 0.5, y, z + Math.random() - 0.5, (a - x) / l * 0.8, 1.4 + Math.random(), (c - z) / l * 0.8, 1.6, 0.35 + Math.random() * 0.4);
    }
    const fires: [number, Building][] = [];
    for (let k = 0; k < this.flags.length; k++) if (this.flags[k] & 2) {
      const b = this.buildings.get(k);
      if (!b) continue;
      const distance = Math.hypot((b.x + b.w / 2) * CELL - eye[0], (b.z + b.d / 2) * CELL - eye[2]);
      if (distance < 950) fires.push([distance, b]);
    }
    fires.sort((a,b) => a[0] - b[0]);
    for (const [rank, [distance, b]] of fires.slice(0,48).entries()) {
      const close = rank < 8 && distance < 160;
      const vents = fireVents(b);
      for (const [i, [x,y,z,dx,dz]] of vents.entries()) {
        if (!close && i > 0) break;
        // Flames shrink under water and turn to steam.
        const wet = Math.min(3, this.fleet.wet.get(b.slot) ?? 0), size = (i === 0 ? 1.5 : .87) * (1 - wet * 0.18);
        const count = close ? (i === 0 ? 9 : 4) : 2;
        if (!i && rank < 3) this.flash(x,y,z,5 + Math.random() * 2);
        for (let j = 0; j < count; j++) {
          const offset = (Math.random() - .5) * 1.5, push = Math.random() * 1.6;
          this.particles.emit(P.Flame, this.clock + j * .24 / count, x + dz * offset, y, z - dx * offset,
            dx * push, 2.1 + Math.random() * 2.8, dz * push, .75 + Math.random() * .65, size * (.52 + Math.random() * .5));
        }
        if (close) this.particles.emit(P.Spark, this.clock, x,y,z,dx*2,7+Math.random()*4,dz*2,.82,.054);
        this.particles.emit(P.Smoke, this.clock, x,y+1.8,z,dx*3,8,dz*3,close ? 6 : 4,size*1.55);
      }
    }
  }

  /** Opens the buildings within reach of the camera: doors ajar, rooms and furniture drawn. */
  private enter(cam: Camera): void {
    const gl = this.gl, near: [number, Building][] = [];
    if (cam.mode === 'person' || cam.mode === 'free') {
      const [x, y, z] = cam.eye;
      const span=CHUNK*CELL,margin=6*CELL+14;
      const x0=Math.max(0,Math.floor((x-margin)/span)),x1=Math.min(this.per-1,Math.floor((x+14)/span));
      const z0=Math.max(0,Math.floor((z-margin)/span)),z1=Math.min(this.per-1,Math.floor((z+14)/span));
      for(let cz=z0;cz<=z1;cz++)for(let cx=x0;cx<=x1;cx++)for(const slot of this.chunks[cz*this.per+cx].slots){
        const b=this.buildings.get(slot);if(!b)continue;
        const d = Math.hypot(Math.max(b.x * CELL - x, 0, x - (b.x + b.w) * CELL), Math.max(b.z * CELL - z, 0, z - (b.z + b.d) * CELL));
        if (d < 13 && y < b.y + b.floors * 3 + 4 && Interior.of(b)) near.push([d, b]);
      }
      near.sort((a, b) => a[0] - b[0]);
      near.length = Math.min(near.length, 3);
    }
    cam.close = near.length > 0;
    this.open.fill(-1);
    near.forEach(([, b], k) => { this.open[k] = b.slot; this.from[k] = clamp(Math.floor((cam.eye[1] - b.y) / 3), 0, b.floors - 1) - 1; });
    for (const [slot, r] of this.rooms) if (!this.open.includes(slot)) {
      const b = this.buildings.get(slot);
      if (b?.open) { b.open = false; b.shellDue = true; this.waiting.add(b); }
      gl.deleteBuffer(r.vbo); gl.deleteVertexArray(r.vao);
      this.rooms.delete(slot);
    }
    for (const [, b] of near) {
      if (!b.open) { b.open = true; b.shellDue = true; this.waiting.add(b); }
      const from = clamp(Math.floor((cam.eye[1] - b.y) / 3), 0, b.floors - 1) - 1;
      let r = this.rooms.get(b.slot);
      if (r && r.b === b && r.from === from) continue;
      const vbo = r?.vbo ?? gl.createBuffer()!, vao = r?.vao ?? this.buildingVao(vbo);
      this.writer.reset();
      Interior.of(b)!.write(this.writer, from, from + 2);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, this.writer.data(), gl.DYNAMIC_DRAW);
      this.rooms.set(b.slot, (r = { b, from, vao, vbo, count: this.writer.count, spans: meshSpans(this.writer.data()) }));
    }
  }

  /** Upload room states only when the underlying resident activity or layout changes. */
  syncLights(roster:Uint32Array,paused=false):void {
    if(!paused)this.roomLights.invalidatePaused();
    const update=paused?this.roomLights.updatePaused(roster,this.buildings,this.flags):this.roomLights.update(roster,this.buildings,this.flags);
    if(!update)return;
    const gl=this.gl;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT,4);
    if(update.patch){
      const {x,y,width,height,offset}=update.patch;
      this.bind(9,this.roomBits);
      gl.texSubImage2D(gl.TEXTURE_2D,0,x,y,width,height,gl.RED_INTEGER,gl.UNSIGNED_INT,update.words,offset);
      return;
    }
    if(update.metaRows){
      this.bind(8,this.roomMeta);
      gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,1024,update.metaRows,gl.RGBA_INTEGER,gl.UNSIGNED_INT,update.meta);
    }
    this.bind(9,this.roomBits);
    gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,1024,update.words.length/1024,gl.RED_INTEGER,gl.UNSIGNED_INT,update.words);
  }

  /** Doors that stay shut for the viewer, set by the engine while the player walks. */
  readonly shut = new Set<Leaf>();
  private leafVbo: WebGLBuffer | null = null;
  private leafVao: WebGLVertexArrayObject | null = null;
  private readonly doorMesh=new DoorMesh();
  private taskPropVbo:WebGLBuffer|null=null;
  private taskPropVao:WebGLVertexArrayObject|null=null;
  private drawLeaves(cam: Camera): void {
    const gl = this.gl, m = this.writer;
    if (!this.rooms.size) {this.doorMesh.clear();return;}
    const sources:{interior:Interior;leaves:Leaf[]}[]=[];
    m.reset();
    for (const { b, from } of this.rooms.values()) {
      const i = Interior.of(b);
      if (!i) continue;
      const leaves = i.visibleLeaves(from, from + 2);
      (this.occupantGroups.get(b.slot)??this.noOccupants).swing(leaves, this.lapse, cam.mode === 'person' ? cam.eye : null, this.shut, b.y);
      sources.push({interior:i,leaves});
      this.occupantGroups.get(b.slot)?.writeTaskProps(m,from,from+2,cam.eye,this.clock);
    }
    const picture=this.doorMesh.update(sources),count=picture.bytes.length/MeshWriter.STRIDE;
    if(count){
      this.leafVbo ??= gl.createBuffer()!;
      this.leafVao ??= this.buildingVao(this.leafVbo);
      this.programs.building.use();
      gl.bindVertexArray(this.leafVao);
      gl.bindBuffer(gl.ARRAY_BUFFER,this.leafVbo);
      if(picture.full)gl.bufferData(gl.ARRAY_BUFFER,picture.bytes,gl.DYNAMIC_DRAW);
      else for(const range of picture.ranges)gl.bufferSubData(gl.ARRAY_BUFFER,range.at,picture.bytes,range.at,range.length);
      gl.drawArrays(gl.TRIANGLES,0,count);
      this.hud.draws++;this.hud.triangles+=count/3;
    }
    if(!m.count)return;
    this.taskPropVbo ??= gl.createBuffer()!;
    this.taskPropVao ??= this.buildingVao(this.taskPropVbo);
    this.programs.building.use();
    gl.bindVertexArray(this.taskPropVao);
    gl.bindBuffer(gl.ARRAY_BUFFER,this.taskPropVbo);
    gl.bufferData(gl.ARRAY_BUFFER,m.data(),gl.STREAM_DRAW);
    gl.drawArrays(gl.TRIANGLES,0,m.count);
    this.hud.draws++;this.hud.triangles+=m.count/3;
  }

  /** People at home and crews keep their original instance data, lighting and
   * existing model selection. Four persistent indoor buffers replace per-
   * building uploads; the fleet uses its own instance format/VAO. */
  private drawOccupants(p: Program, vp: Mat4, hide: number, o: OccupantBatch | Fleet, simplified=false, powered=false): void {
    const gl = this.gl;
    if (!o.count) return;
    const inside = o instanceof OccupantBatch;
    const model=this.models[simplified?'personFar':'person'];
    p.use().m('u_vp', vp).f('u_big', inside ? 1 : this.big).f('u_alpha', 0).f('u_clock', this.clock).f('u_poseTime',this.poseTime).i('u_motionMode',inside?2:0).u('u_hide', hide).f('u_nightV', this.night).i('u_class', simplified?1:0).f('u_lamp', powered ? 0.35 + this.night * 0.3 : 0.05);
    const key=inside?(simplified?2:0)+(powered?1:0):4;
    let gpu=this.occupantGpu.get(key);
    const fresh=!gpu;
    if (!gpu) {
      const words=gl.createBuffer()!,motion=inside?gl.createBuffer()!:null,vao=gl.createVertexArray()!;
      gpu={vao,words,motion};this.occupantGpu.set(key,gpu);
      gl.bindVertexArray(vao);
      this.modelAttribs(model.vbo);
      if (model.ibo) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, model.ibo);
      gl.bindBuffer(gl.ARRAY_BUFFER, words);
      for (const a of [3, 4, 5]) { gl.enableVertexAttribArray(a); gl.vertexAttribDivisor(a, 1); }
      gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 28, 0);
      gl.vertexAttribIPointer(4, 2, gl.UNSIGNED_INT, 28, 16);
      gl.vertexAttribPointer(5, 1, gl.FLOAT, false, 28, 24);
      if(motion){
        gl.bindBuffer(gl.ARRAY_BUFFER,motion);gl.enableVertexAttribArray(6);
        gl.vertexAttribDivisor(6,1);gl.vertexAttribPointer(6,4,gl.FLOAT,false,16,0);
      }
    }
    gl.bindVertexArray(gpu.vao);
    if(fresh||!inside||o.changed){
      gl.bindBuffer(gl.ARRAY_BUFFER,gpu.words);
      gl.bufferData(gl.ARRAY_BUFFER, o.words, gl.STREAM_DRAW, 0, o.count * 7);
      if(inside){
        gl.bindBuffer(gl.ARRAY_BUFFER,gpu.motion);
        gl.bufferData(gl.ARRAY_BUFFER,o.motion,gl.STREAM_DRAW,0,o.count*4);
      }
    }
    if (model.ibo) gl.drawElementsInstanced(gl.TRIANGLES, model.count, gl.UNSIGNED_SHORT, 0, o.count);
    else gl.drawArraysInstanced(gl.TRIANGLES, 0, model.count, o.count);
    this.hud.draws++; this.hud.triangles += (model.count / 3) * o.count;
  }

  private drawIndoorOccupants(p: Program, cam: Camera, hide: number): void {
    for(const batch of this.indoorBatches)batch.begin();
    for(const [slot,g] of this.occupantGroups){
      const b=this.buildings.get(slot);if(!b||!g.count)continue;
      const d=Math.hypot(Math.max(b.x*CELL-cam.eye[0],0,cam.eye[0]-(b.x+b.w)*CELL),Math.max(b.z*CELL-cam.eye[2],0,cam.eye[2]-(b.z+b.d)*CELL));
      const simplified=!this.rooms.has(slot)&&d>(this.quality==='low'?18:35);
      const powered=!!((this.flags[g.place]??0)&1);
      this.indoorBatches[(simplified?2:0)+(powered?1:0)].add(g);
    }
    for(let k=0;k<this.indoorBatches.length;k++){
      const batch=this.indoorBatches[k];batch.finish();
      this.drawOccupants(p,cam.vp,hide,batch,k>=2,!!(k&1));
    }
  }

  private buildingVao(vbo: WebGLBuffer): WebGLVertexArrayObject {
    const gl = this.gl, vao = gl.createVertexArray()!, s = MeshWriter.STRIDE;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    for (let k = 0; k < 5; k++) gl.enableVertexAttribArray(k);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, s, 0);
    gl.vertexAttribPointer(1, 4, gl.BYTE, true, s, 12);
    gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, s, 16);
    gl.vertexAttribPointer(3, 2, gl.FLOAT, false, s, 20);
    gl.vertexAttribIPointer(4, 1, gl.UNSIGNED_INT, s, 28);
    gl.bindVertexArray(null);
    return vao;
  }

  /** Buildings whose picture is out of date, and orders the worker has not answered yet. */
  private readonly waiting = new Set<Building>();
  private readonly baking = new Map<number, Building>();
  private readonly bakingSlots = new Set<number>();
  private orders = 0;
  private worker: Worker | null = null;
  private broken = false;

  private bakery(): Worker | null {
    if (this.worker || this.broken) return this.worker;
    const fail = (): void => {
      // Without a worker everything is built right here, a little at a time.
      this.worker?.terminate(); this.worker = null; this.broken = true;
      for (const old of this.baking.values()) { const b=this.buildings.get(old.slot); if (b) { b.shellDue=true; b.roomsDue=b.hurt; this.waiting.add(b); } }
      this.baking.clear(); this.bakingSlots.clear();
    };
    try {
      this.worker = new Worker(new URL('./mesh.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = ({ data }: MessageEvent<Baked>) => { this.baked(data); this.order(); };
      this.worker.onerror = fail;
    } catch { fail(); }
    return this.worker;
  }

  /** Minor visual updates can be coalesced, but stale module geometry must never be published. */
  private baked(r: Baked): void {
    const asked = this.baking.get(r.id), b = asked && this.buildings.get(asked.slot), gl = this.gl;
    this.baking.delete(r.id);
    if (asked) this.bakingSlots.delete(asked.slot);
    if (!b || !asked || b.handle !== asked.handle) return;
    if (b !== asked && !sameBuildingTopology(b,asked)) {
      b.asked=undefined; b.shellDue=true; b.roomsDue=b.hurt; this.waiting.add(b);
      return;
    }
    if (r.near && r.far) { b.mesh = { near: r.near, far: r.far,nearClip:r.nearClip,farClip:r.farClip }; this.chunkOf(b).dirty = true; }
    if (r.wreck && b.hurt) {
      if (!b.wreck) { const vbo = gl.createBuffer()!; b.wreck = { vbo, vao: this.buildingVao(vbo), count: 0 }; }
      gl.bindBuffer(gl.ARRAY_BUFFER, b.wreck.vbo);
      gl.bufferData(gl.ARRAY_BUFFER, r.wreck, gl.DYNAMIC_DRAW);
      b.wreck.count = r.wreck.length / MeshWriter.STRIDE;
      b.wreck.spans = r.wreckSpans;
    }
  }

  private eye: Vec3 = [0, 0, 0];
  private away(b: Building): number { return Math.hypot((b.x + b.w / 2) * CELL - this.eye[0], b.y - this.eye[1], (b.z + b.d / 2) * CELL - this.eye[2]); }
  /** Sends the nearest buildings to the worker. */
  private order(): void {
    const start = performance.now();
    const worker = this.bakery();
    while (this.waiting.size && this.baking.size < (worker ? 4 : 1)) {
      let b: Building | undefined, least = Infinity;
      for (const o of this.waiting) {
        const d = this.away(o);
        if (d < least && !this.bakingSlots.has(o.slot) && !(this.clock - (o.asked ?? -9) < 0.5)) { least = d; b = o; }
      }
      if (!b) break;
      b.asked = this.clock;
      this.waiting.delete(b);
      const { mesh, wreck, ...plain } = b, order: Order = { id: ++this.orders, b: plain, shell: !!b.shellDue || !mesh, rooms: !!b.roomsDue && !!b.hurt };
      b.shellDue = b.roomsDue = false;
      this.baking.set(order.id, b); this.bakingSlots.add(b.slot);
      if (worker) worker.postMessage(order);
      else { this.baked(bake(order)); if (performance.now() - start > 5) break; }
    }
  }

  private detailAt=0;
  private rebuild(cam: Camera): void {
    const gl = this.gl, start = performance.now();
    this.eye = cam.eye;
    if(this.clock>=this.detailAt){this.detailAt=this.clock+0.2;
    for (const b of this.buildings.values()) if (b.hurt) {
      // Things go only where they are a pixel or two high, so nothing is seen to vanish.
      const d = this.away(b), now = b.detail ?? -1, level = [110, 280, 520].filter((v, k) => d > v * (now <= k ? 1.12 : 1)).length;
      if (now !== level) { b.detail = level; b.roomsDue = true; this.waiting.add(b); }
    }
    }
    this.order();
    const order = this.chunks.filter((c) => c.dirty);
    if (!order.length) return;
    const cx = cam.x / CELL / CHUNK - 0.5, cz = cam.z / CELL / CHUNK - 0.5;
    order.sort((a, b) => Math.hypot(a.x - cx, a.z - cz) - Math.hypot(b.x - cx, b.z - cz));
    for (const c of order) {
      const m = this.writer;
      m.reset();
      const list=[...c.slots].map(slot=>this.buildings.get(slot)).filter((b):b is Building=>!!b?.mesh);
      // If replacement geometry has the same lengths, patch precisely the
      // affected building's two vertex ranges. Its neighbours are untouched.
      const bounds=(b:Building)=>({x0:b.x*CELL-4,z0:b.z*CELL-4,x1:(b.x+b.w)*CELL+4,z1:(b.z+b.d)*CELL+4,y0:b.y-3,y1:b.y+b.floors*3+30,nearClip:b.mesh?.nearClip,farClip:b.mesh?.farClip});
      if (c.vbo && sameMeshLayout(c.ranges,list.map(b=>({slot:b.slot,mesh:b.mesh!})),MeshWriter.STRIDE)) {
        gl.bindBuffer(gl.ARRAY_BUFFER,c.vbo);
        for (let k=0;k<list.length;k++) {
          const b=list[k], r=c.ranges[k], mesh=b.mesh!;
          if(c.uploaded.get(b.slot)!==mesh){
            if(mesh.near.byteLength)gl.bufferSubData(gl.ARRAY_BUFFER,r.nearAt*MeshWriter.STRIDE,mesh.near);
            if(mesh.far.byteLength)gl.bufferSubData(gl.ARRAY_BUFFER,r.farAt*MeshWriter.STRIDE,mesh.far);
            c.uploaded.set(b.slot,mesh);
          }
          Object.assign(r,bounds(b));
        }
        c.dirty=false;
        if (performance.now()-start>3) break;
        continue;
      }
      // Length-changing repairs/destruction shift later ranges. Rather than
      // read and concatenate all unchanged JavaScript meshes again, resize
      // on the GPU and copy their old packed ranges directly. Keep the same
      // contiguous near/far layout, so rendering uses exactly the same draws.
      if(c.vbo && c.vao && typeof gl.copyBufferSubData==='function' && list.some(b=>c.uploaded.get(b.slot)===b.mesh)){
        const previous=new Map(c.ranges.map(r=>[r.slot,r]));
        let end=0;
        const ranges=list.map(b=>{
          const nearAt=end,nearCount=b.mesh!.near.byteLength/MeshWriter.STRIDE;
          end+=nearCount;return {slot:b.slot,nearAt,nearCount,farAt:0,farCount:0,...bounds(b)};
        });
        const count=end;
        for(let k=0;k<list.length;k++){const r=ranges[k];r.farAt=end;r.farCount=list[k].mesh!.far.byteLength/MeshWriter.STRIDE;end+=r.farCount;}
        const vbo=gl.createBuffer()!;
        gl.bindBuffer(gl.COPY_READ_BUFFER,c.vbo);
        gl.bindBuffer(gl.COPY_WRITE_BUFFER,vbo);
        gl.bufferData(gl.COPY_WRITE_BUFFER,end*MeshWriter.STRIDE,gl.DYNAMIC_DRAW);
        let src=0,dst=0,length=0;
        const flush=()=>{if(length)gl.copyBufferSubData(gl.COPY_READ_BUFFER,gl.COPY_WRITE_BUFFER,src,dst,length);length=0;};
        for(const side of ['near','far'] as const)for(let k=0;k<list.length;k++){
          const b=list[k],r=ranges[k],old=previous.get(b.slot),bytes=b.mesh![side],at=r[side==='near'?'nearAt':'farAt']*MeshWriter.STRIDE;
          if(!bytes.byteLength)continue;
          if(old && c.uploaded.get(b.slot)===b.mesh){
            const from=old[side==='near'?'nearAt':'farAt']*MeshWriter.STRIDE;
            if(length && src+length===from && dst+length===at)length+=bytes.byteLength;
            else {flush();src=from;dst=at;length=bytes.byteLength;}
          }else {flush();gl.bufferSubData(gl.COPY_WRITE_BUFFER,at,bytes);}
        }
        flush();
        gl.bindBuffer(gl.COPY_READ_BUFFER,null);gl.bindBuffer(gl.COPY_WRITE_BUFFER,null);
        gl.deleteBuffer(c.vbo);gl.deleteVertexArray(c.vao);
        c.vbo=vbo;c.vao=this.buildingVao(vbo);c.ranges=ranges;
        c.count=c.farAt=count;c.farCount=end-count;
        c.uploaded.clear();for(const b of list)c.uploaded.set(b.slot,b.mesh!);
        c.dirty=false;
        if(performance.now()-start>3)break;
        continue;
      }
      c.ranges=[]; c.uploaded.clear();
      for(const b of list){const at=m.count;m.append(b.mesh!.near);c.uploaded.set(b.slot,b.mesh!);c.ranges.push({slot:b.slot,nearAt:at,nearCount:m.count-at,farAt:0,farCount:0,...bounds(b)});}
      c.count=m.count;c.farAt=c.count;
      for(let k=0;k<list.length;k++){const r=c.ranges[k];r.farAt=m.count;m.append(list[k].mesh!.far);r.farCount=m.count-r.farAt;}
      c.farCount=m.count-c.count;
      if (!c.vao) {
        c.vbo = gl.createBuffer()!; c.vao = this.buildingVao(c.vbo);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, c.vbo);
      gl.bufferData(gl.ARRAY_BUFFER, m.data(), gl.DYNAMIC_DRAW);
      c.dirty = false;
      if (performance.now() - start > 3) break;
    }
  }

  private buildProps(c: Chunk): void {
    const gl = this.gl;
    if (c.streetDirty) this.buildStreet(c);
    if (!c.propsDirty) return;
    c.propsDirty = false;
    const lists: Record<string, number[]> = { broadleaf: [], conifer: [], lamp: [], signal:[], chunk: [] };
    const n = this.size;
    for (let z = c.z * CHUNK; z < (c.z + 1) * CHUNK; z++) for (let x = c.x * CHUNK; x < (c.x + 1) * CHUNK; x++) {
      const v = this.cells[z * n + x], kind = v & 255, f = (v >> 8) & 255;
      if (f & 16) {
        const l = lampAt(f, x, z);
        if (l) lists.lamp.push(l.x, this.ground(l.x, l.z) + KERB, l.z, l.yaw, 1, 1, 1, 0, 0, 0, 0, 2);
        for(const l of signalsAt(f,x,z))lists.signal.push(l.x,this.ground(l.x,l.z)+KERB,l.z,l.yaw,1,1,1,0,0,0,0,1);
        continue;
      }
      if (kind === 8) {
        // What is left of a building that came down.
        for (let k = 0; k < 26; k++) {
          const s = hash(x * 7919 + z * 104729 + k * 613), px = (x + rand(s)) * CELL, pz = (z + rand(s + 1)) * CELL, big = k % 4 === 0, a = big ? 1.2 + rand(s + 2) * 2.2 : 0.3 + rand(s + 2) * 0.8, g = 0.3 + rand(s + 3) * 0.22;
          lists.chunk.push(px, this.ground(px, pz) + rand(s + 4) * (big ? 0.9 : 0.5), pz, rand(s + 5) * 6.28, a, 0.2 + rand(s + 6) * 0.3, a * (0.5 + rand(s + 7) * 0.4), (rand(s + 8) - 0.5) * 0.9, g * 1.08, g, g * 0.92, 1);
        }
        continue;
      }
      const wild = kind === 4 ? 3 + (hash(x * 31 + z * 977) % 2) : (kind === 3 || kind === 5) && !(f & 64) && rand(x * 733 + z * 91) < 0.05 ? 1 : 0;
      const park = f & 64 ? 0 : wild;
      for (let k = 0; k < park; k++) {
        const s = x * 7919 + z * 104729 + k * 31337;
        const px = (x + 0.12 + rand(s) * 0.76) * CELL, pz = (z + 0.12 + rand(s + 1) * 0.76) * CELL, size = 0.8 + rand(s + 2) * 0.7;
        const y = this.ground(px, pz);
        const pine = rand(Math.floor(x / 5) * 17 + Math.floor(z / 5) * 311) + rand(s + 3) * 0.3 > (y > 9 ? 0.35 : 0.75);
        const t = rand(s + 4);
        (pine ? lists.conifer : lists.broadleaf).push(px, y - 0.1, pz, rand(s + 5) * 6.28, size, size * (0.9 + t * 0.35), size, 0,
          pine ? 0.20 + t * 0.06 : 0.30 + t * 0.16, pine ? 0.34 + t * 0.06 : 0.42 + t * 0.09, pine ? 0.22 : 0.17, 1);
      }
    }
    // Keep buffers and VAOs for untouched prop categories (e.g. lamps and
    // vegetation when only a ruin's rubble changed). Geometry and draw
    // order are byte-for-byte the same as a full rebuild.
    const previous = new Map(c.props.map(p => [p.model, p]));
    c.props = [];
    for (const [name, list] of Object.entries(lists)) {
      if (!list.length) continue;
      const model = this.models[name], old = previous.get(model), low = this.models[`${name}Far`];
      const data = new Float32Array(list);
      if (old) {
        previous.delete(model);
        if (data.length !== old.data.length || data.some((v, k) => v !== old.data[k])) {
          gl.bindBuffer(gl.ARRAY_BUFFER, old.vbo);
          gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
          old.data = data;
          old.count = data.length / 12;
          old.spans=propSpans(data,Math.max(model.radius,low?.radius??0));
        }
        c.props.push(old);
      } else {
        const vbo = gl.createBuffer()!;
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        c.props.push({ model, data, count: data.length / 12,spans:propSpans(data,Math.max(model.radius,low?.radius??0)),vbo, vao: this.propVao(model, vbo, 0),at:0,far: low && { model: low, vao: this.propVao(low, vbo, 0),at:0 } });
      }
    }
    for (const p of previous.values()) { gl.deleteBuffer(p.vbo); gl.deleteVertexArray(p.vao); if (p.far) gl.deleteVertexArray(p.far.vao); }
  }

  private buildStreet(c: Chunk): void {
    c.streetDirty = false;
    const gl = this.gl, n = this.size;
    const mesh = writeStreets((x, z) => (x < 0 || z < 0 || x >= n || z >= n ? 0 : this.cells[z * n + x]), this.ground, c.x * CHUNK, c.z * CHUNK, CHUNK);
    if (!mesh.length) {
      if (c.street) { gl.deleteBuffer(c.street.vbo); gl.deleteVertexArray(c.street.vao); c.street = null; }
      return;
    }
    if (!c.street) {
      const vbo = gl.createBuffer()!, vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      for (const k of [0, 1]) { gl.enableVertexAttribArray(k); gl.vertexAttribPointer(k, 3, gl.FLOAT, false, 24, k * 12); }
      gl.bindVertexArray(null);
      c.street = { vao, vbo, count: 0,spans:new Float32Array(0) };
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, c.street.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, mesh, gl.STATIC_DRAW);
    c.street.count = mesh.length / 6;
    c.street.spans=streetSpans(mesh);
  }

  private modelAttribs(vbo: WebGLBuffer): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    for (let k = 0; k < 3; k++) gl.enableVertexAttribArray(k);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 32, 0);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 32, 12);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 32, 24);
  }
  private propVao(model: Model & { vbo?: WebGLBuffer }, vbo: WebGLBuffer, offset: number): WebGLVertexArrayObject {
    const gl = this.gl, vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    this.modelAttribs(model.vbo!);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    for (let k = 0; k < 3; k++) {
      gl.enableVertexAttribArray(3 + k);
      gl.vertexAttribPointer(3 + k, 4, gl.FLOAT, false, 48, offset + k * 16);
      gl.vertexAttribDivisor(3 + k, 1);
    }
    gl.bindVertexArray(null);
    return vao;
  }

  /** Look up only requested nearby conversation actors on the current frame.
   * A stale describe() result cannot display speech on a dead or departed NPC. */
  conversationActors(ids:ReadonlySet<number>):Map<number,{at:Vec3;head:number;speaking:boolean}>{
    const out=new Map<number,{at:Vec3;head:number;speaking:boolean}>();
    if(!ids.size)return out;
    const end=HEADER+(this.words[4]+this.words[5])*AGENT_WORDS;
    for(let j=HEADER;j<end&&out.size<ids.size;j+=AGENT_WORDS){
      const id=this.words[j+4],info=this.words[j+5];if(!ids.has(id)||(info>>>8&15)!==13)continue;
      const x=lerp(this.floats[j],this.floats[j+2],this.alpha),z=lerp(this.floats[j+1],this.floats[j+3],this.alpha);
      out.set(id,{at:[x,this.surface(x,z),z],head:info&0x40000000?1.35:1.95,speaking:!!(info&0x20000000)});
    }
    return out;
  }

  vehicleAt(x: number, z: number): number {
    const raw = this.words;
    const positions = new Float32Array(raw.buffer, raw.byteOffset, raw.length);
    const start = HEADER + (raw[4] + raw[5]) * AGENT_WORDS;
    let id = 0, best = 2.8;
    for (let at = start; at < start + raw[6] * AGENT_WORDS; at += AGENT_WORDS) {
      const d = Math.hypot(lerp(positions[at], positions[at + 2], this.alpha) - x,
        lerp(positions[at + 1], positions[at + 3], this.alpha) - z);
      if (d < best) { best = d; id = raw[at + 4] & 0x7fffffff; }
    }
    return id;
  }

  private drawAgents(p: Program, vp: Mat4, hide: number, classes: number[]): void {
    const gl = this.gl;
    p.use().m('u_vp', vp).f('u_big', this.big).f('u_alpha', this.alpha).f('u_clock', this.clock).f('u_poseTime',this.poseTime).i('u_motionMode',1).u('u_hide', hide).f('u_nightV', this.night);
    this.bindWorld(p);
    gl.uniform3fv(p.loc('u_uniform'), this.uniforms);
    gl.vertexAttrib1f(5, -999);
    const names = ['person', 'personFar', 'car', 'tank'];
    const pass = this.actorPasses[p === this.programs.agentShadow ? 1 : 0], batch = pass.batch;
    batch.select(this.words, this.actorMotion, vp, this.alpha, this.big, this.ground, classes);
    const available = classes.reduce((n,k) => n + (k < 3 ? this.words[4 + k] : 0), 0);
    const packed = batch.total < available;
    if (packed && batch.total && (batch.changed || !pass.uploaded)) {
      gl.bindBuffer(gl.ARRAY_BUFFER, pass.words);
      gl.bufferData(gl.ARRAY_BUFFER, batch.words, gl.STREAM_DRAW, 0, batch.total * AGENT_WORDS);
      gl.bindBuffer(gl.ARRAY_BUFFER, pass.motion);
      gl.bufferData(gl.ARRAY_BUFFER, batch.motion, gl.STREAM_DRAW, 0, batch.total * 4);
      pass.uploaded = true;
    } else if (batch.changed) pass.uploaded = false;
    let offset = 0;
    for (let k = 0; k < 4; k++) {
      const count = packed && k < 3 ? batch.counts[k] : this.words[4 + k];
      if (count && classes.includes(k)) {
        const model = this.models[names[k]];
        let vao = this.agentVaos.get(names[k]);
        if (!vao) {
          this.agentVaos.set(names[k], (vao = gl.createVertexArray()!));
          gl.bindVertexArray(vao);
          this.modelAttribs(model.vbo);
          if (model.ibo) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, model.ibo);
          for (const a of [3, 4, 6]) { gl.enableVertexAttribArray(a); gl.vertexAttribDivisor(a, 1); }
        }
        gl.bindVertexArray(vao);
        if (packed && k < 3) this.agentPointers(batch.starts[k], pass.words, pass.motion);
        else { this.uploadFullActors(); this.agentPointers(offset); }
        p.i('u_class', k);
        if (model.ibo) gl.drawElementsInstanced(gl.TRIANGLES, model.count, gl.UNSIGNED_SHORT, 0, count);
        else gl.drawArraysInstanced(gl.TRIANGLES, 0, model.count, count);
        this.hud.draws++; this.hud.triangles += (model.count / 3) * count;
      }
      offset += this.words[4 + k];
    }
  }
  /** Upload at the first draw using source offsets, once per snapshot across
   * both passes. A camera change can switch from a packed to a full draw
   * without a new simulation frame. */
  private uploadFullActors():void {
    if(this.fullActorsUploaded)return;
    const gl=this.gl, agents=this.words[4]+this.words[5]+this.words[6]+this.words[7];
    gl.bindBuffer(gl.ARRAY_BUFFER,this.agentVbo);
    gl.bufferData(gl.ARRAY_BUFFER,this.words,gl.STREAM_DRAW,HEADER,agents*AGENT_WORDS);
    gl.bindBuffer(gl.ARRAY_BUFFER,this.motionVbo);
    gl.bufferData(gl.ARRAY_BUFFER,this.actorMotion,gl.STREAM_DRAW);
    this.fullActorsUploaded=true;
  }
  private agentPointers(first: number, words = this.agentVbo, motion = this.motionVbo): void {
    const gl = this.gl, s = AGENT_WORDS * 4;
    gl.bindBuffer(gl.ARRAY_BUFFER, words);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, s, first * s);
    gl.vertexAttribIPointer(4, 2, gl.UNSIGNED_INT, s, first * s + 16);
    gl.bindBuffer(gl.ARRAY_BUFFER,motion);gl.vertexAttribPointer(6,4,gl.FLOAT,false,16,first*16);
  }

  /** Projectiles and debris: few enough to interpolate on the CPU. */
  private looseObjects(p: Program, vp: Mat4): void {
    const gl = this.gl, f = this.floats, u = this.words, a = this.alpha;
    let at = HEADER + (u[4] + u[5] + u[6] + u[7]) * AGENT_WORDS;
    const shots = u[8], debris = u[9];
    if (this.falling.length) this.falling=this.falling.filter(p=>this.clock-p.start<p.duration);
    const batches = this.fleet.instances(this.ground, a, this.clock);
    let need = (shots + debris + this.falling.length) * 12;
    for(const values of batches.values()) need+=values.length;
    if (!need) return;
    if (this.propData.length < need) this.propData = new Float32Array(need * 2);
    const d = this.propData;
    const lists: [string, number, number][] = [];
    const order: number[][] = [[], []];
    for (let k = 0; k < shots; k++) order[u[at + k * PROJECTILE_WORDS + 6] === 0 ? 0 : 1].push(at + k * PROJECTILE_WORDS);
    let o = 0;
    for (const [i, name] of ['drone', 'missile'].entries()) {
      const first = o;
      for (const s of order[i]) {
        const v: Vec3 = [f[s + 3] - f[s], f[s + 4] - f[s + 1], f[s + 5] - f[s + 2]], l = Math.hypot(...v) || 1;
        const kind = u[s + 6], k = kind === 0 ? 1.25 : kind === 3 ? 0.35 : kind === 2 ? 0.8 : kind === 4 ? 1.3 : 1.5;
        const x = lerp(f[s], f[s + 3], a), y = lerp(f[s + 1], f[s + 4], a), z = lerp(f[s + 2], f[s + 5], a);
        d.set([x, y, z, Math.atan2(v[0], v[2]), k, k, k, -Math.asin(clamp(v[1] / l, -1, 1)), 0.32, 0.34, 0.36, 1], o * 12);
        if (vp !== null && (kind === 1 || kind === 2) && Math.random() < 0.6) this.particles.emit(P.Steam, this.clock, x, y, z, 0, 0, 0, 1.6, 0.5);
        o++;
      }
      lists.push([name, first, o - first]);
    }
    at += shots * PROJECTILE_WORDS;
    const first = o;
    for (let k = 0; k < debris; k++, at += DEBRIS_WORDS) {
      const g = 0.32 + (k % 7) * 0.035;
      d.set([lerp(f[at], f[at + 3], a), lerp(f[at + 1], f[at + 4], a), lerp(f[at + 2], f[at + 5], a), f[at + 6], f[at + 8], f[at + 9], f[at + 10], f[at + 7], g * 1.1, g, g * 0.92, 1], o * 12);
      o++;
    }
    for(const piece of this.falling){
      const t=Math.max(0,this.clock-piece.start), size=piece.scale;
      d.set([piece.x,piece.y-4.905*t*t,piece.z,piece.spin*t,size,.17,size*.73,piece.spin*t*.7,.46,.43,.39,1],o*12);
      o++;
    }
    lists.push(['chunk', first, o-first]);
    for(const [name,values] of batches){
      lists.push([name,o,values.length/12]);
      d.set(values,o*12);o+=values.length/12;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.propVbo);
    gl.bufferData(gl.ARRAY_BUFFER, d, gl.STREAM_DRAW, 0, o * 12);
    p.use().m('u_vp', vp).f('u_clock', this.clock).f('u_nightV', this.night).i('u_wind', 0);
    for (const [name, start, count] of lists) {
      if (!count) continue;
      const model = this.models[name];
      let vao = this.propVaos.get(name);
      if (!vao) this.propVaos.set(name, (vao = this.propVao(model, this.propVbo, 0)));
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.propVbo);
      for (let k = 0; k < 3; k++) gl.vertexAttribPointer(3 + k, 4, gl.FLOAT, false, 48, start * 48 + k * 16);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, model.count, count);
      this.hud.draws++; this.hud.triangles += (model.count / 3) * count;
    }
  }

  private bind(unit: number, tex: WebGLTexture): void {
    this.gl.activeTexture(this.gl.TEXTURE0 + unit);
    this.gl.bindTexture(this.gl.TEXTURE_2D, tex);
  }
  private bindWorld(p: Program): void { p.i('u_cells', 1).i('u_heights', 2).f('u_n', this.size); }

  private sun(): Daylight {
    const sun=daylight(this.hour);
    this.night=sun.night;
    return sun;
  }

  private shadowVP: Mat4 | null = null;
  private shadowTurn = 0;
  private render3d(cam: Camera, hide: number, target: WebGLFramebuffer | null, width: number, height: number): void {
    const gl = this.gl, profile = PROFILE[this.quality], sun = this.sun();
    this.bind(7, this.territory); this.bind(1, this.cellTex); this.bind(2, this.heightTex); this.bind(3, this.flagTex);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    // One shadow map fitted to what matters: the street in first person, the district from above.
    const pixel = cam.mode === 'pixel', iso = cam.mode === 'iso' || pixel;
    const span = iso ? clamp(cam.zoom * (pixel ? Math.max(1.3, cam.aspect * 1.05) : 1.5), 120, 900) : cam.mode === 'person' ? 170 : clamp((cam.eye[1] - this.ground(cam.eye[0], cam.eye[2])) * 5, 190, 800);
    const fx = iso ? cam.x : cam.eye[0] + cam.dir[0] * span * 0.36, fz = iso ? cam.z : cam.eye[2] + cam.dir[2] * span * 0.36;
    const light = lookTo([0, 0, 0], [-sun.dir[0], -sun.dir[1], -sun.dir[2]]);
    const texel = span / SHADOW, fy = this.ground(fx, fz);
    const lx = light[0] * fx + light[4] * fy + light[8] * fz, ly = light[1] * fx + light[5] * fy + light[9] * fz;
    light[12] = -Math.round(lx / texel) * texel; light[13] = -Math.round(ly / texel) * texel; light[14] = -(light[2] * fx + light[6] * fy + light[10] * fz);
    // Shadows are drawn every other frame and looked up with the matrix they were drawn with.
    const cast = profile.shadows && (!this.shadowVP || (++this.shadowTurn % (MOBILE?4:2)===0));
    if (cast || !this.shadowVP) this.shadowVP = mul(ortho(span, span, -600, 600), light);
    const shadowVP = this.shadowVP;
    if (!profile.shadows) this.shadowVP = null;
    const near = this.chunks.map((c) => {
      const s = CHUNK * CELL, x0 = c.x * s, z0 = c.z * s;
      if (pixel) return { c, x0, z0, s, dist: cam.art.density >= 1 ? 70 : cam.art.density >= 0.5 ? 200 : profile.detail + 1 };
      const dx = Math.max(x0 - cam.eye[0], 0, cam.eye[0] - x0 - s), dz = Math.max(z0 - cam.eye[2], 0, cam.eye[2] - z0 - s);
      return { c, x0, z0, s, dist: Math.hypot(dx, dz, Math.max(0, cam.eye[1] - c.hi) * 0.8) };
    });
    const build = (list: typeof near, p: Program, vp: Mat4): void => {
      const inView=boxVisibility(vp);
      p.use().m('u_vp', vp).i('u_flags', 3);
      for (const { c, dist } of list) {
        if (!c.vao || !c.count) continue;
        gl.bindVertexArray(c.vao);
        const far = dist > (p === this.programs.buildingShadow ? 260 : profile.detail);
        const closeView=!pixel && p!==this.programs.buildingShadow && (cam.mode==='person'||cam.mode==='free'||cam.zoom<250) && !far && c.ranges.length>0;
        const draw=(at:number,count:number):void=>{if(!count)return;gl.drawArrays(gl.TRIANGLES,at,count);this.hud.draws++;this.hud.triangles+=count/3;};
        if(closeView){
          // Coarse chunk bounds cover hundreds of houses. Cull individual ranges and merge adjacent draw calls.
          const runs:{at:number,count:number}[]=[];
          for(const r of c.ranges){
            const d=Math.hypot(Math.max(r.x0-cam.eye[0],0,cam.eye[0]-r.x1),Math.max(r.z0-cam.eye[2],0,cam.eye[2]-r.z1),Math.max(0,cam.eye[1]-r.y1)*0.8);
            const lod=d>(this.quality==='low'?105:this.quality==='medium'?165:profile.detail);
            const b=lod?r.farClip:r.nearClip;
            if(b?!inView(b[0],b[1],b[2],b[3],b[4],b[5]):!inView(r.x0,r.y0,r.z0,r.x1,r.y1,r.z1))continue;
            runs.push({at:lod?r.farAt:r.nearAt,count:lod?r.farCount:r.nearCount});
          }
          runs.sort((a,b)=>a.at-b.at);let at=-1,count=0;
          for(const r of runs){if(at+count===r.at){count+=r.count;}else{draw(at,count);at=r.at;count=r.count;}}draw(at,count);
        }else for(const r of visibleStatic(vp,c.ranges,far,far?c.farAt:0,far?c.farCount:c.count,inView))draw(r.at,r.count);
        if (far || p === this.programs.buildingShadow) continue;
        for (const slot of c.slots) {
          const b=this.buildings.get(slot),w=b?.wreck;
          if (!w?.count||!b) continue;
          if(closeView&&!visible(vp,b.x*CELL-4,b.y-4,b.z*CELL-4,(b.x+b.w)*CELL+4,b.y+b.floors*3+10,(b.z+b.d)*CELL+4))continue;
          const runs=visibleSpans(vp,w.spans,w.count);
          if(!runs.length)continue;
          gl.bindVertexArray(w.vao);
          for(const r of runs)draw(r.at,r.count);
        }
      }
    };
    const props = (list: typeof near, p: Program, vp: Mat4, reach: number, full: number): void => {
      const inView=boxVisibility(vp);
      p.use().m('u_vp', vp).f('u_clock', this.clock).f('u_nightV', this.night).u('u_signalTick',this.words[0]);
      this.bindWorld(p);
      for (const { c, dist } of list) {
        if (dist > reach) continue;
        if (c.propsDirty || c.streetDirty) this.buildProps(c);
        for (const q of c.props) {
          if ((q.model===this.models.lamp||q.model===this.models.signal)&&dist>260)continue;
          p.i('u_wind', q.model===this.models.lamp||q.model===this.models.signal?0:1);
          const render=q.far && dist >= full ? q.far : q;
          const runs=visibleProps(vp,q.spans,q.count,inView);
          if(!runs.length)continue;
          const {model,vao}=render;
          gl.bindVertexArray(vao);
          for(const run of runs){
            if(render.at!==run.at){
              gl.bindBuffer(gl.ARRAY_BUFFER,q.vbo);
              for(let k=0;k<3;k++)gl.vertexAttribPointer(3+k,4,gl.FLOAT,false,48,run.at*48+k*16);
              render.at=run.at;
            }
            gl.drawArraysInstanced(gl.TRIANGLES,0,model.count,run.count);
            this.hud.draws++;this.hud.triangles+=(model.count/3)*run.count;
          }
        }
      }
    };
    if (cast) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo);
      gl.viewport(0, 0, SHADOW, SHADOW);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(1.5, 3);
      const casters = near.filter(({ c, x0, z0, s }) => visible(shadowVP, x0, c.lo, z0, x0 + s, c.hi + 45, z0 + s));
      build(casters, this.programs.buildingShadow, shadowVP);
      props(casters, this.programs.propShadow, shadowVP, 420, 0);
      this.drawAgents(this.programs.agentShadow, shadowVP, 0, span < 400 ? [0, 1, 2, 3] : [2, 3]);
      gl.disable(gl.POLYGON_OFFSET_FILL);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.viewport(0, 0, width, height);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    this.bind(4, this.shadowTex);
    const common = (p: Program): Program => {
      p.use().f('u_sunDir', ...sun.dir).f('u_sunCol', ...sun.col).f('u_skyCol', ...sun.sky).f('u_groundCol', ...sun.ground).f('u_fogCol', ...sun.fog)
        .f('u_eye', ...cam.eye).f('u_fog', pixel ? 0 : iso ? 0.35 / (cam.zoom + 900) : 1 / 3400).f('u_night', this.night).f('u_time', this.clock)
        .m('u_shadowVP', shadowVP).i('u_shadow', 4).f('u_shadowOn', profile.shadows ? 1 : 0).v4('u_flash', this.flashes).v4('u_wave', this.waves);
      return p;
    };
    const seen = near.filter(({ c, x0, z0, s }) => visible(cam.vp, x0, Math.min(c.lo, 0), z0, x0 + s, c.hi + 45, z0 + s)).sort((a, b) => a.dist - b.dist);
    gl.uniform4iv(common(this.programs.building).loc('u_open'), this.open);
    gl.uniform4iv(this.programs.building.loc('u_from'), this.from);
    this.bind(8,this.roomMeta); this.bind(9,this.roomBits);
    this.programs.building.i('u_roomMeta',8).i('u_roomBits',9);
    build(seen, this.programs.building, cam.vp);
    for (const r of this.rooms.values()) {
      const runs=visibleSpans(cam.vp,r.spans,r.count);
      if(!runs.length)continue;
      gl.bindVertexArray(r.vao);
      for(const run of runs){gl.drawArrays(gl.TRIANGLES,run.at,run.count);this.hud.draws++;this.hud.triangles+=run.count/3;}
    }
    this.drawLeaves(cam);
    common(this.programs.agent);
    this.drawAgents(this.programs.agent, cam.vp, hide, [0, 1, 2, 3]);
    this.drawIndoorOccupants(this.programs.agent,cam,hide);
    this.bindWorld(common(this.programs.prop));
    this.looseObjects(this.programs.prop, cam.vp);
    this.drawOccupants(this.programs.agent, cam.vp, hide, this.fleet);
    this.bindWorld(this.programs.prop.use());
    props(seen, common(this.programs.prop), cam.vp, iso ? profile.trees * 1.7 : profile.trees, 60);
    const street = common(this.programs.street).m('u_vp', cam.vp).f('u_politics', this.politics);
    this.bindWorld(street); street.i('u_city', 7);
    gl.uniform3fv(street.loc('u_country'), this.countries);
    const streetInView=boxVisibility(cam.vp);
    for (const { c, dist } of seen) if (c.street && dist < 300) {
      const runs=visibleStreets(cam.vp,c.street.spans,c.street.count,streetInView);
      if(!runs.length)continue;
      gl.bindVertexArray(c.street.vao);
      for(const run of runs){
        gl.drawArrays(gl.TRIANGLES,run.at,run.count);
        this.hud.draws++;this.hud.triangles+=run.count/3;
      }
    }
    const terrain = common(this.programs.terrain).m('u_vp', cam.vp).f('u_politics', this.politics);
    this.bindWorld(terrain); terrain.i('u_city', 7);
    gl.uniform3fv(terrain.loc('u_country'), this.countries);
    for (const { c, dist } of seen) {
      const g = this.grids[dist < 500 ? 0 : dist < 1300 ? 1 : 2];
      terrain.f('u_origin', c.x * CHUNK, c.z * CHUNK);
      gl.bindVertexArray(g.vao);
      gl.drawElements(gl.TRIANGLES, g.count, gl.UNSIGNED_SHORT, 0);
      this.hud.draws++; this.hud.triangles += g.count / 3;
    }
    const t = Math.tan(cam.fov / 2);
    gl.depthFunc(gl.LEQUAL);
    common(this.programs.sky).f('u_solarDir', ...sun.solar).f('u_lunarDir', ...sun.lunar).f('u_solarCol', ...sun.solarCol).f('u_right', ...(cam.right.map((v) => v * t * cam.aspect) as Vec3)).f('u_up', ...(cam.up.map((v) => v * t) as Vec3)).f('u_fwd', ...cam.dir);
    gl.bindVertexArray(this.empty);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    const water = common(this.programs.water).m('u_vp', cam.vp);
    this.bindWorld(water);
    gl.bindVertexArray(this.quad);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    this.drawParticles(cam, sun.sky.map((v, k) => clamp(v * 0.7 + sun.col[k] * 0.25, 0.05, 1.1)) as Vec3);
    gl.disable(gl.BLEND);
    this.hud.draws += 3;
  }

  private drawParticles(cam: Camera, ambient: Vec3): void {
    if (!this.particles.alive(this.clock)) return;
    const gl = this.gl;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    this.programs.particle.use().m('u_vp', cam.vp).f('u_right', ...cam.right).f('u_up', ...cam.up).f('u_clock', this.clock).f('u_ambient', ...ambient);
    this.hud.draws+=this.particles.draw(this.clock);
    gl.depthMask(true);
  }

  // ---- pixel view -------------------------------------------------------------------------------

  private renderPixel(cam: Camera, hide: number): void {
    const gl = this.gl, a = cam.art, { w, h } = a;
    if (!this.low || this.low.w !== w || this.low.h !== h) {
      if (this.low) { gl.deleteFramebuffer(this.low.fbo); gl.deleteTexture(this.low.tex); gl.deleteTexture(this.low.depth); }
      const tex = texture(gl, gl.RGBA8, w, h, gl.NEAREST), depth = texture(gl, gl.DEPTH_COMPONENT24, w, h, gl.NEAREST), fbo = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
      this.low = { fbo, tex, depth, w, h };
    }
    this.big = a.density >= 4 ? 1.4 : 1.6;
    this.render3d(cam, hide, this.low.fbo, w, h);
    this.big = 1;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, cam.width, cam.height);
    gl.disable(gl.DEPTH_TEST);
    this.bind(5, this.low.depth); this.bind(6, this.low.tex);
    const shift = (free: number, size: number, frac: number): number => ((size - 2) * a.size - free) / 2 + Math.round(frac * a.size);
    this.programs.blit.use().i('u_src', 6).i('u_depth', 5).f('u_shift', shift(cam.width, w, a.shiftX), shift(cam.height, h, a.shiftY)).f('u_size', a.size).f('u_density', a.density).f('u_depthRange',cam.far);
    gl.bindVertexArray(this.empty);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  readEvents(f: Frame): GameEvent[] {
    const u = f.words, v = new Float32Array(u.buffer);
    let at = HEADER + (u[4] + u[5] + u[6] + u[7]) * AGENT_WORDS + u[8] * PROJECTILE_WORDS + u[9] * DEBRIS_WORDS;
    const out: GameEvent[] = [];
    for (let k = 0; k < u[10]; k++, at += EVENT_WORDS) out.push({ kind: v[at], x: v[at + 1], y: v[at + 2], z: v[at + 3], a: v[at + 4], b: v[at + 5], c: v[at + 6] });
    return out;
  }
}
