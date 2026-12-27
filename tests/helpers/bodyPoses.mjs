/**
 * Where Box2D has the bodies: the pose physics publishes and pre-render draws (publish_pose), which the columns of a body
 * at rest need not be to the bit (N-747: they are what logic wrote, and Box2D normalises a rotation).
 * @param {(name: string) => Function} fn the wasm's exports by name
 * @param {WebAssembly.Memory} memory its memory
 * @returns {{ x: Float32Array, y: Float32Array, rotC: Float32Array, rotS: Float32Array }} by slot, a copy
 */
export function bodyPoses(fn, memory) {
  const capacity = fn('get_body_capacity')();
  const at = fn('malloc')(capacity * 16);
  // -1: every slot's rotation, whenever it was stamped.
  fn('publish_pose')(at, -1);
  const column = (k) => new Float32Array(memory.buffer, at + capacity * 4 * k, capacity).slice();
  const poses = { x: column(0), y: column(1), rotC: column(2), rotS: column(3) };
  fn('free')(at);
  return poses;
}
