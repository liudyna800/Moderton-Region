/** Mirror engine/src/signals.rs. The tests compare every tick in the cycle. */
export const SIGNAL_CYCLE=360;
export const NORTH_SOUTH_GREEN_END=80, NORTH_SOUTH_AMBER_END=95;
export const EAST_WEST_GREEN_START=105,EAST_WEST_GREEN_END=185,EAST_WEST_AMBER_END=200;
export const PEDESTRIAN_START=210,PEDESTRIAN_END=340;
export type SignalState='red'|'amber'|'green';

export function signalPhase(tick:number,x:number,z:number):number{
  return ((tick>>>0)%SIGNAL_CYCLE+(x*37+z*53)%SIGNAL_CYCLE)%SIGNAL_CYCLE;
}
export function vehicleSignal(phase:number,eastWest:boolean):SignalState{
  if(eastWest)return phase>=EAST_WEST_GREEN_START&&phase<EAST_WEST_GREEN_END?'green':phase>=EAST_WEST_GREEN_END&&phase<EAST_WEST_AMBER_END?'amber':'red';
  return phase<NORTH_SOUTH_GREEN_END?'green':phase<NORTH_SOUTH_AMBER_END?'amber':'red';
}
export function pedestrianSignal(phase:number):SignalState{
  return phase>=PEDESTRIAN_START&&phase<PEDESTRIAN_END?'green':'red';
}

/** The vertex shader lights static instances using the same authoritative tick.
 * No per-signal JS updates, meshes, textures or extra database state. */
export const SIGNAL_GLSL=`
uniform uint u_signalTick;
uint signalPhase(ivec2 cell){
 return (u_signalTick%${SIGNAL_CYCLE}u+(uint(cell.x)*37u+uint(cell.y)*53u)%${SIGNAL_CYCLE}u)%${SIGNAL_CYCLE}u;
}
int carSignal(uint t,bool ew){
 if(ew) return t>=${EAST_WEST_GREEN_START}u&&t<${EAST_WEST_GREEN_END}u?2:t>=${EAST_WEST_GREEN_END}u&&t<${EAST_WEST_AMBER_END}u?1:0;
 return t<${NORTH_SOUTH_GREEN_END}u?2:t<${NORTH_SOUTH_AMBER_END}u?1:0;
}
bool walkSignal(uint t){return t>=${PEDESTRIAN_START}u&&t<${PEDESTRIAN_END}u;}
`;
