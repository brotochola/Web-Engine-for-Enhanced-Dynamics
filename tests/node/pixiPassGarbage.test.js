import test from 'node:test';
import assert from 'node:assert/strict';

import { GlStateSystem as UpstreamGlStateSystem } from '../../node_modules/pixi.js/lib/rendering/renderers/gl/state/GlStateSystem.mjs';
import { GlMeshAdaptor as UpstreamGlMeshAdaptor } from '../../node_modules/pixi.js/lib/scene/mesh/gl/GlMeshAdaptor.mjs';
import { GlobalUniformSystem as UpstreamGlobalUniformSystem } from '../../node_modules/pixi.js/lib/rendering/renderers/shared/renderTarget/GlobalUniformSystem.mjs';
import { Container as UpstreamContainer } from '../../node_modules/pixi.js/lib/scene/container/Container.mjs';
import { updateRenderGroupTransforms as upstreamUpdateTransforms } from '../../node_modules/pixi.js/lib/scene/container/utils/updateRenderGroupTransforms.mjs';
import {
  Container, Geometry, GlMeshAdaptor, GlobalUniformSystem, GlStateSystem, Mesh, Texture, updateRenderGroupTransforms,
} from '../../src/vendor/pixi.min.js';

// N-158: the Pixi bundle's per-pass and per-draw paths without garbage (scripts/buildPixi.mjs). Each patched path must
// do what Pixi's own does, on the same input, in the same order.

/** A GL state system over a gl that records the calls the state checks make. */
function stateSystem(Class, calls) {
  const system = Object.create(Class.prototype);
  system.checks = [];
  system.map = [];
  system.stateId = 0;
  system.blendMode = 'none';
  system.polygonOffset = 0;
  system._blendEq = false;
  system.gl = { BLEND: 1, POLYGON_OFFSET_FILL: 2, enable() {}, disable() {}, blendFunc: () => calls.push('blendFunc'), polygonOffset: () => calls.push('polygonOffset') };
  system.blendModesMap = { normal: [1, 2], add: [1, 1] };
  return system;
}

test('the GL state system runs the checks Pixi\'s runs, through blending and polygon offset turned on and off', () => {
  const run = (Class) => {
    const calls = [];
    const system = stateSystem(Class, calls);
    const steps = [['setBlend', true], ['setOffset', true], ['setBlend', false], ['setBlend', true], ['setOffset', false],
      ['setOffset', true], ['setBlend', false], ['setOffset', false], ['setBlend', true]];
    const modes = ['normal', 'add'];
    steps.forEach(([method, on], k) => {
      system[method](on);
      // What set() runs after the state bits: every check, with the state's blend mode and offset.
      for (let i = 0; i < system.checks.length; i++) system.checks[i](system, { blendMode: modes[k & 1], polygonOffset: k });
      calls.push('|');
    });
    return { calls, checks: system.checks.length };
  };
  const ours = run(GlStateSystem);
  const theirs = run(UpstreamGlStateSystem);
  assert.deepEqual(ours.calls, theirs.calls);
  assert.ok(ours.checks <= 2, `the checks keep their slots (${ours.checks})`);
});

test('the WebGL mesh adaptor draws what Pixi\'s draws, through one options object that keeps nothing', () => {
  const draws = [];
  const seen = new Set();
  const renderer = {
    encoder: {
      draw(options) {
        seen.add(options);
        draws.push([options.geometry, options.shader, options.state]);
      },
    },
    globalUniforms: { bindGroup: 'global' },
  };
  const shader = { glProgram: {}, groups: {} };
  const meshPipe = { renderer, localUniformsBindGroup: 'local' };
  const meshes = [1, 2].map((k) => ({ _shader: shader, _geometry: `geometry${k}`, state: `state${k}` }));
  const ours = Object.create(GlMeshAdaptor.prototype);
  for (const mesh of meshes) ours.execute(meshPipe, mesh);
  const ourDraws = draws.splice(0);
  assert.equal(seen.size, 1, 'one options object');
  const [options] = seen;
  assert.deepEqual([options.geometry, options.shader, options.state], [null, null, null], 'it holds no mesh after the draw');
  const theirs = Object.create(UpstreamGlMeshAdaptor.prototype);
  for (const mesh of meshes) theirs.execute(meshPipe, mesh);
  assert.deepEqual(ourDraws, draws);
  assert.deepEqual(shader.groups, { 100: 'global', 101: 'local' });
});

test('a mesh whose geometry swaps back and forth hears the one it has, and lets both go when destroyed', () => {
  const listeners = (geometry) => geometry.listenerCount('update');
  const a = new Geometry({ attributes: { aPosition: [0, 0, 1, 0, 0, 1] } });
  const b = new Geometry({ attributes: { aPosition: [0, 0, 1, 0, 0, 1] } });
  const mesh = new Mesh({ geometry: a, texture: Texture.EMPTY });
  for (let k = 0; k < 5; k++) mesh.geometry = k % 2 === 0 ? b : a;
  assert.equal(mesh.geometry, b);
  assert.ok(listeners(a) === 1 && listeners(b) === 1, 'one listener on each, however many swaps');
  const ticks = mesh._didViewChangeTick;
  b.emit('update', b);
  assert.equal(mesh._didViewChangeTick, ticks + 1, 'an update of the geometry it has marks the view');
  const c = new Geometry({ attributes: { aPosition: [0, 0, 1, 0, 0, 1] } });
  mesh.geometry = c;
  assert.deepEqual([listeners(a), listeners(b), listeners(c)], [0, 1, 1], 'a third geometry lets the oldest go');
  mesh.destroy();
  assert.deepEqual([listeners(a), listeners(b), listeners(c)], [0, 0, 0], 'none left after destroy');
});

test('a render group\'s transforms update in Pixi\'s order, its children at every depth', () => {
  const build = (Ctor) => {
    const root = new Ctor({ isRenderGroup: true });
    const chain = [root];
    // Depths reached out of order: a deep child changes first, then shallower ones.
    let parent = root;
    for (let d = 0; d < 4; d++) {
      const child = new Ctor();
      parent.addChild(child);
      chain.push(child);
      parent = child;
    }
    return { root, chain };
  };
  const step = ({ root, chain }, update) => {
    update(root.renderGroup);
    for (const [k, i] of [[4, 0.5], [2, 1.25], [1, -3], [3, 7]]) {
      chain[k].x += i;
      chain[k].rotation += i / 10;
    }
    update(root.renderGroup);
    chain[1].scale.set(2, 0.5);
    chain[4].x -= 1;
    update(root.renderGroup);
    return chain.map((c) => [...c.relativeGroupTransform.toArray()].map((v) => Math.round(v * 1e9) / 1e9));
  };
  const ours = build(Container);
  const theirs = build(UpstreamContainer);
  assert.deepEqual(step(ours, updateRenderGroupTransforms), step(theirs, upstreamUpdateTransforms));
  const depths = ours.root.renderGroup._weedDepths;
  assert.deepEqual(depths, [...depths].sort((p, q) => p - q), 'the depths in ascending order');
});

test('the global uniforms\' reset gives back what Pixi\'s gives back and leaves its lists empty', () => {
  const run = (Class) => {
    const system = Object.create(Class.prototype);
    system._stackIndex = 3;
    system._uniformsPool = ['u0'];
    system._bindGroupPool = ['b0'];
    system._activeUniforms = ['u1', 'u2', 'u3'];
    system._activeBindGroups = ['b1', 'b2'];
    system.reset();
    return [system._stackIndex, system._uniformsPool, system._bindGroupPool, system._activeUniforms, system._activeBindGroups];
  };
  assert.deepEqual(run(GlobalUniformSystem), run(UpstreamGlobalUniformSystem));
});
