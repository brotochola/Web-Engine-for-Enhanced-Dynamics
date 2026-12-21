import { CASTER_WAYS, applyCasterWay } from '../casterWaysKnob.js';

const { GameObject, LpcAnimComponent, ShadowCaster, LightEmitter } = WEED;

/** The LPC fork bench's actions (scripts/profile/viewer-bench.ts): three walks, a shot and a death. */
export const LPC_CROWD_ACTIONS = Object.freeze(['walk', 'shotgun_walk', 'revolver_aim_walk', 'shotgun_shoot', 'die_shot_knockback']);
/** lpcCrowdScene `?events=1`: the action every character plays, looping: a fire and an eject event three times a pass. */
export const LPC_EVENT_ACTION = 'm16_shoot';
/** How far a walker goes from where it spawned before it turns back (px). */
const WANDER = 160;
/** `?walk=0`: the walkers play their walks standing (no motion, no turns). */
const WALK = WEED.params?.get('walk') !== '0';
/** `?lit=1` (lpcCrowdScene): every character casts its shadow, for the sun and for the lamps. */
const LIT = WEED.params?.get('lit') === '1';

/** A character (m01, or the one lpcCrowdScene's ?variety= deals it) playing one action; the walks move, the shot and
 * the death stand. */
export class LpcCrowdCharacter extends GameObject {
  static components = LIT ? [LpcAnimComponent, ShadowCaster] : [LpcAnimComponent];

  walkVx = 0;
  walkVy = 0;
  originX = 0;
  originY = 0;

  onSpawned(spawnConfig = {}) {
    // `?lit=1`: the root casts its own silhouette (the normal ShadowCaster path); with `?casterWays=1` the way its turn in
    // the crowd gives it (casterWaysKnob.js).
    if (LIT) {
      this.shadowCaster.setSprite({ heightScale: 1 });
      if (CASTER_WAYS) applyCasterWay(this.shadowCaster, spawnConfig.order ?? 0);
    }
    const action = spawnConfig.action ?? 'walk';
    const walks = WALK && action.endsWith('walk');
    this.walkVx = walks ? spawnConfig.walkVx ?? 0 : 0;
    this.walkVy = walks ? spawnConfig.walkVy ?? 0 : 0;
    this.originX = this.x;
    this.originY = this.y;
    const lpc = this.lpcAnimComponent;
    lpc.setAsset(spawnConfig.asset ?? 'm01', action, { playbackRate: spawnConfig.rate ?? 1, loop: spawnConfig.loop });
    if (this.walkVx !== 0 || this.walkVy !== 0) {
      // A walker faces where it goes (its pose's step each frame): a turn keeps the walk's phase.
      lpc.facing = Math.atan2(this.walkVy, this.walkVx);
      lpc.facingFrom = 'velocity';
    } else if (!walks) {
      // spawnConfig.direction: an LPC_DIRECTIONS index (0 up, 1 left, 2 down, 3 right), (3 - it) quarter turns from
      // east. A walk played standing faces the camera, as setAsset leaves it.
      lpc.facing = (3 - (spawnConfig.direction ?? 2)) * Math.PI * 0.5;
    }
    // `stillUnits` (lpcCrowdScene's ?still=1): the action held at that point of its clock (a held clip's start word is
    // the units it shows), so two runs draw the same picture whenever they are captured.
    if (spawnConfig.stillUnits !== undefined) {
      this.lpcAnimComponent.pause();
      LpcAnimComponent.animationStart[this.index] = spawnConfig.stillUnits >>> 0;
    }
  }

  tick(dtRatio) {
    if (this.walkVx === 0 && this.walkVy === 0) return;
    this.x += this.walkVx * dtRatio;
    this.y += this.walkVy * dtRatio;
    // Back the way it came at the end of its walk (facingFrom 'velocity' turns it).
    if (Math.abs(this.x - this.originX) > WANDER) this.walkVx = -this.walkVx;
    if (Math.abs(this.y - this.originY) > WANDER) this.walkVy = -this.walkVy;
  }
}

/**
 * WS-4's arm (lpcCrowdScene `?ends=1`): the same character, its type listening to its ends with a static onAnimationEnd
 * (no instance) that counts them, so the logic workers' end pass walks the crowd every frame.
 */
export class LpcCrowdEndCharacter extends LpcCrowdCharacter {
  /** The ends this worker told. */
  static endsHeard = 0;

  static onAnimationEnd() {
    LpcCrowdEndCharacter.endsHeard++;
  }
}

/**
 * WS-6's arm (lpcCrowdScene `?events=1`): the same character, its type listening to its steps' events with a static
 * onAnimationEvent (no instance) that counts them, so the logic workers' event pass walks the crowd every frame.
 */
export class LpcCrowdEventCharacter extends LpcCrowdCharacter {
  /** The events this worker told. */
  static eventsHeard = 0;

  static onAnimationEvent() {
    LpcCrowdEventCharacter.eventsHeard++;
  }
}

/** `?lit=1`: a warm lamp over the crowd, casting shadows (`spawnConfig`: radius, elevation, glow: its halo's alpha, 0 none). */
export class LpcCrowdLamp extends GameObject {
  static components = [LightEmitter];

  onSpawned(spawnConfig = {}) {
    const light = this.lightEmitter;
    light.radius = spawnConfig.radius ?? 200;
    light.color = 0xffd08a;
    light.brightness = 2;
    light.elevation = spawnConfig.elevation ?? 110;
    light.castShadows = 1;
    light.glow = spawnConfig.glow ?? 0;
  }
}
