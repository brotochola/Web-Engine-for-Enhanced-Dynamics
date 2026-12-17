import test from 'node:test';
import assert from 'node:assert/strict';

import { loadPhysicsHost, physicsInit } from '../helpers/physicsHostPayload.mjs';

// BM-6 (docs/internal/BOX2D_MEMORY_PLAN.md). Box2D's memory is sized from the physics worker's
// name and must never grow. A glue built without -sIMPORTED_MEMORY would make its own growable 16 MB
// memory; the host compares the heap with the size the name asked for and refuses to start.

const MB = 1024 * 1024;

/** The host booted with a heap of `heapMB` under worker name `name`: its error, or '' when it got ready. */
function boot(name, heapMB) {
  const host = loadPhysicsHost({ name, heapBytes: heapMB * MB });
  host.send(physicsInit(4));
  const errors = host.messages('error');
  if (errors.length) {
    assert.equal(errors.length, 1);
    assert.equal(errors[0].title, 'Box2D memory size mismatch');
    assert.equal(host.payloads.length, 0, 'Box2D was not booted');
    assert.equal(host.messages('workerReady').length, 0);
    return errors[0].message;
  }
  assert.equal(host.messages('workerReady').length, 1);
  return '';
}

test('a heap of the size the worker name asked for passes', () => {
  assert.equal(boot('physics pages=1024', 64), '');
  assert.equal(boot('physics pages=32768', 2048), '');
  assert.equal(boot('physics pages=768 mb=16', 48), '');
});

test('without pages in the name the size is 512 MB, as the host makes it', () => {
  assert.equal(boot('', 512), '');
  assert.equal(boot('physics', 512), '');
});

test('a glue that made its own 16 MB memory is refused, with the fix named', () => {
  const message = boot('physics pages=1024', 16);
  assert.match(message, /Box2D memory is 16 MB but the scene asked for 64 MB/);
  assert.match(message, /-sIMPORTED_MEMORY/);
  assert.match(boot('', 16), /asked for 512 MB/);
});
