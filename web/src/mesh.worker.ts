import { bake, type Baked, type Order } from './bake';

const scope = self as unknown as { postMessage(m: Baked, transfer: Transferable[]): void };
self.onmessage = ({ data }: MessageEvent<Order>): void => {
  const done = bake(data);
  scope.postMessage(done, [done.near, done.far, done.wreck, done.wreckSpans,done.nearClip,done.farClip].flatMap((v) => (v ? [v.buffer as ArrayBuffer] : [])));
};
