import test from 'node:test';
import assert from 'node:assert/strict';

import { QuerySystem } from '../../src/core/querySystem.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Component } from '../../src/core/component.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';

// The scene gives an id to the components its entities list (scene.js). The same game code runs in a scene where no
// entity lists one of them: queryActiveEntities([LightEmitter]) is an engine query, and a scene's `static queries` may
// name a component of its own; both threw "is not precomputed. Declare it as a scene query" there, on every call.

class Burning extends Component {}
class Crate extends GameObject {
  static components = [RigidBody];
}

test('an active query of a component no entity of the scene has finds nothing, on the page and in a worker', () => {
  const saved = [Transform, RigidBody, LightEmitter].map((C) => C.componentId);
  const warn = console.warn;
  console.warn = () => {};
  try {
    Transform.componentId = 0;
    RigidBody.componentId = 1;
    LightEmitter.componentId = null; // as Scene leaves it when no entity lists it
    const page = new QuerySystem();
    page.buildQueries([{ class: Crate, count: 4, startIndex: 0, entityType: 0 }]);
    page.definePrecomputedQueries({ Transform, RigidBody, LightEmitter }, [[RigidBody, Burning]]);
    const buffers = page.createSharedBuffers();
    const worker = QuerySystem.fromSerialized(JSON.parse(JSON.stringify(page.serialize())), buffers, null);
    for (const system of [page, worker]) {
      assert.equal(system.queryActiveEntities([LightEmitter]).length, 0, 'an engine component');
      assert.equal(system.queryActiveEntities([RigidBody, Burning]).length, 0, 'declared in static queries');
      assert.equal(system.query([LightEmitter]).length, 0);
      assert.throws(() => system.queryActiveEntities([Transform, RigidBody]), /is not precomputed/, 'two it has, not declared');
    }
  } finally {
    console.warn = warn;
    [Transform, RigidBody, LightEmitter].forEach((C, k) => { C.componentId = saved[k]; });
  }
});
