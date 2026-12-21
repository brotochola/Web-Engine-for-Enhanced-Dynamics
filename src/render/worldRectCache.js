/**
 * E-504: a worldRect layer (`shader.worldRect`, one world-sized rectangle under a fragment shader) is painted into a
 * target of its own, the size of the canvas, only when what it shows changed: the camera (position, zoom, roll), the
 * canvas' size, its uniforms or one of its pictures. The target is the layer on the stage, drawn 1:1. A procedural floor
 * (Buenos Aires': 1.9 of the 5.9 ms of GPU a frame at 22 h on a GTX 1650; on an Intel HD 620 it drew 16.6 fps without
 * the cache and 21.2 with it) then costs a copy while the camera holds.
 *
 * It adapts: a view that changes WORLD_RECT_DIRECT_AFTER frames in a row (a camera that follows something, a picture
 * uploaded every frame, a shader that reads the frame's time) gives up the target, and the layer's mesh draws on the
 * stage as without a cache (no copy); WORLD_RECT_HOLD_FRAMES frames of the same view bring the target back. So the cache
 * is the default, and `shader.cache: false` paints every frame.
 */

/** The engine's frame uniforms that change every frame (applyEngineLookUniforms); the others follow the camera. */
const WORLD_RECT_EVERY_FRAME_UNIFORMS = Object.freeze(['uTime', 'uDt']);
/** Frames of a changing view the target is painted for before the layer draws on the stage instead. */
export const WORLD_RECT_DIRECT_AFTER = 2;
/** Frames of the same view, drawn on the stage, before the target is painted again and shown. */
export const WORLD_RECT_HOLD_FRAMES = 2;
/**
 * N-292: frames in a row with a picture uploaded after which the layer gives its cache up for good (worldRectGivesUp).
 * A picture written every frame can never be held, and the cached layout (a holder of the stage mesh and the target's
 * sprite) cost textureUploadStressScene's renderer 2.8 times the plain mesh's frame even while it drew directly.
 */
export const WORLD_RECT_UPLOADS_GIVE_UP = 30;

/**
 * N-292: count a frame's picture upload against the cache; true once the layer has uploaded a picture
 * WORLD_RECT_UPLOADS_GIVE_UP frames in a row, when it should leave its cache for the plain stage mesh. A frame without an
 * upload starts the count again, so a picture written now and then (a terrain, a fog of war) keeps its cache.
 * @param {ReturnType<typeof createWorldRectCache>} c
 * @param {boolean} uploaded whether a picture of the layer went up this frame
 */
export function worldRectGivesUp(c, uploaded) {
  c.uploadRun = uploaded ? c.uploadRun + 1 : 0;
  return c.uploadRun >= WORLD_RECT_UPLOADS_GIVE_UP;
}

/** worldRectCacheStep's answers: what the layer does this frame. */
export const WORLD_RECT_SHOW = 0; // the target shows, as painted
export const WORLD_RECT_PAINT = 1; // paint the target, and show it
export const WORLD_RECT_DIRECT = 2; // the mesh draws on the stage, the target hidden
/** E-703 (worldRectScrollStep only): the target shifted by whole pixels (dx, dy) and the strips that came into view painted. */
export const WORLD_RECT_SCROLL = 3;

/**
 * What the target was last painted for, and the adaptive state. Doubles start as NaN, so the first frame paints.
 * E-703: sx, sy are the camera in whole target pixels the target holds (worldRectScrollStep), dx, dy the last scroll.
 * @returns {{ drawn: boolean, zoom: number, x: number, y: number, rot: number, w: number, h: number,
 *   direct: boolean, staleRun: number, held: number, uploadRun: number, sx: number, sy: number, dx: number, dy: number }}
 */
export function createWorldRectCache() {
  return {
    drawn: false, zoom: NaN, x: NaN, y: NaN, rot: NaN, w: 0, h: 0, direct: false, staleRun: 0, held: 0, uploadRun: 0,
    sx: 0, sy: 0, dx: 0, dy: 0,
  };
}

/**
 * Whether the view changed since it was recorded (`changed`: its uniforms or pictures changed this frame, or it reads the
 * frame's time); when it did, this view is recorded.
 * @param {ReturnType<typeof createWorldRectCache>} c
 * @param {number} zoom
 * @param {number} x camera x
 * @param {number} y camera y
 * @param {number} rot camera roll
 * @param {number} w canvas width (px)
 * @param {number} h canvas height (px)
 * @param {boolean} changed
 */
export function worldRectCacheStale(c, zoom, x, y, rot, w, h, changed) {
  if (!changed && c.drawn && c.zoom === zoom && c.x === x && c.y === y && c.rot === rot && c.w === w && c.h === h) {
    return false;
  }
  c.drawn = true;
  c.zoom = zoom;
  c.x = x;
  c.y = y;
  c.rot = rot;
  c.w = w;
  c.h = h;
  return true;
}

/**
 * What the layer does this frame (WORLD_RECT_SHOW, WORLD_RECT_PAINT or WORLD_RECT_DIRECT), from its view and the
 * adaptive state: paint on a change, until WORLD_RECT_DIRECT_AFTER changes in a row send it to the stage, where it stays
 * until the view holds WORLD_RECT_HOLD_FRAMES frames. Arguments as worldRectCacheStale's.
 */
export function worldRectCacheStep(c, zoom, x, y, rot, w, h, changed) {
  const stale = worldRectCacheStale(c, zoom, x, y, rot, w, h, changed);
  if (c.direct) {
    if (stale) {
      c.held = 0;
      return WORLD_RECT_DIRECT;
    }
    if (++c.held < WORLD_RECT_HOLD_FRAMES) return WORLD_RECT_DIRECT;
    c.direct = false;
    c.staleRun = 0;
    return WORLD_RECT_PAINT;
  }
  if (!stale) {
    c.staleRun = 0;
    return WORLD_RECT_SHOW;
  }
  if (++c.staleRun > WORLD_RECT_DIRECT_AFTER) {
    c.direct = true;
    c.held = 0;
    return WORLD_RECT_DIRECT;
  }
  return WORLD_RECT_PAINT;
}

/**
 * E-703: worldRectCacheStep for a worldRect layer, whose target can scroll. Without roll the target is painted for the
 * camera in whole pixels (sx = round(x · zoom), as the sprites of a nearest atlas snap, N-302), so a camera that only
 * moved (same zoom, roll, canvas, uniforms and pictures) needs the target shifted by the whole pixels it moved and the
 * strips that came into view painted (WORLD_RECT_SCROLL, the shift in c.dx, c.dy); under a pixel, nothing. A pan never
 * sends the layer to the stage: a camera that follows a player costs a copy and a strip a frame, not the whole screen.
 * With roll the layer keeps worldRectCacheStep's rule (exact camera, no scroll). A shift of a whole canvas or more paints.
 */
export function worldRectScrollStep(c, zoom, x, y, rot, w, h, changed) {
  if (rot !== 0) return worldRectCacheStep(c, zoom, x, y, rot, w, h, changed);
  const sx = Math.round(x * zoom);
  const sy = Math.round(y * zoom);
  // Only the position may differ from the recorded view: the target's picture is still right, shifted.
  const panOnly = c.drawn && !changed && c.zoom === zoom && c.rot === 0 && c.w === w && c.h === h;
  c.drawn = true;
  c.zoom = zoom;
  c.x = x;
  c.y = y;
  c.rot = 0;
  c.w = w;
  c.h = h;
  if (c.direct) {
    if (!panOnly) {
      c.held = 0;
      return WORLD_RECT_DIRECT;
    }
    if (++c.held < WORLD_RECT_HOLD_FRAMES) return WORLD_RECT_DIRECT;
    c.direct = false;
    c.staleRun = 0;
    c.sx = sx;
    c.sy = sy;
    return WORLD_RECT_PAINT;
  }
  if (panOnly) {
    c.staleRun = 0;
    const dx = sx - c.sx;
    const dy = sy - c.sy;
    if (dx === 0 && dy === 0) return WORLD_RECT_SHOW;
    c.sx = sx;
    c.sy = sy;
    if (dx >= w || -dx >= w || dy >= h || -dy >= h) return WORLD_RECT_PAINT;
    c.dx = dx;
    c.dy = dy;
    return WORLD_RECT_SCROLL;
  }
  c.sx = sx;
  c.sy = sy;
  if (++c.staleRun > WORLD_RECT_DIRECT_AFTER) {
    c.direct = true;
    c.held = 0;
    return WORLD_RECT_DIRECT;
  }
  return WORLD_RECT_PAINT;
}

/** Floats a scroll's strips take: two quads (the columns, then the rows) of four corners, x and y each. */
export const WORLD_RECT_STRIP_FLOATS = 16;

/**
 * E-703: the strips a scroll of (dx, dy) whole pixels brings into view on a w × h target painted for the camera (sx, sy)
 * in whole pixels at this zoom, as world-space quads for the layer's paint shader (its vertex takes world positions): the
 * columns of the side it moved towards, full height, then the rows, without those columns, so no pixel is painted twice
 * (a second coat would blend over the first where the shader writes alpha). A strip not needed is a quad of no area.
 * Corners in the quad's order (x0 y0, x1 y0, x1 y1, x0 y1); pixel edges, so a pixel is in a strip when its centre is.
 * @param {Float32Array} out WORLD_RECT_STRIP_FLOATS floats
 */
export function writeWorldRectStrips(out, dx, dy, w, h, sx, sy, zoom) {
  // Columns: [w - dx, w) moving right, [0, -dx) moving left.
  const c0 = dx > 0 ? w - dx : 0;
  const c1 = dx > 0 ? w : dx < 0 ? -dx : 0;
  // Rows: [h - dy, h) or [0, -dy), across the columns the first quad left.
  const r0 = dy > 0 ? h - dy : 0;
  const r1 = dy > 0 ? h : dy < 0 ? -dy : 0;
  const rx0 = dx < 0 ? -dx : 0;
  const rx1 = dx > 0 ? w - dx : w;
  writeQuad(out, 0, c0, 0, c1, dx === 0 ? 0 : h, sx, sy, zoom);
  writeQuad(out, 8, rx0, r0, dy === 0 ? rx0 : rx1, r1, sx, sy, zoom);
}

function writeQuad(out, at, px0, py0, px1, py1, sx, sy, zoom) {
  const x0 = (px0 + sx) / zoom;
  const x1 = (px1 + sx) / zoom;
  const y0 = (py0 + sy) / zoom;
  const y1 = (py1 + sy) / zoom;
  out[at] = x0;
  out[at + 1] = y0;
  out[at + 2] = x1;
  out[at + 3] = y0;
  out[at + 4] = x1;
  out[at + 5] = y1;
  out[at + 6] = x0;
  out[at + 7] = y1;
}

/**
 * Whether a layer's fragment source reads a uniform that changes every frame. The source, not the uniform map: the
 * engine adds its frame uniforms to every look's map (Layer._mergeReservedLookUniforms), read or not.
 */
export function readsFrameTime(fragmentSource) {
  if (typeof fragmentSource !== 'string') return false;
  for (let i = 0; i < WORLD_RECT_EVERY_FRAME_UNIFORMS.length; i++) {
    if (new RegExp(`\\b${WORLD_RECT_EVERY_FRAME_UNIFORMS[i]}\\b`).test(fragmentSource)) return true;
  }
  return false;
}
