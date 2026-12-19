/**
 * F11: a spawn's fresh component rows, moved out of GameObject._spawnAt as they were. Each component the entity's class
 * has gets its spawn defaults in slot i, in the order _spawnAt wrote them (a pooled slot keeps nothing of its last
 * entity): typed-array writes through the component statics, and no allocation.
 */

import { Transform as TransformImport, hasParent } from '../components/transform.js';
import { RigidBody } from '../components/rigidBody.js';
import { Collider } from '../components/collider.js';
import { SpriteRenderer, DEFAULT_ANIMATION_SPEED, DEFAULT_ANIMATION_RATE } from '../components/spriteRenderer.js';
import { MeshRenderer, MESH_NO_TEXTURE } from '../components/meshRenderer.js';
import { AdobeAnimComponent } from '../components/adobeAnimComponent.js';
import { LpcAnimComponent } from '../components/lpcAnimComponent.js';
import { LightEmitter } from '../components/lightEmitter.js';
import { ShadowCaster, resetCasterWall } from '../components/shadowCaster.js';
import { VolumeShadowCaster } from '../components/volumeShadowCaster.js';
import { FlashComponent } from '../components/flashComponent.js';
import { DirectionalSprite } from '../components/directionalSprite.js';
import { resetFacing } from './facingCore.js';
import { syncColliderFeed } from '../util/layerFeed.js';
import { Grid } from './grid.js';
import { MeshGeometry } from './meshGeometry.js';
import { ShapeType } from '../util/configDefaults.js';
import { clockNow } from '../util/animationClock.js';

// As in gameObject.js (E-474): Transform's hot reads as a module const, not an import.
const Transform = TransformImport;

/**
 * Slot i's rows for a new entity whose class has the components `has` says (its instance's _hasComponents, or the
 * class's plan): physics's first, then Transform (inactive until _spawnAt activates it), the collider, the light, the
 * shadow caster, the flash, the mesh, the sprite and its directions, the piece characters.
 */
export function resetSpawnRows(i, has) {
  if (has.RigidBody) resetRigidBodyRow(i);
  resetTransformRow(i);
  if (has.Collider) resetColliderRow(i);
  // The list its last entity had (a light's are its walls) stands until the spatial worker searches for this one.
  if (has.Collider || has.LightEmitter) Grid._clearNeighbors(i);
  if (has.LightEmitter) {
    LightEmitter.active[i] = 1;
    resetLightEmitterRow(i);
  }
  if (has.ShadowCaster) resetShadowCasterRow(i, has.MeshRenderer === true);
  if (has.FlashComponent) resetFlashRow(i);
  if (has.MeshRenderer) resetMeshRendererRow(i);
  if (has.SpriteRenderer) resetSpriteRendererRow(i);
  // DX-DIRSPRITE: after the sprite's reset, which turned its rotation back on.
  if (has.DirectionalSprite) DirectionalSprite.resetRow(i);
  if (has.adobeAnimComponent) resetAdobeAnimRow(i);
  // DX-GPUANIM phase 5: a .lpc character, no action yet (setAsset and play start it).
  if (has.lpcAnimComponent) resetLpcAnimRow(i);
}

/** A LightEmitter row's defaults (spawn and despawn): no light until its radius is set, brightness 1, no glow. */
export function resetLightEmitterRow(i) {
  LightEmitter.color[i] = 0xffffff;
  LightEmitter.radius[i] = 0;
  LightEmitter.brightness[i] = 1;
  LightEmitter.elevation[i] = 0;
  LightEmitter.glow[i] = 0;
  LightEmitter.glowRadius[i] = 0;
  LightEmitter.glowOffsetY[i] = 0;
  LightEmitter.glowLayerId[i] = 0;
  LightEmitter.offsetX[i] = 0;
  LightEmitter.offsetY[i] = 0;
  LightEmitter.castShadows[i] = 1;
  LightEmitter.shadowRange[i] = 0;
  LightEmitter.resetCone(i);
}

function resetRigidBodyRow(i) {
  RigidBody.active[i] = 1;
  RigidBody.static[i] = 0;
  RigidBody.kinematic[i] = 0;
  RigidBody.ax[i] = 0;
  RigidBody.ay[i] = 0;
  // vx, vy, angularVelocity, sleeping and speed are views of Box2D's heap (bindBox2dHotFields): without physics
  // they are not bound, and a spawn that wrote them threw, so a scene with physics off could not spawn a RigidBody
  // type (speed is then zeros of each worker's own, which nothing writes).
  if (RigidBody.vx) {
    RigidBody.vx[i] = 0;
    RigidBody.vy[i] = 0;
    RigidBody.angularVelocity[i] = 0;
    // Reset sleeping state (entity must start awake for physics to work)
    RigidBody.sleeping[i] = 0;
    // E-353: Box2D writes it from the body's velocities once physics makes the body; until then 0, not the speed
    // of the slot's last body. (Bound with vx by bindBox2dHotFields; a harness may bind the velocities alone.)
    const speed = RigidBody.speed;
    if (speed) speed[i] = 0;
  }
  RigidBody.angularAccel[i] = 0;
  RigidBody.mass[i] = 0;
  RigidBody.clearMassByHand(i);
  RigidBody.invMass[i] = 0;
  RigidBody.inertia[i] = 0;
  RigidBody.invInertia[i] = 0;
  RigidBody.linearDamping[i] = 0;
  RigidBody.angularDamping[i] = 0;
  RigidBody.fixedRotation[i] = 0;
  RigidBody.sleepThreshold[i] = 0;
}

function resetTransformRow(i) {
  // Transform is always present. Stay inactive until geometry exists so
  // physics cannot createBody on Box 0×0 mid-onSpawned.
  Transform.active[i] = 0;
  Transform.x[i] = 0;
  Transform.y[i] = 0;
  Transform.rotation[i] = 0;
  if (Transform.rotC) Transform.rotC[i] = 1;
  if (Transform.rotS) Transform.rotS[i] = 0;
  // DX-PARENT: no parent and no offset from the slot's last entity (its despawn unlinked it).
  if (hasParent(i)) Transform.clearLink(i);
  Transform.localX[i] = 0;
  Transform.localY[i] = 0;
  Transform.localRotation[i] = 0;
  Transform.z[i] = 0;
  Transform.localZ[i] = 0;
}

function resetColliderRow(i) {
  Collider.active[i] = 1;
  Collider.shapeType[i] = ShapeType.Box;
  Collider.offsetX[i] = 0;
  Collider.offsetY[i] = 0;
  Collider.radius[i] = 0;
  Collider.width[i] = 0;
  Collider.height[i] = 0;
  Collider.isTrigger[i] = 0;
  Collider.collisionLayer[i] = 0;
  Collider.collisionMask[i] = 0xFFFFFFFF;
  Collider.collisionGroupIndex[i] = 0;
  Collider.friction[i] = 0;
  Collider.restitution[i] = 0;
  Collider.enableHitEvents[i] = 0;
  Collider.visualRange[i] = 0;
  Collider.polyCount[i] = 0;
  Collider.polyCentroidX[i] = 0;
  Collider.polyCentroidY[i] = 0;
  if (Collider.layerMask) {
    const old = Collider.layerMask[i] | 0;
    Collider.layerMask[i] = 0;
    if (old) syncColliderFeed(i, old, 0);
  }
  if (Collider.feedBits) Collider.feedBits[i] = 0;
  if (Collider.fixtureCount) Collider.fixtureCount[i] = 0;
}

/** `hasMesh`: the entity has a MeshRenderer of its own (its volume's row is its own then). */
function resetShadowCasterRow(i, hasMesh) {
  ShadowCaster.active[i] = 1;
  ShadowCaster.heightMultiplier[i] = 1; // Default: normal shadow (0 = no shadow)
  if (ShadowCaster.textureId) ShadowCaster.textureId[i] = 0;
  // DX-CASTER: its sheet's way for every light, facing the light, taking all of it out.
  if (ShadowCaster.sunKind) {
    ShadowCaster.sunKind[i] = 0;
    ShadowCaster.lampKind[i] = 0;
    ShadowCaster.orient[i] = 0;
    ShadowCaster.opacity[i] = 1;
  }
  // The measured base and the asset's own self-shadow.
  if (ShadowCaster.baseRadius) {
    ShadowCaster.baseRadius[i] = 0;
    ShadowCaster.selfShadow[i] = 0;
  }
  // DX-LATHE: a full lathe, should it be set one.
  if (ShadowCaster.latheAlphaCut) ShadowCaster.latheAlphaCut[i] = 0;
  // setSprite's view: auto for every light.
  if (ShadowCaster.view) ShadowCaster.view[i] = 0;
  // No volume (shadowCaster.setBox) and no wall (setWall) from the slot's last entity: the despawn freed its mesh.
  VolumeShadowCaster.resetRow(i, hasMesh);
  resetCasterWall(i);
}

function resetFlashRow(i) {
  FlashComponent.active[i] = 1;
  FlashComponent.lifespan[i] = 0;
  FlashComponent.currentLife[i] = 0;
  FlashComponent.initialRadius[i] = 0;
  FlashComponent.initialGlow[i] = 0;
}

function resetMeshRendererRow(i) {
  MeshGeometry.clearEntity(i);
  MeshRenderer.active[i] = 0;
  MeshRenderer.tint[i] = 0xffffff;
  MeshRenderer.alpha[i] = 1;
  MeshRenderer.renderVisible[i] = 1;
  MeshRenderer.layerMask[i] = 0;
  MeshRenderer.textureId[i] = MESH_NO_TEXTURE;
  MeshRenderer.tileMode[i] = 0;
  MeshRenderer.repeatX[i] = 0;
  MeshRenderer.repeatY[i] = 0;
  MeshRenderer.tileOffsetU[i] = 0;
  MeshRenderer.tileOffsetV[i] = 0;
  MeshRenderer.visualOutset[i] = 0;
  MeshRenderer.renderDirty[i] = 1;
  if (MeshRenderer.paintEpoch) {
    MeshRenderer.paintEpoch[0] = (MeshRenderer.paintEpoch[0] + 1) >>> 0;
  }
}

function resetSpriteRendererRow(i) {
  SpriteRenderer.active[i] = 1;
  SpriteRenderer.tint[i] = 0xffffff;
  SpriteRenderer.baseTint[i] = 0xffffff;
  SpriteRenderer.alpha[i] = 1.0;
  SpriteRenderer.scaleX[i] = 1;
  SpriteRenderer.scaleY[i] = 1;
  SpriteRenderer.flip[i] = 0;
  SpriteRenderer.boundsHalfW[i] = 0;
  SpriteRenderer.boundsHalfH[i] = 0;
  SpriteRenderer.anchorX[i] = 0.5;
  SpriteRenderer.anchorY[i] = 1.0;
  SpriteRenderer.inheritTransformRotation[i] = 1;
  SpriteRenderer.spriteRotC[i] = 1;
  SpriteRenderer.spriteRotS[i] = 0;
  SpriteRenderer.repeatX[i] = 0;
  SpriteRenderer.repeatY[i] = 0;
  SpriteRenderer.tileMode[i] = 0;
  SpriteRenderer.tileOffsetU[i] = 0;
  SpriteRenderer.tileOffsetV[i] = 0;
  // Invisible until setSprite (avoids sheetId=0 / anim=65535 in queue with stale lastTexture).
  SpriteRenderer.renderVisible[i] = 0;
  SpriteRenderer.animationState[i] = -1;
  SpriteRenderer.spritesheetId[i] = 0;
  SpriteRenderer.isAnimated[i] = 0; // N-490: no last owner's still (SPRITE_STILL)
  SpriteRenderer.loop[i] = 1; // Default: animations loop
  SpriteRenderer.animationSpeed[i] = DEFAULT_ANIMATION_SPEED;
  // DX-GPUANIM: its clock starts at the spawn, at the default speed's rate (a pooled slot keeps no last owner's frame).
  SpriteRenderer.animationRate[i] = DEFAULT_ANIMATION_RATE;
  SpriteRenderer.animationStart[i] = clockNow();
  SpriteRenderer.animationEndSeen[i] = 0;
  SpriteRenderer.renderDirty[i] = 1;
  SpriteRenderer.keyedDirty[i] = 1;
  SpriteRenderer.layerMask[i] = 0;
  // DX-GBUF: normals, surface and emissive back to their defaults (a pooled slot keeps no last owner's glow).
  SpriteRenderer.resetGbufRow(i);
}

function resetAdobeAnimRow(i) {
  AdobeAnimComponent.active[i] = 1;
  AdobeAnimComponent.assetId[i] = 0;
  AdobeAnimComponent.clipId[i] = 0;
  AdobeAnimComponent.playbackRate[i] = 1;
  AdobeAnimComponent.loop[i] = 1;
  AdobeAnimComponent.playing[i] = 1;
  // DX-GPUANIM: no clip, no clock yet (setAsset and play start it); no end told.
  AdobeAnimComponent.animationStart[i] = 0;
  AdobeAnimComponent.animationRate[i] = 0;
  AdobeAnimComponent.animationEndSeen[i] = 0;
  AdobeAnimComponent.scaleX[i] = 1;
  AdobeAnimComponent.scaleY[i] = 1;
  AdobeAnimComponent.flip[i] = 0;
  AdobeAnimComponent.anchorX[i] = 0;
  AdobeAnimComponent.anchorY[i] = 0;
  AdobeAnimComponent.anchorIsOrigin[i] = 3;
  AdobeAnimComponent.rotC[i] = 1;
  AdobeAnimComponent.rotS[i] = 0;
  AdobeAnimComponent.alpha[i] = 1;
  AdobeAnimComponent.tint[i] = 0xffffff;
  AdobeAnimComponent.layerMask[i] = 0;
  AdobeAnimComponent.renderVisible[i] = 1;
  AdobeAnimComponent.boundsHalfW[i] = 0;
  AdobeAnimComponent.boundsHalfH[i] = 0;
  AdobeAnimComponent.screenX[i] = 0;
  AdobeAnimComponent.screenY[i] = 0;
}

function resetLpcAnimRow(i) {
  const L = LpcAnimComponent;
  L.active[i] = 1;
  L.assetId[i] = 0;
  L.clipId[i] = 0;
  L.actionId[i] = 0xffff;
  // DX-LPCFACING: facing the camera, no direction drawn yet (setAsset draws it).
  resetFacing(L, i);
  L.playbackRate[i] = 1;
  L.loop[i] = 1;
  L.playing[i] = 1;
  L.animationStart[i] = 0;
  L.animationRate[i] = 0;
  L.animationEndSeen[i] = 0;
  L.scaleX[i] = 1;
  L.scaleY[i] = 1;
  L.flip[i] = 0;
  L.anchorX[i] = 0;
  L.anchorY[i] = 0;
  L.rotC[i] = 1;
  L.rotS[i] = 0;
  L.alpha[i] = 1;
  L.tint[i] = 0xffffff;
  L.layerMask[i] = 0;
  L.renderVisible[i] = 1;
  L.boundsHalfW[i] = 0;
  L.boundsHalfH[i] = 0;
  L.screenX[i] = 0;
  L.screenY[i] = 0;
}
