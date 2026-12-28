import type { ViewRequest, WorldOptions } from './protocol';

interface Exports {
  memory: WebAssembly.Memory;
  input(bytes: number): number;
  create(size: number, seed: number): void;
  step(ticks: number): void;
  words(): number;
  bytes(): number;
  map_size(): number;
  snapshot(x: number, z: number, dx: number, dz: number, near: number, far: number, follow: number, limit: number): number;
  fleet(): number;
  building_flags(): number;
  take_chunks(limit: number): number;
  take_buildings(limit: number): number;
  describe(what: number, id: number): number;
  save(): number;
  load(len: number): number;
  command(len: number): number;
}

/** Typed wrapper around the wasm core. Has no browser dependencies, so tests run it in Node. */
export class Simulation {
  private readonly core: Exports;
  private constructor(core: Exports) { this.core = core; }

  static async create(source: BufferSource | Response, options: WorldOptions): Promise<Simulation> {
    const wasm = source instanceof Response ? await source.arrayBuffer() : source;
    const { instance } = await WebAssembly.instantiate(wasm as BufferSource, {});
    const sim = new Simulation(instance.exports as unknown as Exports);
    sim.core.create(options.size, options.seed);
    if (options.countries > 0) sim.command([1, options.countries, options.cities, options.people]);
    return sim;
  }

  get size(): number { return this.core.map_size(); }
  step(ticks: number): void { this.core.step(ticks); }

  /** Views into wasm memory: copy before the next call. */
  private words(length: number): Uint32Array { return new Uint32Array(this.core.memory.buffer, this.core.words(), length); }
  private bytes(length: number): Uint8Array { return new Uint8Array(this.core.memory.buffer, this.core.bytes(), length); }

  snapshot(v: ViewRequest): Uint32Array {
    return this.words(this.core.snapshot(v.x, v.z, v.dx, v.dz, v.near, v.far, v.follow, v.limit));
  }
  fleetView(): Float32Array { const data = this.words(this.core.fleet()); return new Float32Array(data.buffer,data.byteOffset,data.length); }
  fleet(): Float32Array { return this.fleetView().slice(); }
  flags(): Uint8Array { return this.bytes(this.core.building_flags()); }
  chunks(limit: number): Uint32Array { return this.words(this.core.take_chunks(limit)); }
  buildings(limit: number): Uint32Array { return this.words(this.core.take_buildings(limit)); }

  command(args: number[]): number {
    const at = this.core.input(args.length * 8);
    new Float64Array(this.core.memory.buffer, at, args.length).set(args);
    return this.core.command(args.length);
  }
  describe(what: number, id: number): unknown {
    return JSON.parse(new TextDecoder().decode(this.bytes(this.core.describe(what, id))));
  }
  save(): Uint8Array { return this.bytes(this.core.save()).slice(); }
  load(data: Uint8Array): boolean {
    const at = this.core.input(data.length);
    new Uint8Array(this.core.memory.buffer, at, data.length).set(data);
    return this.core.load(data.length) === 1;
  }
}
