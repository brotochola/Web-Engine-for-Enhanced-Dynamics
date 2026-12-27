/**
 * Shared setup for the contact-flow kernel and the contact tests: real
 * LogicWorkers (workerHarness) with the Box2D contact ring bound the way
 * `box2dReady` binds it, plus callback-recording game objects.
 */
import { Transform } from '../../src/components/transform.js';
import {
  BOX2D_CONTACT_KIND,
  bindContactRing,
  createContactRingSab,
} from '../../src/box2d/box2dContactRing.js';
import { bindLogicOwners, sceneOwners } from '../helpers/logicOwners.mjs';
import { contactStep } from '../helpers/physicsEvents.mjs';
import { coreComponentData, initWorker, loadWorker, quietly } from './workerHarness.mjs';

export { BOX2D_CONTACT_KIND, contactStep };

/** Records callbacks when `log` is an array; counts them otherwise. */
export class ContactRecorder {
  constructor(index, log) {
    this.index = index;
    this.log = log;
    this.stays = 0;
  }
  onCollisionEnter(other) {
    if (this.log) this.log.push(`enter ${this.index} ${other}`);
  }
  onCollisionStay(other) {
    this.stays++;
    if (this.log) this.log.push(`stay ${this.index} ${other}`);
  }
  onCollisionExit(other) {
    if (this.log) this.log.push(`exit ${this.index} ${other}`);
  }
}

let _logicCtor = null;

export async function logicWorkerClass() {
  if (!_logicCtor) _logicCtor = (await loadWorker('logicWorker.js', 'logicWorker')).constructor;
  return _logicCtor;
}

/**
 * The logic workers `indices` of a scene of `totalWorkers`, over one set of columns and one contact ring, each with its
 * own cursor on it. `owners[i]` is entity i's worker (a scene's, with none pinned, unless given); `logs[k]` gets what
 * the entities of `workers[k]` hear.
 * @param {{ n: number, totalWorkers?: number, indices?: number[], owners?: ArrayLike<number>, Ctor?: Function,
 *   logs?: (string[] | null)[], types?: ArrayLike<number> | null }} opts
 */
export async function createContactWorkers(opts) {
  const n = opts.n;
  const totalWorkers = opts.totalWorkers ?? 3;
  const indices = opts.indices ?? Array.from({ length: totalWorkers }, (_, k) => k);
  const Ctor = opts.Ctor || (await logicWorkerClass());
  const buffers = { componentData: coreComponentData(n), bodyGeneration: new SharedArrayBuffer(n * 4) };
  const ring = createContactRingSab(65536);
  bindContactRing(ring);
  const types = opts.types ?? new Uint8Array(n);
  let maxType = 0;
  for (let i = 0; i < n; i++) if (types[i] > maxType) maxType = types[i];

  const workers = [];
  for (const [k, workerIndex] of indices.entries()) {
    const worker = await quietly(() => new Ctor(globalThis.self));
    await initWorker(worker, {
      config: { logic: { numberOfLogicWorkers: totalWorkers } },
      globalEntityCount: n,
      buffers,
      extra: { workerIndex },
    });
    worker.box2dContactRingI32 = new Int32Array(ring);
    worker.box2dContactCursor = 0;
    worker.useBox2dContacts = true;
    worker.anyTypeNeedsCollisions = true;
    // Listens, with enter and exit methods of its own (1 | 16 | 32, as _collisionFlagOf sets it for ContactRecorder).
    worker.collisionListenerByType = new Uint8Array(maxType + 1).fill(1 | 16 | 32);
    // The recorders define onCollisionStay: every type gets its stays (E-146).
    worker.collisionStayByType = new Uint8Array(maxType + 1).fill(1);
    worker.jointBreakListenerByType = new Uint8Array(maxType + 1);
    const objects = worker.gameObjects;
    for (let i = 0; i < n; i++) objects[i] = new ContactRecorder(i, opts.logs?.[k] ?? null);
    workers.push(worker);
  }
  Transform.active.fill(1);
  Transform.entityType.set(types);
  bindLogicOwners(opts.owners ?? sceneOwners(types, totalWorkers));
  return { workers, gen: new Int32Array(buffers.bodyGeneration), ring };
}

/**
 * One logic worker of a scene of `totalWorkers` (createContactWorkers).
 * @param {{ n: number, workerIndex?: number, totalWorkers?: number, owners?: ArrayLike<number>, Ctor?: Function,
 *   log?: string[] | null, types?: ArrayLike<number> | null }} opts
 */
export async function createContactWorker({ workerIndex = 0, log = null, ...opts }) {
  const { workers, gen, ring } = await createContactWorkers({ ...opts, indices: [workerIndex], logs: [log] });
  return { worker: workers[0], gen, ring };
}

export function begin(a, b, gen) {
  contactStep(BOX2D_CONTACT_KIND.CONTACT_BEGIN, a, b, gen[a], gen[b]);
}

export function end(a, b, gen) {
  contactStep(BOX2D_CONTACT_KIND.CONTACT_END, a, b, gen[a], gen[b]);
}
