import WEED from '/src/index.js';

const { GameObject, Collider, SpriteRenderer, NeighborAggregates } = WEED;

const VISUAL_RANGE = 100;

/**
 * Asks for every aggregate that needs no physics and steps 2 px to and fro around its place, against its neighbours:
 * all the lists are built again each frame, and they stay the same size for the whole run.
 */
export class JitterFlocker extends GameObject {
  static components = [Collider, SpriteRenderer];

  static neighborAggregates = {
    separation: { radius: 30, falloff: 'linear' },
    cohesion: { minDistance: 30 },
    nearest: { count: 1 },
  };

  onSpawned({ x = 0, y = 0, side = 1 } = {}) {
    this.homeX = x;
    this.side = side;
    this.x = x;
    this.y = y;
    this.collider.radius = 5;
    this.collider.visualRange = VISUAL_RANGE;
    this.setSprite('_whiteCircle');
    this.setDisplaySize(8);
  }

  tick() {
    this.side = -this.side;
    this.x = this.homeX + this.side;
    // Reads its row, as a game does; a type whose sums nobody reads would measure the same publish.
    if (NeighborAggregates.cohesionCount[this.index] > 65000) this.setAlpha(0.5);
  }
}
