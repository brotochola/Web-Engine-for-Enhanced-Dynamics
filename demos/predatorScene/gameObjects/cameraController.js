import { MySoldier } from './mySoldier.js';

const { Camera, Transform } = WEED;

const PAD = 0.25;
const SMOOTH = 0.12;
const SHRINK = 0.08;

let holdMinX = 0;
let holdMinY = 0;
let holdMaxX = 0;
let holdMaxY = 0;
let holdReady = false;

export function resetSquadCameraHold() {
  holdReady = false;
}

/**
 * The squad camera: the view follows the squad's (held) bounding box, zoomed to fit it. The box's centre moves, so this
 * calls Camera.follow every tick with it; the engine eases the view there on its drawn frames. The first follow's first
 * drawn frame is on the squad, at the zoom that fits it.
 * @param {number} dtRatio this tick's length in 60 Hz frames: how fast the held box shrinks back to the squad
 * @param {number} [pinZoom] the page's ?zoom= (0: none): the view follows the squad at that zoom instead of fitting it.
 *   N-248: the scene used to set the pinned zoom after this, and the two zooms fought every frame.
 */
export function updateSquadCamera(dtRatio, pinZoom = 0) {
  const indices = MySoldier.getAllActive();
  const n = indices ? indices.length : 0;
  if (n === 0) {
    holdReady = false;
    Camera.targetZoom = 1;
    return;
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const idx = indices[i];
    const x = Transform.x[idx];
    const y = Transform.y[idx];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }

  const shrink = Math.min(1, SHRINK * (dtRatio > 0 ? dtRatio : 1));
  const firstFrame = !holdReady;
  if (firstFrame) {
    holdMinX = minX;
    holdMinY = minY;
    holdMaxX = maxX;
    holdMaxY = maxY;
    holdReady = true;
  } else {
    holdMinX = minX < holdMinX ? minX : holdMinX + (minX - holdMinX) * shrink;
    holdMinY = minY < holdMinY ? minY : holdMinY + (minY - holdMinY) * shrink;
    holdMaxX = maxX > holdMaxX ? maxX : holdMaxX + (maxX - holdMaxX) * shrink;
    holdMaxY = maxY > holdMaxY ? maxY : holdMaxY + (maxY - holdMaxY) * shrink;
  }

  const spanX = Math.max(holdMaxX - holdMinX, 1);
  const spanY = Math.max(holdMaxY - holdMinY, 1);
  const zoomX = (Camera.canvasWidth * (1 - 2 * PAD)) / spanX;
  const zoomY = (Camera.canvasHeight * (1 - 2 * PAD)) / spanY;
  let zoom = pinZoom > 0 ? pinZoom : Math.min(zoomX, zoomY, 1);
  if (zoom < Camera.minZoom) zoom = Camera.minZoom;

  const centerX = (holdMinX + holdMaxX) * 0.5;
  const centerY = (holdMinY + holdMaxY) * 0.5;
  // The first frame with a squad zooms at once: the follow puts the view on the squad, and its zoom must fit it there.
  if (firstFrame) Camera.setZoom(zoom);
  Camera.targetZoom = zoom;
  Camera.follow(centerX, centerY, SMOOTH);
}
