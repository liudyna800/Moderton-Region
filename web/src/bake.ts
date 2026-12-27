import { writeBuilding, writeWreck, type Building } from './buildings';
import { MeshWriter } from './mesh';

/** A building to be turned into vertices; `shell` asks for the facades, `rooms` for what shows through the damage. */
export interface Order { id: number; b: Building; shell: boolean; rooms: boolean }
export interface Baked { id: number; near?: Uint8Array; far?: Uint8Array; wreck?: Uint8Array }

const m = new MeshWriter();
const take = (write: () => void): Uint8Array => { m.reset(); write(); return m.since(0); };

export function bake({ id, b, shell, rooms }: Order): Baked {
  const out: Baked = { id };
  if (shell) { out.near = take(() => writeBuilding(m, b, false)); out.far = take(() => writeBuilding(m, b, true)); }
  if (rooms) out.wreck = take(() => writeWreck(m, b, b.detail ?? 0));
  return out;
}
