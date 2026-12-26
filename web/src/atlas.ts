import { hash } from './math';
import type { Building } from './buildings';
import type { GL } from './gl';
import { texture } from './gl';

export interface Sprite { x: number; y: number; w: number; h: number }
const SIZE = 2048;
/** Marks a pane; the shader replaces it with a lit, dark or broken window. */
const PANE = '#ff00ff';

/** Pixel-art buildings, drawn once per distinct look and packed into one texture. */
export class SpriteAtlas {
  readonly tex: WebGLTexture;
  private readonly known = new Map<string, Sprite>();
  private x = 0; private y = 0; private row = 0;
  private readonly canvas = document.createElement('canvas');
  constructor(private readonly gl: GL) { this.tex = texture(gl, gl.RGBA8, SIZE, SIZE, gl.NEAREST); }

  get(b: Building): Sprite {
    const v = b.style <= 5 ? hash(b.seed) % 5 : 0;
    const key = `${b.style}:${b.w}:${b.d}:${b.floors}:${v}:${b.side === 0 ? 1 : 0}`;
    let s = this.known.get(key);
    if (!s) this.known.set(key, (s = this.draw(b, v)));
    return s;
  }

  private draw(b: Building, v: number): Sprite {
    const W = b.w * 8, wall = Math.min(56, Math.max(b.floors, 0) * 4), extra = EXTRA[b.style] ?? 2;
    const H = b.d * 8 + wall + extra;
    const c = this.canvas;
    c.width = W; c.height = H;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.clearRect(0, 0, W, H);
    paint(g, b.style, W, H, b.d * 8, wall, v);
    if (this.x + W > SIZE) { this.x = 0; this.y += this.row; this.row = 0; }
    if (this.y + H > SIZE) return { x: 0, y: 0, w: W, h: H };
    const s = { x: this.x, y: this.y, w: W, h: H };
    this.x += W; this.row = Math.max(this.row, H);
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, s.x, s.y, W, H, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(g.getImageData(0, 0, W, H).data.buffer));
    return s;
  }
}

const EXTRA: Record<number, number> = { 0: 1, 6: 8, 7: 3, 8: 10, 9: 18, 10: 12, 13: 5, 15: 9, 16: 8, 18: 4, 20: 8, 22: 16 };

function paint(g: CanvasRenderingContext2D, style: number, W: number, H: number, D: number, wall: number, v: number): void {
  const r = (c: string, x: number, y: number, w: number, h: number): void => { g.fillStyle = c; g.fillRect(x, y, w, h); };
  /** Facade with a roof seen from above-front. */
  const block = (x: number, w: number, depth: number, h: number, base: number, face: string, shade: string, roof: string, rim: string): number => {
    const top = base - h - depth;
    r(shade, x, base, w, 1);
    r(roof, x, top, w, depth); r(rim, x, top, w, 1); r(rim, x, top, 1, depth); r(rim, x + w - 1, top, 1, depth);
    r(face, x, base - h, w, h); r(shade, x + w - 1, base - h, 1, h); r(shade, x, base - h, w, 1);
    return top;
  };
  const panes = (x: number, w: number, base: number, h: number, step = 3, pw = 1, ph = 2): void => {
    for (let y = base - 3; y >= base - h + 1; y -= 4) for (let k = x + 1; k + pw < x + w; k += step) r(PANE, k, y - ph + 1, pw, ph);
  };
  const base = H - 1, depth = D - 3;
  const pick = (a: string[]): string => a[v % a.length];
  switch (style) {
    case 0: {
      const roof = pick(['#b5533c', '#7d5a46', '#5f7285', '#a8693f', '#4f6a55']), dark = pick(['#933f2e', '#634636', '#4b5b6c', '#875231', '#3d5342']);
      const face = pick(['#efe0c2', '#e4c9a4', '#dfe5e2', '#f1ede4', '#d8c9a8']);
      r('#00000040', 1, base, 7, 1);
      r(face, 1, base - 5, 6, 5); r('#8a5a3c', 3, base - 3, 1, 3); r(PANE, 5, base - 4, 1, 2); r(PANE, 1, base - 4, 1, 2);
      r(roof, 0, base - 10, 8, 5); r(dark, 0, base - 6, 8, 1); r(roof, 1, base - 11, 6, 1); r('#00000022', 0, base - 8, 8, 1); r('#7a5146', 5, base - 12, 1, 2);
      break;
    }
    case 1: case 2: {
      const face = pick(['#d8d0bf', '#c6ced3', '#dcc9a7', '#cdb9a5', '#bfc9b6']), shade = pick(['#b3ab9a', '#a3abb1', '#b8a583', '#a89480', '#9aa591']);
      const t = block(1, W - 2, depth, wall, base, face, shade, style === 1 ? '#8b8f92' : '#777d84', '#a9adaf');
      panes(1, W - 2, base, wall); r('#5c4636', W / 2 - 1, base - 3, 2, 3);
      r('#9da1a3', 4, t + 3, 4, 3); r('#6d7174', 4, t + 6, 4, 1);
      break;
    }
    case 3: case 4: {
      const a = pick(['#c94b41', '#36937e', '#3a70b0', '#dc9736', '#8b579f']);
      block(0, 8, depth, 5, base, style === 3 ? '#e4dccb' : '#d9b78f', '#b7ad9a', '#8e8a84', '#b5b0a8');
      r(a, 0, base - 5, 8, 2); for (let x = 1; x < 8; x += 2) r('#ffffffaa', x, base - 4, 1, 1);
      r(PANE, 1, base - 2, 2, 2); r(PANE, 5, base - 2, 2, 2); r('#6b4a35', 3, base - 3, 1, 3);
      if (style === 4) r('#d8d8d8', 5, base - 11, 1, 3);
      break;
    }
    case 5:
      block(1, W - 2, depth, wall, base, '#8fb0c8', '#6d8ea8', '#6d747c', '#97a0a8');
      for (let y = base - 2; y > base - wall; y -= 3) r(PANE, 2, y - 1, W - 4, 2);
      for (let x = 4; x < W - 2; x += 3) r('#7f9fb7', x, base - wall, 1, wall);
      r('#d5dade', W / 2, base - wall - depth - 1, 1, 4);
      break;
    case 6: case 20: {
      const t = block(0, W, depth, wall, base, style === 6 ? '#aeb2ab' : '#7f858a', '#8a8f88', '#808a92', '#9aa4ab');
      for (let x = 2; x < W; x += 4) { r('#a7b4bd', x, t + 1, 2, depth - 1); }
      panes(0, W, base, wall, 3, 2, 1); r('#5d6266', 3, base - 5, 5, 5);
      for (const x of [W - 5, W - 10]) { r('#c04a3c', x, t - 6, 3, 12); r('#ece8e0', x, t - 4, 3, 2); r('#ece8e0', x, t, 3, 2); }
      break;
    }
    case 7:
      r('#a83f32', 1, base - 17, 8, 10); r('#5f6368', 0, base - 22, 10, 7); r('#7b8086', 0, base - 19, 10, 1); r('#f0e8da', 4, base - 12, 3, 5); r('#a83f32', 5, base - 11, 1, 4);
      for (const x of [11, 15]) { r('#c3c9ce', x, base - 19, 3, 12); r('#e3e8eb', x, base - 19, 1, 12); r('#8d959b', x, base - 20, 3, 1); }
      break;
    case 8:
      block(0, 10, 7, 7, base, '#8d877c', '#6d675d', '#6b6f72', '#888c8f'); panes(0, 10, base, 7);
      r('#3a3a3c', 9, base - 3, 6, 3); r('#2b2b2d', 10, base - 5, 4, 2);
      r('#8f989f', 10, base - 20, 1, 12); r('#8f989f', 14, base - 20, 1, 12); r('#c94b41', 10, base - 21, 5, 2); r('#8f989f', 11, base - 15, 3, 1);
      break;
    case 9: {
      block(0, W, 7, 11, base, '#bdb19c', '#968b78', '#767c81', '#939a9f'); panes(0, W, base, 11, 3, 1, 2);
      const t = base - 18;
      for (const x of [2, 8]) { r('#c04a3c', x, t - 24, 3, 24); for (let y = t - 21; y < t; y += 6) r('#f0ece4', x, y, 3, 3); }
      for (const x of [15, 24]) tower(r, x, t - 15, 8, 16);
      break;
    }
    case 10: {
      const t = base - 16;
      for (const x of [22]) { tower(r, x, t - 24, 9, 18); tower(r, x, t - 8, 9, 18); }
      for (const x of [1, 11]) { r('#dfe4e6', x, t - 7, 9, 9); r('#dfe4e6', x + 1, t - 10, 7, 3); r('#f5f8f9', x + 2, t - 12, 4, 2); r('#b3bdc3', x + 7, t - 7, 2, 9); r('#3f79b5', x, t - 6, 9, 1); }
      block(0, W - 11, 6, 9, base, '#d9dde0', '#aeb6bb', '#858d93', '#a5adb2'); panes(0, W - 11, base, 9);
      break;
    }
    case 11: {
      const t = block(0, W, depth, wall, base, '#f2f4f3', '#c9d0d0', '#a9b2b4', '#cdd5d6'); panes(0, W, base, wall, 3);
      r('#d23f38', W / 2 - 1, t + 2, 2, 6); r('#d23f38', W / 2 - 3, t + 4, 6, 2); r('#4c8fae', W / 2 - 2, base - 3, 4, 3);
      break;
    }
    case 12:
      block(0, W, depth, wall, base, '#e0b968', '#b8934a', '#a35b3f', '#bf7554'); panes(0, W, base, wall, 3, 2, 2); r('#6b4a35', W / 2 - 1, base - 3, 3, 3); r('#d8d8d8', 2, base - wall - depth - 2, 1, 7); r('#3a70b0', 3, base - wall - depth - 2, 4, 2);
      break;
    case 13:
      block(0, W, depth, wall, base, '#c1463a', '#94342b', '#7d7772', '#a09a94'); for (let x = 1; x < W - 3; x += 5) { r('#f1eee6', x, base - 5, 4, 5); r('#c9c4ba', x, base - 3, 4, 1); } block(W - 4, 4, 2, wall + 4, base, '#c1463a', '#94342b', '#6a4038', '#a09a94');
      break;
    case 14:
      block(0, W, depth, wall, base, '#8fa9c7', '#6b84a2', '#5f6e80', '#8494a6'); panes(0, W, base, wall, 3); r('#2f68e0', W / 2 - 1, base - wall - 3, 3, 1); r('#33475e', W / 2 - 1, base - 3, 2, 3);
      break;
    case 15: case 16: {
      const light = style === 16 ? '#f4efe3' : '#e9dcc0';
      const t = block(0, W, depth, wall, base, light, '#c5b898', '#8f8f88', '#bdb8a8'); panes(0, W, base, wall, 3);
      for (let x = W / 2 - 5; x <= W / 2 + 4; x += 3) r('#ffffff', x, base - 8, 1, 8);
      r('#6b4a35', W / 2 - 1, base - 3, 2, 3); r(light, W / 2 - 6, base - 9, 12, 1);
      if (style === 15) { r(light, W / 2 - 2, t - 4, 5, 9); r('#4f8a72', W / 2 - 2, t - 7, 5, 3); r('#4f8a72', W / 2, t - 8, 1, 1); r('#fff', W / 2 - 1, t - 2, 3, 3); r('#333', W / 2, t - 1, 1, 1); }
      else { r('#5f9a84', W / 2 - 4, t - 2, 9, 5); r('#5f9a84', W / 2 - 2, t - 4, 5, 2); r('#7ab79f', W / 2 - 3, t - 2, 2, 4); r('#d8d8d8', W / 2, t - 8, 1, 4); r('#d23f38', W / 2 + 1, t - 8, 3, 2); }
      break;
    }
    case 17:
      block(0, W, depth, wall, base, '#87906b', '#656d4e', '#55603f', '#707b56'); panes(0, W, base, wall, 3); r('#3f4a34', W / 2 - 2, base - 4, 4, 4);
      break;
    case 18:
      r('#6c7556', 1, base - 4, 6, 4); r('#525a40', 1, base - 1, 6, 1); for (const x of [2, 4, 6]) { r('#454d38', x - 1, base - 8, 1, 4); r('#e8e4d8', x - 1, base - 9, 1, 1); }
      break;
    case 19:
      r('#8d8a80', 0, H - D, W, D); block(0, W, 5, 4, H - D + 9, '#6f785a', '#525a40', '#5b6448', '#77815f');
      for (const x of [2, 7, 12]) { r('#33373b', x, base - 5, 3, 1); r('#33373b', x + 1, base - 7, 1, 3); }
      break;
    case 21:
      r('#d8cba6', 0, H - D / 2 - 1, W, 2); r('#d8cba6', W / 2 - 1, H - D, 2, D);
      r('#c9cdd0', W / 2 - 3, H - D / 2 - 3, 6, 6); r('#5aa9d6', W / 2 - 2, H - D / 2 - 2, 4, 4); r('#d9f0fa', W / 2 - 1, H - D / 2 - 2, 2, 2);
      for (const [x, y] of [[1, 4], [11, 4], [1, 13], [11, 13]]) { r('#3a7d35', x, H - D + y - 5, 4, 4); r('#53a04a', x, H - D + y - 5, 2, 2); r('#6a4a33', x + 1, H - D + y - 1, 1, 2); }
      break;
    default:
      block(0, W, depth, wall, base, '#cfa450', '#a47e38', '#8f7a4c', '#b59a63'); panes(0, W, base, wall, 4, 2, 1); r('#e0a82e', W - 4, 0, 1, H - 6); r('#e0a82e', W - 12, 1, 12, 1); r('#7a5232', 2, base - 4, 4, 4);
  }
}
type Rect = (c: string, x: number, y: number, w: number, h: number) => void;
function tower(r: Rect, x: number, y: number, w: number, h: number): void {
  for (let k = 0; k < h; k++) { const t = Math.abs(k / h - 0.32); const s = Math.round(Math.max(0, 1.6 - t * 3)); r('#cfccc3', x + s, y + k, w - 2 * s, 1); r('#aaa79d', x + w - s - 2, y + k, 2, 1); r('#e4e1d9', x + s, y + k, 1, 1); }
  r('#77756e', x + 2, y, w - 4, 1);
}
