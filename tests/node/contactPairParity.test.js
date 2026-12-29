import test from 'node:test';
import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { GameObject } from '../../src/core/gameObject.js';
import { collisionPairKey } from '../../src/util/utils.js';
import { BOX2D_CONTACT_KIND, createContactWorkers, contactStep } from '../bench/contactFlowHarness.mjs';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';

// Reference: a contact tracker on one Map, one logic worker's view. The engine must match it frame by frame: the same
// enter/stay/exit callbacks (stay order across pairs is not a contract, so each frame's log is compared sorted) and the
// same isCollidingWith answers.
class ReferenceTracker {
  constructor(workerIndex, totalWorkers, owners, gen, active, log) {
    this.w = workerIndex;
    this.n = totalWorkers;
    this.owners = owners;
    this.gen = gen;
    this.active = active;
    this.log = log;
    this.pairs = new Map(); // key → { gens, mine, began, gone }
    this.frames = 0;
  }
  lives(e, gen) {
    return this.active[e] === 1 && (this.gen[e] | 0) === (gen | 0);
  }
  /**
   * Those of the two that this worker tells, in the event's order; null when the event is nobody's. One worker tells both
   * or neither; of several, each tells its own, and the one left when the other is gone (every class here has hooks).
   */
  told(a, b, ga, gb) {
    const living = [a, b].filter((e) => this.lives(e, e === a ? ga : gb));
    if (living.length < (this.n === 1 ? 2 : 1)) return null;
    const mine = living.filter((e) => this.owners[e] === this.w);
    return living.length === 2 || mine.length > 0 ? mine : null;
  }
  say(word, told, a, b) {
    for (const e of told) this.log.push(`${word} ${e} ${e === a ? b : a}`);
  }
  begin(a, b, ga, gb) {
    const mine = this.told(a, b, ga, gb);
    if (mine === null) return;
    const key = keyOf(a, b);
    const gens = `${a < b ? ga : gb} ${a < b ? gb : ga}`;
    const isNew = this.pairs.get(key)?.gens !== gens;
    this.pairs.set(key, { gens, mine, began: this.frames, gone: false });
    if (isNew) this.say('enter', mine, a, b);
  }
  end(a, b, ga, gb) {
    const key = keyOf(a, b);
    const pair = this.pairs.get(key);
    this.pairs.delete(key);
    if (pair === undefined || pair.gens !== `${a < b ? ga : gb} ${a < b ? gb : ga}` || pair.mine.length === 0) return;
    this.say('exit', this.n === 1 ? [a, b] : this.told(a, b, ga, gb) ?? [], a, b);
  }
  holds(key, pair) {
    const { minE, maxE } = idsOf(key);
    return this.active[minE] && this.active[maxE] && pair.gens === `${this.gen[minE]} ${this.gen[maxE]}`;
  }
  touching(key) {
    const pair = this.pairs.get(key);
    return pair !== undefined && !!this.holds(key, pair);
  }
  frame(events) {
    this.frames++;
    for (const [kind, a, b, ga, gb] of events) {
      if (kind === BOX2D_CONTACT_KIND.CONTACT_END) this.end(a, b, ga, gb);
      else this.begin(a, b, ga, gb);
    }
    for (const [key, pair] of [...this.pairs]) {
      if (!this.holds(key, pair)) {
        // Of several workers' pairs, those told here wait a frame for an end that is on its way.
        if (this.n === 1 || pair.gone) this.pairs.delete(key);
        else pair.gone = true;
        continue;
      }
      const { minE, maxE } = idsOf(key);
      if (pair.began !== this.frames) this.say('stay', pair.mine, minE, maxE);
    }
  }
}

const keyOf = (a, b) => collisionPairKey(Math.min(a, b), Math.max(a, b));
const idsOf = (key) => ({ minE: key >>> 16, maxE: key & 0xffff });

/** `totalWorkers` real logic workers on one contact ring against as many references, over 200 frames of random contacts. */
async function runScenario(totalWorkers, seed) {
  const N = 48;
  const logs = Array.from({ length: totalWorkers }, () => []);
  const { workers, gen } = await createContactWorkers({ n: N, totalWorkers, logs });
  const active = Transform.active;
  const refs = workers.map((_, k) => new ReferenceTracker(k, totalWorkers, GameObject._logicOwner, gen, active, []));
  const rng = mulberry32(seed);
  const live = new Map();
  let told = 0;
  for (let frame = 0; frame < 200; frame++) {
    const events = [];
    const count = 1 + ((rng() * 12) | 0);
    for (let e = 0; e < count; e++) {
      const a = (rng() * N) | 0;
      let b = (rng() * N) | 0;
      if (b === a) b = (a + 1) % N;
      const key = collisionPairKey(Math.min(a, b), Math.max(a, b));
      const r = rng();
      if (r < 0.5 || !live.has(key)) {
        events.push([BOX2D_CONTACT_KIND.CONTACT_BEGIN, a, b, gen[a], gen[b]]);
        live.set(key, [a, b]);
      } else if (r < 0.9) {
        const [la, lb] = live.get(key);
        events.push([BOX2D_CONTACT_KIND.CONTACT_END, la, lb, gen[la], gen[lb]]);
        live.delete(key);
      } else {
        // End without a begin, or with stale gens.
        events.push([BOX2D_CONTACT_KIND.CONTACT_END, b, a, gen[b] + 1, gen[a]]);
      }
    }
    if (rng() < 0.15) gen[(rng() * N) | 0]++;
    if (rng() < 0.05) {
      const i = (rng() * N) | 0;
      active[i] = active[i] ? 0 : 1;
    }
    for (const ev of events) contactStep(...ev);
    workers.forEach((worker, k) => {
      const [heard, ref] = [logs[k], refs[k]];
      heard.length = ref.log.length = 0;
      worker.processCollisionCallbacks();
      ref.frame(events);
      assert.deepEqual([...heard].sort(), [...ref.log].sort(), `worker ${k} frame ${frame} callbacks`);
      told += heard.length;
      for (let a = 0; a < N; a++) {
        for (let b = a + 1; b < N; b++) {
          const key = collisionPairKey(a, b);
          assert.equal(worker.frameCollisions.has(key), ref.touching(key), `worker ${k} frame ${frame} pair ${a},${b}`);
        }
      }
    });
  }
  return told;
}

for (const totalWorkers of [1, 2, 3]) {
  test(`the contacts of ${totalWorkers} logic worker${totalWorkers === 1 ? '' : 's'} match the reference's`, async () => {
    let told = 0;
    for (const seed of [0x51eed, 0xbeef5, 0x726]) told += await runScenario(totalWorkers, seed);
    assert.ok(told > 5000, `${told} callbacks`);
  });
}
