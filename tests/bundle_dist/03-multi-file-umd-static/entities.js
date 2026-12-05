// DX oldschool: globals, sin import/export.
(function () {
  const { GameObject, RigidBody, Collider, SpriteRenderer } = WEED;

  class Ball extends GameObject {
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

  window.Ball = Ball;
})();
