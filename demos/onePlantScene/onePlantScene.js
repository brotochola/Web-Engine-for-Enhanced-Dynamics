// One plant: an eggplant with the genes and the sugar of a real one, near enough, to look at from close. It is a trial of how the
// Ecosystem demo's species will be: a card of typical values, genes that move it from there, and fruits with a colour, a shape
// and a taste of their own.

import { Panel } from './panel.js';
import { Plant, textures } from './plant.js';
import { Now, Spot } from './shared.js';

const { Scene, Camera, Decoration } = WEED;

const WIDE = 720;
const TALL = 480;

export class OnePlantScene extends Scene {
  static config = {
    worldWidth: WIDE,
    worldHeight: TALL,
    seed: 11,
    physics: { enabled: false },
    logic: { numberOfLogicWorkers: 1 },
    spatial: { numberOfSpatialWorkers: 1 },
    particle: { maxParticlesPerThread: 0, decals: false },
    decoration: { maxDecorations: 32 },
    lighting: { enabled: false },
    renderer: { backend: 'webgl', ySort: true, atlasScaleMode: 'nearest' },
  };

  static assets = { textures };

  static sharedResources = [[Spot, Spot.schema], [Now, Now.schema]];

  static entities = [[Plant, 1]];

  _panel = null;
  _size = '';

  create() {
    this._panel = new Panel();
    // Far above everything in the order, so it is drawn under it.
    Decoration.spawn({ x: WIDE / 2, y: TALL / 2, texture: 'one_ground', anchorX: 0.5, anchorY: 0.5, sortOffsetY: -TALL });
    Plant.spawn({ x: WIDE / 2, y: TALL / 2 + 6 });
  }

  update() {
    this.look();
    this._panel?.update();
  }

  /** The plant in the middle of what the panel leaves free. */
  look() {
    const size = `${innerWidth}x${innerHeight}`;
    if (size === this._size) return;
    this._size = size;
    const narrow = innerWidth < 700;
    const free = narrow ? innerHeight * 0.5 : innerHeight;
    const zoom = Math.max(2, Math.min(free / 118, (narrow ? innerWidth : innerWidth - 310) / 130));
    Camera.setZoom(zoom);
    Camera.centerOn(WIDE / 2 - (narrow ? 0 : 155 / zoom), TALL / 2 - 14 + (narrow ? (innerHeight * 0.25) / zoom : 0));
  }

  async destroy() {
    this._panel?.remove();
    this._panel = null;
    await super.destroy();
  }
}
