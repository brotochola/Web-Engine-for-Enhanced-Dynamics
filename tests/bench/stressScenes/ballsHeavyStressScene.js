/**
 * Balls, heavy: the Balls demo's world with more balls (radius 10 to 30 px) falling into a pile under gravity, so
 * physics STEP_MS clears the 8 ms signal floor. At the default the balls nearly fill the 4000 x 5000 box.
 *
 * `?balls=N` (default 12 000): the balls. Past 12 000 the world widens with them (4000 x N / 12 000 px, the height
 * stays 5000) so the pile keeps the default's height and density, and the view (zoom 1 at the world's centre) holds
 * about as many balls as at the default: physics carries the extra load, not the renderer. The Ball pool (20 000),
 * Box2D's command ring (a spawn burst queues two commands a ball) and its memory (89.7 MB at 12 004 bodies, the
 * 2026-10-24 survey) grow with N too; each keeps the demo's value at the default.
 *
 * Primary: physics STEP_MS. Load: BODY_COUNT.
 */
import { BallsScene } from '/demos/ballsScene/ballsScene.js';
import { Ball } from '/demos/ballsScene/gameObjects/ball.js';
import { Floor } from '/demos/ballsScene/gameObjects/floor.js';

const DEFAULT_BALLS = 12000;

export const BALLS = (() => {
  try {
    const n = Math.floor(Number(new URLSearchParams(globalThis.location?.search || '').get('balls')));
    return n > 0 ? n : DEFAULT_BALLS;
  } catch {
    return DEFAULT_BALLS;
  }
})();

export const stressSceneConfig = {
  requested: { balls: BALLS },
};

/** How many times the default's balls this run holds: the world's width and Box2D's memory follow it. */
const GROWTH = Math.max(1, BALLS / DEFAULT_BALLS);

const base = BallsScene.config;

export class BallsHeavyStressScene extends BallsScene {
  static config = {
    ...base,
    worldWidth: Math.round(base.worldWidth * GROWTH),
    physics: {
      ...base.physics,
      // The demo's 32 768 holds the default's burst (24 000 commands); the engine rounds up to a power of two.
      commandRingCapacity: Math.max(base.physics.commandRingCapacity, 2 * BALLS + 8192),
      // 128 MB (the engine's default) at 12 000 balls, in proportion past it; under 2 GB with the engine's block.
      wasmMemoryMB: Math.min(1536, Math.ceil(128 * GROWTH)),
    },
  };

  static entities = [
    [Ball, Math.max(20000, BALLS)],
    [Floor, 1000],
  ];

  createNewGame() {
    this.spawnBalls(BALLS);
  }
}
