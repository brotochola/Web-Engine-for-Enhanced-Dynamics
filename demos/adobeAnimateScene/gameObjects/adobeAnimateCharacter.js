import WEED from '/src/index.js';

const { GameObject, AdobeAnimComponent, RigidBody, Collider, Mouse } = WEED;

export class AdobeAnimateCharacter extends GameObject {

  static components = [AdobeAnimComponent, RigidBody, Collider];
  static assetName = 'willian';
  // The demo's states all point at the same clip for now: what tells them apart is the jump playing once.
  static clips = Object.freeze({
    idle: 'Argen1_Piel2',
    jumping: 'Argen1_Piel2',
    running: 'Argen1_Piel2',
  });

  onSpawned(spawnConfig = {}) {
    const EntityClass = this.constructor;
    const clipName = spawnConfig.clipName ?? EntityClass.clips.running;
    const scaleX = spawnConfig.scaleX ?? spawnConfig.scale ?? 1;
    const scaleY = spawnConfig.scaleY ?? spawnConfig.scale ?? 1;

    this.adobeAnimComponent.setAsset(EntityClass.assetName, clipName, {
      loop: spawnConfig.loop ?? true,
      playbackRate: spawnConfig.playbackRate ?? 1,
      scaleX,
      scaleY,
      anchorX: spawnConfig.anchorX ?? 0.5,
      anchorY: spawnConfig.anchorY ?? 1,
      alpha: spawnConfig.alpha ?? 1,
      tint: 0xffffff,
    });

    this.collider.radius = 16;
    this.setFixedRotation(1);
    this.rigidBody.linearDamping = 0.5;
    this.adobeAnimComponent.rotation = spawnConfig.localRotation ?? 0;
  }

  // The jump plays once; when it ends (the logic worker hears it from the clip's clock, drawn or not), back to idle.
  onAnimationEnd(clipName) {
    const { clips } = this.constructor;
    if (clipName === clips.jumping) this.adobeAnimComponent.play(clips.idle, true);
  }

  tick(dtRatio) {
    if (!Mouse.isButton0Down) return;
    const dx = this.x - Mouse.x;
    const dy = this.y - Mouse.y;
    if (dx * dx + dy * dy > 30000) return;

    // A jump from its first frame, unless one is playing (a play-once clip: idle and running loop).
    if (this.adobeAnimComponent.loop) this.adobeAnimComponent.play(this.constructor.clips.jumping, false);

    // Mouse pull (px/s²).
    this.addAcceleration(dx * 360, dy * 360);
  }
}
