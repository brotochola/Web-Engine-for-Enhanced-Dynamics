import test from 'node:test';
import assert from 'node:assert/strict';

import { AbstractWorker } from '../../src/workers/abstractWorker.js';

test('sendDataToWorker returns success status and posts when port exists', { concurrency: false }, () => {
  const postedMessages = [];
  const previousWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args.map(String).join(' '));

  try {
    const workerContext = {
      workerPorts: new Map([
        ['logic0', { postMessage: (data) => postedMessages.push(data) }],
      ]),
      constructor: { name: 'FakeWorker' },
    };

    const sent = AbstractWorker.prototype.sendDataToWorker.call(workerContext, 'logic0', {
      msg: 'hello',
    });
    const missing = AbstractWorker.prototype.sendDataToWorker.call(workerContext, 'renderer', {
      msg: 'noop',
    });

    assert.equal(sent, true);
    assert.equal(missing, false);
    assert.deepEqual(postedMessages, [{ msg: 'hello' }]);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /No port to worker "renderer"/);
  } finally {
    console.warn = previousWarn;
  }
});

test('initSeededRandom installs rng on self and globalThis', { concurrency: false }, () => {
  const previousSelf = globalThis.self;
  const previousRng = globalThis.rng;

  try {
    globalThis.self = {};

    const workerContext = {};
    AbstractWorker.prototype.initSeededRandom.call(workerContext, 12345);

    assert.equal(typeof globalThis.self.rng, 'function');
    assert.equal(typeof globalThis.rng, 'function');
    assert.equal(globalThis.self.rng, globalThis.rng);
  } finally {
    if (previousSelf === undefined) delete globalThis.self;
    else globalThis.self = previousSelf;

    if (previousRng === undefined) delete globalThis.rng;
    else globalThis.rng = previousRng;
  }
});
