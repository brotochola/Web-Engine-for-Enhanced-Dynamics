/**
 * N-475: a render target the renderer makes again leaves every bind group that holds it first. Pixi's BindGroup warns
 * ("a 'textureSource' was destroyed while still bound to a shader") when a source it holds is destroyed, and empties the
 * slot: a draw before it is set again has nothing there. On the real Pixi worker (workerHarness), its renderer not booted.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { RENDER_VIEW } from '../../src/render/renderViews.js';
import { Container, DOMAdapter, GlProgram, Shader, Texture, WebWorkerAdapter } from '../../src/vendor/pixi.min.js';
import { cloneWorker, loadWorker } from '../bench/workerHarness.mjs';

// GlProgram probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.OffscreenCanvas ??= class {
  getContext() {
    return null;
  }
};

const shared = await loadWorker('pixiWorker.js', 'pixiRenderer');
DOMAdapter.set(WebWorkerAdapter);

/** The warnings Pixi logs while `fn` runs. */
function pixiWarnings(fn) {
  const seen = [];
  const warn = console.warn;
  console.warn = (...args) => {
    const text = args.join(' ');
    if (text.includes('PixiJS')) seen.push(text);
    else warn(...args);
  };
  try {
    fn();
  } finally {
    console.warn = warn;
  }
  return seen;
}

test('the sun map made again (a refit as the sun moves, a resize): the light pass holds the new one before the old goes', () => {
  const px = cloneWorker(shared);
  const lightPass = new Shader({
    glProgram: GlProgram.from({ vertex: 'void main() {}', fragment: 'void main() { /* n475 light */ }', name: 'n475-light' }),
    resources: { uSunMap: Texture.EMPTY.source },
  });
  px.lighting.lightingShader = lightPass;
  px.sunMapRT = null;
  // DBG-5: the sun map's render view shows it too.
  px.pixiApp = { stage: new Container() };
  px._renderViewMesh = null;
  let first = null;
  let view = null;
  const warnings = pixiWarnings(() => {
    px.shadowMaps.createSunMap(64, 32);
    first = px.sunMapRT.source;
    assert.equal(lightPass.resources.uSunMap, first);
    px._setRenderView(RENDER_VIEW.SUN_MAP, 1);
    px._syncRenderView();
    view = px._renderViewMesh.shader.resources;
    assert.equal(view.uTex, first);
    px.shadowMaps.createSunMap(80, 48);
  });
  assert.deepEqual(warnings, []);
  assert.equal(first.destroyed, true, 'the old map is destroyed');
  assert.equal(lightPass.resources.uSunMap, px.sunMapRT.source);
  assert.equal(px.sunMapRT.source.destroyed, false);
  px._syncRenderView();
  assert.equal(view.uTex, px.sunMapRT.source, 'the next present shows the new map');
});
