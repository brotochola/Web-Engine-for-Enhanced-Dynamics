// The loops over the list of moved bodies (box2dMovedBodies.js), one step a turn of the event loop, as the engine calls them:
// µs a step of each, every `each` steps. In a tight loop of steps V8 compiles the caller at once, and what a player's first
// minutes pay does not show (N-735).
//   node tests/bench/chromeKernel.mjs --module /tests/bench/chrome/movedBodies.mjs [--args '{"bodies":8000}'] [--root <tree>]
import {
  bindMovedBodies, copyMovedBodies, createMovedBodiesSab, markMovedForCapture, publishMovedBodies, readMovedBodiesHeader,
} from '../../../src/box2d/box2dMovedBodies.js';

const CAPACITY = 16384;

export async function run({ bodies = 8000, steps = 24000, each = 4000 } = {}) {
  bindMovedBodies(createMovedBodiesSab(CAPACITY));
  // Box2D's order: not the slots'.
  const slots = Int32Array.from({ length: CAPACITY }, (_, i) => (i * 7919) % CAPACITY);
  const asleep = new Uint8Array(CAPACITY);
  const moved = new Uint8Array(CAPACITY);
  const turned = new Uint8Array(CAPACITY);
  const own = new Int32Array(CAPACITY);
  const head = new Int32Array(3);
  const passes = {
    publish: () => publishMovedBodies(slots, asleep, bodies, null, 0, null),
    marks: () => markMovedForCapture(moved, turned),
    copy: () => {
      readMovedBodiesHeader(head);
      if (!copyMovedBodies(own, head[1], head[2])) throw new Error('a torn copy with one thread');
    },
  };
  const us = Object.fromEntries(Object.keys(passes).map((name) => [name, []]));
  const spent = Object.fromEntries(Object.keys(passes).map((name) => [name, 0]));
  const { port1, port2 } = new MessageChannel();
  for (let step = 1; step <= steps; step++) {
    await new Promise((resolve) => {
      port1.onmessage = resolve;
      port2.postMessage(0);
    });
    for (const name in passes) {
      const from = performance.now();
      passes[name]();
      spent[name] += performance.now() - from;
    }
    if (step % each > 0) continue;
    for (const name in passes) {
      us[name].push(+((spent[name] / each) * 1000).toFixed(1));
      spent[name] = 0;
    }
  }
  bindMovedBodies(null);
  return { bodies, us };
}
