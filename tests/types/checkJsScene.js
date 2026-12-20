// A game as the scaffold writes it, type-checked as JavaScript (checkJs) against types/weed.d.ts by
// `npm run check:types` (N-44): component fields on instances, onSpawned with the keys a class reads, and a
// scene's entities as JavaScript infers them.
import WEED from '@weed.js/engine';

const { Scene, GameObject, Collider, RigidBody, SpriteRenderer } = WEED;

export class Player extends GameObject {
  static components = [RigidBody, Collider, SpriteRenderer];

  /** @param {{ x?: number, y?: number }} [config] */
  onSpawned({ x = 0, y = 0 } = {}) {
    this.x = x;
    this.y = y;
    if (this.collider) {
      this.collider.shapeType = 1;
      this.collider.radius = 8;
    }
    if (this.rigidBody) this.rigidBody.linearDamping = 2;
    if (this.spriteRenderer) this.spriteRenderer.alpha = 0.5;
  }

  // N-716 (3): the held keys' getters are typed, and a name the key map lacks is an error.
  tick() {
    const { Keyboard } = WEED;
    /** @type {boolean} */
    const held = Keyboard.a || Keyboard.W || Keyboard.arrowup || Keyboard.space || Keyboard['0'] || Keyboard['/'];
    // @ts-expect-error not a key of the scene key map
    const typo = Keyboard.arowup;
    if (held && !typo) this.x += 1;
  }
}

export class Coin extends GameObject {
  onSpawned({ x, y }) {
    this.x = x;
    this.y = y;
  }

  // E-528: a static hook, the entity's index first and the class as `this`.
  /** @param {number} i @param {number} other */
  static onCollisionEnter(i, other) {
    if (GameObject.is(other, Player)) this.despawn(i);
  }
}

export class Level extends Scene {
  static entities = [[Player, 2], [Coin, 10]];
}
