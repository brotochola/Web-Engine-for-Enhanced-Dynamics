/**
 * The world a camera shows as a box, min x, min y, max x, max y, into `out`; of a turned camera, the box round it.
 * @param {Float32Array|Float64Array} out
 * @param {number} cameraX the view's corner, as if it were not turned
 * @param {number} cameraY
 * @param {number} width the view's size in world px
 * @param {number} height
 * @param {number} rotation radians, about the view's middle
 */
export function cameraViewBox(out, cameraX, cameraY, width, height, rotation) {
  let halfX = width * 0.5;
  let halfY = height * 0.5;
  const middleX = cameraX + halfX;
  const middleY = cameraY + halfY;
  if (rotation) {
    const c = Math.abs(Math.cos(rotation));
    const s = Math.abs(Math.sin(rotation));
    const turnedX = halfX * c + halfY * s;
    halfY = halfX * s + halfY * c;
    halfX = turnedX;
  }
  out[0] = middleX - halfX;
  out[1] = middleY - halfY;
  out[2] = middleX + halfX;
  out[3] = middleY + halfY;
}
