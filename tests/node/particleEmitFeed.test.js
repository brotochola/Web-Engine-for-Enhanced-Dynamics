// E-589: an emit works out once whether a layer its particles join keeps a feed list (SUB_FEEDS), and only then calls
// syncParticleFeed for each particle. The particles of an emit into such a layer must still all be in its list, an
// emit into layers without one must leave every list as it was, and the particle worker's return takes them out again.
import test from 'node:test';
import assert from 'node:assert/strict';

import { ParticleComponent } from '../../src/components/particleComponent.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { Layer } from '../../src/core/layer.js';
import { LAYER_DENSITY_SOURCE } from '../../src/util/configDefaults.js';
import { particleFeedCount } from '../../src/util/layerFeed.js';
import { seededRandom } from '../../src/util/utils.js';

const POOL = 64;

function setup() {
  Layer.reset();
  Layer.initializeFromConfig(
    {
      oil: { shader: { fragment: 'f', densitySource: LAYER_DENSITY_SOURCE.LIQUID_FUN, maxParticles: POOL } },
      fx: { zIndex: 5 },
    },
    { decals: {}, castedShadows: {}, entities: {}, lighting: {} },
    true,
  );
  ParticleComponent.initializeArrays(new SharedArrayBuffer(ParticleComponent.getBufferSize(POOL)), POOL);
  ParticleComponent.particleCount = POOL;
  ParticleEmitter.reset();
  ParticleEmitter.initialize(POOL);
  ParticleEmitter.initializeFreeList(new SharedArrayBuffer(POOL * 2), new SharedArrayBuffer(8));
  ParticleEmitter.resetFreeListInterleaved(1);
  globalThis.rng = seededRandom(589, 'feed');
}

test('an emit into a layer with a feed list puts every particle in it; one into layers without leaves the lists', () => {
  setup();
  const oil = Layer.getId('oil');
  const fx = Layer.getId('fx');
  const entities = Layer.getId('entities');
  assert.ok(Layer._particleFeedIndices[oil], 'the density layer keeps a feed list');
  assert.ok(!Layer._particleFeedIndices[fx] && !Layer._particleFeedIndices[entities], 'fx and entities keep none');

  const counts = () => [oil, fx, entities].map((id) => particleFeedCount(id) | 0);
  assert.deepEqual(counts(), [0, 0, 0]);
  // The entities layer (no layer given), a layer without a list, and both together: no list changes.
  ParticleEmitter.emitFlat({ count: 5, x: 0, y: 0 });
  ParticleEmitter.emitFlat({ count: 4, x: 0, y: 0, layer: 'fx' });
  assert.deepEqual(counts(), [0, 0, 0]);

  // Into oil alone, and into oil with fx (one layer of two keeps a list), from a preset as well.
  ParticleEmitter.emitFlat({ count: 3, x: 0, y: 0, layer: 'oil' });
  const both = ParticleEmitter.defineFlat({ count: 2, x: 0, y: 0, layers: ['fx', 'oil'] });
  ParticleEmitter.emitPreset(both);
  assert.deepEqual(counts(), [5, 0, 0]);

  // Each oil particle is in the list once; the particle worker's return takes them out.
  const pc = ParticleComponent;
  const inOil = [];
  for (let i = 0; i < POOL; i++) if (pc.active[i] && pc.layerMask[i] & (1 << oil)) inOil.push(i);
  assert.equal(inOil.length, 5);
  for (const i of inOil) {
    pc.active[i] = 0;
    ParticleEmitter.returnToPool(i);
  }
  assert.deepEqual(counts(), [0, 0, 0]);
});
