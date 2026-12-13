// SST-9: the engine's module state of one scene, put back as a realm that never ran a scene has it. The page calls it
// when a scene ends (sceneSharedBuffers.js teardownSceneSharedState, after it cleared the scene's shared flags), and a
// worker kept for the next scene calls it in its reset (AbstractWorker._resetForNextScene): both realms evaluate the
// same modules, and every class static, registry and binding a scene set goes here. It writes no shared memory: the
// page clears what the scene's memories hold, and a kept worker's old memories go with the old scene.
import { resetSpriteLookups } from '../components/spriteRenderer.js';
import { clearEntityTypes } from '../core/entityTypes.js';
import { GameObject } from '../core/gameObject.js';
import { Transform } from '../components/transform.js';
import { RigidBody } from '../components/rigidBody.js';
import { Collider } from '../components/collider.js';
import { SpriteRenderer } from '../components/spriteRenderer.js';
import { MeshRenderer } from '../components/meshRenderer.js';
import { AdobeAnimComponent } from '../components/adobeAnimComponent.js';
import { LpcAnimComponent } from '../components/lpcAnimComponent.js';
import { DecorationComponent } from '../components/decorationComponent.js';
import { BulletComponent } from '../components/bulletComponent.js';
import { DecorationPool } from '../core/decorationPool.js';
import { BulletPool } from '../core/bulletPool.js';
import { ShadowCaster } from '../components/shadowCaster.js';
import { VolumeShadowCaster } from '../components/volumeShadowCaster.js';
import { DirectionalSprite } from '../components/directionalSprite.js';
import { FlashComponent } from '../components/flashComponent.js';
import { LightEmitter } from '../components/lightEmitter.js';
import { LightOccluder } from '../components/lightOccluder.js';
import { SpriteSheetRegistry } from '../core/spriteSheetRegistry.js';
import { AdobeAnimRegistry } from '../core/adobeAnimRegistry.js';
import { Mouse } from '../core/mouse.js';
import { Gamepad } from '../core/gamepad.js';
import Keyboard from '../core/keyboard.js';
import { Flash } from '../core/flash.js';
import { Camera } from '../core/camera.js';
import { Time } from '../core/timeScale.js';
import { GpuParticles } from '../core/gpuParticles.js';
import { Tween } from '../core/tween.js';
import { Sun } from '../core/sun.js';
import { Layer } from '../core/layer.js';
import { TileMap } from '../core/tileMap.js';
import { NavGrid } from '../core/navGrid.js';
import { Grid } from '../core/grid.js';
import { Ray } from '../core/ray.js';
import { LiquidFun } from '../core/liquidFun.js';
import { Joint } from '../core/joint.js';
import { ColliderFixture } from '../core/colliderFixture.js';
import { SharedResource } from '../core/sharedResource.js';
import { customWorkerRoutes } from '../core/customWorkerRoutes.js';
import { Decal } from '../core/decal.js';
import { Messages } from '../core/messages.js';
import { bindBodySyncBuffers } from '../box2d/box2dBodySync.js';
import { bindCommandRing } from '../box2d/box2dCommandRing.js';
import { bindQueryAabbSab } from '../box2d/box2dQueryAabb.js';
import { bindOverlapCircleSab } from '../box2d/box2dOverlapCircle.js';
import { bindRayCastSab } from '../box2d/box2dRayCast.js';
import { bindCastRayAllSab } from '../box2d/box2dCastRayAll.js';
import { bindLiquidFunQuerySab } from '../box2d/liquidFunQuery.js';
import { bindLiquidFunExtractSab } from '../box2d/liquidFunExtract.js';
import { bindLiquidFunUserDataListSab } from '../box2d/liquidFunUserDataList.js';
import { bindMovedBodies } from '../box2d/box2dMovedBodies.js';
import { bindStaticSceneryGen, bindStaticTypes } from '../core/staticScenery.js';
import { bindSpawnCommandRing } from './spawnCommandRing.js';
import { unbindPoolExhaustion } from './poolExhaustion.js';
import { bindEntityIdWidth } from './entityIdWidth.js';

/**
 * The engine's module state of the scene that ends, cleared.
 * @param {Function[]} entityClasses the scene's entity classes (its registered types)
 * @param {Function[]} componentClasses the component classes its pools used
 * @param {object|null} rng the scene's seeded generator: globalThis.rng is cleared when it is that one
 */
export function resetEngineModules(entityClasses, componentClasses, rng) {
  GpuParticles.reset();
  Keyboard.initialize(null, null);

  // A game's component class outlives the scene; its id does not: the next scene numbers its own from 0.
  for (const C of componentClasses) C.componentId = null;

  for (const EntityClass of entityClasses) {
    if (EntityClass.instances) EntityClass.instances = [];
    EntityClass.poolSize = 0;
    EntityClass.freeList = null;
    EntityClass.freeListTop = null;
    EntityClass._activeList = null;
    EntityClass.entityIndices = null;
    EntityClass.startIndex = undefined;
    EntityClass.endIndex = undefined;
    EntityClass.entityType = undefined;
    if (EntityClass.sharedBuffer !== undefined) EntityClass.sharedBuffer = null;
  }

  GameObject.classByType.length = 0;
  clearEntityTypes();

  Mouse.reset();
  if (Flash.instances) Flash.instances = [];
  if (rng && globalThis.rng === rng) globalThis.rng = null;

  bindSpawnCommandRing(null);
  bindEntityIdWidth(16);
  GameObject.activeEntitiesData = null;
  GameObject.forceProcessOnLogicWorker = null;
  Messages.pins = null;
  GameObject.entityTypeHasForcedLogicWorker = null;
  GameObject.entityTypeForcedLogicWorkerCount = null;
  bindBodySyncBuffers(null);
  bindCommandRing(null); // it holds Transform.life
  bindStaticSceneryGen(null);
  // Box2D's query and event memories ('box2dReady'): a next scene without physics binds none of its own.
  bindQueryAabbSab(null);
  bindOverlapCircleSab(null);
  bindRayCastSab(null);
  bindCastRayAllSab(null);
  bindLiquidFunQuerySab(null);
  bindLiquidFunExtractSab(null);
  bindLiquidFunUserDataListSab(null);
  bindMovedBodies(null);
  bindStaticTypes(null);
  GameObject.instances = [];
  resetSpriteLookups();

  Sun.unbind();

  Camera._reset();
  Time.unbind();
  Tween.unbind();
  unbindPoolExhaustion();
  Messages.unbind();
  customWorkerRoutes.unbind();
  Mouse._data = null;
  Gamepad.initialize(null);
  Ray.debugFlags = null;
  Ray.debugBuffer = null;
  NavGrid.reset();
  Grid.reset();
  Joint.reset();
  ColliderFixture.reset();
  TileMap.reset();
  Decal.bindStampRing(null);
  Decal.bindStampApply(null);
  Decal.bindAtlas(null);
  LiquidFun.unbindSabs();
  DecorationPool.reset();
  BulletPool.reset();
  // Releases the _postToRenderer closure (would otherwise retain the terminated renderer Worker), resolves pending
  // background promises, and drops SAB-backed config/uniform views from the previous scene.
  Layer.reset();
  SharedResource.resetAll();
  SpriteSheetRegistry.clearForSceneUnload();
  AdobeAnimRegistry.clearForSceneUnload();

  // N-75: the components' views go with the scene. Transform's pose, RigidBody and the neighbour rows view Box2D's
  // memory (the engine block), the rest the scene's other memories, so a page that destroys the engine keeps none
  // of them alive. The next scene binds its own (scene.js clears the views of a component it does not pool).
  for (const C of [Transform, RigidBody, Collider, SpriteRenderer, MeshRenderer, AdobeAnimComponent, LpcAnimComponent,
    DecorationComponent, BulletComponent, ShadowCaster, VolumeShadowCaster, DirectionalSprite, FlashComponent, LightEmitter, LightOccluder]) {
    C.clearArrays();
  }
  GameObject.neighborData = null;
}
