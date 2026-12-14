// GrabSystem.js - Main-thread mouse grab for entity types that list Grab
// One owner (one cursor). Logic workers must not run this — they partition ticks.

import { Mouse } from './mouse.js';
import { Transform } from '../components/transform.js';
import { RigidBody } from '../components/rigidBody.js';
import { Collider } from '../components/collider.js';
import { SpriteRenderer } from '../components/spriteRenderer.js';
import { pointInCollider } from '../util/colliderUtils.js';
import { GameObject } from './gameObject.js';
import { Camera } from './camera.js';
import { onSceneResetStatics } from '../util/sceneReset.js';

function isExplicitStatic(i) {
  return !!(RigidBody.active && RigidBody.active[i] && RigidBody.static[i]);
}

/** A dynamic body: a kinematic one (DX-KINEMATIC) keeps the velocity it is given, so it is not tossed. */
function isDynamicRigidBody(i) {
  return !!(RigidBody.active && RigidBody.active[i] && !RigidBody.static[i] && !RigidBody.kinematic[i]);
}

function pointInSprite(i, x, y) {
  if (!SpriteRenderer.active || !SpriteRenderer.active[i]) return false;
  const hw = SpriteRenderer.boundsHalfW ? SpriteRenderer.boundsHalfW[i] : 0;
  const hh = SpriteRenderer.boundsHalfH ? SpriteRenderer.boundsHalfH[i] : 0;
  if (!(hw > 0) && !(hh > 0)) return false;
  const dx = x - Transform.x[i];
  const dy = y - Transform.y[i];
  return dx <= hw && dx >= -hw && dy <= hh && dy >= -hh;
}

/**
 * Whether the cursor's floor point (x, y) hits entity i where it is drawn. DX-WORLD3D 1b: an entity z px of height up
 * draws z times heightScaleY higher, so the point moves down by that before the floor tests.
 */
function hitsGrabTarget(i, x, y) {
  const ly = y + Transform.z[i] * Camera._heightScaleY;
  if (Collider.active && Collider.active[i]) return pointInCollider(i, x, ly);
  return pointInSprite(i, x, ly);
}

export class GrabSystem {
  static _dragIdx = null;
  /** Transform.life of the grabbed entity: once it dies its slot may hold another one, which nobody grabbed. */
  static _dragLife = 0;
  static _dragOffX = 0;
  static _dragOffY = 0;
  static _prevMouseX = 0;
  static _prevMouseY = 0;
  static _tossVx = 0;
  static _tossVy = 0;
  static _tossOmega = 0;

  static reset() {
    this._dragIdx = null;
    this._dragOffX = 0;
    this._dragOffY = 0;
    this._prevMouseX = 0;
    this._prevMouseY = 0;
    this._tossVx = 0;
    this._tossVy = 0;
    this._tossOmega = 0;
  }

  /**
   * @param {import('./scene.js').Scene} scene
   * @param {number} [frameMs] - The frame's wall time: the toss is the hand's speed in px/s.
   */
  static update(scene, frameMs = 1000 / 60) {
    if (!scene) return;
    if (Mouse.isDebugToolActive && this._dragIdx == null) return;
    if (this._dragIdx == null && !scene._anyGrabType) return;

    // On the press: a button held since somewhere else does not grab what the cursor passes over.
    if (this._dragIdx == null && Mouse.isButton0Pressed && Mouse.isButton0Down) this._tryPick(scene);

    if (this._dragIdx == null) return;

    if (!Mouse.isButton0Down || !this._isDraggedAlive()) {
      this._release(scene);
      return;
    }

    this._hold(frameMs);
  }

  static _isDraggedAlive() {
    const i = this._dragIdx;
    return !!(Transform.active && Transform.active[i]) && Transform.life[i] === this._dragLife;
  }

  static _tryPick(scene) {
    const mx = Mouse.x;
    const my = Mouse.y;
    let bestDist = Infinity;
    let bestIdx = null;

    const grabByType = scene.grabByType;
    const registered = scene.registeredClasses;
    if (!grabByType || !registered) return;

    for (let t = 0; t < registered.length; t++) {
      if (!grabByType[t]) continue;
      const EntityClass = registered[t].class;
      if (!EntityClass || typeof EntityClass.getAllActive !== 'function') continue;
      const active = EntityClass.getAllActive();
      if (!active) continue;

      for (let n = 0; n < active.length; n++) {
        const i = active[n];
        if (!Transform.active[i]) continue;
        if (isExplicitStatic(i)) continue;
        if (!hitsGrabTarget(i, mx, my)) continue;
        const dx = Transform.x[i] - mx;
        // From where it is drawn, as the hit was tested: z raises it over its floor point.
        const dy = Transform.y[i] - Transform.z[i] * Camera._heightScaleY - my;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestDist) {
          bestDist = d2;
          bestIdx = i;
        }
      }
    }

    if (bestIdx == null) return;

    this._dragIdx = bestIdx;
    this._dragLife = Transform.life[bestIdx];
    this._dragOffX = Transform.x[bestIdx] - mx;
    this._dragOffY = Transform.y[bestIdx] - my;
    this._prevMouseX = mx;
    this._prevMouseY = my;
    this._tossVx = 0;
    this._tossVy = 0;
    this._tossOmega = 0;
  }

  static _hold(frameMs) {
    const i = this._dragIdx;
    const mx = Mouse.x;
    const my = Mouse.y;
    // The frame after resume() can be 0 ms long, or a little less.
    const framesPerSecond = 1000 / Math.max(frameMs, 2);
    this._tossVx = (mx - this._prevMouseX) * framesPerSecond;
    this._tossVy = (my - this._prevMouseY) * framesPerSecond;
    const rx = mx + this._dragOffX - Transform.x[i];
    const ry = my + this._dragOffY - Transform.y[i];
    this._tossOmega = ((rx * this._tossVy - ry * this._tossVx) * 0.00005) / 60;
    this._prevMouseX = mx;
    this._prevMouseY = my;

    const box = GameObject.get(i);
    box.setPosition(mx + this._dragOffX, my + this._dragOffY);
    if (isDynamicRigidBody(i)) {
      box.setVelocity(0, 0);
      box.angularVelocity = 0;
      RigidBody.sleeping[i] = 0;
    }
  }

  static _release(scene) {
    const i = this._dragIdx;
    const alive = this._isDraggedAlive();
    this._dragIdx = null;
    if (!alive) return;
    if (!isDynamicRigidBody(i)) return;
    const box = GameObject.get(i);
    box.setVelocity(this._tossVx, this._tossVy);
    box.angularVelocity = this._tossOmega;
    RigidBody.sleeping[i] = 0;
  }
}

// N-666: the scene ends, and a drag or a toss in progress goes with it.
onSceneResetStatics(GrabSystem);
