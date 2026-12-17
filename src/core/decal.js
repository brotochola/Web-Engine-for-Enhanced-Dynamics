// Decal — the floor's stamp API and its saves. Not LiquidFun. Not ParticleEmitter.
// Stamps: Decal.stamp from any thread (the misc worker's too) writes a record into the shared stamp ring; the Pixi
// worker drains it each frame (drainStampRing) and draws the stamps into its pages of tiles on the GPU. No thread but
// the GPU holds the floor's pixels, so there is no getColor: the only reader is a save.
// Saves: packSnapshot asks the Pixi worker to read the used tiles back from the GPU (premultiplied RGBA8) and deflates
// them per tile; applySnapshot inflates them and sends them to the Pixi worker, which uploads them into its pages
// (render/pixi/decalSaveMessages.js answers both).

import { SpriteSheetRegistry } from './spriteSheetRegistry.js';
import { randomRange, rng } from '../util/utils.js';
import { resolveParticleOp, resolveParticleColorOp } from '../util/particleTween.js';
import { streamBytes } from '../util/streamBytes.js';
import { onSceneReset } from '../util/sceneReset.js';

const STAMP_HDR_WRITE = 0;
const STAMP_HDR_READ = 1;
const STAMP_HDR_CAP = 2;
const STAMP_HDR_OVERFLOW = 3;
const STAMP_HEADER_I32 = 4;
// A ring slot: its sequence word; i32 texture id, tint, blend mode; f32 x, y, scaleX, scaleY, alpha, and the cosine and
// sine of the stamp's turn.
const STAMP_STRIDE_I32 = 11;
/**
 * The Decal.stamp calls the threads may make between two frames of the Pixi worker, 44 bytes each: one past them is
 * lost, with a warning. LPC Blast makes 1 200 in a tick when 300 people burst (four pools of blood each).
 * N-686: 65 536 (2.9 MB), past what the renderer draws: decalStampStressScene holds 60 fps up to 34 048 stamps a tick on
 * a GTX 1650 (WebGL), where its 8 192 dropped stamps the renderer had time for.
 * Particles that land do not come through here: the GPU stamps them where they land.
 */
const STAMP_RING_DEFAULT_CAPACITY = 65536;

let stampRingI32 = null;
let stampRingF32 = null;
let stampRingCap = 0;
let stampOverflowWarned = false;

const stampOpA = { from: 0, to: 0, tween: false, ease: 0 };
const stampOpB = { from: 0, to: 0, tween: false, ease: 0 };
// E-108. One stamp's doubles (x, y, scaleX, scaleY, alpha, the turn's cosine and sine) on their way into the ring:
// through this array only integers cross the call, which made a heap number per double before.
export const STAMP_IN = new Float64Array(7);
// E-286. A plain stamp's numbers (x, y, scaleX, scaleY, alpha, tint, rotation in radians, rotC, rotS: NaN when not
// given), defaults applied, from stamp() to its body: stamp() is small enough to be inlined into the caller, and the
// body never sees the options object, so escape analysis removes the literal games pass (allocated, with a heap number
// per double field, on every call before).
const STAMP_PLAIN = new Float64Array(9);
/**
 * DX-GPUDECALS. One drained stamp's doubles (x, y, scaleX, scaleY, alpha, the turn's cosine and sine) on their way out to
 * drainStampRing's callback, as STAMP_IN carries them in: only integers cross the call. Seven doubles as arguments were
 * boxed, about 81 bytes a stamp, when the Pixi worker's frame inlined the drain and had no budget left for the callback.
 */
export const STAMP_OUT = new Float64Array(7);

/** A stamp field: a plain number as given, anything else (a range, a from/to) resolved. */
function stampNumber(value, defaultVal, op) {
  return typeof value === 'number' ? value : resolveParticleOp(value, defaultVal, op).from;
}

function resolveStampTextureId(texture, spritesheet, animation, frame) {
  let textureName = texture;
  if (spritesheet && animation !== undefined && !Array.isArray(frame)) {
    textureName = SpriteSheetRegistry.getFrameName(
      spritesheet,
      animation,
      frame ?? 0
    );
  }
  // A stamp holds any id: its list is not a component's 16-bit column.
  let textureId = textureName ? SpriteSheetRegistry.getTextureId(textureName, Infinity) : 0;
  if (Array.isArray(frame) && spritesheet && animation !== undefined) {
    const frames = frame;
    const n = Math.min(8, frames.length);
    const ids = [];
    for (let f = 0; f < n; f++) {
      const fname = SpriteSheetRegistry.getFrameName(spritesheet, animation, frames[f]);
      if (!fname) continue;
      ids.push(SpriteSheetRegistry.getTextureId(fname, Infinity));
    }
    if (ids.length > 0) {
      textureId = ids.length === 1 ? ids[0] : ids[(rng() * ids.length) | 0];
    }
  }
  return textureId | 0;
}

function canDeflate() {
  return typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';
}

/**
 * N-314: a save's decal tiles are their RGBA bytes through the browser's deflate (deflate-raw), this many at a time. PNG
 * through a canvas took 3 to 5 ms a tile one after another (Predator's save spent 2.56 s there, R-1528), lost
 * precision on every semi-transparent pixel (the canvas premultiplies), and kept twice the bytes; deflate gives the
 * tile back exactly and decodes several times faster. Each tile in flight holds its copy, so the count is bounded.
 */
const TILE_CODEC_IN_FLIGHT = 16;

/** task(k) for every k below count, at most `limit` running at once; the results by k. */
async function runInFlight(count, limit, task) {
  const results = new Array(count);
  let next = 0;
  const lane = async () => {
    while (next < count) {
      const k = next++;
      results[k] = await task(k);
    }
  };
  const lanes = [];
  for (let l = 0; l < limit && l < count; l++) lanes.push(lane());
  await Promise.all(lanes);
  return results;
}

/**
 * How long a save waits for the Pixi worker's readback of the floor, and a load for its upload, before it gives the
 * decals up (the save carries none, the load shows a bare floor), with a warning from the caller. The readback takes a
 * few frames on the GPU; a lost context or a hidden page can leave it unanswered.
 */
const RENDERER_REQUEST_TIMEOUT_MS = 20000;

let rendererRequestSeq = 1;

/**
 * Post `message` (with a new id) to the Pixi worker and resolve with its `replyMsg` for that id, or reject with
 * `timeoutText` after RENDERER_REQUEST_TIMEOUT_MS. The page's own handler stays on `worker.onmessage`: this listens beside it.
 * @param {Worker} renderer scene.workers.renderer
 * @param {object} message
 * @param {Transferable[]} transfer
 * @param {string} replyMsg
 * @param {string} timeoutText
 * @returns {Promise<object>}
 */
function askRenderer(renderer, message, transfer, replyMsg, timeoutText) {
  return new Promise((resolve, reject) => {
    const id = rendererRequestSeq++;
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(timeoutText));
    }, RENDERER_REQUEST_TIMEOUT_MS);
    function onMessage(e) {
      const data = e?.data;
      if (!data || data.msg !== replyMsg || (data.id | 0) !== id) return;
      cleanup();
      resolve(data);
    }
    function cleanup() {
      clearTimeout(timer);
      renderer.removeEventListener('message', onMessage);
    }
    renderer.addEventListener('message', onMessage);
    renderer.postMessage({ ...message, id }, transfer);
  });
}

/** A deflated tile's RGBA bytes; throws when they are not one tile. */
async function inflateTile(bytes, bytesPerTile) {
  const pixels = await streamBytes(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), new DecompressionStream('deflate-raw'));
  if (pixels.byteLength !== bytesPerTile) {
    throw new Error(`Decal: inflated tile is ${pixels.byteLength} bytes, expected ${bytesPerTile}`);
  }
  return pixels;
}

export class Decal {
  static STAMP_RING_DEFAULT_CAPACITY = STAMP_RING_DEFAULT_CAPACITY;

  static createStampRingSab(capacity) {
    // N-484: a power of two, so the slot (count & (cap - 1)) stays in order when the Int32 counts wrap past 2^31 - 1.
    const want = Math.max(64, (capacity == null ? STAMP_RING_DEFAULT_CAPACITY : capacity) | 0);
    let cap = 64;
    while (cap < want) cap *= 2;
    const sab = new SharedArrayBuffer((STAMP_HEADER_I32 + cap * STAMP_STRIDE_I32) * 4);
    const i32 = new Int32Array(sab);
    Atomics.store(i32, STAMP_HDR_WRITE, 0);
    Atomics.store(i32, STAMP_HDR_READ, 0);
    Atomics.store(i32, STAMP_HDR_CAP, cap);
    Atomics.store(i32, STAMP_HDR_OVERFLOW, 0);
    for (let i = 0; i < cap; i++) {
      i32[STAMP_HEADER_I32 + i * STAMP_STRIDE_I32] = i;
    }
    return sab;
  }

  static bindStampRing(sab) {
    if (!sab) {
      stampRingI32 = null;
      stampRingF32 = null;
      stampRingCap = 0;
      stampOverflowWarned = false;
      return;
    }
    stampRingI32 = new Int32Array(sab);
    stampRingF32 = new Float32Array(sab);
    stampRingCap = Atomics.load(stampRingI32, STAMP_HDR_CAP) | 0;
  }

  static isStampRingBound() {
    return stampRingI32 != null && stampRingCap > 0;
  }

  /** One stamp into the ring, its doubles already in STAMP_IN (E-108). */
  static _enqueueStampIn(textureId, tint, blendMode) {
    if (!stampRingI32) return false;
    const cap = stampRingCap;
    for (;;) {
      const write = Atomics.load(stampRingI32, STAMP_HDR_WRITE);
      const read = Atomics.load(stampRingI32, STAMP_HDR_READ);
      if (((write - read) | 0) >= cap) {
        Atomics.add(stampRingI32, STAMP_HDR_OVERFLOW, 1);
        if (!stampOverflowWarned) {
          stampOverflowWarned = true;
          console.warn(`[Decal] stamp ring full (cap=${cap}); dropping stamps`);
        }
        return false;
      }
      if (Atomics.compareExchange(stampRingI32, STAMP_HDR_WRITE, write, write + 1) !== write) {
        continue;
      }
      // The slot is free (F13): this claim saw write - read < cap, so the slot's last stamp is behind READ, and the
      // drain frees a slot before it moves READ past it.
      const base = STAMP_HEADER_I32 + (write & (cap - 1)) * STAMP_STRIDE_I32;
      stampRingI32[base + 1] = textureId | 0;
      stampRingI32[base + 2] = tint | 0;
      stampRingI32[base + 3] = blendMode | 0;
      stampRingF32[base + 4] = STAMP_IN[0];
      stampRingF32[base + 5] = STAMP_IN[1];
      stampRingF32[base + 6] = STAMP_IN[2];
      stampRingF32[base + 7] = STAMP_IN[3];
      stampRingF32[base + 8] = STAMP_IN[4];
      stampRingF32[base + 9] = STAMP_IN[5];
      stampRingF32[base + 10] = STAMP_IN[6];
      Atomics.store(stampRingI32, base, write + 1);
      return true;
    }
  }

  /**
   * The Pixi worker's drain: each queued stamp to onStamp(tint, textureId, blendMode), its doubles in STAMP_OUT (x, y,
   * scaleX, scaleY, alpha, rotC, rotS) for the call's length.
   * E-351: `thisArg` is onStamp's `this`, so the worker passes its method and itself instead of a closure a frame.
   */
  static drainStampRing(onStamp, thisArg) {
    if (!stampRingI32 || typeof onStamp !== 'function') return 0;
    const cap = stampRingCap;
    let n = 0;
    for (;;) {
      const read = Atomics.load(stampRingI32, STAMP_HDR_READ);
      const base = STAMP_HEADER_I32 + (read & (cap - 1)) * STAMP_STRIDE_I32;
      // Empty, or the next stamp claimed and not yet published: the rest waits for the next frame's drain (F13: a
      // writer descheduled between its claim and its publish no longer holds the Pixi worker in a spin).
      if (Atomics.load(stampRingI32, base) !== ((read + 1) | 0)) break;
      const out = STAMP_OUT;
      out[0] = stampRingF32[base + 4];
      out[1] = stampRingF32[base + 5];
      out[2] = stampRingF32[base + 6];
      out[3] = stampRingF32[base + 7];
      out[4] = stampRingF32[base + 8];
      out[5] = stampRingF32[base + 9];
      out[6] = stampRingF32[base + 10];
      onStamp.call(thisArg, stampRingI32[base + 2] >>> 0, stampRingI32[base + 1] | 0, stampRingI32[base + 3] | 0);
      Atomics.store(stampRingI32, base, read + cap);
      Atomics.store(stampRingI32, STAMP_HDR_READ, read + 1);
      n++;
    }
    return n;
  }

  /**
   * Floor stamp, from any thread (the misc worker's too): a record in the stamp ring, which the Pixi worker drains
   * and draws into the floor on its next frame.
   * `rotation` turns the stamp about its centre, in radians (clockwise on screen, as a sprite's or a particle's), a number
   * or a range drawn per stamp; 0 or left out, upright. `rotC` and `rotS`, both given, win over it, as emit's do: the
   * turn's cosine and sine as they are (a unit vector, such as Transform.rotC / rotS or an entity's forwardX / forwardY),
   * with no trig.
   * @param {Object} config
   * @returns {number} the stamps queued (0 with decals off, or the ring full)
   */
  static stamp(config) {
    if (!config) return 0;
    // E-286: the fields are read here, once, and the bodies get only their values: numbers through STAMP_PLAIN when
    // every number a stamp uses is a number (the common stamp), the values as they are otherwise (a range, a from/to).
    // A missing x, y, tint, alpha or rotation takes its default here, which the ranged body resolves alike. Each body
    // checks first that the stamp has somewhere to go: this front stays small for its callers' inlining budget.
    const x = config.x ?? 0;
    const y = config.y ?? 0;
    const tint = config.tint ?? 0xffffff;
    const alpha = config.alpha ?? 1;
    const rotation = config.rotation ?? 0;
    const scale = config.scale;
    const scaleX = config.scaleX;
    const scaleY = config.scaleY;
    // The scales a stamp uses: scaleX and scaleY when both are given without scale, else the first given of the three.
    let sx;
    let sy;
    if (scale == null && scaleX != null && scaleY != null) {
      sx = scaleX;
      sy = scaleY;
    } else {
      sx = sy = scale ?? scaleX ?? scaleY ?? 1;
    }
    if (typeof x === 'number' && typeof y === 'number' && typeof sx === 'number' && typeof sy === 'number' &&
      typeof alpha === 'number' && typeof tint === 'number' && typeof rotation === 'number') {
      const f = STAMP_PLAIN;
      f[0] = x;
      f[1] = y;
      f[2] = sx;
      f[3] = sy;
      f[4] = alpha;
      f[5] = tint;
      f[6] = rotation;
      f[7] = config.rotC ?? NaN;
      f[8] = config.rotS ?? NaN;
      return this._stampPlain(config.texture, config.spritesheet, config.animation, config.frame, config.count,
        config.blendMode);
    }
    return this._stampFields(config.texture, config.spritesheet, config.animation, config.frame, config.count, x, y,
      scale, scaleX, scaleY, tint, alpha, config.blendMode, rotation, config.rotC, config.rotS);
  }

  /**
   * stamp()'s body for a plain stamp (E-286): the numbers in STAMP_PLAIN, the rest as arguments.
   * @private
   */
  static _stampPlain(texture, spritesheet, animation, frame, countField, blendModeField) {
    // The numbers are read before any call (the texture's), which could reach another stamp.
    const f = STAMP_PLAIN;
    const x = f[0];
    const y = f[1];
    const scaleX = f[2];
    const scaleY = f[3];
    const alpha = f[4];
    const tint = f[5];
    const rotation = f[6];
    const givenC = f[7];
    const givenS = f[8];
    if (!this.isStampRingBound()) return 0;
    const textureId = resolveStampTextureId(texture, spritesheet, animation, frame);
    const count = Math.round(randomRange(countField, 1));
    const blendMode = blendModeField ?? 0;
    // rotC / rotS, both given, as they are; else rotation, upright exactly (1, 0) (the kernel's upright loop) at 0.
    let rotC = 1;
    let rotS = 0;
    if (givenC === givenC && givenS === givenS) {
      rotC = givenC;
      rotS = givenS;
    } else if (rotation !== 0) {
      rotC = Math.cos(rotation);
      rotS = Math.sin(rotation);
    }
    let n = 0;
    for (let i = 0; i < count; i++) {
      STAMP_IN[0] = x;
      STAMP_IN[1] = y;
      STAMP_IN[2] = scaleX;
      STAMP_IN[3] = scaleY;
      STAMP_IN[4] = alpha;
      STAMP_IN[5] = rotC;
      STAMP_IN[6] = rotS;
      if (!this._enqueueStampIn(textureId, tint, blendMode)) break;
      n++;
    }
    return n;
  }

  /**
   * stamp()'s body when a field is a range or a from/to: each stamp of the count resolves its own values.
   * @private
   */
  static _stampFields(texture, spritesheet, animation, frame, countField, xField, yField, scaleField, scaleXField,
    scaleYField, tintField, alphaField, blendModeField, rotationField, rotCField, rotSField) {
    if (!this.isStampRingBound()) return 0;
    const textureId = resolveStampTextureId(texture, spritesheet, animation, frame);
    const count = Math.round(randomRange(countField, 1));
    // rotC / rotS read as a plain stamp's are (a number, NaN when not given), so both bodies take the same turn.
    const givenC = +(rotCField ?? NaN);
    const givenS = +(rotSField ?? NaN);
    const given = givenC === givenC && givenS === givenS;
    let n = 0;
    for (let i = 0; i < count; i++) {
      let scaleX;
      let scaleY;
      if (scaleField == null && scaleXField != null && scaleYField != null) {
        scaleX = stampNumber(scaleXField, 1, stampOpA);
        scaleY = stampNumber(scaleYField, 1, stampOpB);
      } else {
        const s = stampNumber(scaleField ?? scaleXField ?? scaleYField, 1, stampOpA);
        scaleX = s;
        scaleY = s;
      }
      const x = randomRange(xField);
      const y = randomRange(yField);
      const tint = typeof tintField === 'number'
        ? tintField
        : resolveParticleColorOp(tintField, 0xffffff, stampOpA).from;
      const alpha = stampNumber(alphaField, 1, stampOpA);
      const blendMode = blendModeField ?? 0;
      let rotC = 1;
      let rotS = 0;
      if (given) {
        rotC = givenC;
        rotS = givenS;
      } else {
        // Drawn last, so a stamp without a rotation draws the numbers it drew before rotation existed.
        const rotation = stampNumber(rotationField, 0, stampOpB);
        if (rotation !== 0) {
          rotC = Math.cos(rotation);
          rotS = Math.sin(rotation);
        }
      }
      STAMP_IN[0] = x;
      STAMP_IN[1] = y;
      STAMP_IN[2] = scaleX;
      STAMP_IN[3] = scaleY;
      STAMP_IN[4] = alpha;
      STAMP_IN[5] = rotC;
      STAMP_IN[6] = rotS;
      if (!this._enqueueStampIn(textureId, tint, blendMode)) break;
      n++;
    }
    return n;
  }

  /**
   * The floor's used tiles as a save holds them. The Pixi worker reads them back from the GPU (premultiplied RGBA8, the
   * empty tiles left out: render/pixi/decalSaveMessages.js) and each tile is deflated here (N-314), or kept raw with
   * compress false (a save kept in memory) or where CompressionStream is missing. No thread holds the floor's pixels:
   * with the GPU lost there is nothing to read, and the caller asks for no readback (saveGame).
   * @param {object} scene
   * @param {{ compress?: boolean }} [options]
   * @returns {Promise<object|null>} { tilesX, tilesY, tilePixelSize, tileSize, premultiplied: true, tiles: [{ i, fmt,
   *   bytes }] }, or null with decals off or nothing stamped yet
   */
  static async packSnapshot(scene, options = {}) {
    if (!scene?.config?.particle?.decals) return null;
    const renderer = scene.workers?.renderer;
    if (!renderer) return null;

    const tilesX = scene.decalsTilesX | 0;
    const tilesY = scene.decalsTilesY | 0;
    const totalTiles = tilesX * tilesY;
    const tilePixelSize = scene.config.particle.decalsTilePixelSize | 0;
    const tileSize = scene.config.particle.decalsTileSize | 0;
    if (!(totalTiles > 0) || !(tilePixelSize > 0)) return null;

    const reply = await askRenderer(renderer, { msg: 'decalReadback' }, [], 'decalReadbackDone', 'Decal readback timeout');
    if (reply.error) throw new Error(`Decal: the readback failed: ${reply.error}`);
    const indices = reply.indices;
    const bytesPerTile = tilePixelSize * tilePixelSize * 4;
    const pixels = reply.bytes instanceof Uint8Array ? reply.bytes : new Uint8Array(reply.bytes);
    if (!(indices instanceof Uint32Array) || pixels.byteLength !== indices.length * bytesPerTile) {
      throw new Error(
        `Decal: the readback holds ${pixels.byteLength} bytes for ${indices?.length} tiles of ${bytesPerTile}`,
      );
    }
    if (!indices.length) return null;
    for (let k = 0; k < indices.length; k++) {
      if (indices[k] >= totalTiles) throw new Error(`Decal: the readback names tile ${indices[k]} of ${totalTiles}`);
    }

    // A tile is a view of the readback; deflate reads it into a Blob when its turn comes, TILE_CODEC_IN_FLIGHT at a time.
    const tileOf = (k) => pixels.subarray(k * bytesPerTile, (k + 1) * bytesPerTile);
    let tiles;
    if (options.compress !== false && canDeflate()) {
      const packed = await runInFlight(indices.length, TILE_CODEC_IN_FLIGHT, (k) =>
        streamBytes(tileOf(k), new CompressionStream('deflate-raw')),
      );
      tiles = Array.from(indices, (i, k) => ({ i, fmt: 'deflate', bytes: packed[k] }));
    } else {
      tiles = Array.from(indices, (i, k) => ({ i, fmt: 'raw', bytes: tileOf(k) }));
    }

    return { tilesX, tilesY, tilePixelSize, tileSize, premultiplied: true, tiles };
  }

  /**
   * Put packed decal tiles back on the floor: inflated here (N-314), sent to the Pixi worker, which gives them slots in
   * its pages and uploads them before its next frame's drain and draw. Resolves when it has.
   * @param {object} scene
   * @param {object|null} blob packSnapshot's
   * @returns {Promise<{ ok: boolean, restored: number, reason?: string }>}
   */
  static async applySnapshot(scene, blob) {
    if (!blob || !Array.isArray(blob.tiles) || !blob.tiles.length) {
      return { ok: true, restored: 0 };
    }
    if (!scene?.config?.particle?.decals) {
      console.warn('[Decal] decals disabled on scene; skip restore');
      return { ok: false, restored: 0, reason: 'decals-disabled' };
    }

    const tilesX = scene.decalsTilesX | 0;
    const tilesY = scene.decalsTilesY | 0;
    const tilePixelSize = scene.config.particle.decalsTilePixelSize | 0;
    if (
      (blob.tilesX | 0) !== tilesX ||
      (blob.tilesY | 0) !== tilesY ||
      (blob.tilePixelSize | 0) !== tilePixelSize
    ) {
      console.warn(
        `[Decal] layout mismatch (save=${blob.tilesX}x${blob.tilesY}@${blob.tilePixelSize}, live=${tilesX}x${tilesY}@${tilePixelSize}); skip`
      );
      return { ok: false, restored: 0, reason: 'layout-mismatch' };
    }
    // Format 12 holds premultiplied tiles only; there is no converter for straight alpha.
    if (blob.premultiplied !== true) {
      console.warn('[Decal] the tiles are not premultiplied (a save of another build); skip restore');
      return { ok: false, restored: 0, reason: 'not-premultiplied' };
    }
    const renderer = scene.workers?.renderer;
    if (!renderer) return { ok: false, restored: 0, reason: 'no-renderer' };

    const bytesPerTile = tilePixelSize * tilePixelSize * 4;
    const totalTiles = tilesX * tilesY;

    // The tiles to send, in the save's order; deflated ones inflated TILE_CODEC_IN_FLIGHT at a time (N-314).
    const kept = [];
    for (const tile of blob.tiles) {
      const i = tile.i | 0;
      if (i < 0 || i >= totalTiles || !tile.bytes) continue;
      if (tile.fmt === 'deflate') {
        if (!canDeflate()) {
          console.warn('[Decal] deflated tile but DecompressionStream unavailable; skip tile', i);
          continue;
        }
      } else {
        const raw = tile.bytes instanceof Uint8Array ? tile.bytes : new Uint8Array(tile.bytes);
        if (raw.byteLength !== bytesPerTile) {
          console.warn('[Decal] raw tile size mismatch; skip tile', i);
          continue;
        }
      }
      kept.push(tile);
    }
    if (!kept.length) return { ok: true, restored: 0 };
    const pixelsOf = await runInFlight(kept.length, TILE_CODEC_IN_FLIGHT, (k) => {
      const tile = kept[k];
      if (tile.fmt === 'deflate') return inflateTile(tile.bytes, bytesPerTile);
      return tile.bytes instanceof Uint8Array ? tile.bytes : new Uint8Array(tile.bytes);
    });

    // One message: the tile numbers and their bytes back to back, both moved to the worker.
    const indices = new Uint32Array(kept.length);
    const bytes = new Uint8Array(kept.length * bytesPerTile);
    for (let k = 0; k < kept.length; k++) {
      indices[k] = kept[k].i | 0;
      bytes.set(pixelsOf[k], k * bytesPerTile);
    }
    const reply = await askRenderer(
      renderer,
      { msg: 'decalUpload', indices, bytes: bytes.buffer },
      [indices.buffer, bytes.buffer],
      'decalUploadDone',
      'Decal upload timeout',
    );
    if (reply.error) {
      console.warn(`[Decal] the upload failed: ${reply.error}`);
      return { ok: false, restored: 0, reason: 'upload-failed' };
    }
    return { ok: true, restored: reply.restored | 0 };
  }
}

onSceneReset(() => {
  Decal.bindStampRing(null);
  rendererRequestSeq = 1;
});
