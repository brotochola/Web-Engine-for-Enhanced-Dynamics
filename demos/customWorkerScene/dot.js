import WEED from '/src/index.js';
import { HeatGrid, WORLD_H, WORLD_W, heatCellAt } from './heatGrid.js';

const { GameObject, Component, RigidBody, Collider, SpriteRenderer, ShapeType, mixTint, rng } = WEED;

const COLD = 0x2962ff;
const HOT = 0xff1744;
// The colour each SlowMathWorker copy flashes its answers in (copy 0, copy 1).
export const COPY_COLORS = [0x76ff03, 0xffea00];
const FLASH_FRAMES = 40;
const SPEED = 40; // px/s
const MARGIN = 20;

/** A flash in progress: frames left and its colour. In a component, so whichever thread runs the dot sees it. */
export class DotFlash extends Component {
  static ARRAY_SCHEMA = { frames: Uint8Array, tint: Uint32Array };
}

/** A dot that wanders, takes the colour of the heat under it, and flashes when a SlowMathWorker answers it. */
export class Dot extends GameObject {
  static components = [RigidBody, Collider, SpriteRenderer, DotFlash];

  onSpawned({ x, y }) {
    this.x = x;
    this.y = y;
    this.setSprite('_whiteCircle');
    this.setDisplaySize(14);
    this.collider.shapeType = ShapeType.Circle;
    this.collider.fitToSprite();
    this.setFixedRotation(true);
    this.dotFlash.frames = 0;
    const angle = rng() * Math.PI * 2;
    this.setVelocity(Math.cos(angle) * SPEED, Math.sin(angle) * SPEED);
  }

  tick() {
    this.wander();
    if (this.dotFlash.frames > 0) {
      this.dotFlash.frames--;
      this.setTint(this.dotFlash.tint);
      return;
    }
    // HeatWorker writes this grid ten times a second; the dot reads its cell each frame.
    this.setTint(mixTint(COLD, HOT, HeatGrid.heat[heatCellAt(this.x, this.y)]));
  }

  /** Now and then a new heading; back inside at the world's edge. */
  wander() {
    const vx = this.rigidBody.vx;
    const vy = this.rigidBody.vy;
    const outX = (this.x < MARGIN && vx < 0) || (this.x > WORLD_W - MARGIN && vx > 0);
    const outY = (this.y < MARGIN && vy < 0) || (this.y > WORLD_H - MARGIN && vy > 0);
    if (outX || outY) {
      this.setVelocity(outX ? -vx : vx, outY ? -vy : vy);
    } else if (rng() < 0.005) {
      const angle = rng() * Math.PI * 2;
      this.setVelocity(Math.cos(angle) * SPEED, Math.sin(angle) * SPEED);
    }
  }

  /** SlowMathWorker's answer: the copy that worked on this dot's request (Dot.sendFast(workerIndex, dot)). */
  onMessage(copy) {
    this.dotFlash.frames = FLASH_FRAMES;
    this.dotFlash.tint = COPY_COLORS[copy] ?? 0xffffff;
  }
}
