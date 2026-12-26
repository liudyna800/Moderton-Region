import { SOUND } from './protocol';
import type { Camera } from './camera';
import { clamp } from './math';
import { EventKind, type GameEvent } from './protocol';

/** Procedural sound: no files to download, volume and stereo follow the camera. */
export class Sound {
  private ctx: AudioContext | null = null;
  private out!: GainNode;
  private noise!: AudioBuffer;
  private voices = 0;
  private siren: { stop(): void; until: number } | null = null;
  enabled = true;

  /** Browsers allow sound only after a user gesture. */
  unlock(): void {
    if (this.ctx || !this.enabled) return;
    const c = (this.ctx = new AudioContext());
    this.out = c.createGain();
    this.out.gain.value = 0.5;
    this.out.connect(c.createDynamicsCompressor()).connect(c.destination);
    this.noise = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let k = 0; k < d.length; k++) d[k] = Math.random() * 2 - 1;
  }

  /** Sound takes its time; everything started now is heard after this delay, seconds. */
  private lag = 0;
  private place(cam: Camera, x: number, y: number, z: number, reach: number): GainNode | null {
    const c = this.ctx!;
    const flat = cam.mode === 'pixel';
    const e = flat ? [cam.x, cam.zoom * 0.6, cam.z] : cam.eye;
    const dx = x - e[0], dz = z - e[2], dist = Math.hypot(dx, y - e[1], dz);
    const v = clamp(1 / (1 + (dist / reach) ** 2), 0, 1);
    this.lag = Math.min(3, dist / SOUND);
    if (v < 0.01 || this.voices > 24) return null;
    const g = c.createGain(), p = c.createStereoPanner();
    g.gain.value = v;
    p.pan.value = clamp((dx * (flat ? 1 : cam.right[0]) + dz * (flat ? 0 : cam.right[2])) / (dist + 1), -0.8, 0.8);
    g.connect(p).connect(this.out);
    return g;
  }

  private burst(to: AudioNode, freq: number, end: number, time: number, gain: number, type: BiquadFilterType = 'lowpass'): void {
    const c = this.ctx!, t = c.currentTime + this.lag, s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    s.buffer = this.noise;
    f.type = type;
    f.frequency.setValueAtTime(freq, t);
    f.frequency.exponentialRampToValueAtTime(end, t + time);
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + time);
    s.connect(f).connect(g).connect(to);
    this.voices++;
    s.onended = () => { this.voices--; g.disconnect(); };
    s.start(t, Math.random());
    s.stop(t + time);
  }

  event(e: GameEvent, cam: Camera): void {
    if (!this.ctx || !this.enabled) return;
    const at = (reach: number): GainNode | null => this.place(cam, e.x, e.y, e.z, reach);
    let g: GainNode | null;
    if (e.kind === EventKind.Explosion && (g = at(60 + e.a * 14))) { this.burst(g, 900, 40, 1 + e.a * 0.06, 1.4); this.burst(g, 120, 30, 1.6, 1.6); }
    else if (e.kind === EventKind.Glass && (g = at(60))) this.burst(g, 3500, 7000, 0.5, 0.35, 'highpass');
    else if (e.kind === EventKind.Collapse && (g = at(110))) this.burst(g, 380, 60, 1.8, 0.9);
    else if (e.kind === EventKind.Shot && (g = at(e.c ? 130 : 60))) this.burst(g, e.c ? 700 : 2600, e.c ? 50 : 300, e.c ? 0.8 : 0.13, e.c ? 1 : 0.5);
    else if (e.kind === EventKind.Intercept && (g = at(170))) this.burst(g, 1500, 80, 0.8, 0.9);
    else if (e.kind === EventKind.Launch && e.a !== 0 && (g = at(120))) this.burst(g, 600, 2400, 1.1, 0.4, 'bandpass');
    else if (e.kind === EventKind.Alarm && (g = at(500))) this.wail(g);
  }

  private wail(to: GainNode): void {
    const c = this.ctx!, t = c.currentTime;
    if (this.siren && this.siren.until > t) return;
    const o = c.createOscillator(), g = c.createGain(), f = c.createBiquadFilter();
    o.type = 'sawtooth';
    f.type = 'lowpass'; f.frequency.value = 900;
    for (let k = 0; k < 4; k++) { o.frequency.linearRampToValueAtTime(240, t + k * 5 + 0.01); o.frequency.linearRampToValueAtTime(460, t + k * 5 + 2.5); }
    o.frequency.linearRampToValueAtTime(200, t + 20);
    g.gain.setValueAtTime(0.14, t);
    g.gain.linearRampToValueAtTime(0, t + 20);
    o.connect(f).connect(g).connect(to);
    o.start(t);
    o.stop(t + 20);
    this.siren = { stop: () => o.stop(), until: t + 20 };
  }
}
