// LW-6 (LIGHTING_WORKER_PLAN.md): the lighting worker beside a pre-render in one Node process, on the init data the
// pre-render took (initWorker's return): the same render-queue memory, queue, light slots, lighting control and
// component buffers, as the scene's bootstrap hands both. Pre-render publishes a queue frame (publishFrame), the worker
// steps on it (stepLighting: the real 'step' message, lockstep, so the light frame is the queue frame's: age 0), and the
// newest light slot holds what it packed (newestLightSlot).
import { LIGHT_HDR_FRAME, lightSlotOf, lightSlotSerial } from '../../src/render/lightSlots.js';
import { bindPoseColumns, loadWorker, quietly } from '../bench/workerHarness.mjs';

/**
 * The lighting worker, initialised on `data` (the init message a pre-render took, or one built the same way). The
 * worker is one instance a process (loadWorker), so a test that boots it again binds the same instance to a new scene.
 * @param {object} data the init message's data
 * @param {number} [entities] the pose columns' entities to bind again after the init (bindPoseColumns), 0 for none
 * @returns {Promise<object>} the worker
 */
export async function bootLightingBeside(data, entities = 0) {
  const worker = await loadWorker('lightingWorker.js', 'lightingWorker');
  await quietly(() => worker.handleMessage({ data: { ...data, msg: 'init' } }));
  if (entities > 0) bindPoseColumns(entities);
  return worker;
}

/**
 * One lockstep step of the lighting worker (the 'step' message the scene's lockstep sends it after pre-render's): it
 * takes the newest published queue frame and packs and sweeps as its schedule says. Runs to the end before it returns.
 */
export function stepLighting(worker, deltaTime = 16.67) {
  worker.handleMessage({ data: { msg: 'step', deltaTime, id: 0 } });
}

/**
 * One free-running step (no 'step' message: the worker's own loop, which steps on each publish), whose schedule frame is
 * the queue frame + 2: update() alone, as _runFrame calls it.
 */
export function stepLightingFree(worker) {
  worker._injectedDeltaTime = 0;
  worker.update(16.67, 1, false);
}

/**
 * The newest light slot the worker published: its index, views (createLightSlotViews: `slots[index]`) and the queue frame
 * its rows were made from; index -1 before the first publish.
 * @param {Array<object>} slots the two slots' views
 * @param {Int32Array} lightState the state line
 */
export function newestLightSlot(slots, lightState) {
  const word = Atomics.load(lightState, 0);
  if (lightSlotSerial(word) === 0) return { index: -1, slot: null, frame: 0 };
  const index = lightSlotOf(word);
  const slot = slots[index];
  return { index, slot, frame: slot.header[LIGHT_HDR_FRAME] };
}
