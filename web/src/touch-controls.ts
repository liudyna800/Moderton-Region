/** Bind the on-screen movement pad. */
export function bindStick(pad: HTMLElement, steer: (x:number,y:number)=>void): () => void {
  let owner: number | null = null;
  const cancel = (): void => {
    const id = owner;
    if (id === null) return;
    owner = null;
    steer(0,0);
    if (pad.hasPointerCapture(id)) pad.releasePointerCapture(id);
  };
  const touch = (e: PointerEvent): void => {
    const r = pad.getBoundingClientRect();
    // A captured contact can outlive its visible HUD, for example while
    // switching cameras or opening a menu. Cancel it before dividing by 0.
    if (!(r.width > 0 && r.height > 0)) {
      cancel();
      return;
    }
    const x = ((e.clientX-r.left)/r.width)*2-1, y = ((e.clientY-r.top)/r.height)*2-1, l = Math.max(1,Math.hypot(x,y));
    steer(x/l,y/l);
  };
  pad.onpointerdown = e => {
    if (owner !== null) return;
    pad.setPointerCapture(e.pointerId);
    owner = e.pointerId;
    touch(e);
  };
  pad.onpointermove = e => { if (owner === e.pointerId && pad.hasPointerCapture(e.pointerId)) touch(e); };
  pad.onpointerup = pad.onpointercancel = pad.onlostpointercapture = e => {
    if (owner !== e.pointerId) return;
    owner = null;
    steer(0,0);
  };
  return cancel;
}

/** The two vertical-flight buttons share a single active contact, just
 * like the movement stick. A different finger (or delayed capture loss)
 * must never change the held direction or cancel it. */
export function bindLift(rise: HTMLElement, sink: HTMLElement, steer: (v:number)=>void): () => void {
  let owner: {id:number;button:HTMLElement} | null = null;
  for (const [button,v] of [[rise,1],[sink,-1]] as const) {
    button.onpointerdown = e => {
      if (owner !== null) return;
      button.setPointerCapture(e.pointerId);
      owner = {id:e.pointerId,button};
      steer(v);
    };
    button.onpointerup = button.onpointercancel = button.onlostpointercapture = e => {
      if (owner?.id !== e.pointerId || owner.button !== button) return;
      owner = null;
      steer(0);
    };
  }
  return (): void => {
    const held = owner;
    if (!held) return;
    owner = null;
    steer(0);
    if (held.button.hasPointerCapture(held.id)) held.button.releasePointerCapture(held.id);
  };
}
