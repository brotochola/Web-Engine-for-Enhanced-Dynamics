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
  // Where the character's feet touch the ground, as fractions of the clip's bounds (the anchor of setAsset): the
  // GameObject's position is the ground point, so the shadow and the y-sort start at the feet, as for a sprite.
  // From the asset itself: AdobeAnimCompiler.compile of demos/fla/willian/willian2 gives the clip 'Argen1_Piel2'
  // (270 frames) the bounds x -170.26..231.32, y -222.65..209.61 (401.58 x 432.26 px of the Animate stage). The two
  // lowest pieces of each frame are the shoes: over the 270 frames the bottom of the lowest one has the median
  // y 184.3 (the standing frames 115-206 sit exactly there; the crouch at the start is 175.2, the dash at frame 60
  // 201.8) and the middle of the two shoes the median x 12.2. So (12.2 + 170.26) / 401.58 = 0.454 and
  // (184.3 + 222.65) / 432.26 = 0.941. The old (0.5, 1) was the middle of the bottom edge of the bounds: 18 px right of
  // and 25 px below the feet in stage units (about 6 and 9 px on screen at the scene's scale 0.25 and zoom 1.4).
  static groundAnchor = Object.freeze({ x: 0.454, y: 0.941 });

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
      anchorX: spawnConfig.anchorX ?? EntityClass.groundAnchor.x,
      anchorY: spawnConfig.anchorY ?? EntityClass.groundAnchor.y,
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
