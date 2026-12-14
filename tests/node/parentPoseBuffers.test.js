// DX-GPUDECO (GPU_DECORATIONS_PLAN.md contract C2 and decision 4): the scene makes the parents' pose lists, one per
// render-queue buffer, sized for every entity that can hold a decoration; and a scene with decorations draws its
// entities' batch keyed (the decorations are merged into that batch's stream), a scene with no sprite class included.
import test from 'node:test';
import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { Collider } from '../../src/components/collider.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Query } from '../../src/core/query.js';
import { GameObject } from '../../src/core/gameObject.js';
import { WASM_DEFAULTS } from '../../src/util/configDefaults.js';
import { bindParentPoseList } from '../../src/util/parentPoseList.js';
import { createSceneSharedBuffers, staticsRowsNeeded } from '../../src/util/sceneSharedBuffers.js';

class Sprite extends GameObject {}
Sprite.components = [Collider, SpriteRenderer];
class Plain extends GameObject {}
Plain.components = [Collider];

function buildScene({ sprites = true, entities = 300, decorations = 0, attached = 0, pack = 'pixi' } = {}) {
  const previousLog = console.log;
  const previousWarn = console.warn;
  console.log = () => {};
  console.warn = () => {};
  try {
    Query.reset();
    const C = sprites ? Sprite : Plain;
    const scene = {
      totalEntityCount: entities,
      nextComponentId: 4,
      registeredClasses: [{ class: C, count: entities, startIndex: 0, entityType: 0, components: [Transform, ...C.components] }],
      componentPools: {
        Transform: { ComponentClass: Transform },
        Collider: { ComponentClass: Collider },
        ...(sprites ? { SpriteRenderer: { ComponentClass: SpriteRenderer } } : {}),
      },
      config: {
        worldWidth: 2000,
        worldHeight: 1000,
        canvasWidth: 800,
        canvasHeight: 600,
        particle: { maxParticlesPerThread: 0 },
        decoration: { maxDecorations: decorations, maxAttachedDecorationsPerEntity: attached },
        bullet: { maxBullets: 0 },
        physics: { enabled: false, maxJoints: 0 },
        spatial: { cellSize: 100, maxNeighbors: 32, maxEntitiesPerCell: 64, rowsPerBlock: 2, numberOfSpatialWorkers: 2 },
        lighting: { enabled: false, maxLights: 10, shadows: false, maxFlashes: 0 },
        logic: { staggeredUpdates: false },
        debug: { maxDebugDrawEntries: 1 },
        navigation: { enabled: false },
        renderer: { maxVisibleRenderables: 100 },
        preRender: { packGpuSprites: pack },
        layers: {},
        wasm: { ...WASM_DEFAULTS },
      },
      buffers: { componentData: {} },
      views: {},
      camera: { zoom: 1, x: 0, y: 0 },
      inputBufferSize: 1,
      keyMap: {},
      updateKeyboardBuffer() {},
      preInitializeEntityTypeArrays() {},
      constructor: { queries: [] },
    };
    createSceneSharedBuffers(scene);
    return scene;
  } finally {
    console.log = previousLog;
    console.warn = previousWarn;
  }
}

test('a list per queue buffer, for no more parents than entities or decorations', () => {
  const many = buildScene({ decorations: 1000, attached: 4 });
  assert.equal(many.buffers.parentPoseCapacity, 300, 'every entity may be a parent');
  assert.equal(many.buffers.parentPoseLists.length, 2);
  for (const sab of many.buffers.parentPoseLists) {
    const list = bindParentPoseList(sab, many.buffers.parentPoseCapacity);
    assert.equal(list.count[0], 0, 'empty until pre-render writes it');
    assert.equal(list.entity.length, 300);
  }
  const few = buildScene({ decorations: 40, attached: 4 });
  assert.equal(few.buffers.parentPoseCapacity, 40, 'a parent holds one decoration at least');
  const none = buildScene({ decorations: 40, attached: 0 });
  assert.equal(none.buffers.parentPoseCapacity, 0, 'nothing attaches');
  assert.equal(none.buffers.parentPoseLists, null);
  assert.equal(buildScene({ decorations: 0, attached: 4 }).buffers.parentPoseLists, null, 'no decorations');
});

test('decorations and no sprite class: the entities\' batch draws keyed, with the decorations\' keys', () => {
  const scene = buildScene({ sprites: false, decorations: 64, attached: 2 });
  const layout = scene.renderQueueMemory.layout;
  assert.ok(layout.pixiKeyRows > 0, 'keyed frames');
  assert.ok(layout.pixiKeyHeaderByte >= 0);
  assert.equal(layout.emit.keyedDecorations, 64, 'a key for every decoration slot');
  assert.equal(layout.pixiKeyBase, 300 + 64, 'the entities\', then the decorations\'');
  assert.ok(staticsRowsNeeded(scene) > 0, 'the GPU is asked for their statics rows');

  const bare = buildScene({ sprites: false, decorations: 0 });
  assert.equal(bare.renderQueueMemory.layout.pixiKeyRows, 0, 'neither sprites nor decorations: no keyed frames');
  assert.equal(staticsRowsNeeded(bare), 0);
  const sprites = buildScene({ decorations: 64, attached: 2 });
  assert.equal(sprites.renderQueueMemory.layout.emit.keyedDecorations, 64, 'with sprites, as before');
});
