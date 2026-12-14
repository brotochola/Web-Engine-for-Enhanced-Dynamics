// A game file is an ES module that does not import the engine: the classic bundle defined WEED on the page, and every
// worker defines it too before it imports this file.
const { GameObject, RigidBody, Collider, SpriteRenderer } = WEED;

export class Ball extends GameObject {
  static components = [RigidBody, Collider, SpriteRenderer];

  onSpawned({ x = 0, y = 0, r = 20 } = {}) {
    this.x = x;
    this.y = y;
    this.collider.radius = r;
    this.setSprite('_whiteCircle');
    this.spriteRenderer.scaleX = (r * 2) / 8;
    this.spriteRenderer.scaleY = (r * 2) / 8;
  }
}
