// BulletComponent.js - Self-contained bullet data
// Bullets are NOT GameObjects - they have their own separate pool
// Straight-line movement, raycast collision (prev→next), no physics

import { Component } from '../core/component.js';
import { EntityIdArray } from '../util/entityIdWidth.js';
import { onSceneReset } from '../util/sceneReset.js';

export class BulletComponent extends Component {
  static ARRAY_SCHEMA = {
    active: Uint8Array,
    startX: Float32Array,
    startY: Float32Array,

    x: Float32Array,
    y: Float32Array,
    prevX: Float32Array,
    prevY: Float32Array,

    vx: Float32Array,
    vy: Float32Array,
    /** |v| at spawn. Straight bullets never change it; tick uses speed * dt. */
    speed: Float32Array,
    /** Facing of velocity / trail (cos, sin of atan2(vy,vx)). */
    bulletRotC: Float32Array,
    bulletRotS: Float32Array,

    damage: Float32Array,
    ownerId: Uint16Array, // the shooter: rebound to EntityIdArray (u32 when entityIdWidth is 32)
    /** The shooter's life at the shot (the low 16 bits of Transform.life): once it moved, the slot is another's. */
    ownerLife: Uint16Array,
    shooterEntityType: Uint8Array,

    // DX-GPUBULLETS: the GPU draws a bullet from its emit (BulletPool); these are what tell it the bullet ended.
    /** The slot's count of bullets, bumped at each spawn: the table of ends (bulletEnds.js) names a bullet by it. */
    generation: Uint32Array,
    /** How far it flies when it hits nothing, px: its speed times its lifespan. */
    reach: Float32Array,
    /** BulletPool.despawn from a thread that is not the misc worker: that worker ends it at its next tick. */
    despawnAsked: Uint8Array,
    /** The collision layers it hits, a bit each (its preset's `hits`): it flies through a collider of any other. */
    hits: Uint32Array,
    /**
     * How many it can still go through, in the low byte (its preset's `pierce`), 0x100 once it has gone through one, and
     * 0x200 while it waits to hit (maxImpactsPerFrame), whatever its `pierce`.
     */
    pierce: Uint16Array,
    /** Whom it has gone through, for the kernel (wasm/bulletTick.c gone_t): the last seven, and a bit for each before them. */
    through: { type: Uint32Array, length: 8 },
  };

  static bulletCount = 0;

  static getBufferSize(count) {
    this.ARRAY_SCHEMA.ownerId = EntityIdArray();
    return super.getBufferSize(count);
  }

  static initializeArrays(buffer, count, byteOffset = 0) {
    // An entity index: at 32-bit ids a 16-bit column would cut the shooter past 65 535, and its own bullets would
    // hit it (the cast excludes the owner by index) and report another owner.
    this.ARRAY_SCHEMA.ownerId = EntityIdArray();
    super.initializeArrays(buffer, count, byteOffset);
    if (this.bulletRotC) this.bulletRotC.fill(1);
  }
}

// N-75: its views of the scene's memories go with the scene, and (N-666) its pool's size.
onSceneReset(() => {
  BulletComponent.clearArrays();
  BulletComponent.bulletCount = 0;
});
