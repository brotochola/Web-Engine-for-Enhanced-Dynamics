// N-523: a .lpc character loaded without some actions (assets.LpcCharacters' excludedActions). LpcAnimComponent.play()
// of a left-out action warns once and the character keeps playing what it played; an action it never had stays silent.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { LpcAnimComponent } from '../../src/components/lpcAnimComponent.js';
import { AdobeAnimRegistry } from '../../src/core/adobeAnimRegistry.js';
import { lpcPieceAsset } from '../../src/core/animationClips.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { resetWarnOnce } from '../../src/util/dxWarn.js';

const N = 4;

/** 'mini': idle and walk (one step each, facing down); 'shoot' left out. */
function registerMini() {
  AdobeAnimRegistry.clearForSceneUnload();
  const one = (f) => ({ loop: true, ground: { down: [32, 62] }, directions: { down: [{ f, t: 100 }] } });
  const asset = lpcPieceAsset('mini', {
    format: 'lpc-extended', version: 3, meta: {}, pieces: {},
    frames: { a: { layers: [] }, b: { layers: [] }, c: { layers: [] } },
    actions: { idle: one('a'), walk: one('b'), shoot: one('c') },
  }, ['shoot']);
  AdobeAnimRegistry.register('mini', asset);
  // As the workers get it.
  AdobeAnimRegistry.deserialize(AdobeAnimRegistry.serialize());
}

test('play() of an action left out warns once by its name and keeps the action that plays', () => {
  for (const C of [Transform, LpcAnimComponent]) C.initializeArrays(new SharedArrayBuffer(C.getBufferSize(N)), N);
  Time.bind(new SharedArrayBuffer(CLOCK_BYTES));
  Time._setSimNow(1000);
  registerMini();
  resetWarnOnce();
  const warn = console.warn;
  const said = [];
  console.warn = (m) => said.push(m);
  try {
    LpcAnimComponent.active[1] = 1;
    LpcAnimComponent.setAsset(1, 'mini', 'walk', 'down');
    const walk = LpcAnimComponent.clipId[1];
    LpcAnimComponent.play(1, 'shoot');
    LpcAnimComponent.play(1, 'shoot', 'down');
    assert.equal(said.length, 1, said.join('\n'));
    assert.match(said[0], /'shoot'/);
    assert.match(said[0], /excludedActions/);
    assert.equal(LpcAnimComponent.clipId[1], walk, 'still walking');
    // An action the file never had: no word (as before).
    LpcAnimComponent.play(1, 'dance');
    assert.equal(said.length, 1);
  } finally {
    console.warn = warn;
  }
});
