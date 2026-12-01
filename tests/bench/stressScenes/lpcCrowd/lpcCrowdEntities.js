import WEED from '/src/index.js';

const { GameObject, LpcAnimComponent } = WEED;

/** The LPC fork bench's actions (scripts/profile/viewer-bench.ts): three walks, a shot and a death. */
export const LPC_CROWD_ACTIONS = Object.freeze(['walk', 'shotgun_walk', 'revolver_aim_walk', 'shotgun_shoot', 'die_shot_knockback']);
/** How far a walker goes from where it spawned before it turns back (px). */
const WANDER = 160;
/** `?walk=0`: the walkers play their walks standing (no motion, no turns). */
const WALK = WEED.params?.get('walk') !== '0';

/** The direction a velocity faces (LPC_DIRECTIONS' index: 0 up, 1 left, 2 down, 3 right), by its larger axis. */
function directionOf(vx, vy) {
  if (Math.abs(vx) > Math.abs(vy)) return vx < 0 ? 1 : 3;
  return vy < 0 ? 0 : 2;
}

/** A character of the owner's rati.lpc playing one action; the walks move, the shot and the death stand. */
export class LpcCrowdCharacter extends GameObject {
  static components = [LpcAnimComponent];

  walkVx = 0;
  walkVy = 0;
  originX = 0;
  originY = 0;

  onSpawned(spawnConfig = {}) {
    const action = spawnConfig.action ?? 'walk';
    const walks = WALK && action.endsWith('walk');
    this.walkVx = walks ? spawnConfig.walkVx ?? 0 : 0;
    this.walkVy = walks ? spawnConfig.walkVy ?? 0 : 0;
    this.originX = this.x;
    this.originY = this.y;
    const direction = walks ? directionOf(this.walkVx, this.walkVy) : spawnConfig.direction ?? 2;
    this.lpcAnimComponent.setAsset('rati', action, direction, { playbackRate: spawnConfig.rate ?? 1 });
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
    // Back the way it came at the end of its walk: a turn, which keeps the walk's phase.
    if (Math.abs(this.x - this.originX) > WANDER) this.walkVx = -this.walkVx;
    if (Math.abs(this.y - this.originY) > WANDER) this.walkVy = -this.walkVy;
    const d = directionOf(this.walkVx, this.walkVy);
    if (d !== LpcAnimComponent.direction[this.index]) LpcAnimComponent.setDirection(this.index, d);
  }
}
