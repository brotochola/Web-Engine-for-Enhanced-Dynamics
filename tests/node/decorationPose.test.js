// DX-GPUDECO, API 2: an attached decoration's x, y and rotation are worked out when read (decorationPose), as the GPU
// places it without its sway and its offset: its parent's Transform plus its local, scaled and mirrored by the parent's
// drawn scale (the parent's SpriteRenderer scaleX and scaleY, a flip being their sign; 1 without a sprite), then turned
// by the parent's rotation when it inherits it; its rotation is the parent's turn (when it inherits it) times its base
// facing, never its sway (a world-owned one's reads its base facing too). The debug tools read the same helper: the
// line from a selected decoration to its parent, and picking.
import test from 'node:test';
import assert from 'node:assert/strict';

import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { Decoration, decorationPose } from '../../src/core/decoration.js';
import { PhysicsDebugRenderer } from '../../src/core/debug/rendering/physicsDebugRenderer.js';
import { ToolManager } from '../../src/core/debug/tools/toolManager.js';
import { buildPoolScene } from '../helpers/poolScene.mjs';

const D = DecorationComponent;
const EPS = 1e-4;
const POSE_COLUMNS = ['x', 'y', 'rotC', 'rotS'];

/** A pool of 32 decorations under 16 entities whose poses the test sets (stand-in Transform columns). */
function scene() {
  buildPoolScene({ decorations: 32, maxAttached: 4, entities: 16 });
  for (const key of POSE_COLUMNS) Transform[key] = new Float32Array(16);
  Transform.rotC.fill(1);
}

function unbind() {
  for (const key of POSE_COLUMNS) Transform[key] = null;
}

/** Parent p at (x, y), turned by `angle`, its sprite scaled (sx, sy), or no sprite when sx is null. */
function parentAt(p, x, y, angle, sx = null, sy = null) {
  Transform.active[p] = 1;
  Transform.x[p] = x;
  Transform.y[p] = y;
  Transform.rotC[p] = Math.cos(angle);
  Transform.rotS[p] = Math.sin(angle);
  SpriteRenderer.active[p] = sx === null ? 0 : 1;
  SpriteRenderer.scaleX[p] = sx ?? 1;
  SpriteRenderer.scaleY[p] = sy ?? 1;
}

function near(got, want, label) {
  assert.ok(Math.abs(got - want) < EPS, `${label}: ${got}, not ${want}`);
}

function assertPose(id, [x, y, angle], label) {
  const d = Decoration.get(id);
  near(d.x, x, `${label} x`);
  near(d.y, y, `${label} y`);
  near(d.rotation, angle, `${label} rotation`);
  const out = decorationPose(id, new Float64Array(4));
  near(out[0], x, `${label} pose x`);
  near(out[1], y, `${label} pose y`);
  near(Math.atan2(out[3], out[2]), angle, `${label} pose facing`);
}

test('an attached decoration under a turned parent: its local turned with the parent, its facing the parent\'s turn times its base', () => {
  scene();
  try {
    parentAt(3, 100, 200, Math.PI / 2);
    const id = Decoration.spawn({ parent: 3, localX: 10, localY: -30, rotation: 0.25 });
    // (10, -30) turned a quarter: (30, 10).
    assertPose(id, [130, 210, Math.PI / 2 + 0.25], 'turned');
    // The parent moves and turns: read again, it follows (no frame ran).
    parentAt(3, -50, 40, -0.5);
    const c = Math.cos(-0.5);
    const s = Math.sin(-0.5);
    assertPose(id, [-50 + c * 10 + s * 30, 40 + s * 10 - c * 30, -0.25], 'moved');
  } finally {
    unbind();
  }
});

test('inherit off: the local is not turned and the facing is its base, whatever the parent\'s turn', () => {
  scene();
  try {
    parentAt(5, 100, 200, 1.1);
    const id = Decoration.spawn({ parent: 5, localX: 10, localY: -30, rotation: 0.25, inheritParentRotation: false });
    assert.equal(D.inheritParentRotation[id], 0);
    assertPose(id, [110, 170, 0.25], 'unturned');
  } finally {
    unbind();
  }
});

test('the parent\'s drawn scale and flip reach the local; without a sprite the scale is 1; the offset and the sway are not read', () => {
  scene();
  try {
    // Flipped in x and doubled in y, turned a quarter.
    parentAt(2, 100, 200, Math.PI / 2, -1, 2);
    const id = Decoration.spawn({ parent: 2, localX: 10, localY: -30, offsetX: 7, offsetY: 9, sway: true });
    // Local scaled: (-10, -60); turned a quarter: (60, -10).
    assertPose(id, [160, 190, Math.PI / 2], 'flipped and scaled');
    // Uniform scale 3, not turned.
    parentAt(2, 100, 200, 0, 3, 3);
    assertPose(id, [130, 110, 0], 'scaled');
    // No sprite: scale 1 whatever its columns hold.
    parentAt(2, 100, 200, 0, null);
    SpriteRenderer.scaleX[2] = 5;
    assertPose(id, [110, 170, 0], 'no sprite');
  } finally {
    unbind();
  }
});

test('a world-owned decoration reads its own columns and its base facing; a sheared one reads rotation 0', () => {
  scene();
  try {
    const id = Decoration.spawn({ x: 12, y: 34, rotation: -0.4, sway: true });
    assertPose(id, [12, 34, -0.4], 'world');
    parentAt(4, 100, 200, 0.7);
    const wall = Decoration.spawn({ parent: 4, localX: 10, localY: 0, skewY: 0.5 });
    assert.equal(D.inheritParentRotation[wall], 0, 'a sheared one hangs unturned');
    assertPose(wall, [110, 200, 0], 'sheared');
  } finally {
    unbind();
  }
});

/** A canvas context that records the debug renderer's moveTo, lineTo and arc points. */
function recordingContext() {
  const calls = [];
  const ctx = new Proxy({}, {
    get: (_, k) => {
      if (k === 'calls') return calls;
      if (k === 'measureText') return () => ({ width: 10 });
      if (k === 'moveTo' || k === 'lineTo' || k === 'arc') return (x, y) => calls.push([k, x, y]);
      return () => {};
    },
    set: () => true,
  });
  return ctx;
}

test('the debug tools read the same pose: the line to the parent starts where the decoration stands, and picking finds it there', () => {
  scene();
  try {
    parentAt(6, 100, 200, Math.PI / 2, -1, 1);
    const id = Decoration.spawn({ parent: 6, localX: 10, localY: -30 });
    // Local mirrored: (-10, -30); turned a quarter: (30, -10).
    const [x, y] = [130, 190];
    const ctx = recordingContext();
    new PhysicsDebugRenderer().drawPoolSelection(ctx, {}, { x: 0, y: 0, rotation: 0 }, 1, 'decoration', id);
    const dot = ctx.calls.find((c) => c[0] === 'arc');
    near(dot[1], x, 'the dot x');
    near(dot[2], y, 'the dot y');
    const line = ctx.calls.filter((c) => c[0] === 'moveTo' || c[0] === 'lineTo').slice(-2);
    assert.deepEqual(line.map((c) => c[0]), ['moveTo', 'lineTo']);
    near(line[0][1], x, 'the line from x');
    near(line[0][2], y, 'the line from y');
    assert.deepEqual([line[1][1], line[1][2]], [100, 200], 'to the parent');

    const pick = ToolManager.prototype._findNearestPool;
    assert.equal(pick.call(null, 'decoration', x + 1, y - 1, 4), id, 'picked where it stands');
    assert.equal(pick.call(null, 'decoration', 110, 170, 4), -1, 'not at the unturned, unmirrored local');
  } finally {
    unbind();
  }
});

test('a flip in one axis mirrors the facing (its sine), as the shaders draw it; a flip in both turns it half way', () => {
  scene();
  try {
    parentAt(6, 100, 200, 0.5, -1, 1);
    const id = Decoration.spawn({ parent: 6, localX: 10, localY: 0, rotation: 0.25 });
    const c = Math.cos(0.5);
    const s = Math.sin(0.5);
    // Local (-10, 0) turned by 0.5; facing: the base mirrored (-0.25), then the parent's turn.
    assertPose(id, [100 - c * 10, 200 - s * 10, 0.5 - 0.25], 'flipped in x');
    parentAt(6, 100, 200, 0.5, 1, -1);
    assertPose(id, [100 + c * 10, 200 + s * 10, 0.5 - 0.25], 'flipped in y');
    // Both flipped: a half turn of the picture, the facing as it was.
    parentAt(6, 100, 200, 0.5, -1, -1);
    assertPose(id, [100 - c * 10, 200 - s * 10, 0.5 + 0.25], 'flipped in both');
  } finally {
    unbind();
  }
});
