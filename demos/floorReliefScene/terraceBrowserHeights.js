// The terrace "made in the browser" (floorLayout.js, TERRACE_WAYS): the URL of heights made from terrace.png's pixels
// (browserHeights.js), made once as this module loads. The scene copies its assets when it is made, so the URL has to be
// there before: the scene's module imports this one, and the page waits for its top-level await.
//
// Off the page (the engine's workers import the scene's module too, and so do the Node tests) nothing is made and
// nothing is awaited: the shipped height map's URL stands in, unused. The await is here and not in the scene's module
// because a bundled worker evaluates a scene module as a function, which reads its names without waiting.
import { heightMapUrlFromTileset } from './browserHeights.js';
import { TERRACE_TILE } from './floorLayout.js';

const ASSETS = '/demos/floorReliefScene/assets/';
const SHIPPED_HEIGHTS = ASSETS + 'terrace_height.png';

export const TERRACE_BROWSER_HEIGHTS =
  typeof document === 'undefined' ? SHIPPED_HEIGHTS : await heightMapUrlFromTileset(ASSETS + 'terrace.png', TERRACE_TILE, SHIPPED_HEIGHTS);
