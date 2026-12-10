import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { AdobeAnimComponent } from '../../src/components/adobeAnimComponent.js';
import { LpcAnimComponent } from '../../src/components/lpcAnimComponent.js';
import { SpriteRenderer, setFlipAt } from '../../src/components/spriteRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { AdobeAnimRegistry } from '../../src/core/adobeAnimRegistry.js';
import { lpcPieceAsset } from '../../src/core/animationClips.js';
import { HAS_ADOBE, HAS_LPC } from '../../src/core/entityTypes.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { resetWarnOnce } from '../../src/util/dxWarn.js';

// setAsset of an Adobe Animate character and of a .lpc one: what its options and names do to an entity that has been
// something else before.

const N = 4;
/** Each kind of character: its component, its component bit, its asset, and two of the asset's clips. */
const KINDS = [
  { C: AdobeAnimComponent, bit: HAS_ADOBE, asset: 'hero', clips: ['walk', 'pose'] },
  { C: LpcAnimComponent, bit: HAS_LPC, asset: 'quad', clips: ['walk', 'hurt'] },
];

function registerAssets() {
  AdobeAnimRegistry.clearForSceneUnload();
  const pair = (v) => Float32Array.of(v, v);
  AdobeAnimRegistry.register('hero', {
    clipNames: ['walk', 'pose'],
    clipNameToId: { walk: 0, pose: 1 },
    clipFrameCount: Uint16Array.of(10, 1),
    clipFrameRate: Float32Array.of(24, 30),
    clipBoundsMinX: pair(-10), clipBoundsMinY: pair(-20), clipBoundsMaxX: pair(10), clipBoundsMaxY: pair(5),
    clipBoundsHalfW: pair(10), clipBoundsHalfH: pair(12.5),
    assetBoundsMinX: -10, assetBoundsMinY: -20, assetBoundsMaxX: 10, assetBoundsMaxY: 5,
  });
  const steps = [{ f: 'a', t: 100 }, { f: 'b', t: 100 }];
  const at = [32, 62];
  AdobeAnimRegistry.register('quad', lpcPieceAsset('quad', {
    format: 'lpc-extended', version: 4, meta: {}, pieces: {},
    frames: { a: { layers: [] }, b: { layers: [] } },
    actions: {
      walk: { loop: true, ground: { down: at, left: at }, directions: { down: steps, left: steps } },
      hurt: { loop: false, ground: { down: at }, directions: { down: steps } },
    },
  }));
}

beforeEach(() => {
  for (const C of [Transform, SpriteRenderer, AdobeAnimComponent, LpcAnimComponent]) {
    C.initializeArrays(new SharedArrayBuffer(C.getBufferSize(N)), N);
  }
  for (const C of [AdobeAnimComponent, LpcAnimComponent]) {
    C.scaleX.fill(1);
    C.scaleY.fill(1);
  }
  Time.bind(new SharedArrayBuffer(CLOCK_BYTES));
  Time._setSimNow(1000);
  registerAssets();
});

test('a character or a clip that is not there is said once, by name', (t) => {
  resetWarnOnce();
  const said = [];
  t.mock.method(console, 'warn', (m) => said.push(String(m)));
  for (let n = 0; n < 2; n++) {
    AdobeAnimComponent.setAsset(1, 'heroe', 'walk');
    LpcAnimComponent.setAsset(1, 'cuad', 'walk');
    AdobeAnimComponent.setAsset(1, 'hero', 'walk');
    AdobeAnimComponent.play(1, 'run', true);
    AdobeAnimComponent.setAsset(1, 'hero', 'runs');
  }
  assert.equal(said.length, 4, said.join('\n'));
  assert.match(said[0], /AdobeAnimComponent\.setAsset\('heroe'\): no such character is loaded \(hero, quad\)/);
  assert.match(said[1], /LpcAnimComponent\.setAsset\('cuad'\)/);
  assert.match(said[2], /"hero" has no clip 'run' \(walk, pose\), so it plays 'walk'/);
  // No name, no mistake: an entity with no character yet, and the first clip by default.
  AdobeAnimComponent.setAsset(1, 'hero');
  LpcAnimComponent.setAsset(1, '', '');
  assert.equal(said.length, 4);
});

test('.lpc: setAsset with an action the character does not have shows its first clip, not the last character\'s number', () => {
  const C = LpcAnimComponent;
  C.setAsset(1, 'quad', 'hurt');
  const hurt = C.clipId[1];
  assert.notEqual(hurt, 0);
  Time._setSimNow(5000);
  C.setAsset(1, 'quad', 'swim');
  assert.equal(C.clipId[1], 0);
  assert.equal(C.animationStart[1], 5000, 'from its first step');
});

test('setAsset with a scale keeps the flip the entity has', () => {
  for (const { C, bit, asset, clips } of KINDS) {
    setFlipAt(1, bit, true, true);
    C.setAsset(1, asset, clips[0], { scaleX: 2, scaleY: 3 });
    assert.deepEqual([C.scaleX[1], C.scaleY[1]], [-2, -3], `${C.name}: flipped still`);
    setFlipAt(1, bit, false, false);
    assert.deepEqual([C.scaleX[1], C.scaleY[1]], [2, 3], `${C.name}: and back`);
    // Without one, the entity's own scale stays.
    C.setAsset(1, asset, clips[1]);
    assert.deepEqual([C.scaleX[1], C.scaleY[1]], [2, 3]);
  }
});
