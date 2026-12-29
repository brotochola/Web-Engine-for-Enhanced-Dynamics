// What a game asks of a body in one tick (a position, a turn, a velocity, a kick, a lock, another kind of body), every
// pair of asks on a body in each state of motion, at two moments: between two physics steps, and while the step before
// runs, whose export then lands over the columns the asks wrote. Physics takes them in the same step either way, so from
// there on the two worlds are the same one, and in each the columns say what is drawn (the pose physics publishes).
//
// They did not (N-745, N-746, N-747). addVelocity(24, 12) on a body at (60, 30) made its vx 108 or 84, by the moment. A
// body moved and then stopped, or moved and made static, was drawn at its new place with the old one in its columns. One
// locked after it turned stood upright in its columns and turned on the screen. Of these 2 400 cases, 264 asked between
// steps and 284 asked during one had columns that were not what is drawn, and 294 came to two different worlds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { physicsBesideLogic } from '../helpers/physicsBesideLogic.mjs';
import { bindCommandRing } from '../../src/box2d/box2dCommandRing.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';

class Subject extends GameObject {
  static components = [RigidBody, Collider];
  onSpawned() {
    this.collider.radius = 1;
    Collider.collisionMask[this.index] = 0;
  }
}
const at = (i) => GameObject._instanceOf(Subject, i);

const STATES = {
  still: () => {},
  moving: (i) => at(i).setVelocity(60, 30),
  turning: (i) => {
    at(i).setVelocity(60, 30);
    at(i).angularVelocity = 3;
  },
  turned: (i) => (at(i).rotation = 0.7),
  locked: (i) => {
    at(i).setVelocity(60, 30);
    RigidBody.setFixedRotation(i, true);
  },
  kinematic: (i) => {
    at(i).rigidBody.kinematic = true;
    at(i).setVelocity(60, 30);
  },
};

const ASKS = {
  nothing: () => {},
  x: (i) => (at(i).x = 500),
  y: (i) => (at(i).y = 300),
  position: (i) => at(i).setPosition(500, 300),
  rotation: (i) => (at(i).rotation = 1.5),
  'rotation, by cosine and sine': (i) => at(i).setRotationCS(Math.cos(-0.9), Math.sin(-0.9)),
  'no velocity': (i) => at(i).setVelocity(0, 0),
  velocity: (i) => at(i).setVelocity(-90, 45),
  vx: (i) => (at(i).vx = 15),
  'more velocity': (i) => RigidBody.addVelocity(i, 24, 12),
  'half the velocity': (i) => RigidBody.scaleVelocity(i, 0.5),
  'no spin': (i) => (at(i).angularVelocity = 0),
  spin: (i) => (at(i).angularVelocity = -2),
  impulse: (i) => RigidBody.applyImpulse(i, 18 * RigidBody.mass[i], 6 * RigidBody.mass[i]),
  lock: (i) => RigidBody.setFixedRotation(i, true),
  unlock: (i) => RigidBody.setFixedRotation(i, false),
  static: (i) => (at(i).rigidBody.static = true),
  kinematic: (i) => (at(i).rigidBody.kinematic = true),
  radius: (i) => (at(i).collider.radius = 2),
  trigger: (i) => (at(i).collider.isTrigger = true),
};

const CASES = [];
for (const state of Object.keys(STATES)) {
  for (const first of Object.keys(ASKS)) for (const second of Object.keys(ASKS)) CASES.push([state, first, second]);
}

/** Each case's entity three steps after its asks: its columns, and where it is drawn. */
async function askAll(whileStepping) {
  const physics = await physicsBesideLogic(Subject, { pool: CASES.length });
  try {
    const ids = CASES.map(([state], k) => {
      const i = GameObject._spawnAt(Subject, { x: 50 + (k % 40), y: 20 + (k % 7) }, -1, false);
      STATES[state](i);
      return i;
    });
    for (let k = 0; k < 3; k++) physics.step();
    const ask = () => CASES.forEach(([, first, second], k) => {
      ASKS[first](ids[k]);
      ASKS[second](ids[k]);
    });
    if (whileStepping) physics.step({ world: ask });
    else {
      physics.step();
      ask();
    }
    for (let k = 0; k < 3; k++) physics.step();
    const drawn = physics.drawn();
    return ids.map((i) => ({
      columns: {
        x: Transform.x[i],
        y: Transform.y[i],
        turn: Math.atan2(Transform.rotS[i], Transform.rotC[i]),
        rotation: Transform.rotation[i],
        vx: RigidBody.vx[i],
        vy: RigidBody.vy[i],
        spin: RigidBody.angularVelocity[i],
      },
      drawn: { x: drawn.x[i], y: drawn.y[i], turn: Math.atan2(drawn.rotS[i], drawn.rotC[i]) },
    }));
  } finally {
    bindCommandRing(null);
  }
}

/** The fields of `a` that `b` has with another value, as text; '' for none. */
const apart = (a, b) => Object.keys(a)
  .filter((k) => !(Math.abs(a[k] - b[k]) <= 2e-3))
  .map((k) => `${k} ${a[k].toFixed(3)} and ${b[k].toFixed(3)}`)
  .join(', ');

/** `differences(case)` of every case that has one, with its name. */
const differing = (differences) => CASES
  .map((names, k) => [names.join(', '), differences(k)])
  .filter(([, what]) => what !== '')
  .map(([name, what]) => `${name}: ${what}`);

test('what a tick asks of a body comes out the same between two steps and while one runs, and the columns say what is drawn', async () => {
  const between = await askAll(false);
  const during = await askAll(true);
  const notDrawn = ({ columns, drawn }) => apart(
    { x: columns.x, y: columns.y, turn: columns.turn, rotation: columns.rotation },
    { ...drawn, rotation: drawn.turn },
  );
  assert.deepEqual(differing((k) => notDrawn(between[k])), [], 'asked between steps: columns against what is drawn');
  assert.deepEqual(differing((k) => notDrawn(during[k])), [], 'asked during a step: columns against what is drawn');
  assert.deepEqual(
    differing((k) => [apart(between[k].columns, during[k].columns), apart(between[k].drawn, during[k].drawn)].filter(Boolean).join('; ')),
    [],
    'the two worlds',
  );
});
