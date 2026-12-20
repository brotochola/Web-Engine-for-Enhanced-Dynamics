// A drawn frame of the camera without a pre-render worker: what pre-render's latchCamera does once a frame
// (Camera.readDrawnWords, then Camera.stepDrawnCamera), with no followed entity in the frame. For tests of a camera that
// follows a point (Camera.follow, the free camera) or none; an entity's follow needs its drawn pose: run pre-render's own
// latchCamera (tests/node/cameraFollowDrawn.test.js).
import { Camera, FOLLOW_INPUT_LENGTH } from '../../src/core/camera.js';

const follow = new Float64Array(FOLLOW_INPUT_LENGTH);
const out = new Float64Array(4);

/**
 * One drawn frame `ms` after the last, from the camera's own words.
 * @param {number} ms
 * @returns {Float64Array} [zoom, x, y, rotation], until the next call
 */
export function drawCameraFrame(ms) {
  Camera.readDrawnWords(Camera._data);
  follow[0] = 0;
  return Camera.stepDrawnCamera(ms, follow, out);
}
