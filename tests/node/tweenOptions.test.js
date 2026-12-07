import test from 'node:test';
import assert from 'node:assert/strict';

import { Tween, tweenBufferBytes, TWEEN_REPEAT_FOREVER } from '../../src/core/tween.js';
import { PARTICLE_EASE } from '../../src/util/configDefaults.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { Camera } from '../../src/core/camera.js';
import { Messages } from '../../src/core/messages.js';
import { drainMessages, MESSAGE_KIND_TWEEN_END } from '../../src/util/messageRing.js';
import { encodeBinarySaveBody, decodeBinarySaveBody, SECTION } from '../../src/core/save/binarySaveCodec.js';
import { TWEEN_RECORD_FIELDS } from '../../src/core/save/tweenRecord.js';

// DX 4.2. A tween could not wait, repeat, yoyo or say it had finished, and a
// tween on an entity that despawned kept painting whatever took its index.
// DX-TWEENEND: it says it finished through its entity's onTweenEnd hook
// (tweenEndHook.test.js through the logic worker), not a message name.

const E = 4;

function setup(slots = 8) {
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(E)), E);
  SpriteRenderer.initializeArrays(new SharedArrayBuffer(SpriteRenderer.getBufferSize(E)), E);
  for (let i = 0; i < E; i++) {
    Transform.active[i] = 1;
    SpriteRenderer.active[i] = 1;
    SpriteRenderer.alpha[i] = 1;
  }
  Tween.bind(new SharedArrayBuffer(tweenBufferBytes(slots, E)), slots, E);
}

const near = (a, b) => Math.abs(a - b) < 1e-5;

test('delay: nothing moves until it has passed, then the tween runs its duration', () => {
  setup();
  Tween.to(0, { alpha: 0 }, 100, PARTICLE_EASE.LERP, { delay: 50 });
  Tween.tick(40);
  assert.equal(SpriteRenderer.alpha[0], 1);
  Tween.tick(60); // 50 of delay + 50 of the tween
  assert.ok(near(SpriteRenderer.alpha[0], 0.5), `${SpriteRenderer.alpha[0]}`);
  Tween.tick(50);
  assert.equal(SpriteRenderer.alpha[0], 0);
  assert.equal(Tween.active[0], 0, 'freed');
});

test('repeat runs extra cycles from the start; yoyo runs every other one backwards', () => {
  setup();
  Tween.to(0, { alpha: 0 }, 100, PARTICLE_EASE.LERP, { repeat: 1 });
  Tween.to(1, { alpha: 0 }, 100, PARTICLE_EASE.LERP, { repeat: 1, yoyo: true });
  Tween.tick(100); // end of cycle 1
  Tween.tick(50);
  assert.ok(near(SpriteRenderer.alpha[0], 0.5), 'repeat: from 1 again');
  assert.ok(near(SpriteRenderer.alpha[1], 0.5), 'yoyo: back up from 0');
  Tween.tick(25);
  assert.ok(near(SpriteRenderer.alpha[0], 0.25));
  assert.ok(near(SpriteRenderer.alpha[1], 0.75));
  Tween.tick(25);
  assert.deepEqual([SpriteRenderer.alpha[0], SpriteRenderer.alpha[1]], [0, 1]);
  assert.deepEqual([Tween.active[0], Tween.active[1]], [0, 0]);
});

test('repeat: -1 runs until cancelled', () => {
  setup();
  const slot = Tween.to(0, { alpha: 0 }, 10, PARTICLE_EASE.LERP, { repeat: -1, yoyo: true });
  assert.equal(Tween.repeat[slot], TWEEN_REPEAT_FOREVER);
  for (let k = 0; k < 100; k++) Tween.tick(7);
  assert.equal(Tween.active[slot], 1);
  Tween.cancel(0);
  assert.equal(Tween.active[slot], 0);
  assert.equal(Tween.entityTweens[0], 0);
});

test('the last cycle leaves one engine record on the entity\'s inbox when its type listens to onTweenEnd, none otherwise', () => {
  setup();
  Messages.bind(Messages.createBuffers(1, 16, E), false);
  try {
    const got = [];
    const drain = () =>
      drainMessages(Messages.inboxI32[0], Messages.inboxF64[0], Messages.views, (t, gen, kind, nums) => got.push([t, gen, kind, ...nums]));
    Transform.entityType[2] = 1;
    Tween.endHookByType[1] = 1;
    const slot = Tween.to(2, { alpha: 0 }, 100, PARTICLE_EASE.LERP, { repeat: 1 });
    Tween.to(3, { alpha: 0 }, 100, PARTICLE_EASE.LERP, { repeat: 1 }); // entity type 0: no hook
    Tween.tick(100);
    drain();
    assert.deepEqual(got, [], 'not after the first cycle');
    Tween.tick(100);
    drain();
    assert.deepEqual(got, [[2, 0, MESSAGE_KIND_TWEEN_END, slot]]);
  } finally {
    Tween.endHookByType.fill(0);
    Transform.entityType.fill(0);
    Messages.unbind();
  }
});

test('despawn cancels an entity\'s tweens, and only scans when it has some', () => {
  setup();
  Tween.to(1, { alpha: 0 }, 100);
  Tween.to(1, { tint: 0 }, 100);
  Tween.to(3, { alpha: 0 }, 100);
  assert.deepEqual(Array.from(Tween.entityTweens), [0, 2, 0, 1]);
  const realCancel = Tween.cancel;
  let scans = 0;
  Tween.cancel = function (...a) {
    scans++;
    return realCancel.apply(this, a);
  };
  try {
    Tween.cancelForDespawn(0); // no tweens: no scan
    Tween.cancelForDespawn(1);
  } finally {
    Tween.cancel = realCancel;
  }
  assert.equal(scans, 1);
  assert.deepEqual(Array.from(Tween.entityTweens), [0, 0, 0, 1]);
  SpriteRenderer.alpha[1] = 1; // the next occupant of slot 1
  Tween.tick(50);
  assert.equal(SpriteRenderer.alpha[1], 1, 'the old tween no longer paints the slot');
});

test('DX-TWEENEND: an onComplete option throws at Tween.to and Tween.toZoom, before anything is written', () => {
  setup();
  const camera = Camera._data;
  const [tx, ty] = [Transform.x, Transform.y];
  const data = new Float32Array(Camera.FLOAT_COUNT);
  data[0] = 1;
  data[5] = 1;
  Camera.initialize(data, 800, 600);
  try {
    Transform.x = new Float32Array(E).fill(5);
    Transform.y = new Float32Array(E);
    // Everything a tween's start writes: the pool's slots and cursor, the live count, the props an immediate one applies.
    const state = () => [
      Array.from(Tween.active), Tween._claimCursor, Array.from(Tween.entityTweens),
      SpriteRenderer.alpha[0], Transform.x[0], Camera.targetZoom,
    ];
    const before = state();
    const calls = [
      ['to', () => Tween.to(0, { alpha: 0 }, 100, PARTICLE_EASE.LERP, { onComplete: 'faded' })],
      ['to', () => Tween.to(0, { alpha: 0, x: 9 }, 100, PARTICLE_EASE.QUAD_OUT, { delay: 10, repeat: 1, onComplete: () => {} })],
      ['to', () => Tween.to(0, { x: 9 }, 0, PARTICLE_EASE.LERP, { onComplete: 'moved' })], // ms 0 would apply it at once
      ['toZoom', () => Tween.toZoom(2, 100, PARTICLE_EASE.LERP, { onComplete: 'zoomed' })],
      ['toZoom', () => Tween.toZoom(2, 0, PARTICLE_EASE.LERP, { onComplete: 'zoomed' })], // ms 0 would set it at once
    ];
    for (const [method, run] of calls) {
      assert.throws(run, (err) => {
        assert.ok(err instanceof Error);
        assert.ok(err.message.startsWith(`WeedJS: Tween.${method}'s onComplete option is gone`), err.message);
        if (method === 'to') assert.match(err.message, /define onTweenEnd\(slot\) on the entity's class \(or static onTweenEnd\(i, slot\)/);
        else assert.match(err.message, /a zoom's end calls no hook/);
        return true;
      }, method);
      assert.deepEqual(state(), before, `Tween.${method} wrote nothing`);
    }
    // The other options, an onComplete left undefined and no options run as before.
    assert.ok(Tween.to(0, { alpha: 0 }, 100, PARTICLE_EASE.LERP, { delay: 5, onComplete: undefined }) >= 0);
    assert.ok(Tween.to(1, { alpha: 0 }, 100) >= 0);
    assert.ok(Tween.toZoom(2, 100, PARTICLE_EASE.LERP, { yoyo: true }) >= 0);
  } finally {
    Camera._data = camera;
    [Transform.x, Transform.y] = [tx, ty];
  }
});

test('a finished tween freed by a racing cancel is only counted down once', () => {
  setup();
  const slot = Tween.to(0, { alpha: 0 }, 10);
  assert.equal(Tween._free(slot), true);
  assert.equal(Tween._free(slot), false);
  assert.equal(Tween.entityTweens[0], 0);
});

test('tweens save repeat / yoyo / the end report, and a section of another layout reads as no tweens', () => {
  setup();
  Tween.to(0, { alpha: 0 }, 100, PARTICLE_EASE.LERP, { repeat: 3, yoyo: true });
  const slots = [];
  for (let i = 0; i < Tween.capacity; i++) {
    if (Tween.active[i] !== 1) continue;
    const rec = {};
    for (const [name] of TWEEN_RECORD_FIELDS) rec[name] = Tween[name][i];
    slots.push(rec);
  }
  const payload = {
    sceneName: 'T', engineVersion: '0',
    camera: null, sun: null, entities: [], joints: [], tweens: slots,
  };
  const bytes = encodeBinarySaveBody(payload);
  const back = decodeBinarySaveBody(bytes);
  assert.equal(back.tweens[0].repeat, 3);
  assert.equal(back.tweens[0].flags, 3, 'yoyo, and the slot reports its end (onTweenEnd)');

  // The same section stamped layout 2 (DX 4.2's record, with onComplete's message id): an old save's tweens are not read.
  const legacy = bytes.slice();
  const view = new DataView(legacy.buffer, legacy.byteOffset, legacy.byteLength);
  const count = view.getUint16(0, true);
  let o = 2;
  let stamped = false;
  for (let s = 0; s < count; s++) {
    const tag = view.getUint16(o, true);
    const len = view.getUint32(o + 2, true);
    if (tag === SECTION.TWEENS2) {
      legacy[o + 6] = 2;
      stamped = true;
    }
    o += 6 + len;
  }
  assert.ok(stamped, 'the save has a tween section');
  const warn = console.warn;
  const warns = [];
  console.warn = (m) => warns.push(String(m));
  let old;
  try {
    old = decodeBinarySaveBody(legacy);
  } finally {
    console.warn = warn;
  }
  assert.equal(old.tweens, null);
  assert.ok(warns.some((m) => /tween section layout 2 is not this build's/.test(m)));
});
