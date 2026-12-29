/** Metres per map cell and cells per streamed chunk; mirror `engine/src/map.rs`. */
export const CELL = 12;
export const CHUNK = 32;

export const HEADER = 32;
export const AGENT_WORDS = 6;
export const OCCUPANT_WORDS = 9;
export const LIGHT_WORDS = 3;
export const PROJECTILE_WORDS = 8;
export const DEBRIS_WORDS = 12;
export const EVENT_WORDS = 7;

export enum EventKind {
  Explosion = 1, Glass, Collapse, Shot, Launch, Intercept, Alarm, AllClear, Blackout, PowerBack, Meltdown,
  WarDeclared, Peace, Election, MayorElected, CityCaptured, CityFounded, CompanyFounded, Bankruptcy, Fire,
  Death, Birth, Hit, CountryFell,
}

export interface GameEvent { kind: EventKind; x: number; y: number; z: number; a: number; b: number; c: number }

export interface ViewRequest {
  x: number; z: number; dx: number; dz: number; near: number; far: number; follow: number; limit: number;
}

export interface WorldOptions {
  /** Map edge in cells, 64..1024. */
  size: number; seed: number; countries: number; cities: number; people: number;
}

export type ToWorker =
  | { type: 'init'; options: WorldOptions; speed: number }
  | { type: 'speed'; value: number }
  | { type: 'view'; view: ViewRequest }
  | { type: 'command'; id: number; args: number[] }
  | { type: 'describe'; id: number; what: number; key: number }
  | { type: 'save'; id: number }
  | { type: 'load'; id: number; data: ArrayBuffer }
  | { type: 'recycle'; buffers: ArrayBuffer[] }
  | { type: 'consumed' };

export interface Frame {
  type: 'frame';
  /** The resident this snapshot describes, even if they have since died. */
  follow: number;
  words: Uint32Array;
  length: number;
  fleet: Float32Array;
  flags: Uint8Array;
  chunks: Uint32Array | null;
  buildings: Uint32Array | null;
  /** Milliseconds the simulation needed for this frame and ticks it advanced. */
  cost: number;
  ticks: number;
}
export type FromWorker =
  | { type: 'ready'; size: number }
  | Frame
  | { type: 'reply'; id: number; value: unknown }
  | { type: 'error'; message: string };

export const FRAME_MS = 100;

/** Speed of sound and of blast waves, m/s. */
export const SOUND = 340;
