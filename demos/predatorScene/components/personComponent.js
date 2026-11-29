// PersonComponent.js - Data for person entities
// Tracks team behavior, grouping and separation (facing is DirectionalSprite's)

import WEED from '/src/index.js';

const { Component } = WEED;

export class PersonComponent extends Component {
  static ARRAY_SCHEMA = {

    team: Uint8Array,
    dead: Uint8Array, // 0 = alive, 1 = dead
    // Shooting state
    lastShotTime: Float32Array, // When the last shot was fired, in ms on the scene's clock (Time.simNowMs), for cooldown
    aimingAccuracy: Float32Array, // 0 = terrible aim (max spread), 1 = perfect aim (no spread)
    // The soldier's target, an entity index (-1: none). Int32, not Int16: the civilians' pool reaches past index 32 767
    // from crowd 3.05 (E-546), and a target stored there read back negative, as no target.
    closestEnemyIndex: Int32Array,
    closestEnemyDistanceSq: Float32Array,
  };
}
