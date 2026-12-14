// Predator with DX-LIGHT3D's pieces on: ?light3d=1 (DX_LIGHT3D_PLAN.md F11). An oblique camera (camera.pitch), the sun's and
// the lamps' shadow maps, self-shadow and pixel depth; the light bench's barn as each house, Predator's own copy at half size
// with 16 views (assets/granero16*), each house turned at random (a box for its shadow), and the bench's trees, borrowed by
// path from demos/lightBenchScene/assets/, all with their height and normal maps (the trees cast their silhouettes); lamp
// posts that cast the sun's shadow; fires and bonfires no light touches (spriteRenderer.unshaded). People are DirectionalSprites
// already: each light sees its own view of them. ?light3d=1&hour=22 pins the hour (no day cycle): night, with the lamps.
//
// Without the knob nothing here changes a thing: Predator is the engine's regression guard, and its default draws and costs
// what it did. WEED.params is the same on the page and in every worker, so every thread lists the same components.

import { BENCH_ASSETS } from '../lightBenchScene/assets/index.js';

export const LIGHT3D = WEED.params?.get('light3d') === '1';

/** Where the light bench keeps its farm's renders and their twins. */
const FARM = '/demos/lightBenchScene/assets/';

/** The camera LPC art and the farm's renders were drawn with: the floor at 0.736, a px of height rising 0.752 px. */
export const ART_FLOOR_SCALE_Y = 0.7364193217154872;
export const ART_HEIGHT_SCALE_Y = 0.7516549042792687;
/** camera.pitch, radians: about 47° above the floor (the scales above win where both are given). */
export const LIGHT3D_PITCH = 0.82;

/** A farm sheet with its height and normal maps, as the scene's assets list it. */
export function farmSheet(name) {
  return {
    json: `${FARM}${name}.json`,
    png: `${FARM}${name}.png`,
    heightMap: `${FARM}${name}_h.png`,
    normalMap: `${FARM}${name}_n.png`,
  };
}

/**
 * The barn: the bench's granero at half its resolution (half the atlas space and video memory) and every other view of its
 * 32, so view k is the model turned k sixteenths of a turn counter-clockwise on the floor; drawn at twice the scale
 * (HOUSE_SCALE), so it stands as big as the bench's did. Its colour was resampled by area, its heights (px of its own
 * picture) halved with it, its normals averaged and renormalized; its json's frames, footprints, box, hull and tallest
 * point are the bench's halved.
 */
const BARN_FILES = '/demos/predatorScene/assets/granero16';
export const BARN_SHEET = {
  json: `${BARN_FILES}.json`,
  png: `${BARN_FILES}.png`,
  heightMap: `${BARN_FILES}_h.png`,
  normalMap: `${BARN_FILES}_n.png`,
};

/**
 * The barn's cell anchor (every view's foot there), its views, its tallest point (px), its box (x0, x1, y0, y1, height;
 * floor px, unturned: the bench's halved) and its scale here.
 */
export const BARN = {
  anchorX: 0.5,
  anchorY: 0.651584,
  views: 16,
  zmax: 114.15,
  box: [-73.35, 73.35, -78.1, 78.15, 114.15],
};
/** The barn's scale: the bench's 0.6 times 2, its picture being half the bench's. */
export const HOUSE_SCALE = 1.2;

/** The bench's trees: their anchor. */
export const FARM_TREES = BENCH_ASSETS.arboles;
