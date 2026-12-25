// A field of a hundred thousand of One Plant's eggplants (demos/onePlantScene), to see how it does: each is born, grows, flowers,
// gives fruits of its own colour and dies, and their seeds take the bare plots. Drag, WASD or the arrows move the view, the
// wheel or a pinch zooms.

import { dragView } from '../ecosystemScene/dragView.js';
import { LOGIC_WORKERS, SPATIAL_WORKERS } from '../ecosystemScene/params.js';
import { COLS, EDGE, Field, MOST_FRUITS, PLOTS, ROWS, TALL, WIDE, WORLD_H, WORLD_W } from './field.js';
import { Panel } from './panel.js';
import { Plant, Rain, Sower } from './plant.js';

const { Scene, Camera, LAYER_KIND } = WEED;

const IMG = '/demos/plantFieldScene/img/';
const MAX_ZOOM = 5;

export class PlantFieldScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    seed: 5,
    physics: { enabled: false },
    logic: { numberOfLogicWorkers: LOGIC_WORKERS, staggeredUpdates: true },
    spatial: { cellSize: 128, maxEntitiesPerCell: 32, numberOfSpatialWorkers: SPATIAL_WORKERS },
    particle: { maxParticlesPerThread: 0, decals: false },
    // Room for what each plant could have, to the engine's most. They are not drawn from far, where they are under a pixel.
    decoration: { maxDecorations: Math.min(1_048_575, PLOTS * MOST_FRUITS) },
    lighting: { enabled: false },
    renderer: { backend: 'webgl', ySort: true, atlasScaleMode: 'nearest' },
    layers: {
      earth: { kind: LAYER_KIND.TILING, texture: 'field_earth', tileScale: 1, parallax: 1, zIndex: 0 },
      soil: {
        zIndex: 1,
        shader: {
          fragment: { webgl: '/demos/plantFieldScene/shaders/soil.frag' },
          worldRect: { width: WORLD_W, height: WORLD_H },
          textures: [{ name: 'plots', format: 'rgba8unorm', size: { width: COLS, height: ROWS } }],
          uniforms: {
            uShown: { value: 0, type: 'f32' }, uEdge: { value: EDGE, type: 'f32' }, uWide: { value: WIDE, type: 'f32' }, uTall: { value: TALL, type: 'f32' },
          },
        },
      },
    },
  };

  static assets = {
    textures: { field_earth: `${IMG}earth.png` },
    spritesheets: { field: { json: `${IMG}field.json`, png: `${IMG}field.png` } },
  };

  static sharedResources = [[Field, Field.schema]];

  static entities = [[Plant, PLOTS], [Sower, 1], [Rain, 1]];

  _panel = null;
  _stopListening = null;

  create() {
    this._panel = new Panel();
    Camera.setFree(true, { maxZoom: MAX_ZOOM, panSpeed: 14, smoothing: 0.25 });
    this._stopListening = dragView(MAX_ZOOM, 'button, .plant-field, .debug-ui-header');
    Sower.spawn();
    Camera.setZoom(2);
    Camera.centerOn(WORLD_W / 2, WORLD_H / 2);
  }

  update() {
    this._panel?.update();
  }

  async destroy() {
    this._stopListening?.();
    this._stopListening = null;
    this._panel?.remove();
    this._panel = null;
    await super.destroy();
  }
}
