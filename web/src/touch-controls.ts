/** Bind the on-screen movement pad. */
export function bindStick(pad: HTMLElement, steer: (x:number,y:number)=>void): void {
  let owner: number | null = null;
  const touch = (e: PointerEvent): void => {
    const r = pad.getBoundingClientRect(), x = ((e.clientX-r.left)/r.width)*2-1, y = ((e.clientY-r.top)/r.height)*2-1, l = Math.max(1,Math.hypot(x,y));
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
}
