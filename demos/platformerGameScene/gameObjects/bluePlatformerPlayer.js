import { Platform } from './platform.js';
import { PlatformerCharacterComponent } from '../components/platformerCharacterComponent.js';

const { LightEmitter, GameObject, AdobeAnimComponent, ParticleEmitter, AdobeAnimRegistry, RigidBody, Collider, Keyboard, Gamepad, CollisionListener, Transform, Camera, rng } = WEED;

// The player's dust: presets, compiled once, so an emit passes only where it is and how much (and the walk's dust its
// speed) and makes no garbage.
/** Landing on a platform: a puff every way. */
const LANDING_DUST = ParticleEmitter.define({
  flat: true,
  texture: '_whiteCircle',
  alpha: { from: { min: 0.25, max: 0.5 }, to: 0 },
  scale: { min: 0.66, max: 2 },
  lifespan: { min: 100, max: 500 },
  angleXY: { min: -Math.PI, max: Math.PI },
  speed: { min: 180, max: 300 },
  layer: 'dust',
});
/**
 * Walking: dust kicked along the x axis, within about a degree of it. Its speed is in the player's x speeds: the emit
 * scales it by -0.6 vx, so it flies back, up to 60 % as fast as the player.
 */
const WALKING_DUST = ParticleEmitter.define({
  flat: true,
  texture: '_whiteCircle',
  alpha: { from: { min: 0.05, max: 0.15 }, to: 0 },
  scale: { min: 1, max: 2.3 },
  lifespan: 300,
  dirX: 1,
  dirY: 0,
  spread: 0.0175,
  speed: { min: 0, max: 1 },
  layer: 'dust',
});
/** Jumping: a little dust left where the player was. */
const JUMPING_DUST = ParticleEmitter.define({
  flat: true,
  texture: '_whiteCircle',
  alpha: { from: { min: 0.25, max: 0.5 }, to: 0 },
  scale: { min: 0.66, max: 2 },
  lifespan: 300,
  angleXY: 0,
  speed: 0,
  layer: 'dust',
});

export class BluePlatformerPlayer extends GameObject {
  static serializable = true;
  static components = [PlatformerCharacterComponent, AdobeAnimComponent, RigidBody, Collider, LightEmitter, CollisionListener];
  static assetName = 'blue_character';

  // One-shot kick: addVelocity, not an acceleration burst (whose height
  // depended on how many physics steps ran before the next tick).
  static jumpSpeed = 1333; // px/s, what the old -80000 px/s² burst gave on one 60 Hz step
  static moveAcceleration = 1800; // px/s²
  static stickThreshold = 0.35; // left stick past this counts as left/right
  static stickJumpThreshold = 0.6; // stick pushed up this far jumps, like the up arrow
  static scale = 0.35;
  static clips = Object.freeze({
    idle: 'idle',
    running: 'running',
    jumping: 'jumping',
  });

  onCollisionEnter(other) {
    if (!GameObject.is(other, Platform)) return;
    this.vx *= 0.5;

    if (Transform.y[other] > this.y) {
      this.platformerCharacterComponent.isItStandingOnPlatform = other;
    }

    this.emitPArticles();
  }

  emitPArticles() {
    ParticleEmitter.emitPreset(LANDING_DUST, this.x, this.y, undefined, Math.floor(this.rigidBody.speed / 60));
  }

  onCollisionExit(other) {
    if (other == this.platformerCharacterComponent.isItStandingOnPlatform) {
      this.platformerCharacterComponent.isItStandingOnPlatform = -1;
    }
  }

  onCollisionStay(other) {
    if (!GameObject.is(other, Platform)) return;
    // Refresh ground contact — Exit can fire on sleep without a matching Enter later
    if (Transform.y[other] > this.y) {
      this.platformerCharacterComponent.isItStandingOnPlatform = other;
    }
  }

  onSpawned(spawnConfig = {}) {
    this.rigidBody.static = 0;
    this.rigidBody.linearDamping = 0.001;

    this.collider.radius = 30;
    this.lightEmitter.shadowRange = 120;
    this.setFixedRotation(1);
    this.platformerCharacterComponent.isItStandingOnPlatform = -1

    this.lightEmitter.color = 0xffffff;
    this.lightEmitter.radius = 1732;
    this.lightEmitter.active = 1;
    this.lightEmitter.glow = 0.6;

    this.x = spawnConfig.x ?? 100;
    this.y = spawnConfig.y ?? 100;
    this.setVelocity(0, 0);
    this.jumpWasDown = false;

    const defaultClip =
      spawnConfig.clipName ??
      this._resolveClipName(BluePlatformerPlayer.clips.idle, BluePlatformerPlayer.clips.running);

    this.adobeAnimComponent.setAsset(BluePlatformerPlayer.assetName, defaultClip, {
      loop: true,
      scaleX: spawnConfig.scaleX ?? BluePlatformerPlayer.scale,
      scaleY: spawnConfig.scaleY ?? BluePlatformerPlayer.scale,
      anchorX: 0.5,
      anchorY: 0.73,
      alpha: 1,
      tint: 0xffffff,
    });

    // The camera follows the player from its first drawn frame on, in a new game and in a loaded one: one call, since a
    // follow is a mode the engine keeps and eases every drawn frame.
    Camera.followEntity(this.index, 0.15);
  }

  _resolveClipName(...candidates) {
    const assetId = AdobeAnimRegistry.getAssetId(BluePlatformerPlayer.assetName);
    if (!assetId) return candidates[0] || null;

    for (let i = 0; i < candidates.length; i++) {
      const name = candidates[i];
      if (!name) continue;
      const clipId = AdobeAnimRegistry.getClipId(assetId, name);
      if (clipId !== 0) return name;
    }
    return candidates[0] || null;
  }
  changeAnimation() {
    if (Math.abs(this.rigidBody.vy) > 0.1) {
      if (this.adobeAnimComponent.clipName != BluePlatformerPlayer.clips.running) {
        this.adobeAnimComponent.play(BluePlatformerPlayer.clips.running, false);
      }
      this.adobeAnimComponent.playbackRate = 0.1
      this.emitPArticlesAsJump()

    } else {
      this.adobeAnimComponent.playbackRate = this.rigidBody.speed / 300 + 0.2
      if (Math.abs(this.rigidBody.vx) > 6) {
        if (this.adobeAnimComponent.clipName != BluePlatformerPlayer.clips.running) {
          this.adobeAnimComponent.play(BluePlatformerPlayer.clips.running, true);
        }
      } else {
        if (this.adobeAnimComponent.clipName != BluePlatformerPlayer.clips.idle) {
          this.adobeAnimComponent.play(BluePlatformerPlayer.clips.idle, true);
        }
      }
    }

    if (this.rigidBody.vx > 0) this.adobeAnimComponent.scaleX = BluePlatformerPlayer.scale;
    else this.adobeAnimComponent.scaleX = -BluePlatformerPlayer.scale;
    this.adobeAnimComponent.scaleY = BluePlatformerPlayer.scale;
  }

  tick(dtRatio) {
    const amIOnAPlatform = this.platformerCharacterComponent.isItStandingOnPlatform > -1
    const ratioOfSideMovement = amIOnAPlatform ? 1 : 0.3
    const stickX = Gamepad.leftX;
    const left = Keyboard.isDown('a') || Keyboard.isDown('arrowleft')
      || Gamepad.isLeftDown || stickX < -BluePlatformerPlayer.stickThreshold;
    const right = Keyboard.isDown('d') || Keyboard.isDown('arrowright')
      || Gamepad.isRightDown || stickX > BluePlatformerPlayer.stickThreshold;
    const jumpHeld = Keyboard.isDown('w') || Keyboard.isDown('arrowup') || Keyboard.isDown(' ')
      || Gamepad.isADown || Gamepad.isUpDown || Gamepad.leftY < -BluePlatformerPlayer.stickJumpThreshold;

    // console.log(left, right, jumpHeld);

    if (left) this.addAcceleration(-BluePlatformerPlayer.moveAcceleration * ratioOfSideMovement, 0);
    if (right) this.addAcceleration(BluePlatformerPlayer.moveAcceleration * ratioOfSideMovement, 0);
    if (jumpHeld && this.rigidBody.vy == 0 && this.platformerCharacterComponent.isItStandingOnPlatform > -1) {
      this.addVelocity(0, -BluePlatformerPlayer.jumpSpeed);
    }

    if (Math.abs(this.rigidBody.vx) < 3) {
      this.vx = 0
    }
    if (Math.abs(this.rigidBody.vy) < 0.05) {
      this.vy = 0
    }

    this.changeAnimation();

    this.emitPArticlesAsIWalk()
  }

  emitPArticlesAsIWalk() {
    if (this.platformerCharacterComponent.isItStandingOnPlatform > -1 && Math.abs(this.vx) > 0) {
      const randomOffset = rng() * 2 - 1;
      ParticleEmitter.withSpeedFactor(-this.vx * 0.6)
        .emitPreset(WALKING_DUST, this.x, this.y + randomOffset * 10 + 10, undefined, rng() * 3);
    }
  }

  emitPArticlesAsJump() {
    ParticleEmitter.emitPreset(JUMPING_DUST, this.x, this.y, undefined, rng() * 3);
  }
}
