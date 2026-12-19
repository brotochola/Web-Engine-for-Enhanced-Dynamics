/**
 * DX-PARENTTREE + DX-KINEMATIC on the shipped Box2D WASM: a child with its own collider (a kinematic body) follows its
 * parent. weedjsPost.js's child-links block runs as shipped on real bodies: before each step it gives the child the
 * velocity that takes it to where its parent will be, so it stays at its offset as the parent moves and turns, and it
 * pushes the dynamic bodies in its way; logic's child walk (src/core/childLinks.js, N-703) writes a body-less grandchild
 * where the child got to. A teleport of the parent places the child there at once. Not a speed claim.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';
import { LINK_VERSION } from '../../src/components/transformLayout.js';
import { ChildLinks, CHILD_KINEMATIC, CHILD_OTHER_BODY } from '../../src/core/childLinks.js';

const BODY_STATIC = 0;
const BODY_DYNAMIC = 1;
const BODY_KINEMATIC = 2;
const CH = { X: 0, Y: 1, ROTATION: 2, VX: 3, VY: 4, W: 5, ROT_C: 6, ROT_S: 7 };
const DT = 1 / 60;
const N = 16;
const NONE = 0xffff;

const post = readFileSync(new URL('../../src/box2d/weedjsPost.js', import.meta.url), 'utf8');

function block(name) {
  const s = post.indexOf(`// ${name}-start`);
  const e = post.indexOf(`// ${name}-end`);
  assert.ok(s >= 0 && e > s, `${name} block missing`);
  return post.slice(s, e);
}

/**
 * A Box2D world, its state channels as the host's views, the link columns, the child-links block on them (physics'
 * drive), and logic's child walk on the same columns.
 */
function makeScene(gy) {
  const { memory, fn } = instantiateBox2dWasm(['create_body_box', 'body_set_linear_velocity', 'body_set_transform']);
  const worldId = fn('create_world')(0, gy, 1, 30, 0.7, 3, 4000, 1);
  assert.ok(worldId, 'create_world failed');
  assert.ok(fn('bind_game_buffers')(64), 'bind_game_buffers failed');
  fn('world_enable_sleeping')(worldId, 0);
  const stateByte = fn('get_state_byte_offset')();
  const cap = fn('get_body_capacity')();
  const chan = (c) => new Float32Array(memory.buffer, stateByte + c * cap * 4, N);
  const views = {
    entityActive: new Uint8Array(N),
    x: chan(CH.X),
    y: chan(CH.Y),
    rotation: chan(CH.ROTATION),
    rotC: chan(CH.ROT_C),
    rotS: chan(CH.ROT_S),
    vx: chan(CH.VX),
    vy: chan(CH.VY),
    angularVelocity: chan(CH.W),
    rbActive: new Uint8Array(N),
    colActive: new Uint8Array(N),
    rbStatic: new Uint8Array(N),
    rbKinematic: new Uint8Array(N),
    fixedRotation: new Uint8Array(N),
  };
  const hasBody = new Uint8Array(N);
  const pendingTeleportBits = new Uint8Array(N);
  const teleported = [];
  const env = {
    views,
    hasBody,
    pendingTeleportBits,
    bodySetTransformFn: fn('body_set_transform'),
    bodySetLinearVelocityFn: fn('body_set_linear_velocity'),
    bodySetAngularVelocityFn: fn('body_set_angular_velocity'),
    markTeleportMoved: (i) => teleported.push(i),
    console,
    // What weedjsPost.js imports: the child list (childLinks.js) and the link version.
    ChildLinks,
    CHILD_KINEMATIC,
    CHILD_OTHER_BODY,
    LINK_VERSION,
  };
  const links = new Function(
    'env',
    `const { views, hasBody, pendingTeleportBits, bodySetTransformFn, bodySetLinearVelocityFn, bodySetAngularVelocityFn,
      markTeleportMoved, console, ChildLinks, CHILD_KINEMATIC, CHILD_OTHER_BODY, LINK_VERSION } = env;
    ${block('child-links')}
    return {
      prepareChildLinks,
      // weedjsPost's bindChildLinks, on columns given whole.
      bind(cols) {
        childLinks.bind(cols);
        childLinks.bindBodies(views.rbActive, views.colActive, views.rbStatic, views.rbKinematic);
        driveCount = 0;
      },
    };`,
  )(env);
  const words = new Int32Array(new SharedArrayBuffer(8 * 4));
  const parent = new Uint16Array(N).fill(NONE);
  const localX = new Float32Array(N);
  const localY = new Float32Array(N);
  const localRot = new Float32Array(N);
  const parentLife = new Int32Array(N);
  const life = new Int32Array(N);
  const cols = {
    words,
    parent,
    none: NONE,
    localX,
    localY,
    localRotation: localRot,
    parentLife,
    life,
    list: new Int32Array(N),
    orphans: new Int32Array(1024),
    entityCount: N,
  };
  links.bind(cols);
  // Logic's walk, on the same columns and Box2D's pose channels.
  const walk = new ChildLinks();
  walk.bind(cols);
  walk.bindBodies(views.rbActive, views.colActive, views.rbStatic, views.rbKinematic);
  walk.bindPose(views.x, views.y, views.rotation, views.rotC, views.rotS, views.entityActive);

  /** A box body in slot i, live, as the host makes it. */
  const box = (i, type, x, y, hx, hy) => {
    const got = fn('create_body_box')(
      worldId, type, x, y, 0, hx, hy, 0, 0, 1, 0.6, 0, 0, 0, 1,
      0, 0, 0, 0, 0, 1, 0xffffffff, 0, 0, i,
    );
    assert.equal(got, i, `create_body_box ${i}`);
    views.entityActive[i] = 1;
    views.rbActive[i] = type !== BODY_STATIC ? 1 : 0;
    views.colActive[i] = 1;
    views.rbKinematic[i] = type === BODY_KINEMATIC ? 1 : 0;
    hasBody[i] = 1;
  };
  /** Child c follows p at (lx, ly, lr), as logic links it. */
  const link = (c, p, lx, ly, lr) => {
    localX[c] = lx;
    localY[c] = ly;
    localRot[c] = lr;
    parentLife[c] = life[p];
    parent[c] = p;
    Atomics.add(words, 1, 1);
    Atomics.add(words, 0, 1);
  };
  /** One frame: physics' (the kinematic children driven, the step), then logic's walk (the body-less children). */
  const frame = () => {
    links.prepareChildLinks(DT);
    fn('step_world')(worldId, DT, 4);
    walk.compose();
    pendingTeleportBits.fill(0);
  };
  return { fn, views, box, link, frame, links, pendingTeleportBits, teleported };
}

const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} vs ${b}`);

/** Where child c should be: p's pose and the offset. */
function composed(views, p, lx, ly, lr) {
  const c = views.rotC[p];
  const s = views.rotS[p];
  return { x: views.x[p] + c * lx - s * ly, y: views.y[p] + s * lx + c * ly, r: Math.atan2(s, c) + lr };
}

test('a kinematic child follows its moving, turning kinematic parent and pushes a crate in its way', () => {
  const sc = makeScene(0);
  const ARM = 0;
  const HAMMER = 1;
  const CRATE = 2;
  const SPARK = 3; // body-less: a grandchild hanging from the hammer
  sc.box(ARM, BODY_KINEMATIC, 0, 0, 1, 0.25);
  sc.box(HAMMER, BODY_KINEMATIC, 4, 0, 0.5, 0.5);
  // On the hammer's path: it turns from +x toward +y (y down) while the arm drifts right.
  sc.box(CRATE, BODY_DYNAMIC, 2.8, 3.1, 0.5, 0.5);
  sc.views.entityActive[SPARK] = 1;
  sc.link(HAMMER, ARM, 4, 0, 0);
  sc.link(SPARK, HAMMER, 0, 1, 0);
  sc.fn('body_set_linear_velocity')(ARM, 0.5, 0);
  sc.fn('body_set_angular_velocity')(ARM, 1.2);
  let worst = 0;
  for (let f = 0; f < 90; f++) {
    sc.frame();
    const want = composed(sc.views, ARM, 4, 0, 0);
    worst = Math.max(worst, Math.abs(sc.views.x[HAMMER] - want.x), Math.abs(sc.views.y[HAMMER] - want.y));
    const spark = composed(sc.views, HAMMER, 0, 1, 0);
    near(sc.views.x[SPARK], spark.x, 1e-5, `frame ${f}: the body-less grandchild is written where the hammer got to`);
    near(sc.views.y[SPARK], spark.y, 1e-5, `frame ${f}: y`);
  }
  assert.ok(worst < 0.01, `the hammer stays at its offset as the arm moves and turns: off by ${worst} at most`);
  near(Math.cos(sc.views.rotation[HAMMER]), Math.cos(sc.views.rotation[ARM]), 0.01, 'and turns with it');
  const moved = Math.sqrt((sc.views.x[CRATE] - 2.8) ** 2 + (sc.views.y[CRATE] - 3.1) ** 2);
  assert.ok(moved > 0.5, `the crate in the hammer's sweep was pushed: ${moved}`);
});

test('a kinematic child follows a dynamic parent that gravity and friction move', () => {
  const sc = makeScene(10);
  const GROUND = 0;
  const TRUCK = 1;
  const PLOW = 2;
  sc.box(GROUND, BODY_STATIC, 0, 2, 100, 0.5);
  sc.box(TRUCK, BODY_DYNAMIC, 0, 1, 1, 0.5);
  sc.box(PLOW, BODY_KINEMATIC, 1.6, 1, 0.25, 0.4);
  sc.link(PLOW, TRUCK, 1.6, -0.1, 0);
  sc.fn('body_set_linear_velocity')(TRUCK, 6, 0);
  let worst = 0;
  for (let f = 0; f < 60; f++) {
    sc.frame();
    if (f < 2) continue; // the first frame places it from where it was made
    const want = composed(sc.views, TRUCK, 1.6, -0.1, 0);
    worst = Math.max(worst, Math.abs(sc.views.x[PLOW] - want.x), Math.abs(sc.views.y[PLOW] - want.y));
  }
  assert.ok(sc.views.x[TRUCK] > 1, `the truck slid: ${sc.views.x[TRUCK]}`);
  assert.ok(worst < 0.02, `the plow keeps up (this step's forces are not foreseen): off by ${worst} at most`);
});

test("a teleport of the parent places its kinematic child at once, still, and marks the child's teleport", () => {
  const sc = makeScene(0);
  sc.box(0, BODY_KINEMATIC, 0, 0, 1, 1);
  sc.box(1, BODY_KINEMATIC, 3, 0, 0.5, 0.5);
  sc.link(1, 0, 3, 0, 0);
  sc.frame();
  sc.fn('body_set_transform')(0, 50, -20, 0, 1); // the parent's SET_TRANSFORM this frame
  sc.pendingTeleportBits[0] = 1;
  sc.links.prepareChildLinks(DT);
  near(sc.views.x[1], 50, 1e-5, 'placed under the turned parent: x');
  near(sc.views.y[1], -17, 1e-5, 'y');
  near(sc.views.vx[1], 0, 0, 'still');
  assert.ok(sc.teleported.includes(1), 'pre-render snaps it rather than sweeping it across the world');
  sc.teleported.length = 0;
  sc.links.prepareChildLinks(0); // a paused frame places it too
  near(sc.views.x[1], 50, 1e-5, 'placed while paused');
});
