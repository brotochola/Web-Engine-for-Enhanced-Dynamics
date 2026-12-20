// Camera.js - Static camera interface for cross-worker access
// Provides consistent camera state via SharedArrayBuffer
// Pattern follows Mouse and Keyboard static classes

import { Transform } from '../components/transform.js';
import Keyboard from './keyboard.js';
import { Mouse } from './mouse.js';
import { rotatedHalfExtents, viewScreenToWorld, viewWorldToScreen } from '../util/viewBounds.js';
import { memoryFence } from '../util/memoryFence.js';
import { onSceneResetStatics } from '../util/sceneReset.js';

const INF = Infinity;
/** A 60 Hz frame (ms): a follow's smoothing is the share of the way it closes in one, whatever the frame rate. */
const FRAME_MS_60 = 1000 / 60;
/** The look-ahead's velocity settles over this many ms, so a drawn frame that repeats or skips a tick does not jolt it. */
const LOOK_VELOCITY_MS = 50;
/** The generations count in a float32 word, exact below 2^24. */
const GEN_WRAP = 16777216;
/** The words a drawn frame reads (0..15: everything but the lock), and where the look-ahead and the zoom's anchor go in
 * that copy. */
const WORDS = 16;
const W_LOOK = 16;
const W_ANCHOR_X = 17;
const W_ANCHOR_Y = 18;

// Pre-render's drawn camera, a Float64Array in its realm (stepDrawnCamera): whether it holds a view yet, its zoom and
// centre (world px), the position and zoom generations it took last, and the look-ahead's velocity: the followed slot it
// tracks (0: none), that entity's last drawn pose and the time of its frame, which clock that time is on (1: the logic
// frame's, 2: this realm's own), the velocity (px/s), this realm's own clock (ms), and what the view followed last frame
// (the entity's slot, -1 a point, 0 nothing: a follow of anything else starts on it).
const D_VALID = 0;
const D_ZOOM = 1;
const D_CX = 2;
const D_CY = 3;
const D_POSITION_GEN = 4;
const D_ZOOM_GEN = 5;
const D_TRACK = 6;
const D_LAST_X = 7;
const D_LAST_Y = 8;
const D_LAST_T = 9;
const D_TIME_KIND = 10;
const D_VX = 11;
const D_VY = 12;
const D_CLOCK = 13;
const D_FOLLOWED = 14;
const DRAWN_STATE = 15;

/**
 * What the worker that draws hands stepDrawnCamera about the followed entity, in a Float64Array of FOLLOW_INPUT_LENGTH:
 * ACTIVE 1 when the entity is in the drawn frame, X/Y its drawn pose (world px), VX/VY its velocity (px/s) when
 * HAS_VELOCITY is 1 (a body), TIME the simulation clock (ms) of the logic frame its pose comes from (NaN: none).
 */
export const FOLLOW_INPUT = Object.freeze({ ACTIVE: 0, X: 1, Y: 2, VX: 3, VY: 4, HAS_VELOCITY: 5, TIME: 6 });
export const FOLLOW_INPUT_LENGTH = 7;

/**
 * Camera center that keeps the entity inside a world-pixel box.
 * A non-positive half on an axis tracks the entity on that axis.
 * @param {number} entityX
 * @param {number} entityY
 * @param {number} centerX
 * @param {number} centerY
 * @param {number} halfW
 * @param {number} halfH
 * @param {{x: number, y: number}} [out]
 * @returns {{x: number, y: number}}
 */
export function deadzoneCenter(entityX, entityY, centerX, centerY, halfW, halfH, out) {
  const dest = out || { x: 0, y: 0 };
  dest.x = centerX;
  dest.y = centerY;
  if (halfW > 0) {
    const dx = entityX - centerX;
    if (dx > halfW) dest.x = entityX - halfW;
    else if (dx < -halfW) dest.x = entityX + halfW;
  } else {
    dest.x = entityX;
  }
  if (halfH > 0) {
    const dy = entityY - centerY;
    if (dy > halfH) dest.y = entityY - halfH;
    else if (dy < -halfH) dest.y = entityY + halfH;
  } else {
    dest.y = entityY;
  }
  return dest;
}

/**
 * The camera, one for the scene, its words in a SharedArrayBuffer Float32Array of FLOAT_COUNT.
 *
 * What the game sets (any thread that drives the camera writes these, under the seqlock at IDX_FOLLOW_SEQ; a logic
 * frame's capture copies words 0..16 with the entities' poses, logicCapture.js):
 *   0 zoom, 1 x, 2 y   the view's zoom and top-left as last set (setZoom, centerOn, setPosition, the setters)
 *   3, 4               the point Camera.follow follows (NaN: none)
 *   5                  targetZoom: a follow eases the zoom toward it
 *   6                  the entity Camera.followEntity follows, + 1 (0: none)
 *   7, 8               the position and zoom generations: every write of x/y, of zoom, counts one
 *   9                  rotation (radians)
 *   10, 11             the deadzone's half width and height (world px)
 *   12, 13, 14         the shake: amplitude, duration (ms), generation
 *   15                 the follow's smoothing (0..1)
 *   16                 Int32 seqlock
 * Read live by the worker that draws (not in the capture):
 *   17                 the look-ahead (s)
 *   24, 25             the zoom's anchor: the screen point a follow's zoom eases about, as its offset from the canvas
 *                      centre (px; 0, 0: the centre). The free camera's wheel sets it to the pointer (under the seqlock)
 * The drawn camera: the worker that draws (pre-render) eases the follow once a drawn frame (stepDrawnCamera) and writes
 * what it drew here, under its own seqlock at 23, for every other thread's x, y, zoom and screen helpers:
 *   18 zoom, 19 x, 20 y, 21 and 22 the position and zoom generations it has taken
 *
 * A follow is a mode: followEntity or follow once and the camera keeps following, every drawn frame, toward the entity
 * where it is drawn (a body or not) or toward the point, with its smoothing on the time between drawn frames. Calling
 * them every tick does the same. A position set (centerOn, setPosition, x, y) moves the view there and ends the follow; a
 * zoom set keeps the view's centre and the follow.
 *
 * The free camera (setFree, on the main thread) is a follow of its own point, made again every frame by updateFree: while
 * it is on, a follow, followEntity or clearFollowTarget of the game's lasts until that frame. A position set moves its
 * point (the view stays where the set put it); setFreeTarget eases it to a point.
 */
export class Camera {
  // SharedArrayBuffer view: Float32Array[FLOAT_COUNT]
  static _data = null;
  static FLOAT_COUNT = 26;
  static IDX_ZOOM = 0;
  static IDX_X = 1;
  static IDX_Y = 2;
  static IDX_FOLLOW_X = 3;
  static IDX_FOLLOW_Y = 4;
  static IDX_TARGET_ZOOM = 5;
  static IDX_FOLLOW_ENTITY = 6;
  static IDX_POSITION_GEN = 7;
  static IDX_ZOOM_GEN = 8;
  static IDX_ROTATION = 9;
  static IDX_DEADZONE_X = 10;
  static IDX_DEADZONE_Y = 11;
  static IDX_SHAKE_AMP = 12;
  static IDX_SHAKE_DUR = 13;
  /** Bumped by shake(), after amp and dur. Was the elapsed time before N-14. */
  static IDX_SHAKE_GEN = 14;
  static IDX_FOLLOW_SMOOTHING = 15;
  /** Int32 seqlock guarding every write of the words above. */
  static IDX_FOLLOW_SEQ = 16;
  static IDX_LOOK_AHEAD = 17;
  static IDX_DRAWN_ZOOM = 18;
  static IDX_DRAWN_X = 19;
  static IDX_DRAWN_Y = 20;
  static IDX_DRAWN_POSITION_GEN = 21;
  static IDX_DRAWN_ZOOM_GEN = 22;
  /** Int32 seqlock guarding the drawn camera's words (its only writer: the worker that draws). */
  static IDX_DRAWN_SEQ = 23;
  static IDX_ZOOM_ANCHOR_X = 24;
  static IDX_ZOOM_ANCHOR_Y = 25;

  // Canvas dimensions (needed for centering calculations)
  static _canvasWidth = 0;
  static _canvasHeight = 0;
  // DX-WORLD3D 1b: screen px a px of height rises (config.camera's heightScaleY), for points above the floor.
  static _heightScaleY = 0;

  // World bounds (for clamping camera to world edges)
  static _worldWidth = Infinity;
  static _worldHeight = Infinity;

  /** Reused by getViewportBounds() when no out-param is passed. */
  static _viewportBoundsScratch = {
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    width: 0,
    height: 0,
  };
  static _followTargetScratch = { x: 0, y: 0 };
  static _deadzoneScratch = { x: 0, y: 0 };
  static _shakeScratch = { x: 0, y: 0 };
  // N-14: the reader's own clock for the current shake (advanceShake's worker).
  static _shakeSeenGen = 0;
  static _shakeElapsed = Infinity; // a double from the start: it holds fractions
  static _shakePhase = 1;
  static _worldToScreenScratch = { x: 0, y: 0 };
  static _screenToWorldScratch = { x: 0, y: 0 };
  static _isOnScreenScratch = { x: 0, y: 0 };
  static _viewExtScratch = { halfW: 0, halfH: 0 };

  // Zoom limits
  static _maxZoom = 50;

  /** The smoothing follow and followEntity take when given none (0-1, lower = smoother). */
  static _smoothing = 0.1;

  /** Int32 seqlock view of IDX_FOLLOW_SEQ, or null for non-shared test buffers. */
  static _followSeq = null;
  /** Int32 seqlock view of IDX_DRAWN_SEQ, or null for non-shared test buffers. */
  static _drawnSeq = null;
  /** Nesting depth of camera writes in this realm; only the outermost moves the seqlock. */
  static _writeDepth = 0;
  /** A drawn frame's copy of the words (readDrawnWords: 0..15, then the look-ahead and the zoom's anchor), and one being
   * read. */
  static _words = new Float64Array(WORDS + 3);
  static _wordsTry = new Float64Array(WORDS + 1);
  /** The screen helpers' copy of the words, when no drawn camera has taken the newest write. */
  static _viewWords = new Float64Array(WORDS + 1);
  /** The drawn camera as read: zoom, x, y, its position and zoom generations. */
  static _drawnRead = new Float64Array(5);
  /** This realm's drawn camera, when it is the worker that draws (D_* above). */
  static _drawn = new Float64Array(DRAWN_STATE);
  /** Drawn camera for the screen helpers, and the two lock counters it was resolved at (see _drawnView). */
  static _view = { zoom: 1, x: 0, y: 0, rotation: 0 };
  static _viewSeq = -1;
  static _viewDrawnSeq = -1;

  // Free-cam (WASD/arrows pan + wheel zoom). Ticked by Scene via updateFree().
  static _free = false;
  static _freePanSpeed = 10;
  static _freeZoomSensitivity = 0.001;
  static _freeSmoothing = 0.15;
  static _freeArrows = true;
  static _freeMaxZoom = null;
  /** The point the free camera follows: where the view's centre goes once a wheel's zoom is done. */
  static _freeFollowX = 0;
  static _freeFollowY = 0;
  static _freeZoomPaused = false;
  /** The zoom's anchor the free camera wrote last (IDX_ZOOM_ANCHOR_X/Y: the pointer at its last wheel; 0, 0 none). */
  static _freeZoomAnchorX = 0;
  static _freeZoomAnchorY = 0;
  static _freeAnchorScratch = { x: 0, y: 0 };
  /** performance.now() at the last updateFree (NaN: none yet): its frame time. */
  static _freeLastNow = NaN;

  // ============================================
  // INITIALIZATION
  // ============================================

  /**
   * Initialize camera with shared data buffer
   * @param {Float32Array} data - Float32Array view (see FLOAT_COUNT)
   * @param {number} canvasWidth - Canvas width in pixels
   * @param {number} canvasHeight - Canvas height in pixels
   * @param {number} [heightScaleY=0] - DX-WORLD3D 1b: the scene camera's heightScaleY (cameraHeightScaleY)
   */
  static initialize(data, canvasWidth = 0, canvasHeight = 0, heightScaleY = 0) {
    this._data = data;
    this._canvasWidth = canvasWidth;
    this._canvasHeight = canvasHeight;
    this._heightScaleY = +heightScaleY || 0;
    this._followSeq = this._bindSeq(data, this.IDX_FOLLOW_SEQ);
    this._drawnSeq = this._bindSeq(data, this.IDX_DRAWN_SEQ);
    this._writeDepth = 0;
    this._viewSeq = -1;
    this._viewDrawnSeq = -1;
    this._drawn.fill(0);
    // A shake already in the buffer is not this reader's to play (it may have
    // ended long ago: nothing zeroes it any more).
    this._shakeSeenGen = data && data.length > this.IDX_SHAKE_GEN ? data[this.IDX_SHAKE_GEN] : 0;
    this._shakeElapsed = Infinity;
    this._shakePhase = 1;
    if (this._data && this._data.length > this.IDX_TARGET_ZOOM) {
      // Keep buffer fields in a valid state for readers across workers.
      this._data[this.IDX_TARGET_ZOOM] = this._data[this.IDX_TARGET_ZOOM] > 0
        ? this._data[this.IDX_TARGET_ZOOM]
        : (this._data[this.IDX_ZOOM] || 1);
    }
  }

  /**
   * Bind an Int32 seqlock word of the camera SAB. Plain ArrayBuffers (Node tests) run single-threaded and need no lock.
   * @param {Float32Array|null} data
   * @param {number} index
   * @returns {Int32Array|null}
   */
  static _bindSeq(data, index) {
    if (!data || !data.buffer) return null;
    if (typeof SharedArrayBuffer === 'undefined') return null;
    if (!(data.buffer instanceof SharedArrayBuffer)) return null;
    const byteOffset = data.byteOffset + index * 4;
    if (byteOffset + 4 > data.buffer.byteLength) return null;
    return new Int32Array(data.buffer, byteOffset, 1);
  }

  /**
   * Mark the start of a camera write (seqlock becomes odd). Every write of
   * zoom, x/y or the follow fields goes inside one, so the drawn camera reads
   * them as a set. Nested calls only count depth.
   */
  static _followWriteBegin() {
    if (this._writeDepth++ === 0 && this._followSeq) {
      Atomics.add(this._followSeq, 0, 1);
      memoryFence();
    }
  }

  /** Mark the end of a camera write (seqlock becomes even at the outermost end). */
  static _followWriteEnd() {
    if (--this._writeDepth === 0 && this._followSeq) Atomics.add(this._followSeq, 0, 1);
  }

  /**
   * Copy words 0..15 of `data` and the live look-ahead into `out`, as one set: under the seqlock when `data` is the
   * camera's own (four tries; then `out` keeps the last whole set), as they are when it is a copy no one writes (N-701:
   * logicCapture.js, a logic frame's).
   * @param {Float32Array} data
   * @param {Float64Array} out
   */
  static _readWords(data, out) {
    const own = this._data;
    out[W_LOOK] = own && own.length > this.IDX_LOOK_AHEAD ? own[this.IDX_LOOK_AHEAD] : 0;
    const seq = data === own ? this._followSeq : null;
    if (!seq) {
      for (let i = 0; i < WORDS; i++) out[i] = data[i];
      return;
    }
    const tmp = this._wordsTry;
    for (let attempt = 0; attempt < 4; attempt++) {
      const s0 = Atomics.load(seq, 0);
      if (s0 & 1) continue;
      for (let i = 0; i < WORDS; i++) tmp[i] = data[i];
      memoryFence();
      if (Atomics.load(seq, 0) !== s0) continue;
      for (let i = 0; i < WORDS; i++) out[i] = tmp[i];
      return;
    }
  }

  /**
   * Read the drawn camera's words into _drawnRead, as one set (under their seqlock).
   * @returns {boolean} whether a drawn camera has been published and was read whole
   */
  static _readDrawn() {
    const data = this._data;
    const r = this._drawnRead;
    if (!data || data.length <= this.IDX_DRAWN_SEQ) return false;
    const seq = this._drawnSeq;
    if (!seq) {
      for (let i = 0; i < 5; i++) r[i] = data[this.IDX_DRAWN_ZOOM + i];
      return r[0] > 0;
    }
    for (let attempt = 0; attempt < 4; attempt++) {
      const s0 = Atomics.load(seq, 0);
      if (s0 & 1) continue;
      for (let i = 0; i < 5; i++) r[i] = data[this.IDX_DRAWN_ZOOM + i];
      memoryFence();
      if (Atomics.load(seq, 0) === s0) return r[0] > 0;
    }
    return false;
  }

  /** Whether the drawn camera just read (_readDrawn) has taken every position and zoom write. */
  static _drawnIsCurrent() {
    const data = this._data;
    const r = this._drawnRead;
    return r[3] === data[this.IDX_POSITION_GEN] && r[4] === data[this.IDX_ZOOM_GEN];
  }

  /**
   * Before a write: the words' zoom and x/y become the drawn camera's, when it has taken every write so far (a follow
   * moved it; the words still hold where it started). A write then starts from what is on the screen. Inside the lock.
   */
  static _adoptDrawn() {
    if (!this._readDrawn()) return;
    const data = this._data;
    const r = this._drawnRead;
    // A position set not drawn yet is the newer view: the write starts from it.
    if (r[3] !== data[this.IDX_POSITION_GEN]) return;
    if (r[4] === data[this.IDX_ZOOM_GEN]) {
      data[this.IDX_ZOOM] = r[0];
      data[this.IDX_X] = r[1];
      data[this.IDX_Y] = r[2];
      return;
    }
    // A zoom set not drawn yet (it keeps the view's centre): the drawn centre at that zoom, not where the follow began.
    const z = data[this.IDX_ZOOM] > 0 ? data[this.IDX_ZOOM] : 1;
    const zd = r[0] > 0 ? r[0] : z;
    const cw = this._canvasWidth;
    const ch = this._canvasHeight;
    data[this.IDX_X] = r[1] + cw / (2 * zd) - cw / (2 * z);
    data[this.IDX_Y] = r[2] + ch / (2 * zd) - ch / (2 * z);
  }

  /**
   * Entity `i` despawns (GameObject's slot release, on the thread that despawns it): a follow of it ends, the view
   * staying where it is drawn, so the entity that takes the slot next is not followed. One read for any other entity.
   * @param {number} i
   */
  static _followedEntityGone(i) {
    const data = this._data;
    if (data === null || data[this.IDX_FOLLOW_ENTITY] !== i + 1) return;
    this._followWriteBegin();
    try {
      if (data[this.IDX_FOLLOW_ENTITY] === i + 1) {
        this._adoptDrawn();
        this._endFollow();
        this._bumpPositionGen();
      }
    } finally {
      this._followWriteEnd();
    }
  }

  static _bumpPositionGen() {
    const data = this._data;
    data[this.IDX_POSITION_GEN] = (data[this.IDX_POSITION_GEN] + 1) % GEN_WRAP;
  }

  static _bumpZoomGen() {
    const data = this._data;
    data[this.IDX_ZOOM_GEN] = (data[this.IDX_ZOOM_GEN] + 1) % GEN_WRAP;
  }

  /** Stop following (no entity, no point). Inside the lock. */
  static _endFollow() {
    const data = this._data;
    data[this.IDX_FOLLOW_ENTITY] = 0;
    data[this.IDX_FOLLOW_X] = Number.NaN;
    data[this.IDX_FOLLOW_Y] = Number.NaN;
  }

  /**
   * Check if camera is initialized
   * @returns {boolean}
   */
  static get isInitialized() {
    return this._data !== null;
  }

  // ============================================
  // POSITION & ZOOM - getters and setters
  // ============================================
  // The getters read the drawn camera: the view on the screen, eased by a follow (stepDrawnCamera), or, until the
  // worker that draws has taken a write made since, the view that write set. A position set (x, y, centerOn,
  // setPosition) ends a follow; a zoom set keeps the view's centre and the follow.

  /** Zoom of the drawn camera. Setting it clamps to [minZoom, maxZoom] and keeps the view's centre. */
  static get zoom() {
    return this._data ? this._drawnView().zoom : 1;
  }

  static set zoom(value) {
    if (!this._data) return;
    this._followWriteBegin();
    try {
      this._adoptDrawn();
      this._setZoomKeepCenter(value);
    } finally {
      this._followWriteEnd();
    }
  }

  /** Zoom set about the view's centre, clamped to the world. Inside the lock. */
  static _setZoomKeepCenter(value) {
    const data = this._data;
    const z0 = data[this.IDX_ZOOM] > 0 ? data[this.IDX_ZOOM] : 1;
    const z1 = Math.max(this.minZoom, Math.min(this._maxZoom, value));
    const cx = data[this.IDX_X] + this._canvasWidth / (2 * z0);
    const cy = data[this.IDX_Y] + this._canvasHeight / (2 * z0);
    data[this.IDX_ZOOM] = z1;
    data[this.IDX_X] = cx - this._canvasWidth / (2 * z1);
    data[this.IDX_Y] = cy - this._canvasHeight / (2 * z1);
    this._clampToWorldBounds();
    this._bumpZoomGen();
  }

  static get targetZoom() {
    return this._data ? this._data[5] : 1;
  }

  static set targetZoom(value) {
    if (this._data) {
      this._data[5] = Math.max(this.minZoom, Math.min(this._maxZoom, value));
    }
  }

  /** Left of the drawn camera's unturned view, world pixels. Setting it ends a follow. */
  static get x() {
    return this._data ? this._drawnView().x : 0;
  }

  static set x(value) {
    if (this._data) {
      this._followWriteBegin();
      try {
        this._adoptDrawn();
        this._data[1] = value;
        this._placed();
      } finally {
        this._followWriteEnd();
      }
    }
  }

  /** Top of the drawn camera's unturned view, world pixels. Setting it ends a follow. */
  static get y() {
    return this._data ? this._drawnView().y : 0;
  }

  static set y(value) {
    if (this._data) {
      this._followWriteBegin();
      try {
        this._adoptDrawn();
        this._data[2] = value;
        this._placed();
      } finally {
        this._followWriteEnd();
      }
    }
  }

  /**
   * After x/y were written: clamped to the world, the follow ended, the position counted, and a free camera's point
   * moved to the view's centre (it pans on from there instead of easing back to the point it had). Inside the lock.
   */
  static _placed() {
    this._clampToWorldBounds();
    this._endFollow();
    this._bumpPositionGen();
    if (this._free) {
      const data = this._data;
      const zoom = data[this.IDX_ZOOM] > 0 ? data[this.IDX_ZOOM] : 1;
      this._freeFollowX = data[this.IDX_X] + this._canvasWidth / (2 * zoom);
      this._freeFollowY = data[this.IDX_Y] + this._canvasHeight / (2 * zoom);
    }
  }

  // ============================================
  // VIEWPORT BOUNDS (read-only getters)
  // ============================================
  // Edges and center of the drawn camera's unturned view, from x, y and zoom.
  // With a turned camera they are not the screen's edges: getViewportBounds()
  // is the world box around what is drawn.

  /** Left edge of the view (same as x), world pixels. */
  static get minX() {
    return this.x;
  }

  /** Right edge of the view, world pixels. */
  static get maxX() {
    const v = this._drawnView();
    return v.x + this._canvasWidth / v.zoom;
  }

  /** Top edge of the view (same as y), world pixels. */
  static get minY() {
    return this.y;
  }

  /** Bottom edge of the view, world pixels. */
  static get maxY() {
    const v = this._drawnView();
    return v.y + this._canvasHeight / v.zoom;
  }

  /** Center X of the view, world pixels. The view turns about this point. */
  static get centerX() {
    const v = this._drawnView();
    return v.x + this._canvasWidth / (2 * v.zoom);
  }

  /** Center Y of the view, world pixels. */
  static get centerY() {
    const v = this._drawnView();
    return v.y + this._canvasHeight / (2 * v.zoom);
  }

  // ============================================
  // CANVAS DIMENSIONS
  // ============================================

  static get canvasWidth() {
    return this._canvasWidth;
  }

  static set canvasWidth(value) {
    this._canvasWidth = value;
    this._reclamp();
  }

  static get canvasHeight() {
    return this._canvasHeight;
  }

  static set canvasHeight(value) {
    this._canvasHeight = value;
    this._reclamp();
  }

  // ============================================
  // WORLD BOUNDS
  // ============================================

  static get worldWidth() {
    return this._worldWidth;
  }

  static get worldHeight() {
    return this._worldHeight;
  }

  /**
   * The bounds the camera is clamped to: the scene's worldWidth and worldHeight, set on every thread at boot. Not for
   * games: a call on one thread would leave the others' bounds as they were.
   * @param {number} width - World width in pixels (Infinity: unbounded)
   * @param {number} height - World height in pixels (Infinity: unbounded)
   */
  static _setWorldBounds(width, height) {
    this._worldWidth = width;
    this._worldHeight = height;
    this._reclamp();
  }

  /** Re-clamp zoom, targetZoom and position after a canvas or world size change (minZoom may move). */
  static _reclamp() {
    if (!this._data) return;
    this._followWriteBegin();
    try {
      this._adoptDrawn();
      const z0 = this._data[0];
      const z1 = Math.max(this.minZoom, Math.min(this._maxZoom, z0));
      if (z1 !== z0) {
        this._data[0] = z1;
        this._bumpZoomGen();
      }
      if (this._data[5] > 0) {
        this._data[5] = Math.max(this.minZoom, Math.min(this._maxZoom, this._data[5]));
      }
      this._clampToWorldBounds();
    } finally {
      this._followWriteEnd();
    }
  }

  // ============================================
  // SMOOTHING
  // ============================================

  /** The smoothing follow and followEntity take when given none. */
  static get smoothing() {
    return this._smoothing;
  }

  static set smoothing(value) {
    this._smoothing = Math.max(0, Math.min(1, value));
  }

  /** A follow's smoothing: the one given, else this realm's default, in [0, 1]. */
  static _followSmoothing(smoothing) {
    const s = smoothing == null || smoothing !== smoothing ? this._smoothing : +smoothing;
    return s < 0 ? 0 : s > 1 ? 1 : s;
  }

  // ============================================
  // ZOOM LIMITS
  // ============================================

  /**
   * Get minimum zoom to prevent showing void areas beyond world bounds
   * Ensures viewport never exceeds world dimensions
   * @returns {number} Minimum allowed zoom level
   */
  static get minZoom() {
    // If world bounds aren't set, allow any zoom
    if (this._worldWidth === Infinity || this._worldHeight === Infinity) {
      return 0.01;
    }

    // minZoom = max(canvasWidth / worldWidth, canvasHeight / worldHeight)
    const minZoomForWidth = this._canvasWidth / this._worldWidth;
    const minZoomForHeight = this._canvasHeight / this._worldHeight;

    return Math.max(minZoomForWidth, minZoomForHeight, 0.01);
  }

  static get maxZoom() {
    return this._maxZoom;
  }

  static set maxZoom(value) {
    this._maxZoom = value;
  }

  // ============================================
  // CAMERA METHODS
  // ============================================

  /**
   * Clamp camera position to world bounds
   * Ensures camera never shows beyond world edges
   */
  static _clampToWorldBounds() {
    if (!this._data) return;

    const zoom = this._data[0];
    const viewportWidth = this._canvasWidth / zoom;
    const viewportHeight = this._canvasHeight / zoom;

    // Calculate max camera position (so viewport doesn't exceed world bounds)
    const maxX = Math.max(0, this._worldWidth - viewportWidth);
    const maxY = Math.max(0, this._worldHeight - viewportHeight);

    // Clamp camera position
    this._data[1] = Math.max(0, Math.min(this._data[1], maxX));
    this._data[2] = Math.max(0, Math.min(this._data[2], maxY));
  }

  /**
   * The worker that draws, once a drawn frame, before stepDrawnCamera: copy the camera's words to draw with, from
   * `data` (the camera's own, read under its lock, or N-701's copy of the logic frame drawn: logicCapture.js), and say
   * which entity the camera follows, so the worker can hand its drawn pose to stepDrawnCamera.
   * @param {Float32Array} data
   * @returns {number} the followed entity's index, or -1 when the camera follows none
   */
  static readDrawnWords(data) {
    const words = this._words;
    if (!data || data.length < WORDS) {
      words[this.IDX_FOLLOW_ENTITY] = 0;
      return -1;
    }
    this._readWords(data, words);
    this._readAnchor(words);
    return (words[this.IDX_FOLLOW_ENTITY] | 0) - 1;
  }

  /**
   * The zoom's anchor into out[W_ANCHOR_X], out[W_ANCHOR_Y], from the camera's own words (live, as the look-ahead: not in
   * a logic frame's capture), as a pair under the camera's lock (four tries; then `out` keeps the last pair); 0, 0
   * when the words have none. Live is enough: the aim it gives (stepDrawnCamera) does not move while the pointer stays.
   * @param {Float64Array} out
   */
  static _readAnchor(out) {
    const own = this._data;
    if (!own || own.length <= this.IDX_ZOOM_ANCHOR_Y) {
      out[W_ANCHOR_X] = 0;
      out[W_ANCHOR_Y] = 0;
      return;
    }
    const seq = this._followSeq;
    for (let attempt = 0; attempt < 4; attempt++) {
      const s0 = seq ? Atomics.load(seq, 0) : 0;
      if (s0 & 1) continue;
      const ax = own[this.IDX_ZOOM_ANCHOR_X];
      const ay = own[this.IDX_ZOOM_ANCHOR_Y];
      if (seq) {
        memoryFence();
        if (Atomics.load(seq, 0) !== s0) continue;
      }
      out[W_ANCHOR_X] = ax;
      out[W_ANCHOR_Y] = ay;
      return;
    }
  }

  /**
   * The worker that draws, once a drawn frame: the camera of the frame, from the words readDrawnWords copied. A new
   * follow (another entity, a point after none, or any follow after a position set) starts on its target; then it
   * eases from the last drawn frame toward the followed entity's drawn pose (`follow`) or the followed point, by its
   * smoothing on `dtMs`, the time since that frame: k = 1 − (1 − smoothing)^(dtMs / 16.67), so it closes the same share a
   * second at any frame rate, and smoothing 1 locks it. Its zoom eases toward targetZoom about the view's centre, or
   * about the zoom's anchor when it has one (a screen point: the world point under it stays there, and the followed point
   * is where the centre goes once the zoom is done). A position set since the last frame is taken as it is, a zoom set
   * about the centre; without a follow the view is the one set. An unturned view is held to the world. The result goes
   * to `out` and, for the other threads' getters and screen helpers, to the drawn camera's words. Shake is not in it
   * (advanceShake).
   * @param {number} dtMs simulation ms since the last drawn frame
   * @param {Float64Array} follow FOLLOW_INPUT: the followed entity as drawn
   * @param {Float64Array} out [zoom, x, y, rotation]
   * @returns {Float64Array} out
   */
  static stepDrawnCamera(dtMs, follow, out) {
    const w = this._words;
    const d = this._drawn;
    const cw = this._canvasWidth;
    const ch = this._canvasHeight;
    const dt = dtMs > 0 ? dtMs : 0;
    const wordZoom = w[this.IDX_ZOOM] > 0 ? w[this.IDX_ZOOM] : 1;
    const slot = w[this.IDX_FOLLOW_ENTITY] | 0;
    const pointX = w[this.IDX_FOLLOW_X];
    const pointY = w[this.IDX_FOLLOW_Y];
    const following = slot > 0 || (pointX === pointX && pointY === pointY);
    d[D_CLOCK] += dt;
    if (!following || d[D_VALID] === 0 || w[this.IDX_POSITION_GEN] !== d[D_POSITION_GEN]) {
      d[D_ZOOM] = wordZoom;
      d[D_CX] = w[this.IDX_X] + cw / (2 * wordZoom);
      d[D_CY] = w[this.IDX_Y] + ch / (2 * wordZoom);
      d[D_VALID] = 1;
      // A follow made after the view was set is a new one.
      d[D_FOLLOWED] = 0;
    } else if (w[this.IDX_ZOOM_GEN] !== d[D_ZOOM_GEN]) {
      d[D_ZOOM] = wordZoom;
    }
    d[D_POSITION_GEN] = w[this.IDX_POSITION_GEN];
    d[D_ZOOM_GEN] = w[this.IDX_ZOOM_GEN];
    if (following) this._easeDrawn(dt, slot, follow);
    else d[D_TRACK] = 0;

    const zoom = d[D_ZOOM];
    const rot = w[this.IDX_ROTATION] || 0;
    if (!rot && this._worldWidth !== INF && this._worldHeight !== INF && cw > 0 && ch > 0) {
      // The old top-left clamp, x in [0, max(0, worldWidth − viewWidth)], on the centre.
      const halfW = cw / (2 * zoom);
      const halfH = ch / (2 * zoom);
      const maxCx = this._worldWidth - halfW > halfW ? this._worldWidth - halfW : halfW;
      const maxCy = this._worldHeight - halfH > halfH ? this._worldHeight - halfH : halfH;
      const cx = d[D_CX];
      const cy = d[D_CY];
      d[D_CX] = cx < halfW ? halfW : cx > maxCx ? maxCx : cx;
      d[D_CY] = cy < halfH ? halfH : cy > maxCy ? maxCy : cy;
    }
    out[0] = zoom;
    out[1] = d[D_CX] - cw / (2 * zoom);
    out[2] = d[D_CY] - ch / (2 * zoom);
    out[3] = rot;
    this._publishDrawn(out);
    return out;
  }

  /**
   * stepDrawnCamera's follow: the drawn view one frame of `dt` ms closer to the followed entity or point; on it at once
   * on a new follow's first frame (the entity's first frame drawn), its look-ahead included, its deadzone not.
   */
  static _easeDrawn(dt, slot, follow) {
    const w = this._words;
    const d = this._drawn;
    const s = w[this.IDX_FOLLOW_SMOOTHING] > 0 ? (w[this.IDX_FOLLOW_SMOOTHING] < 1 ? w[this.IDX_FOLLOW_SMOOTHING] : 1) : 0;
    const followed = slot > 0 ? slot : -1;
    const fresh = d[D_FOLLOWED] !== followed;
    let tx = 0;
    let ty = 0;
    if (slot > 0) {
      // Not in the drawn frame (despawned, not yet spawned): the view holds.
      if (follow[FOLLOW_INPUT.ACTIVE] !== 1) {
        d[D_TRACK] = 0;
        return;
      }
      const look = w[W_LOOK];
      let vx = 0;
      let vy = 0;
      if (look !== 0 && look === look) {
        this._trackVelocity(slot, follow, dt);
        vx = d[D_VX];
        vy = d[D_VY];
      } else {
        d[D_TRACK] = 0;
      }
      if (fresh) {
        tx = follow[FOLLOW_INPUT.X] + vx * look;
        ty = follow[FOLLOW_INPUT.Y] + vy * look;
      } else {
        const aim = this._deadzoneAim(
          follow[FOLLOW_INPUT.X], follow[FOLLOW_INPUT.Y], d[D_CX], d[D_CY],
          w[this.IDX_DEADZONE_X], w[this.IDX_DEADZONE_Y], w[this.IDX_ROTATION] || 0,
        );
        tx = aim.x + vx * look;
        ty = aim.y + vy * look;
      }
    } else {
      d[D_TRACK] = 0;
      tx = w[this.IDX_FOLLOW_X];
      ty = w[this.IDX_FOLLOW_Y];
    }
    const frames = dt / FRAME_MS_60;
    const z0 = d[D_ZOOM];
    const tz = w[this.IDX_TARGET_ZOOM];
    if (tz > 0 && Math.abs(tz - z0) > 0.0001) {
      // A softer approach for the zoom: smoothstep of the smoothing a 60 Hz frame.
      const sz = s * s * (3 - 2 * s);
      const kz = sz >= 1 ? 1 : 1 - Math.pow(1 - sz, frames);
      const z = z0 + (tz - z0) * kz;
      const minZoom = this.minZoom;
      d[D_ZOOM] = z < minZoom ? minZoom : z > this._maxZoom ? this._maxZoom : z;
    }
    const ox = w[W_ANCHOR_X];
    const oy = w[W_ANCHOR_Y];
    if ((ox !== 0 || oy !== 0) && tz > 0) {
      // The zoom eases about the anchor (its offset from the canvas centre, screen px): this frame's step moves the centre
      // so the world point under it stays there, and the aim is where the centre is at this zoom on its way to the
      // target, which is the centre once the zoom is done (the free camera's wheel). The offset in the world's axes, at
      // zoom 1:
      const rot = w[this.IDX_ROTATION] || 0;
      const cr = rot ? Math.cos(rot) : 1;
      const sr = rot ? Math.sin(rot) : 0;
      const wx = cr * ox + sr * oy;
      const wy = cr * oy - sr * ox;
      const z1 = d[D_ZOOM];
      const step = 1 / z0 - 1 / z1;
      const rest = 1 / tz - 1 / z1;
      d[D_CX] += wx * step;
      d[D_CY] += wy * step;
      tx += wx * rest;
      ty += wy * rest;
    }
    d[D_FOLLOWED] = followed;
    if (fresh) {
      d[D_CX] = tx;
      d[D_CY] = ty;
      return;
    }
    const k = s >= 1 ? 1 : 1 - Math.pow(1 - s, frames);
    d[D_CX] += (tx - d[D_CX]) * k;
    d[D_CY] += (ty - d[D_CY]) * k;
  }

  /**
   * The followed entity's velocity for the look-ahead, into the drawn state (px/s): a body's own, settled over
   * LOOK_VELOCITY_MS; else its drawn motion over the clock of the logic frames it was drawn from (a frame drawn twice
   * moves nothing and adds nothing), or this realm's own clock without one.
   */
  static _trackVelocity(slot, follow, dt) {
    const d = this._drawn;
    if (follow[FOLLOW_INPUT.HAS_VELOCITY] === 1) {
      const vx = follow[FOLLOW_INPUT.VX];
      const vy = follow[FOLLOW_INPUT.VY];
      if (d[D_TRACK] !== slot || d[D_TIME_KIND] !== 0) {
        d[D_TRACK] = slot;
        d[D_TIME_KIND] = 0;
        d[D_VX] = vx;
        d[D_VY] = vy;
        return;
      }
      const a = 1 - Math.exp(-dt / LOOK_VELOCITY_MS);
      d[D_VX] += (vx - d[D_VX]) * a;
      d[D_VY] += (vy - d[D_VY]) * a;
      return;
    }
    const frameTime = follow[FOLLOW_INPUT.TIME];
    const kind = frameTime === frameTime ? 1 : 2;
    const t = kind === 1 ? frameTime : d[D_CLOCK];
    const x = follow[FOLLOW_INPUT.X];
    const y = follow[FOLLOW_INPUT.Y];
    if (d[D_TRACK] !== slot || d[D_TIME_KIND] !== kind) {
      d[D_TRACK] = slot;
      d[D_TIME_KIND] = kind;
      d[D_LAST_X] = x;
      d[D_LAST_Y] = y;
      d[D_LAST_T] = t;
      d[D_VX] = 0;
      d[D_VY] = 0;
      return;
    }
    const gap = t - d[D_LAST_T];
    if (!(gap > 0)) return;
    const a = 1 - Math.exp(-gap / LOOK_VELOCITY_MS);
    d[D_VX] += (((x - d[D_LAST_X]) * 1000) / gap - d[D_VX]) * a;
    d[D_VY] += (((y - d[D_LAST_Y]) * 1000) / gap - d[D_VY]) * a;
    d[D_LAST_X] = x;
    d[D_LAST_Y] = y;
    d[D_LAST_T] = t;
  }

  /** The drawn view (`out`: zoom, x, y) and the generations it took, into the drawn camera's words. */
  static _publishDrawn(out) {
    const data = this._data;
    if (!data || data.length <= this.IDX_DRAWN_SEQ) return;
    const seq = this._drawnSeq;
    if (seq) {
      Atomics.add(seq, 0, 1);
      memoryFence();
    }
    data[this.IDX_DRAWN_ZOOM] = out[0];
    data[this.IDX_DRAWN_X] = out[1];
    data[this.IDX_DRAWN_Y] = out[2];
    data[this.IDX_DRAWN_POSITION_GEN] = this._drawn[D_POSITION_GEN];
    data[this.IDX_DRAWN_ZOOM_GEN] = this._drawn[D_ZOOM_GEN];
    if (seq) Atomics.add(seq, 0, 1);
  }

  /**
   * The drawn camera for the getters and the screen helpers (isOnScreen, worldToScreen, screenToWorld,
   * getViewportBounds), cached per realm: the camera the worker that draws published, once it has taken every write
   * made; until then the view those writes set. Every write moves the camera's lock counter and every drawn frame the
   * drawn camera's, so the cache is never stale: two compares on the hot path (isOnScreen runs per listener entity per
   * frame). A plain test buffer has no locks and resolves every call.
   * @returns {{zoom: number, x: number, y: number, rotation: number}}
   */
  static _drawnView() {
    const v = this._view;
    const seq = this._followSeq;
    const drawnSeq = this._drawnSeq;
    if (seq && drawnSeq) {
      // Plain reads are enough for a staleness key; the resolve reads under the locks.
      const key = seq[0];
      const drawnKey = drawnSeq[0];
      if (key === this._viewSeq && drawnKey === this._viewDrawnSeq) return v;
      this._viewSeq = key;
      this._viewDrawnSeq = drawnKey;
    }
    return this._resolveView(v);
  }

  /** _drawnView's resolve. */
  static _resolveView(v) {
    const data = this._data;
    if (!data) {
      v.zoom = 1;
      v.x = 0;
      v.y = 0;
      v.rotation = 0;
      return v;
    }
    const rot = data.length > this.IDX_ROTATION ? (data[this.IDX_ROTATION] || 0) : 0;
    v.rotation = rot;
    if (this._readDrawn() && this._drawnIsCurrent()) {
      const r = this._drawnRead;
      v.zoom = r[0];
      v.x = r[1];
      v.y = r[2];
      return v;
    }
    const words = this._viewWords;
    this._readWords(data, words);
    const zoom = words[this.IDX_ZOOM] > 0 ? words[this.IDX_ZOOM] : 1;
    let x = words[this.IDX_X];
    let y = words[this.IDX_Y];
    if (!rot && this._worldWidth !== INF && this._worldHeight !== INF) {
      const maxX = Math.max(0, this._worldWidth - this._canvasWidth / zoom);
      const maxY = Math.max(0, this._worldHeight - this._canvasHeight / zoom);
      x = Math.max(0, Math.min(x, maxX));
      y = Math.max(0, Math.min(y, maxY));
    }
    v.zoom = zoom;
    v.x = x;
    v.y = y;
    return v;
  }

  /**
   * Follow a point: from now on the view is on it (centred) at the first drawn frame, then eases toward it every drawn
   * frame, and its zoom toward targetZoom, until another follow, a position set or clearFollowTarget. Call it once, or
   * every tick with a moving point.
   * @param {number} targetX - World x
   * @param {number} targetY - World y
   * @param {number} [smoothing] - The share of the way closed a 60 Hz frame (0-1; 1 locks; default Camera.smoothing)
   */
  static follow(targetX, targetY, smoothing) {
    if (!this._data) return;
    this._followWriteBegin();
    try {
      this._data[this.IDX_FOLLOW_ENTITY] = 0;
      this._data[this.IDX_FOLLOW_X] = targetX;
      this._data[this.IDX_FOLLOW_Y] = targetY;
      this._data[this.IDX_FOLLOW_SMOOTHING] = this._followSmoothing(smoothing);
    } finally {
      this._followWriteEnd();
    }
  }

  /**
   * Follow an entity: from now on the view is on it at the first drawn frame it is in (no pan from wherever the view
   * was), then eases every drawn frame toward where the entity is drawn (with a body or without one, with physics or
   * without), plus its velocity × lookAheadSec, kept inside the deadzone, its zoom toward targetZoom; until another
   * follow, a position set, clearFollowTarget or the entity's despawn (the view then stays where it is drawn: a slot
   * taken by another entity is not followed). Call it once (in onSpawned) or every tick: the same. While the entity is
   * not in the drawn frame the view holds.
   * @param {number} index - Entity index
   * @param {number} [smoothing] - The share of the way closed a 60 Hz frame (0-1; 1 locks; default Camera.smoothing)
   * @param {number} [lookAheadSec=0] - How far ahead of the entity to look, in seconds of its velocity (a body's own;
   *   without a body, its drawn motion)
   */
  static followEntity(index, smoothing, lookAheadSec = 0) {
    if (!this._data || index == null) return;
    const i = index | 0;
    if (i < 0) return;
    const data = this._data;
    this._followWriteBegin();
    try {
      data[this.IDX_FOLLOW_X] = Number.NaN;
      data[this.IDX_FOLLOW_Y] = Number.NaN;
      data[this.IDX_FOLLOW_ENTITY] = i + 1;
      data[this.IDX_FOLLOW_SMOOTHING] = this._followSmoothing(smoothing);
      if (data.length > this.IDX_LOOK_AHEAD) data[this.IDX_LOOK_AHEAD] = +lookAheadSec || 0;
    } finally {
      this._followWriteEnd();
    }
  }

  /**
   * World-pixel box around the view center. The camera holds while the
   * follow point stays inside. Zero on an axis tracks that axis.
   * @param {number} halfWidth
   * @param {number} halfHeight
   */
  static setDeadzone(halfWidth, halfHeight) {
    if (!this._data || this._data.length <= this.IDX_DEADZONE_Y) return;
    this._data[this.IDX_DEADZONE_X] = halfWidth > 0 ? halfWidth : 0;
    this._data[this.IDX_DEADZONE_Y] = halfHeight > 0 ? halfHeight : 0;
  }

  /**
   * Where the view's centre goes for an entity at (entityX, entityY): the centre (cx, cy) held while the entity is inside
   * the deadzone (halfW × halfH about it, in the view's turned axes), else moved just enough to put it on the edge.
   * @returns {{x: number, y: number}} a shared scratch
   */
  static _deadzoneAim(entityX, entityY, cx, cy, halfW, halfH, rot) {
    const dest = this._deadzoneScratch;
    if (!(halfW > 0) && !(halfH > 0)) {
      dest.x = entityX;
      dest.y = entityY;
      return dest;
    }
    if (!rot) {
      return deadzoneCenter(entityX, entityY, cx, cy, halfW, halfH, dest);
    }

    // The same box in view space: rotate the entity's offset in, keep it in the
    // box about the center, rotate the camera's shift back out.
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    const dx = entityX - cx;
    const dy = entityY - cy;
    const shift = deadzoneCenter(c * dx - s * dy, s * dx + c * dy, 0, 0, halfW, halfH, dest);
    const viewX = shift.x;
    const viewY = shift.y;
    dest.x = cx + (c * viewX + s * viewY);
    dest.y = cy + (-s * viewX + c * viewY);
    return dest;
  }

  /**
   * Start a view punch. The offset is added when the camera is packed,
   * not written into the follow target, so follow does not ease it away.
   * @param {number} amplitude - World pixels at the start of the punch
   * @param {number} durationMs - Sim milliseconds
   */
  static shake(amplitude, durationMs) {
    const data = this._data;
    if (!data || data.length <= this.IDX_SHAKE_GEN) return;
    data[this.IDX_SHAKE_AMP] = amplitude > 0 ? amplitude : 0;
    data[this.IDX_SHAKE_DUR] = durationMs > 0 ? durationMs : 0;
    // N-14: the only writer. The generation goes last (exact in a float32 up
    // to 2^24); the reader restarts its clock when it changes.
    data[this.IDX_SHAKE_GEN] = (data[this.IDX_SHAKE_GEN] + 1) % GEN_WRAP;
  }

  /**
   * Decay the punch by sim milliseconds and return this frame's offset.
   * Zero sim time holds the offset (hitstop). Reads the shared fields and keeps
   * the elapsed time and phase itself (N-14: a shake() is never overwritten).
   * @param {number} simMs
   * @param {{x: number, y: number}} [out]
   * @returns {{x: number, y: number}}
   */
  static advanceShake(simMs, out) {
    const dest = out || this._shakeScratch;
    dest.x = 0;
    dest.y = 0;
    const data = this._data;
    if (!data || data.length <= this.IDX_SHAKE_GEN) return dest;
    const gen = data[this.IDX_SHAKE_GEN];
    if (gen !== this._shakeSeenGen) {
      this._shakeSeenGen = gen;
      this._shakeElapsed = 0;
      this._shakePhase = 1;
    }
    const amp = data[this.IDX_SHAKE_AMP];
    const dur = data[this.IDX_SHAKE_DUR];
    if (!(amp > 0) || !(dur > 0) || this._shakeElapsed >= dur) return dest;
    const step = simMs > 0 ? simMs : 0;
    const elapsed = this._shakeElapsed + step;
    if (elapsed >= dur) {
      this._shakeElapsed = dur;
      return dest;
    }
    this._shakeElapsed = elapsed;
    if (step > 0) this._shakePhase = -this._shakePhase;
    const mag = amp * (1 - elapsed / dur);
    const phase = this._shakePhase;
    dest.x = phase * mag;
    dest.y = phase * mag * -0.5;
    return dest;
  }

  /**
   * Set zoom immediately, about the view's centre, and targetZoom with it so a follow does not ease it back.
   * @param {number} targetZoom - Zoom level
   */
  static setZoom(targetZoom) {
    if (!this._data) return;
    this._followWriteBegin();
    try {
      this._adoptDrawn();
      this._setZoomKeepCenter(targetZoom);
      this._data[this.IDX_TARGET_ZOOM] = this._data[this.IDX_ZOOM];
    } finally {
      this._followWriteEnd();
    }
  }

  /**
   * View angle in radians. The view turns about its center: a world offset
   * (dx, dy) from the view center is drawn at (c·dx − s·dy, s·dx + c·dy)·zoom
   * from the screen center (c = cos, s = sin).
   */
  static get rotation() {
    if (!this._data || this._data.length <= this.IDX_ROTATION) return 0;
    return this._data[this.IDX_ROTATION] || 0;
  }

  static set rotation(radians) {
    if (!this._data || this._data.length <= this.IDX_ROTATION) return;
    // Inside the lock so the screen helpers' cached view sees the new angle.
    this._followWriteBegin();
    this._data[this.IDX_ROTATION] = radians || 0;
    this._followWriteEnd();
  }

  static setRotation(radians) {
    this.rotation = radians;
  }

  static setAngle(radians) {
    this.rotation = radians;
  }

  /**
   * The free camera on or off: WASD (and the arrows) pan, the wheel zooms toward the pointer. It runs on the main thread
   * (Scene calls updateFree after Scene.update, every frame), so turn it on and move it from the scene (create, update).
   * It starts where the view is. While on, it follows its own point every frame: a follow, followEntity or
   * clearFollowTarget made then lasts one frame; a position set (centerOn, setPosition, x, y) moves its point and the
   * view stays there; setFreeTarget eases the view to a point. Off: its last point stays followed until the game's next
   * follow, position set or clearFollowTarget. An option not given keeps its value (maxZoom's is dropped when off).
   * @param {boolean} enabled
   * @param {{panSpeed?: number, zoomSensitivity?: number, smoothing?: number, arrows?: boolean, maxZoom?: number}} [options]
   *   panSpeed: screen px a 60 Hz frame (10); zoomSensitivity: a wheel turn multiplies the zoom by exp(−deltaY × it)
   *   (0.001: ~1.1× a notch); smoothing: its follow's (0.15); arrows: the arrows pan too (true; Camera.freeArrows);
   *   maxZoom: the wheel's cap (Camera.maxZoom)
   */
  static setFree(enabled, options = {}) {
    const wasFree = this._free;
    this._free = !!enabled;

    if (options.panSpeed != null) this._freePanSpeed = options.panSpeed;
    if (options.zoomSensitivity != null) this._freeZoomSensitivity = options.zoomSensitivity;
    if (options.smoothing != null) this._freeSmoothing = options.smoothing;
    if (options.arrows != null) this._freeArrows = !!options.arrows;
    if (options.maxZoom != null) this._freeMaxZoom = options.maxZoom;

    // Not from the follow target: it reads 0, 0 until something follows, and a centerOn leaves it where it was.
    if (enabled && !wasFree) this.setFreeTarget(this.centerX, this.centerY);

    if (!enabled) {
      this._freeZoomPaused = false;
      this._freeMaxZoom = null;
      // A zoom of its wheel still easing goes on about the view's centre.
      if (wasFree) this._writeZoomAnchor(0, 0);
    }
  }

  /**
   * Move the free camera's point: the view eases there with the free camera's smoothing, and WASD pans on from it (keep a
   * vehicle in view, drag the view, while the keys still pan). centerOn jumps there instead. On the main thread while the
   * free camera is on: setFree(true) starts it where the view is, so a point set before is dropped.
   * @param {number} x - World x of the view's centre
   * @param {number} y - World y of the view's centre
   */
  static setFreeTarget(x, y) {
    this._freeFollowX = x;
    this._freeFollowY = y;
  }

  /** Skip the free camera's wheel zoom this frame (call it in Scene.update when the wheel does something else). */
  static pauseFreeZoom() {
    this._freeZoomPaused = true;
  }

  /** True if WASD (/arrows when enabled) currently held. Safe to read during scene.update. */
  static get isFreePanning() {
    if (Keyboard.w || Keyboard.s || Keyboard.a || Keyboard.d) return true;
    if (this._freeArrows && (Keyboard.arrowup || Keyboard.arrowdown || Keyboard.arrowleft || Keyboard.arrowright)) {
      return true;
    }
    return false;
  }

  static get freeArrows() {
    return this._freeArrows;
  }

  static set freeArrows(value) {
    this._freeArrows = !!value;
  }

  /**
   * Tick free-cam. Called by Scene after scene.update(), before Mouse.wheel reset, every frame: its frame time is the
   * time since the last call (wall ms, at most 100).
   */
  static updateFree() {
    const now = performance.now();
    const last = this._freeLastNow;
    this._freeLastNow = now;
    const ms = now - last;
    this._updateFree(ms === ms ? (ms > 100 ? 100 : ms > 0 ? ms : 0) : FRAME_MS_60);
  }

  /**
   * updateFree for a frame of `frameMs` wall ms: the free camera follows its point (Camera.follow, with its smoothing),
   * which WASD and the arrows move, and its wheel sets targetZoom and the zoom's anchor (the pointer), so the drawn
   * camera eases the zoom about the pointer (stepDrawnCamera). One write a frame, under the lock.
   * @param {number} frameMs
   */
  static _updateFree(frameMs) {
    if (!this._free || !this._data) {
      this._freeZoomPaused = false;
      return;
    }

    // panSpeed is px of screen per 60 Hz frame: a display of 144 Hz takes smaller steps, not a faster pan. The first
    // frame back from a hidden tab is long: 0.1 s of pan at most.
    const zoom = this.zoom;
    const frames = frameMs > 0 ? frameMs / FRAME_MS_60 : 0;
    const panStep = (this._freePanSpeed / zoom) * (frames < 6 ? frames : 6);
    const arrows = this._freeArrows;
    let panX = 0;
    let panY = 0;
    if (Keyboard.w || (arrows && Keyboard.arrowup)) panY -= panStep;
    if (Keyboard.s || (arrows && Keyboard.arrowdown)) panY += panStep;
    if (Keyboard.a || (arrows && Keyboard.arrowleft)) panX -= panStep;
    if (Keyboard.d || (arrows && Keyboard.arrowright)) panX += panStep;
    // Along the screen's axes: in a turned view they are not the world's.
    const rot = this.rotation;
    const c = rot ? Math.cos(rot) : 1;
    const s = rot ? Math.sin(rot) : 0;
    this._freeFollowX += c * panX + s * panY;
    this._freeFollowY += c * panY - s * panX;

    // The wheel sets targetZoom only: the drawn camera eases the zoom (no setZoom snap). exp: log-symmetric in and out
    // for a raw deltaY (~±100 a notch); a linear 1 − w·s is not invertible. With the pointer over the canvas the zoom
    // eases about it (the zoom's anchor, its offset from the canvas centre), else about the centre.
    const data = this._data;
    const wheel = !this._freeZoomPaused && !!Mouse.wheel;
    this._freeZoomPaused = false;
    const targetZoom = data[this.IDX_TARGET_ZOOM];
    const anchorX = this._freeZoomAnchorX;
    const anchorY = this._freeZoomAnchorY;
    let nextZoom = targetZoom;
    let nextX = anchorX;
    let nextY = anchorY;
    if (wheel) {
      const maxZ = this._freeMaxZoom != null ? this._freeMaxZoom : this._maxZoom;
      const z = targetZoom * Math.exp(-Mouse.wheel * this._freeZoomSensitivity);
      // As the words hold them (float32), so both threads aim alike.
      nextZoom = Math.fround(Math.max(this.minZoom, Math.min(maxZ, z)));
      nextX = 0;
      nextY = 0;
      const cw = this._canvasWidth;
      const ch = this._canvasHeight;
      if (Mouse.isPresent && cw > 0 && ch > 0) {
        const at = this.worldToScreen(Mouse.x, Mouse.y, 0, this._freeAnchorScratch);
        nextX = Math.fround(at.x - cw * 0.5);
        nextY = Math.fround(at.y - ch * 0.5);
      }
    }
    // The zoom is done (the drawn zoom on its target): no anchor left.
    if (!(nextZoom > 0 && Math.abs(nextZoom - zoom) > 0.0001)) {
      nextX = 0;
      nextY = 0;
    }
    if (nextX !== anchorX || nextY !== anchorY || nextZoom !== targetZoom) {
      // The point followed is where the view's centre goes once the zoom is done; at the zoom now the drawn camera aims
      // that far from it along the anchor (stepDrawnCamera). A new target or anchor moves the point so that aim stays:
      // the world point under the pointer stays under it, and the anchor leaves at the zoom's end with no step.
      const keep = targetZoom > 0 ? 1 / targetZoom - 1 / zoom : 0;
      const move = nextZoom > 0 ? 1 / nextZoom - 1 / zoom : 0;
      const dx = anchorX * keep - nextX * move;
      const dy = anchorY * keep - nextY * move;
      this._freeFollowX += c * dx + s * dy;
      this._freeFollowY += c * dy - s * dx;
    }

    if (this._worldWidth !== Infinity) {
      this._freeFollowX = Math.max(0, Math.min(this._freeFollowX, this._worldWidth));
    }
    if (this._worldHeight !== Infinity) {
      this._freeFollowY = Math.max(0, Math.min(this._freeFollowY, this._worldHeight));
    }

    this._followWriteBegin();
    try {
      if (nextZoom !== targetZoom) data[this.IDX_TARGET_ZOOM] = nextZoom;
      if (nextX !== anchorX || nextY !== anchorY) this._writeZoomAnchor(nextX, nextY);
      this.follow(this._freeFollowX, this._freeFollowY, this._freeSmoothing);
    } finally {
      this._followWriteEnd();
    }
  }

  /**
   * The free camera's zoom anchor (offset from the canvas centre, screen px; 0, 0: none) into its words, under the lock.
   * @param {number} x
   * @param {number} y
   */
  static _writeZoomAnchor(x, y) {
    this._freeZoomAnchorX = x;
    this._freeZoomAnchorY = y;
    const data = this._data;
    if (!data || data.length <= this.IDX_ZOOM_ANCHOR_Y) return;
    this._followWriteBegin();
    data[this.IDX_ZOOM_ANCHOR_X] = x;
    data[this.IDX_ZOOM_ANCHOR_Y] = y;
    this._followWriteEnd();
  }

  /**
   * What the camera follows: the followed entity where it is now, or the followed point; null when it follows nothing.
   * @param {{x?: number, y?: number}|null} [out]
   * @returns {{x: number, y: number} | null}
   */
  static getFollowTarget(out = null) {
    const data = this._data;
    if (!data) return null;
    const dest = out || Camera._followTargetScratch;
    const slot = data[this.IDX_FOLLOW_ENTITY] | 0;
    if (slot > 0) {
      const i = slot - 1;
      if (!Transform.x || i >= Transform.x.length) return null;
      dest.x = Transform.x[i];
      dest.y = Transform.y[i];
      return dest;
    }
    const targetX = data[this.IDX_FOLLOW_X];
    const targetY = data[this.IDX_FOLLOW_Y];
    // NaN: no point followed
    if (Number.isNaN(targetX) || Number.isNaN(targetY)) return null;
    dest.x = targetX;
    dest.y = targetY;
    return dest;
  }

  /**
   * Stop following: the view stays where it is drawn. A free camera that is on follows its point again at its next frame.
   */
  static clearFollowTarget() {
    if (!this._data) return;
    this._followWriteBegin();
    try {
      this._adoptDrawn();
      this._endFollow();
      this._bumpPositionGen();
    } finally {
      this._followWriteEnd();
    }
  }

  /**
   * Centre the view on a point now (no smoothing). Ends a follow; a free camera pans on from there.
   * @param {number} targetX - Target X position in world coordinates
   * @param {number} targetY - Target Y position in world coordinates
   */
  static centerOn(targetX, targetY) {
    if (!this._data) return;
    this._followWriteBegin();
    try {
      this._adoptDrawn();
      const zoom = this._data[0];

      // Account for zoom when centering
      this._data[1] = targetX - this._canvasWidth / (2 * zoom);
      this._data[2] = targetY - this._canvasHeight / (2 * zoom);

      this._placed();
    } finally {
      this._followWriteEnd();
    }
  }

  /**
   * Set the view's top-left now (no smoothing). Ends a follow; a free camera pans on from there.
   * @param {number} x - X position
   * @param {number} y - Y position
   */
  static setPosition(x, y) {
    if (!this._data) return;
    this._followWriteBegin();
    try {
      this._adoptDrawn();
      this._data[1] = x;
      this._data[2] = y;
      this._placed();
    } finally {
      this._followWriteEnd();
    }
  }

  /**
   * A saved camera (words 0..IDX_LOOK_AHEAD, as _savedWords gives them) back into this one: the view as it was saved
   * (a position and a zoom write), what it followed, its zoom target, angle, deadzone, smoothing and look-ahead. Not the
   * shake (one saved mid-shake has another generation, and the reader would play it again from its start), nor the
   * generations or the lock. Clamped to this window, which may be bigger than the one it was saved in.
   * @param {ArrayLike<number>} saved
   */
  static _applySaved(saved) {
    const data = this._data;
    if (!data || !saved) return;
    const n = Math.min(data.length, saved.length);
    this._followWriteBegin();
    try {
      for (let i = 0; i < n; i++) {
        if (i === this.IDX_POSITION_GEN || i === this.IDX_ZOOM_GEN) continue;
        if (i >= this.IDX_SHAKE_AMP && i <= this.IDX_SHAKE_GEN) continue;
        if (i === this.IDX_FOLLOW_SEQ || i > this.IDX_LOOK_AHEAD) continue;
        data[i] = saved[i];
      }
      this._bumpPositionGen();
      this._bumpZoomGen();
      this._reclamp();
    } finally {
      this._followWriteEnd();
    }
  }

  /** The camera's words for a save: 0..IDX_LOOK_AHEAD, the lock's word as 0 (_applySaved). */
  static _savedWords() {
    if (!this._data) return null;
    const out = Array.from(this._data.slice(0, this.IDX_LOOK_AHEAD + 1));
    out[this.IDX_FOLLOW_SEQ] = 0;
    return out;
  }

  /**
   * Check if a world position is visible on screen
   * @param {number} worldX - X position in world coordinates
   * @param {number} worldY - Y position in world coordinates
   * @param {number} [margin=0] - Extra margin around screen edges
   * @returns {boolean} True if position is on screen
   */
  static isOnScreen(worldX, worldY, margin = 0) {
    if (!this._data) return true;
    // The drawn camera, cached per realm.
    const v = this._drawnView();
    if (v.rotation) return this._isOnScreenTurned(worldX, worldY, margin);

    const zoom = v.zoom;
    const screenX = (worldX - v.x) * zoom;
    const screenY = (worldY - v.y) * zoom;

    return (
      screenX >= -margin &&
      screenX <= this._canvasWidth + margin &&
      screenY >= -margin &&
      screenY <= this._canvasHeight + margin
    );
  }

  /** isOnScreen for a turned camera: the view turns about the canvas center. */
  static _isOnScreenTurned(worldX, worldY, margin) {
    const s = this.worldToScreen(worldX, worldY, 0, this._isOnScreenScratch);
    return (
      s.x >= -margin &&
      s.x <= this._canvasWidth + margin &&
      s.y >= -margin &&
      s.y <= this._canvasHeight + margin
    );
  }

  /**
   * Convert world coordinates to screen coordinates. DX-WORLD3D 1b: a point `z` px of height above the floor point
   * (worldX, worldY) draws z times the camera's heightScaleY higher, as an entity at Transform.z does.
   * @param {number} worldX - X in world space
   * @param {number} worldY - Y in world space
   * @param {number} [z=0] - height above the floor, px (positive up)
   * @param {{x?: number, y?: number}|null} [out]
   * @returns {{x: number, y: number}} Screen coordinates
   */
  static worldToScreen(worldX, worldY, z = 0, out = null) {
    const v = this._drawnView();
    return viewWorldToScreen(
      v.x, v.y, v.zoom, v.rotation, this._canvasWidth, this._canvasHeight,
      worldX, worldY - z * this._heightScaleY, out || Camera._worldToScreenScratch,
    );
  }

  /**
   * worldToScreen in place over a Float64Array, for hot callers: reads the world point at f[at], f[at + 1] and writes
   * its screen point there. No double crosses a call and no object field holds one (E-542: SoundManager's spatial
   * play), so a caller out of inlining budget boxes nothing. Same math as viewWorldToScreen.
   * @param {Float64Array} f
   * @param {number} at
   */
  static worldToScreenInPlace(f, at) {
    const v = this._drawnView();
    const zoom = v.zoom;
    const rotation = v.rotation;
    const cw = this._canvasWidth;
    const ch = this._canvasHeight;
    const worldX = f[at];
    const worldY = f[at + 1];
    if (!rotation || !(cw > 0 && ch > 0 && zoom > 0)) {
      f[at] = (worldX - v.x) * zoom;
      f[at + 1] = (worldY - v.y) * zoom;
      return;
    }
    const dx = worldX - (v.x + cw / (2 * zoom));
    const dy = worldY - (v.y + ch / (2 * zoom));
    const c = Math.cos(rotation);
    const s = Math.sin(rotation);
    f[at] = (c * dx - s * dy) * zoom + cw * 0.5;
    f[at + 1] = (s * dx + c * dy) * zoom + ch * 0.5;
  }

  /**
   * Convert screen coordinates to world coordinates
   * @param {number} screenX - X in screen space
   * @param {number} screenY - Y in screen space
   * @param {{x?: number, y?: number}|null} [out]
   * @returns {{x: number, y: number}} World coordinates
   */
  static screenToWorld(screenX, screenY, out = null) {
    const v = this._drawnView();
    return viewScreenToWorld(
      v.x, v.y, v.zoom, v.rotation, this._canvasWidth, this._canvasHeight,
      screenX, screenY, out || Camera._screenToWorldScratch,
    );
  }

  /**
   * World box around the drawn view. With a turned camera it is the box around the turned view.
   * Writes into `out` when provided; otherwise reuses a static scratch object
   * (consume it before the next call).
   * @param {{left?: number, top?: number, right?: number, bottom?: number, width?: number, height?: number}|null} [out]
   * @returns {{left: number, top: number, right: number, bottom: number, width: number, height: number}}
   */
  static getViewportBounds(out = null) {
    const result = out || Camera._viewportBoundsScratch;
    const v = this._drawnView();
    const zoom = v.zoom;
    const cameraX = v.x;
    const cameraY = v.y;

    const width = this._canvasWidth / zoom;
    const height = this._canvasHeight / zoom;
    const rot = v.rotation;
    if (rot) {
      const e = rotatedHalfExtents(width, height, rot, this._viewExtScratch);
      const cx = cameraX + width * 0.5;
      const cy = cameraY + height * 0.5;
      result.left = cx - e.halfW;
      result.top = cy - e.halfH;
      result.right = cx + e.halfW;
      result.bottom = cy + e.halfH;
      result.width = e.halfW * 2;
      result.height = e.halfH * 2;
      return result;
    }

    result.left = cameraX;
    result.top = cameraY;
    result.right = cameraX + width;
    result.bottom = cameraY + height;
    result.width = width;
    result.height = height;
    return result;
  }
}

// The scene ends: its buffer, its zoom limit, smoothing, drawn camera and free camera go with it (every static back to
// its load value).
onSceneResetStatics(Camera);
