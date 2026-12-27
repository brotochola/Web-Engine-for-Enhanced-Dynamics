import { CASTERS, DIRECTIONAL, WORLD } from './knobs.js';

const { GameObject, Component, SpriteRenderer, DirectionalSprite, ShadowCaster, LightEmitter, Transform } = WEED;

const WALKS = ['walk_up', 'walk_left', 'walk_down', 'walk_right'];
/** The way each of WALKS goes (y grows down). */
const WALK_X = [0, -1, 0, 1];
const WALK_Y = [-1, 0, 1, 0];
/** `?tiled=`: world px a picture takes before it repeats, about half a walker's width. */
const TILE_PX = 16;

/** What every walker has: a sprite, and a shadow caster in the runs where some cast (`?shadows=`). */
const COMPONENTS = [DIRECTIONAL ? DirectionalSprite : SpriteRenderer, ...(CASTERS > 0 ? [ShadowCaster] : [])];

/** A civilian walking on the spot: an animated sprite that never moves (animatedSpriteStressScene). */
export class AnimatedWalker extends GameObject {
  static components = COMPONENTS;

  onSpawned({ x = 0, y = 0, walk = 2, animSpeed = 0.2, tiled = false, casts = false } = {}) {
    this.setSpritesheet('civil1');
    if (DIRECTIONAL) {
      this.directionalSprite.facing = Math.atan2(WALK_Y[walk & 3], WALK_X[walk & 3]);
      this.setAnimation('walk');
    } else {
      this.setAnimation(WALKS[walk & 3]);
    }
    this.setAnimationSpeed(animSpeed);
    this.setScale(0.5);
    if (tiled) this.spriteRenderer.repeatX = TILE_PX;
    if (CASTERS > 0 && !casts) this.shadowCaster.clear();
    this.x = x;
    this.y = y;
  }
}

/** How far a walker goes in a tick (px), and how much its way turns in one (cosine and sine). */
class WalkState extends Component {
  static ARRAY_SCHEMA = {
    stepX: Float32Array,
    stepY: Float32Array,
    turnC: Float32Array,
    turnS: Float32Array,
  };
}

/**
 * `?moving=`: a walker that goes where its walk looks and comes back in on the other side of the world. With `?directional=1`
 * it walks a slow curve, so the way it faces changes now and then.
 */
export class MovingWalker extends AnimatedWalker {
  static components = [...COMPONENTS, WalkState];

  onSpawned(config = {}) {
    super.onSpawned(config);
    const { walk = 2, pace = 1, turn = 0 } = config;
    const state = this.walkState;
    state.stepX = WALK_X[walk & 3] * pace;
    state.stepY = WALK_Y[walk & 3] * pace;
    state.turnC = DIRECTIONAL ? Math.cos(turn) : 1;
    state.turnS = DIRECTIONAL ? Math.sin(turn) : 0;
    if (DIRECTIONAL) this.directionalSprite.facingFrom = 'velocity';
  }

  tick() {
    const i = this.index;
    const c = WalkState.turnC[i];
    const s = WalkState.turnS[i];
    const stepX = WalkState.stepX[i] * c - WalkState.stepY[i] * s;
    const stepY = WalkState.stepX[i] * s + WalkState.stepY[i] * c;
    WalkState.stepX[i] = stepX;
    WalkState.stepY[i] = stepY;
    let x = Transform.x[i] + stepX;
    let y = Transform.y[i] + stepY;
    if (x < 0) x += WORLD.w;
    else if (x >= WORLD.w) x -= WORLD.w;
    if (y < 0) y += WORLD.h;
    else if (y >= WORLD.h) y -= WORLD.h;
    Transform.setPosition(i, x, y);
  }
}

/** `?lamps=`: a small light with a halo on it, which draws in the entities' queue among the walkers. */
export class HaloLamp extends GameObject {
  static components = [SpriteRenderer, LightEmitter];

  onSpawned({ x = 0, y = 0 } = {}) {
    this.setSprite('_whiteCircle');
    this.setScale(0.05);
    const light = this.lightEmitter;
    light.color = 0xffd59a;
    light.radius = 90;
    light.castShadows = 0;
    light.glow = 0.6;
    light.glowRadius = 35;
    this.x = x;
    this.y = y;
  }
}
