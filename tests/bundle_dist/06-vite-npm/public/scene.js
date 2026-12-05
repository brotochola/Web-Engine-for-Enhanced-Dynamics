// Archivo estático en public/: Vite lo copia tal cual.
// Los workers lo importan por URL, por eso usa WEED global.
const { Scene, GameObject, RigidBody, Collider, SpriteRenderer } = WEED;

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

export class MyScene extends Scene {
  static config = {
    worldWidth: 1000,
    worldHeight: 800,
    physics: { gravity: { x: 0, y: 1800 } },
  };
  static entities = [[Ball, 100]];

  create() {
    for (let i = 0; i < 20; i++) {
      Ball.spawn({ x: 100 + i * 40, y: 100, r: 12 });
    }
  }
}
