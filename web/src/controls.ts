import type { ModertonEngine } from './engine';
import { clamp } from './math';
import { pixelZoomLimit } from './camera';
import { CELL } from './protocol';

// Keep a drag local to the view in which its surface was picked.
type MapGrab = { x:number; y:number; z:number; cx:number; cz:number; zoom:number; yaw:number; pitch:number; w:number; h:number };

/** Mouse, keyboard and touch for all four cameras. */
export class Controls {
  /** Called for a click or tap that was not a drag, with canvas coordinates 0..1. */
  onTap: (u: number, v: number) => void = () => {};
  /** Release the HUD's captured contacts whenever camera input is reset. */
  onReset: () => void = () => {};
  private readonly keys = new Set<string>();
  private readonly pointers = new Map<number, { x: number; y: number; startX: number; startY: number; button: number; grab?: MapGrab | null }>();
  /** While set, one finger or the left button paints instead of moving the view. */
  brush: ((u: number, v: number) => void) | null = null;
  /** Rise and descend buttons of the free camera, -1..1. */
  lift = 0;
  enabled = true;
  private twist: number | null = null;
  private moved = 0;
  // A multi-touch gesture remains navigation until every captured finger is lifted.
  private multiGesture = false;
  private pinch = 0;
  private yawTarget: number | null = null;
  private lockMove = 0;
  /** On-screen stick, -1..1. */
  readonly stick = { x: 0, y: 0 };

  constructor(private readonly engine: ModertonEngine) {
    const c = engine.canvas;
    c.style.touchAction = 'none';
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('pointerdown', (e) => {
      if (!this.enabled) return;
      engine.sound.unlock();
      c.setPointerCapture(e.pointerId);
      this.lockMove = 0;
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, button: e.button });
      if (this.pointers.size > 1) this.multiGesture = true;
      this.moved = this.multiGesture ? 99 : 0;
      this.beginPair();
      if (engine.camera.mode === 'person' && engine.controlling && e.pointerType === 'mouse' && document.pointerLockElement !== c && c.requestPointerLock) {
        try { void Promise.resolve(c.requestPointerLock()).catch(() => {}); } catch { /* drag still works */ }
        this.moved = 99;
      }
    });
    const up = (e: PointerEvent): void => {
      const p = this.pointers.get(e.pointerId);
      // A late lostpointercapture for a released finger is not a new gesture.
      if (!p) return;
      // A release can carry the final movement without a preceding
      // pointermove (e.g. a coalesced drag on a busy browser).
      if (e.type === 'pointerup' && document.pointerLockElement !== c) {
        const delta = Math.abs(e.clientX - p.x) + Math.abs(e.clientY - p.y);
        const brush = !this.multiGesture && this.brush && p.button === 0 && engine.camera.mode !== 'person';
        // Finish a navigation gesture before removing the contact: dropping
        // this last segment makes pan/zoom depend on browser event batching.
        // Do not create a new terrain stroke from a release alone.
        if (this.enabled && delta > 0 && !brush && (this.multiGesture || this.moved + delta >= 6)) {
          this.drag(e);
          if (!this.pointers.has(e.pointerId)) return; // hidden canvas reset
        } else this.moved += delta;
      }
      this.pointers.delete(e.pointerId);
      if (this.pointers.size === 0) this.multiGesture = false;
      this.beginPair();
      if (this.enabled && p && e.type === 'pointerup' && this.moved < 6 && this.lockMove < 6 && p.button === 0) {
        const r = c.getBoundingClientRect();
        if (document.pointerLockElement === c) { this.onTap(0.5, 0.5); return; }
        if (!(r.width > 0 && r.height > 0)) return;
        const u = (e.clientX - r.left) / r.width, v = (e.clientY - r.top) / r.height;
        if (u >= 0 && u <= 1 && v >= 0 && v <= 1) this.onTap(u, v);
      }
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('lostpointercapture', up);
    document.addEventListener('pointerlockchange', () => { if (document.pointerLockElement !== c) this.reset(); });
    c.addEventListener('pointermove', (e) => this.drag(e));
    c.addEventListener('wheel', (e) => {
      if (!this.enabled) return;
      e.preventDefault();
      const r = c.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0)) return;
      // WheelEvent can report pixels, text lines or whole pages. Firefox
      // and some external mice report line deltas; treating three lines
      // as three pixels makes zoom almost unresponsive. Normalize before
      // the existing cap, without changing pixel-mode / pinch behavior.
      for (const p of this.pointers.values()) p.grab = undefined;
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? r.height : 1);
      this.zoom(Math.exp(clamp(delta, -120, 120) * 0.0016), (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    }, { passive: false });
    const editing = (target: EventTarget | null): boolean =>
      target instanceof HTMLElement && (target.matches('input,select,textarea') || target.isContentEditable);
    // Focus may move from the map to a search field while a movement key
    // is held. Stop only keyboard input, leaving any touch gesture intact.
    const stopKeys = (): void => { this.keys.clear(); this.yawTarget = null; };
    addEventListener('focusin', (e) => { if (editing(e.target)) stopKeys(); });
    addEventListener('keydown', (e) => {
      if (!this.enabled) return;
      // Ctrl/Cmd/Alt shortcuts belong to the browser or focused controls,
      // not the city camera (e.g. Ctrl+A, Ctrl+S or Alt+Left).
      if (editing(e.target) || e.ctrlKey || e.metaKey || e.altKey) { stopKeys(); return; }
      // Preserve the browser's native Space activation on focused HUD buttons.
      if (e.code === 'Space' && e.target instanceof HTMLElement && e.target.closest('button')) return;
      if (['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Space'].includes(e.code)) e.preventDefault();
      this.keys.add(e.code);
      if (engine.camera.mode === 'iso' && !e.repeat && (e.code === 'KeyQ' || e.code === 'KeyE')) this.yawTarget = (this.yawTarget ?? engine.camera.yaw) + (e.code === 'KeyQ' ? 1 : -1) * Math.PI / 4;
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.reset());
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.reset(); });
  }

  // Capture the initial distance and angle as soon as two contacts exist,
  // not at their first movement (the browser may coalesce that movement).
  private beginPair(): void {
    this.pinch = 0; this.twist = null;
    for (const p of this.pointers.values()) p.grab = undefined;
    if (this.pointers.size !== 2) return;
    const [a, b] = [...this.pointers.values()];
    this.pinch = Math.hypot(a.x - b.x, a.y - b.y);
    if (this.pinch > 1) this.twist = Math.atan2(b.y - a.y, b.x - a.x);
  }

  reset(): void {
    // Drop gesture state before releasing native pointer captures: a late
    // lostpointercapture/up must neither select a map cell nor resume movement.
    const captures = [...this.pointers.keys()], canvas = this.engine.canvas;
    this.keys.clear(); this.pointers.clear(); this.stick.x = this.stick.y = this.lift = 0;
    for (const id of captures) if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    this.multiGesture = false;
    this.pinch = this.moved = this.lockMove = 0; this.twist = this.yawTarget = null;
    this.onReset();
  }

  held(code: string): boolean { return this.keys.has(code); }
  /** Strafe and forward, -1..1. */
  move(): [number, number] {
    if (!this.enabled) return [0, 0];
    const k = (a: string, b: string): number => +(this.held(a) || this.held(b));
    const x = k('KeyD', 'ArrowRight') - k('KeyA', 'ArrowLeft') + this.stick.x, z = k('KeyW', 'ArrowUp') - k('KeyS', 'ArrowDown') - this.stick.y;
    const l = Math.max(1, Math.hypot(x, z)); return [x / l, z / l];
  }

  private zoom(f: number, u: number, v: number, pinch = false, anchor = true): void {
    const { camera: c } = this.engine;
    if (c.mode === 'person') return;
    if (c.mode === 'free') {
      // Use the logarithm of the scale ratio: adjacent pinch increments
      // add to the same distance regardless of browser event batching,
      // and reversing the gesture exactly reverses its camera movement.
      const s = (pinch ? -Math.log(f) : 1 - f) * 260, d = c.lookDirection();
      c.eye = [c.eye[0] + d[0] * s, c.eye[1] + d[1] * s, c.eye[2] + d[2] * s];
      return;
    }
    // Other pointer events may have moved the camera since the last frame.
    c.update(this.engine.renderer.ground);
    const before = anchor ? this.engine.pick(u, v) : null;
    c.zoom = clamp(c.zoom * f, c.mode === 'pixel' ? 40 : 45, c.mode === 'pixel' ? pixelZoomLimit(this.engine.renderer.size * CELL, c.aspect) : 1500);
    c.update(this.engine.renderer.ground);
    const after = before ? this.engine.pick(u, v) : null;
    // Zoom towards the pointer.
    if (before && after) {
      c.x += before.x - after.x; c.z += before.z - after.z;
      // Keep the projection in sync for the very next input event.
      c.update(this.engine.renderer.ground);
    }
  }

  private drag(e: PointerEvent): void {
    if (!this.enabled) return;
    const { camera: c, canvas } = this.engine;
    const look = (dx: number, dy: number): void => {
      c.lookYaw -= dx * 0.0032;
      c.lookPitch = clamp(c.lookPitch - dy * 0.0032, -1.5, 1.5);
    };
    if (document.pointerLockElement === canvas) { this.lockMove += Math.abs(e.movementX) + Math.abs(e.movementY); return look(e.movementX, e.movementY); }
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    const r = canvas.getBoundingClientRect();
    // A resize can collapse the canvas while a contact is captured. End
    // that gesture instead of dividing by zero or painting outside the map.
    if (!(r.width > 0 && r.height > 0 && canvas.clientHeight > 0)) { this.reset(); return; }
    if (c.mode !== 'iso') p.grab = undefined;
    let dx = e.clientX - p.x, dy = e.clientY - p.y;
    const previousMoved = this.moved;
    p.x = e.clientX; p.y = e.clientY;
    this.moved += Math.abs(dx) + Math.abs(dy);
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const u = ((a.x + b.x) / 2 - r.left) / r.width, v = ((a.y + b.y) / 2 - r.top) / r.height;
      // Translate, scale and twist as a single gesture around the ground
      // point at the *previous* midpoint. Zooming at the new midpoint and
      // then panning at the new scale drifts with each finger event.
      const mapMode = c.mode === 'pixel' || c.mode === 'iso';
      if (mapMode) c.update(this.engine.renderer.ground);
      const anchor = mapMode ? this.engine.pick(u - dx / (2*r.width), v - dy / (2*r.height)) : null;
      if (this.pinch > 1 && d > 1) this.zoom(this.pinch / d, u, v, true, !anchor);
      // Turning two fingers turns the city.
      // A coincident pair has no direction. Rebase when it separates,
      // rather than turning the city towards an arbitrary atan2(0, 0).
      const angle = d > 1 ? Math.atan2(b.y - a.y, b.x - a.x) : null;
      if (c.mode === 'iso' && this.twist !== null && angle !== null) { this.yawTarget = null; c.yaw += Math.atan2(Math.sin(angle - this.twist), Math.cos(angle - this.twist)); }
      this.twist = angle;
      this.pinch = d;
      if (anchor) {
        c.update(this.engine.renderer.ground);
        const after = this.engine.pick(u,v);
        if (after) {
          c.x += anchor.x - after.x; c.z += anchor.z - after.z;
          c.update(this.engine.renderer.ground);
          return;
        }
      }
      this.pan(dx / 2, dy / 2);
      return;
    }
    if (this.pointers.size > 2) return;
    if (!this.multiGesture && this.brush && p.button === 0 && c.mode !== 'person') {
      // Match the tap threshold: tiny jitter belongs to the single tap on
      // release. Captured contacts can travel beyond the canvas; only paint
      // points inside its visible bounds, then resume on re-entry.
      if (this.moved < 6) return;
      const u = (e.clientX - r.left) / r.width, v = (e.clientY - r.top) / r.height;
      if (u >= 0 && u <= 1 && v >= 0 && v <= 1) this.brush(u, v);
      return;
    }
    // A left-button tap must leave the map under the user's finger fixed.
    // Once the gesture crosses the tap threshold, include the buffered
    // displacement from its initial point (even if release coalesced it).
    if (!this.multiGesture && p.button === 0 && previousMoved < 6) {
      if (this.moved < 6) return;
      dx = e.clientX - p.startX; dy = e.clientY - p.startY;
    }
    if (c.mode === 'person' || c.mode === 'free') return e.pointerType === 'touch' ? look(dx * 1.6, dy * 1.6) : look(dx, dy);
    if (p.button === 2 && c.mode === 'iso') {
      this.yawTarget = null;
      c.yaw -= dx * 0.005;
      c.pitch = clamp(c.pitch + dy * 0.004, 0.35, 1.45);
      return;
    }
    // A perspective map has no constant metres-per-pixel: the same street
    // at the far edge moves quite differently from one beside the camera.
    // Pick once per deliberate drag, not once per frame or for tap jitter.
    if (c.mode === 'iso' && p.button === 0) {
      const u = (p.x-r.left)/r.width, v = (p.y-r.top)/r.height;
      c.update(this.engine.renderer.ground);
      const previous=p.grab;
      if (previous && (c.x!==previous.cx || c.z!==previous.cz || c.zoom!==previous.zoom ||
          c.yaw!==previous.yaw || c.pitch!==previous.pitch || r.width!==previous.w || r.height!==previous.h)) p.grab=undefined;
      if (p.grab === undefined) {
        const a=u-dx/r.width, b=v-dy/r.height, hit=this.engine.pick(a,b);
        p.grab=null;
        if (hit) {
          // pick() reports terrain height even when it hits an elevated
          // surface. Recover the actual hit height from its point on the ray.
          const d=c.ray(a,b), h=d[0]*d[0]+d[2]*d[2];
          const y=h>1e-8 ? c.eye[1]+d[1]*((hit.x-c.eye[0])*d[0]+(hit.z-c.eye[2])*d[2])/h : hit.y;
          if (Number.isFinite(y)) p.grab={x:hit.x,y,z:hit.z,cx:c.x,cz:c.z,zoom:c.zoom,yaw:c.yaw,pitch:c.pitch,w:r.width,h:r.height};
        }
      }
      if (p.grab && u>=0 && u<=1 && v>=0 && v<=1) {
        const d=c.ray(u,v), {x:ax,y:ay,z:az}=p.grab;
        if (d[1]<-.05 && ay<c.eye[1]) {
          // The orbit target follows local terrain height. Re-evaluate it
          // a bounded number of times; retain the best candidate on cliffs.
          const ground=this.engine.renderer.ground, limit=this.engine.renderer.size*CELL;
          let y=c.eye[1], best=Infinity;
          for(let i=0;i<4;i++) {
            const t=(ay-y)/d[1];
            const x=clamp(ax-d[0]*t+c.dir[0]*c.zoom,0,limit);
            const z=clamp(az-d[2]*t+c.dir[2]*c.zoom,0,limit);
            const next=Math.max(0,ground(x,z))-c.dir[1]*c.zoom, error=Math.abs(next-y);
            if(error<best) { c.x=x; c.z=z; best=error; }
            if(error<.001 || next<=ay) break;
            y=next;
          }
          p.grab.cx=c.x; p.grab.cz=c.z;
          // At a hard map edge the old point may be physically unreachable;
          // a reverse drag should respond immediately, not undo a dead zone.
          if(c.x===0 || c.z===0 || c.x===limit || c.z===limit) p.grab=undefined;
          return;
        }
      }
      // Outside the playable map, retain the old bounded pan rather than
      // trying to anchor to sky; rebase when the pointer comes back inside.
      if (u<0 || u>1 || v<0 || v>1) p.grab=undefined;
    }
    this.pan(dx, dy);
  }

  private pan(dx: number, dy: number): void {
    const { camera: c, canvas } = this.engine;
    if (c.mode === 'pixel') {
      const [sx, sz] = c.pixelStep, k = c.height / canvas.clientHeight;
      c.x -= dx * k * sx; c.z -= dy * k * sz;
    } else if (c.mode === 'iso') {
      const s = (2 * c.zoom * Math.tan(c.fov / 2)) / canvas.clientHeight, y = (dy * s) / Math.sin(c.pitch);
      c.x -= Math.cos(c.yaw) * dx * s + Math.sin(c.yaw) * y;
      c.z -= -Math.sin(c.yaw) * dx * s + Math.cos(c.yaw) * y;
    }
  }

  update(dt: number): void {
    if (!this.enabled) return;
    const { camera: c, renderer } = this.engine;
    const [mx, mz] = this.move();
    if (c.mode === 'pixel') { c.x += mx * c.zoom * 0.8 * dt; c.z -= mz * c.zoom * 0.8 * dt; }
    else if (c.mode === 'iso') {
      const s = c.zoom * 0.8 * dt;
      c.x += (Math.cos(c.yaw) * mx - Math.sin(c.yaw) * mz) * s;
      c.z += (-Math.sin(c.yaw) * mx - Math.cos(c.yaw) * mz) * s;
      if (this.yawTarget !== null) { c.yaw += (this.yawTarget - c.yaw) * (1 - Math.exp(-dt * 9)); if (Math.abs(this.yawTarget - c.yaw) < 0.002) this.yawTarget = null; }
    } else if (c.mode === 'free') {
      const s = (this.held('ShiftLeft') ? 160 : 45) * dt, up = +this.held('KeyE') - +this.held('KeyQ') + this.lift;
      // Pointer input may have changed the look angle before this frame's camera update.
      const d = c.lookDirection(), rx = -Math.cos(c.lookYaw), rz = Math.sin(c.lookYaw);
      c.eye = [c.eye[0] + (d[0] * mz + rx * mx) * s, c.eye[1] + (d[1] * mz + up) * s, c.eye[2] + (d[2] * mz + rz * mx) * s];
      c.eye[1] = Math.max(c.eye[1], Math.max(0, renderer.ground(c.eye[0], c.eye[2])) + 1.2);
    }
    const limit = renderer.size * CELL;
    if (limit && c.mode !== 'person' && c.mode !== 'free') { c.x = clamp(c.x, 0, limit); c.z = clamp(c.z, 0, limit); }
  }
}
