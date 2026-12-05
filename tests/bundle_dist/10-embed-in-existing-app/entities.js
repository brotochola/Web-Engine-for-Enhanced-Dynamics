class Ball extends WEED.GameObject {
  static components = [WEED.RigidBody, WEED.Collider, WEED.SpriteRenderer];

  onSpawned({ x = 200, y = 50, r = 16 } = {}) {
    this.x = x;
    this.y = y;
    this.collider.radius = r;
    this.setSprite('_whiteCircle');
    this.spriteRenderer.scaleX = (r * 2) / 8;
    this.spriteRenderer.scaleY = (r * 2) / 8;
  }
}

if (typeof document !== 'undefined') {
  Ball.scriptUrl = document.currentScript.src;
  window.Ball = Ball;
}
