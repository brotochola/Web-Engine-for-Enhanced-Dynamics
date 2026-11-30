// N-478: physics.contactRingCapacity defaults to 'auto' and sizes from the scene's body pools
// (RigidBody / Collider entities) when any registered type has CollisionListener, or 256 without one.
import test from 'node:test';
import assert from 'node:assert/strict';

import { Scene } from '../../src/core/scene.js';
import { GameObject } from '../../src/core/gameObject.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { CollisionListener } from '../../src/components/collisionListener.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { defaultContactRingCapacity } from '../../src/box2d/physicsConfig.js';
import { PHYSICS_DEFAULTS } from '../../src/util/configDefaults.js';

function fakeGame() {
  return { canvas: { width: 800, height: 600 } };
}

test('PHYSICS_DEFAULTS.contactRingCapacity is auto and defaultContactRingCapacity scales with body pools and listeners', () => {
  assert.equal(PHYSICS_DEFAULTS.contactRingCapacity, 'auto');
  assert.equal(defaultContactRingCapacity(50000, false), 256);
  assert.equal(defaultContactRingCapacity(0, true), 8192);
  assert.equal(defaultContactRingCapacity(1000, true), 8192);
  assert.equal(defaultContactRingCapacity(10000, true), 40960);
  assert.equal(defaultContactRingCapacity(41200, true), 196608);
  assert.equal(defaultContactRingCapacity(81200, true), 327680);
});

test('Scene without CollisionListener sizes default contactRingCapacity to 256 even with large body pools', () => {
  class Ball extends GameObject {
    static components = [RigidBody, Collider];
  }
  class QuietScene extends Scene {
    static config = { lighting: { enabled: false } };
    static entities = [[Ball, 30000]];
  }
  const scene = new QuietScene(fakeGame());
  assert.equal(scene.config.physics.contactRingCapacity, 256);
});

test('Scene with CollisionListener sizes default contactRingCapacity from RigidBody/Collider pools only', () => {
  class SensorProp extends GameObject {
    static components = [Collider, CollisionListener];
  }
  class VisualDeco extends GameObject {
    static components = [SpriteRenderer];
  }
  class Mover extends GameObject {
    static components = [RigidBody, Collider];
  }
  class ActiveScene extends Scene {
    static config = { lighting: { enabled: false } };
    static entities = [
      [SensorProp, 1000],
      [Mover, 40000],
      [VisualDeco, 50000],
    ];
  }
  const scene = new ActiveScene(fakeGame());
  // 41 000 body pools -> 4 * 41 000 = 164 000 -> rounded to 65 536 step = 196 608 (VisualDeco excluded).
  assert.equal(scene.config.physics.contactRingCapacity, 196608);
});

test('Explicit numeric physics.contactRingCapacity overrides the auto sizing', () => {
  class SensorProp extends GameObject {
    static components = [Collider, CollisionListener];
  }
  class ExplicitScene extends Scene {
    static config = { lighting: { enabled: false }, physics: { contactRingCapacity: 12345 } };
    static entities = [[SensorProp, 20000]];
  }
  const scene = new ExplicitScene(fakeGame());
  assert.equal(scene.config.physics.contactRingCapacity, 12345);
});
