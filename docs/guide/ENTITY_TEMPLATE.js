// Entity Template - engine-level starter (no demo dependencies)
// No import: the page imported the engine, which defines WEED here and in every worker.
const { GameObject, RigidBody, Collider, SpriteRenderer, CollisionListener, SoundManager, Mouse, Gamepad } = WEED;

class MyEntity extends GameObject {
  // Required: fixed component set for this entity type.
  // CollisionListener is what makes onCollisionEnter/Stay/Exit below fire; drop
  // it (and those methods) if this type does not need collision callbacks.
  static components = [RigidBody, Collider, SpriteRenderer, CollisionListener];

  // Per-instance state: declare every field here so it exists from construction, and
  // reset it in onSpawned(). Instances are pooled; a field first added in tick() changes
  // the object's hidden class and deoptimizes the code that reads it.
  // cooldown = 0;

  // Optional: reduce logic frequency when staggered updates are enabled
  // static tickInterval = 2;
  // static tickInterval = 0; // never visit (or just omit tick() entirely)
  // Do not write an empty tick(){} — that still counts as an override.
  // static tickAll(list, count, dtRatio) { /* SoA batch; do not also override tick() */ }

  onSpawned(spawnConfig = {}) {
    this.rigidBody.linearDamping = 0.02;
    this.collider.radius = 12;
    this.collider.visualRange = 140;

    this.spriteRenderer.anchorX = 0.5;
    this.spriteRenderer.anchorY = 0.95;

    this.x = spawnConfig.x ?? 0;
    this.y = spawnConfig.y ?? 0;

    // Optional animated setup:
    // this.setSpritesheet('my_sheet');
    // this.setAnimation('idle_down');
  }

  tick(dtRatio, deltaTime, accumulatedTime, frameNumber) {
    const i = this.index;

    // Keyboard — true every frame while held
    if (WEED.Keyboard.isDown('arrowup')) {
      RigidBody.ay[i] -= 0.5; // px/s²; physics integrates dt — do not multiply by dtRatio
    }

    // Mouse — held state (true every frame while button is down)
    if (Mouse.isButton0Down) {
      // drag, continuous fire, etc.
    }

    // Mouse — edge detection (true only on the frame the event fired)
    // Reliable across all logic workers (uses SAB event counters).
    if (Mouse.isButton0Pressed) {
      // click: fires once on mousedown, even on fast clicks
    }
    if (Mouse.isButton0Released) {
      // release: fires once on mouseup
    }

    // Gamepad — pad 0 ergonomics (also Gamepad.isButtonDown(pad, Gamepad.A), getAxis, …)
    if (Gamepad.isConnected()) {
      RigidBody.ax[i] += Gamepad.leftX * 0.5; // px/s²
      RigidBody.ay[i] += Gamepad.leftY * 0.5;
      if (Gamepad.isAPressed) {
        // jump / once-per-press action
      }
    }

    // Example neighbor iteration
    const neighborCount = this.neighborCount;
    for (let n = 0; n < neighborCount; n++) {
      const neighborIndex = this.getNeighbor(n);
      // ...
    }

    // Sound: do not call SoundManager.play() unconditionally in tick(). tick runs every
    // frame, so that starts a new overlapping voice every frame. Play on an event (a key
    // press, onCollisionEnter below) or on a timer you check here.
  }

  onCollisionEnter(otherIndex) {
    // Optional callback. One-shot events are where sounds belong.
    // play(name, x, y): the sound's channel, volume and pitch are declared once in the scene's static audios.
    // x and y (its place in the world) enable distance attenuation + stereo pan.
    SoundManager.play('hit', this.x, this.y);
  }

  onDespawned() {
    // Optional cleanup
  }
}

export { MyEntity };
