import WEED from '/src/index.js';
import { makeIslandPolys } from '../compoundFixture/makeIslandPolys.js';

const { GameObject, RigidBody, Collider, SpriteRenderer, enums } = WEED;
const { ShapeType } = enums;

/**
 * Static collider + RigidBody obstacle for Ray vs Box2D stress: a circle, a box, a compound of `pieces` triangles, or a
 * chain round a box of width x height (a loop of 16 points).
 */
export class RayStressEntity extends GameObject {
  static components = [RigidBody, Collider, SpriteRenderer];

  onSpawned({
    x = 0,
    y = 0,
    shape = 'circle',
    radius = 12,
    width = 24,
    height = 24,
    pieces = 10,
    collisionLayer = 0,
  } = {}) {
    this.x = x;
    this.y = y;
    this.rotation = 0;

    this.rigidBody.static = 1;

    if (shape === 'box') {
      this.collider.shapeType = ShapeType.Box;
      this.collider.width = width;
      this.collider.height = height;
      this.setScale(Math.max(width, height) / 14);
    } else if (shape === 'compound') {
      this.collider.replacePolygons(makeIslandPolys(pieces));
      this.setScale(4);
    } else if (shape === 'chain') {
      const xy = new Float32Array(32);
      for (let i = 0; i < 16; i++) {
        const angle = (i * Math.PI) / 8;
        xy[i * 2] = Math.cos(angle) * width * 0.5;
        xy[i * 2 + 1] = Math.sin(angle) * height * 0.5;
      }
      this.collider.setChain(xy, 16, true);
      this.setScale(Math.max(width, height) / 14);
    } else {
      this.collider.shapeType = ShapeType.Circle;
      this.collider.radius = radius;
      this.setScale((radius * 2) / 14);
    }
    this.collider.collisionLayer = collisionLayer;

    this.setSprite('ball');
    this.setAnchor(0.5, 0.5);
    this.setAlpha(0.75);
  }
}
