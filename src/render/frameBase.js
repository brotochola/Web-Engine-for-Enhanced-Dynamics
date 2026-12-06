// DX-SHADOW3D / DX-MAPS: where each frame stands, measured once from its pixels when the atlas is made, so a light's card
// can stand on the side of the base that faces the light (the light bench's baseSupport):
//
// - a picture of one view (a person, a tree): its base is an ellipse on the floor, the feet or the trunk. Its centre and
//   radius come from the frame's lowest opaque rows (the trunk above the roots when there is one); the card stands on
//   the ellipse's edge towards the light, so the whole base lies on its own shadow.
// - a render with a height map (a car, a table, a cow drawn from many directions): it touches the floor where its height
//   map is near its lowest point (the wheels, the legs, and the low body that hides the near wheels); the card stands on
//   the contact nearest the light, not on the footprint's edge (a cow's head).
//
// The atlas keeps the result in its json (each frame's `base`), in the frame's own pixels (screen px from its top
// left, untrimmed); the Pixi worker writes it into the texture table's two spare floats (lutBaseFloats), which only the
// shadow passes read.

/** A render's pixel touches the floor within this height (px) of the frame's lowest point, */
export const CONTACT_HEIGHT = 1.5;
/**
 * N-410: or within this share of the frame's heights (its highest point less its lowest). Seen from behind and above, a
 * bus's near wheels hide under its body, whose lowest pixels stand 3 to 5 px up: within 1.5 px only the far wheels were
 * left, and the card stood on the far side of the object (half the bus cast nothing). Of the repo's car sheets, 30 had
 * frames like that; a fifth of the heights takes the low body in every one, and none of the farm's renders moves (their
 * lowest rows are legs and walls on the floor).
 */
export const CONTACT_SHARE = 0.2;

/**
 * H-EDGE: what a frame's texels hold, as the registry scans them (spriteSheetRegistry.js: the atlas's json frame base's
 * `texels`): FRAME_SOFT a texel of alpha 1 to 127, FRAME_HALF one of 128 to 254, FRAME_GLOW a frame of an unshaded sheet
 * (DX-UNSHADED: the sheet's mark). A frame with none is binary: every texel's alpha 0 or 255, none unshaded. The texture table keeps them
 * a frame on the CPU (instancedSpriteBatch.js textureLutTexels), FRAME_UNSCANNED for a frame the registry did not scan.
 */
export const FRAME_SOFT = 1;
export const FRAME_HALF = 2;
export const FRAME_GLOW = 4;
export const FRAME_UNSCANNED = 8;

/**
 * E-378: what the engine's own built-ins hold where they are drawn solid or empty (atlasBuiltins.js drawBuiltin: _white an
 * 8 x 8 white square, _empty a clear pixel), as a frame's base gives a scanned frame's: the atlas packs them without a
 * scan, so they read as FRAME_UNSCANNED, and the barrio's faces on _white kept every pass that wants binary frames away
 * (the edge pass's plain cull, the opaque passes). The gradients and circles are left unscanned (their edges are soft).
 */
export const BUILTIN_FRAME_TEXELS = Object.freeze({
  _empty: Object.freeze({ texels: 0, solidTexels: 0 }),
  _white: Object.freeze({ texels: 0, solidTexels: 64, solidRect: Object.freeze([0, 0, 8, 8]) }),
});

/**
 * E-378: a frame's base with its texels where the atlas has none for it and it is a built-in that BUILTIN_FRAME_TEXELS
 * knows (its json base otherwise, or undefined).
 * @param {string} name the frame's name in the atlas
 * @param {object|undefined} base its json base
 * @returns {object|undefined}
 */
export function frameBaseWithBuiltinTexels(name, base) {
  if (typeof base?.texels === 'number' || !Object.hasOwn(BUILTIN_FRAME_TEXELS, name)) return base;
  return { ...(base || {}), ...BUILTIN_FRAME_TEXELS[name] };
}

/**
 * H-EDGE: the texture table's soft-or-glow bit (instancedSpriteBatch.js packTextureLutRgba), set for a frame that has a
 * texel of alpha 1 to 127 or a glowing one (or was not scanned): the frames whose pixels DX-DEPTH's edge pass may draw
 * with an opaque tint besides the soft edges linear filtering makes. A bit a frame, at its slot in its row (t % perRow),
 * in a flags texel after the row's frames (textureLutLayout), TEX_LUT_FLAG_BITS a channel (whole numbers a float32 holds
 * exactly), so TEX_LUT_FLAGS_PER_ROW slots have one (B3: the table grows its rows rather than pass them, up to 786 432
 * frames: instancedSpriteBatch.js TEX_LUT_TALL_ROWS; DX-ONEPATH step 5: past them a row holds groups of
 * TEX_LUT_FLAGS_PER_ROW, each with its own flags texels); a shader reads a table without the texel as set. Every shader
 * that reads the table finds perRow from its width (instancedSpriteBatch.js textureLutPerRow).
 */
export const TEX_LUT_SOFT_OR_GLOW = FRAME_SOFT | FRAME_GLOW | FRAME_UNSCANNED;
export const TEX_LUT_FLAG_BITS = 24;
export const TEX_LUT_FLAGS_PER_ROW = 4 * TEX_LUT_FLAG_BITS;

/**
 * H-EDGE: FRAME_SOFT and FRAME_HALF for a frame's rectangle of an image's pixels (spriteSheetRegistry.js _readImagePixels:
 * { data, x, y, width, height }); what lies outside the read rectangle is transparent.
 * @param {{ data: Uint8ClampedArray, x: number, y: number, width: number, height: number }} pixels
 * @param {number} fx
 * @param {number} fy
 * @param {number} w
 * @param {number} h
 * @returns {number}
 */
export function frameAlphaKinds(pixels, fx, fy, w, h) {
  const data = pixels.data;
  const iw = pixels.width;
  const x0 = Math.max(fx, pixels.x) - pixels.x;
  const y0 = Math.max(fy, pixels.y) - pixels.y;
  const x1 = Math.min(fx + w, pixels.x + iw) - pixels.x;
  const y1 = Math.min(fy + h, pixels.y + pixels.height) - pixels.y;
  let kinds = 0;
  for (let y = y0; y < y1 && kinds !== (FRAME_SOFT | FRAME_HALF); y++) {
    for (let at = (y * iw + x0) * 4 + 3, end = (y * iw + x1) * 4; at < end; at += 4) {
      const a = data[at];
      if (a !== 0 && a !== 255) kinds |= a < 128 ? FRAME_SOFT : FRAME_HALF;
    }
  }
  return kinds;
}

/**
 * E-448: the texels of a frame's rectangle of an image's pixels (as frameAlphaKinds reads them) whose alpha is 255: what
 * of it is solid, which the opaque pass's cover counts.
 * @param {{ data: Uint8ClampedArray, x: number, y: number, width: number, height: number }} pixels
 * @param {number} fx
 * @param {number} fy
 * @param {number} w
 * @param {number} h
 * @returns {number}
 */
export function frameSolidTexels(pixels, fx, fy, w, h) {
  const data = pixels.data;
  const iw = pixels.width;
  const x0 = Math.max(fx, pixels.x) - pixels.x;
  const y0 = Math.max(fy, pixels.y) - pixels.y;
  const x1 = Math.min(fx + w, pixels.x + iw) - pixels.x;
  const y1 = Math.min(fy + h, pixels.y + pixels.height) - pixels.y;
  let solid = 0;
  for (let y = y0; y < y1; y++) {
    for (let at = (y * iw + x0) * 4 + 3, end = (y * iw + x1) * 4; at < end; at += 4) {
      if (data[at] === 255) solid++;
    }
  }
  return solid;
}

/**
 * E-576: the largest rectangle of solid texels (alpha 255) in a frame's rectangle of an image's pixels (as
 * frameSolidTexels reads them; outside the read rectangle is transparent), relative to the frame: [x, y, w, h], or null
 * when no texel is solid. Where two are as large, the first found (rows top to bottom, then left to right).
 * @param {{ data: Uint8ClampedArray, x: number, y: number, width: number, height: number }} pixels
 * @param {number} fx
 * @param {number} fy
 * @param {number} w
 * @param {number} h
 * @returns {number[]|null}
 */
export function frameSolidRect(pixels, fx, fy, w, h) {
  const data = pixels.data;
  const iw = pixels.width;
  const ox = fx - pixels.x;
  const oy = fy - pixels.y;
  const cols = Math.max(0, w | 0);
  // Each column's run of solid texels ending at the row, and the stack of the largest-rectangle-in-a-histogram scan.
  const run = new Int32Array(cols + 1);
  const stack = new Int32Array(cols + 1);
  let best = 0;
  let bx = 0, by = 0, bw = 0, bh = 0;
  for (let y = 0; y < h; y++) {
    const iy = oy + y;
    for (let x = 0; x < cols; x++) {
      const ix = ox + x;
      const solid = iy >= 0 && iy < pixels.height && ix >= 0 && ix < iw && data[(iy * iw + ix) * 4 + 3] === 255;
      run[x] = solid ? run[x] + 1 : 0;
    }
    let top = 0;
    for (let x = 0; x <= cols; x++) {
      const r = x < cols ? run[x] : 0;
      while (top > 0 && run[stack[top - 1]] >= r) {
        const tall = run[stack[--top]];
        const left = top > 0 ? stack[top - 1] + 1 : 0;
        const area = tall * (x - left);
        if (area > best) {
          best = area;
          bx = left;
          by = y - tall + 1;
          bw = x - left;
          bh = tall;
        }
      }
      stack[top++] = x;
    }
  }
  return best > 0 ? [bx, by, bw, bh] : null;
}

/**
 * H-EDGE (E-448): a baked atlas's frames' `base.texels` and `base.solidTexels`, which a bake from before H-EDGE (or E-448) did
 * not write (Predator's: every frame read as FRAME_UNSCANNED, so neither DX-DEPTH's edge pass nor the opaque pass knew
 * one binary). Each frame without them gets frameAlphaKinds and frameSolidTexels of its rectangle in the atlas, read by
 * `readPixels` (called once a page, DX-ONEPATH step 5, only when a frame on it is missing: { data, x: 0, y: 0, width,
 * height }). A sheet with maps may glow, which only its twin page told before DX-UNSHADED, so an atlas with maps
 * (meta.maps) is left as it is. Returns the frames filled.
 * @param {{ frames?: Record<string, { frame?: { x: number, y: number, w: number, h: number }, page?: number, base?: object }>,
 *   meta?: { maps?: boolean } }} json
 * @param {(page: number) => { data: Uint8ClampedArray, x: number, y: number, width: number, height: number } | null} readPixels
 * @returns {number}
 */
export function fillFrameTexels(json, readPixels) {
  const frames = json?.frames;
  if (!frames || json.meta?.maps === true) return 0;
  const missing = Object.values(frames).filter((f) => f && f.frame
    && (typeof f.base?.texels !== 'number' || typeof f.base?.solidTexels !== 'number'));
  if (missing.length === 0) return 0;
  // DX-ONEPATH step 5: each frame read on its page (readPixels(page), each page read once).
  const read = [];
  let filled = 0;
  for (const f of missing) {
    const page = f.page | 0;
    if (read[page] === undefined) read[page] = readPixels(page) || null;
    const pixels = read[page];
    if (!pixels) continue;
    const r = f.frame;
    const texels = typeof f.base?.texels === 'number' ? f.base.texels : frameAlphaKinds(pixels, r.x, r.y, r.w, r.h);
    f.base = { ...(f.base || {}), texels, solidTexels: frameSolidTexels(pixels, r.x, r.y, r.w, r.h) };
    // E-576: its largest solid rectangle (WebGPU's inner draw), read with them.
    const rect = frameSolidRect(pixels, r.x, r.y, r.w, r.h);
    if (rect !== null) f.base.solidRect = rect;
    filled++;
  }
  return filled;
}

/**
 * The base of a picture of one view, from its alpha: the lowest opaque row, the centre of what stands on it and the
 * ellipse's radii on the floor. A trunk (a narrow run 14 to 32 rows above the lowest row, under half as wide as what
 * spreads at the bottom) is round; feet are an ellipse 0.6 as deep as wide.
 * @param {(i: number, j: number) => boolean} opaque
 * @param {number} w
 * @param {number} h
 * @returns {{ bottom: number, cx: number, rx: number, ry: number } | null} null for an empty frame
 */
export function measureStandingBase(opaque, w, h) {
  let bottom = -1;
  for (let j = h - 1; j >= 0 && bottom < 0; j--) {
    for (let i = 0; i < w; i++) {
      if (opaque(i, j)) {
        bottom = j + 1;
        break;
      }
    }
  }
  if (bottom < 0) return null;
  const span = (j0, j1) => {
    let lo = Infinity;
    let hi = -1;
    for (let j = Math.max(0, j0); j < Math.min(h, j1); j++) {
      for (let i = 0; i < w; i++) {
        if (opaque(i, j)) {
          if (i < lo) lo = i;
          if (i > hi) hi = i;
        }
      }
    }
    return [lo, hi];
  };
  const [blo, bhi] = span(bottom - 5, bottom);
  const bandCx = (blo + bhi + 1) / 2;
  const bandHalf = (bhi - blo + 1) / 2;
  // A trunk: in each row 14..32 above the bottom, the opaque run through the column nearest the centre.
  const centres = [];
  const halves = [];
  for (let j = bottom - 32; j < bottom - 14; j++) {
    if (j < 0 || j >= h) continue;
    const c = Math.round(bandCx);
    let at = -1;
    for (let d = 0; d < w && at < 0; d++) {
      if (c - d >= 0 && opaque(c - d, j)) at = c - d;
      else if (c + d < w && opaque(c + d, j)) at = c + d;
    }
    if (at < 0) continue;
    let a = at;
    let b = at;
    while (a > 0 && opaque(a - 1, j)) a--;
    while (b < w - 1 && opaque(b + 1, j)) b++;
    if (b - a + 1 < 30) {
      centres.push((a + b + 1) / 2);
      halves.push((b - a + 1) / 2);
    }
  }
  const median = (v) => v.slice().sort((p, q) => p - q)[v.length >> 1];
  // A trunk is much narrower than what spreads under it (roots, grass): a person's body over its feet is not (0.75).
  if (centres.length >= 5 && median(halves) < 0.5 * bandHalf) {
    const r = Math.min(12, Math.max(2, median(halves)));
    return { bottom, cx: median(centres), rx: r, ry: r };
  }
  const r = Math.min(8, Math.max(3, bandHalf));
  return { bottom, cx: bandCx, rx: r, ry: r * 0.6 };
}

/**
 * Where a render touches the floor nearest the camera: the lowest row (screen px, a pixel's centre) of its opaque pixels
 * within CONTACT_HEIGHT, or CONTACT_SHARE of its heights, of its lowest point. The lowest point, not the floor: a render
 * made smaller keeps its wheels' lowest visible pixels a few px up (a hatchback's, 2.5 px from some directions). A light's
 * frame of a render is the view from that light, the light where the camera is, so this is the contact nearest the
 * light. Null for an empty frame.
 * @param {(i: number, j: number) => boolean} opaque
 * @param {(i: number, j: number) => number} heightAt px of height
 * @param {number} w
 * @param {number} h
 * @returns {number | null}
 */
export function measureLowestContact(opaque, heightAt, w, h) {
  let floor = Infinity;
  let highest = -Infinity;
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      if (opaque(i, j)) {
        const z = heightAt(i, j);
        if (z < floor) floor = z;
        if (z > highest) highest = z;
      }
    }
  }
  if (floor === Infinity) return null;
  const top = floor + Math.max(CONTACT_HEIGHT, CONTACT_SHARE * (highest - floor));
  for (let j = h - 1; j >= 0; j--) {
    for (let i = 0; i < w; i++) {
      if (opaque(i, j) && heightAt(i, j) <= top) return j + 0.5;
    }
  }
  return null;
}

/**
 * How much of a render's picture is height, for the card it casts (N-297): the px of height a row of the picture rises
 * above its contact row, along its top edge (each column's highest opaque pixel), by least squares. The frame is the
 * view from the light at the camera's pitch, so a row above the contact is part depth on the floor (away from the light)
 * and part height. A card that takes every row for height is right only for a light as high as the camera looks down:
 * under a higher one the far side's shadow fell short (a pickup's bed cast none at 13:30), under a lower one it ran
 * long. With this number the card leans back from its contact: a row is this much height and the rest depth, so its top
 * edge lands where the object's far top edge does, whatever the light's height (the far edge of a car's shadow against
 * the exact one from its height map: 25 px off before, 2 with this, mean of every frame, the sun at 67 degrees).
 * @param {(i: number, j: number) => boolean} opaque
 * @param {(i: number, j: number) => number} heightAt px of height
 * @param {number} w
 * @param {number} h
 * @param {number} contact the frame's lowest contact row (measureLowestContact)
 * @returns {number} px of height a row; 0 for a frame with nothing above its contact
 */
export function measureHeightPerRow(opaque, heightAt, w, h, contact) {
  let zu = 0;
  let uu = 0;
  for (let i = 0; i < w; i++) {
    for (let j = 0; j < h; j++) {
      if (!opaque(i, j)) continue;
      const u = contact - (j + 0.5);
      if (u > 0) {
        zu += heightAt(i, j) * u;
        uu += u * u;
      }
      break;
    }
  }
  return uu > 0 && zu > 0 ? zu / uu : 0;
}

/**
 * A render's contact float in the texture table keeps its height per row too (lutBaseFloats): the contact is a pixel's
 * centre, so its whole rows go in the whole part and, in the fraction, a code in HEIGHT_PER_ROW_CODES-ths: 0 not
 * measured (a json from before N-297: every row is height), else 1 + the height per row in HEIGHT_PER_ROW_STEPS-ths of
 * a px. Whole numbers a float32 holds exactly beside a row under 4 096.
 */
export const HEIGHT_PER_ROW_CODES = 512;
export const HEIGHT_PER_ROW_STEPS = 256;
/**
 * N-412: the code of a render with no height map (base.mapless): no height per row to measure, so every row is height
 * (the shaders' share saturates past 1.3 px a row, as this code reads), and its contact is its lowest opaque row. Such a
 * frame casts its card for every light; a measured code stops one short of it.
 */
export const MAPLESS_ROW_CODE = HEIGHT_PER_ROW_CODES - 1;

/**
 * N-412: whether a texture table's base float (lutBaseFloats' first) is a render with no height map: a contact whose
 * code is MAPLESS_ROW_CODE. Such a frame stands on its contact but casts its card, never columns.
 * @param {number} x
 */
export function baseIsMapless(x) {
  if (!(x < 0)) return false;
  const packed = -x - 1;
  return Math.round((packed - Math.floor(packed)) * HEIGHT_PER_ROW_CODES) === MAPLESS_ROW_CODE;
}

/**
 * N-412: baseIsMapless in a shader (GLSL and WGSL alike: fract and floor read the same): `b` the base's vec2 by name.
 * @param {string} b
 */
export function maplessBaseShader(b) {
  return `(${b}.x < 0.0 && floor(fract(-${b}.x - 1.0) * ${HEIGHT_PER_ROW_CODES}.0 + 0.5) > ${MAPLESS_ROW_CODE - 0.5})`;
}

/**
 * A render drawn for another camera than the scene's (its sheet's artCamera): a row of its picture is 1 / artCamera's
 * floorScaleY px of its floor, not 1 / the scene's. The base's second float keeps that floorScaleY in its fraction (its sign
 * and its whole part are the card's mark and the footprint's row): a code in ART_FLOOR_CODES-ths, in ART_FLOOR_STEPS-ths of
 * the floor's scale, 1 to ART_FLOOR_MOST. 0 is none, and so is a half, the mark of a card with no footprint (-0.5). A float32
 * holds it exactly beside a row under 8 192.
 */
export const ART_FLOOR_CODES = 2048;
export const ART_FLOOR_STEPS = 512;
export const ART_FLOOR_MOST = 1023;
/** A sheet's floor this near the scene's is the scene's: what the scene already draws stays as it is to the bit. */
const ART_FLOOR_NEAR = 1 / 256;

/** An art floor's scale as its code (0: none). */
function artFloorCode(artFloor) {
  if (!(artFloor > 0)) return 0;
  return Math.min(ART_FLOOR_MOST, Math.max(1, Math.round(artFloor * ART_FLOOR_STEPS)));
}

/**
 * The floorScaleY a render was drawn with, where it is not the scene's: what its card's shadow is worked out on. 0 for a
 * frame with none (base.artFloor), for a scene with no camera, or where the two are the same.
 * @param {number|undefined} artFloor base.artFloor
 * @param {{ camera?: object }|null|undefined} config the scene's
 * @param {number} sceneFloor its camera's floorScaleY (cameraView.js cameraFloorScaleY)
 */
export function foreignArtFloor(artFloor, config, sceneFloor) {
  if (!(artFloor > 0) || !config?.camera || !(sceneFloor > 0)) return 0;
  return Math.abs(artFloor - sceneFloor) > ART_FLOOR_NEAR ? artFloor : 0;
}

/**
 * How tall an art floor is drawn against the scene's (its floorScaleY over the scene's), as the shadow shaders' own
 * artFloorRatio reads it from the base's code: 1 for none. A floor px of the picture is this many of the scene's, towards the camera.
 * @param {number} artFloor foreignArtFloor's
 * @param {number} sceneFloor
 */
export function artFloorRatio(artFloor, sceneFloor) {
  const code = artFloorCode(artFloor);
  return code > 0 ? code / ART_FLOOR_STEPS / sceneFloor : 1;
}

/** A group spec's keys that are no direction (spriteDirections.js). */
const GROUP_KEYS = new Set(['count', 'startAngle', 'clockwise', 'anims', 'mirrorX']);

/**
 * Whether a sheet's directions spec says it is a render: 8 directions or more in some group (a count form, or keys,
 * twice with mirrorX). A person drawn from 4 directions, or a sheet without a spec, stands as a picture of one view.
 * @param {object | null | undefined} spec assets.spritesheets.*.directions, or its json's
 */
export function isRenderDirections(spec) {
  if (!spec || typeof spec !== 'object') return false;
  for (const g of Object.values(spec)) {
    if (!g || typeof g !== 'object') continue;
    if ((g.count | 0) >= 8) return true;
    let n = 0;
    for (const k of Object.keys(g)) if (!GROUP_KEYS.has(k)) n++;
    if ((g.mirrorX === true ? 2 * n : n) >= 8) return true;
  }
  return false;
}

/**
 * A frame's base as the texture table's two spare floats (instancedSpriteBatch.js writeLutSlot), read by the shadow
 * shaders: [0, 0] none; an ellipse [cx + 1, rx] (feet, ry = 0.6 rx) or [cx + 1, -rx] (a round trunk); a render
 * [-(1 + its lowest contact's whole row + its height per row's code / HEIGHT_PER_ROW_CODES), 0] (N-297: the contact is
 * that row's centre; base.heightPerRow, measureHeightPerRow), or -0.5 in the second when it casts its card for the sun
 * (base.card: the sheet's shadowCast.sun 'sprite'; N-412: a render with no height map, base.mapless, is one with
 * MAPLESS_ROW_CODE). writeLutSlot then puts its footprint row there, + 1, with that sign. A render of another camera keeps
 * its art floor's code in that float's fraction (ART_FLOOR_CODES), with the same sign. H-EDGE: a base also says
 * what its frame's texels hold (base.texels, FRAME_SOFT...), which the texture table keeps apart (buildTextureLut); a
 * base of that alone floats as none.
 * @param {{ cx?: number, rx?: number, ry?: number, contact?: number, heightPerRow?: number, texels?: number } | null | undefined} base
 * @param {Float32Array|number[]} out
 * @param {number} at
 * @param {number} [artFloor] foreignArtFloor's (0: none)
 */
export function lutBaseFloats(base, out, at, artFloor = 0) {
  out[at] = 0;
  out[at + 1] = 0;
  if (!base) return;
  if (base.contact >= 0) {
    const perRow = base.heightPerRow;
    let code = perRow >= 0 ? 1 + Math.min(Math.round(perRow * HEIGHT_PER_ROW_STEPS), MAPLESS_ROW_CODE - 2) : 0;
    if (base.mapless === true) code = MAPLESS_ROW_CODE;
    out[at] = -(1 + Math.floor(base.contact) + code / HEIGHT_PER_ROW_CODES);
    const fraction = artFloorCode(artFloor) / ART_FLOOR_CODES;
    if (base.card === true) out[at + 1] = fraction > 0 ? -fraction : -0.5;
    else out[at + 1] = fraction;
  } else if (base.rx > 0 && base.cx >= 0) {
    out[at] = base.cx + 1;
    out[at + 1] = base.ry >= base.rx ? -base.rx : base.rx;
  }
}

/**
 * The floorScaleY a sheet's renders were drawn with (its first frame's base.artFloor; 0: none of its own): pre-render turns
 * their sun on that floor.
 * @param {{ animations?: object, frames?: object } | null | undefined} json the big atlas's
 * @param {{ animations?: Record<string, { prefixedName?: string }> } | null | undefined} proxy the sheet's proxy entry
 * @returns {number}
 */
export function sheetArtFloor(json, proxy) {
  for (const a of Object.values(proxy?.animations || {})) {
    const first = json?.animations?.[a?.prefixedName]?.[0];
    const base = first !== undefined ? json?.frames?.[first]?.base : undefined;
    if (base && base.artFloor > 0) return base.artFloor;
  }
  return 0;
}

/**
 * Whether a sheet of the big atlas casts its solid: a frame of it stands on a contact (a render with height maps, its
 * base measured by _paintMapsPage) and the sheet does not cast its card (shadowCast.sun 'sprite'). Such a sheet's shadow
 * is built from the frame the camera sees (the columns), so it keeps that frame in the sun rows instead of the one the
 * sun sees.
 * @param {{ animations?: object, frames?: object } | null | undefined} json the big atlas's
 * @param {{ animations?: Record<string, { prefixedName?: string }> } | null | undefined} proxy the sheet's proxy entry
 * @returns {boolean}
 */
export function sheetCastsSolid(json, proxy) {
  return someFirstBase(json, proxy, true);
}

/**
 * N-203: whether a sheet of the big atlas stands on a contact (a render with height maps), whatever its json says the sun
 * casts. Left to its sheet, such a sheet casts its solid for the lamps (sunShadowMap.js compactKeyedColumnRows: a render's frame
 * casts columns for them even when the sun takes its card), so the lamps' rows keep the frame the camera sees.
 * @param {{ animations?: object, frames?: object } | null | undefined} json the big atlas's
 * @param {{ animations?: Record<string, { prefixedName?: string }> } | null | undefined} proxy the sheet's proxy entry
 * @returns {boolean}
 */
export function sheetStandsOnContact(json, proxy) {
  return someFirstBase(json, proxy, false);
}

/** Whether the first frame of one of the sheet's animations stands on a contact (and, with `solid`, casts no card). */
function someFirstBase(json, proxy, solid) {
  const anims = json?.animations;
  const frames = json?.frames;
  if (!anims || !frames || !proxy?.animations) return false;
  for (const a of Object.values(proxy.animations)) {
    const list = anims[a?.prefixedName];
    const first = list && list[0];
    const base = first !== undefined ? frames[first]?.base : undefined;
    // N-412: a render with no height map stands on a contact for its card alone: it casts no solid for any light.
    if (base && base.contact >= 0 && base.mapless !== true && !(solid && base.card === true)) return true;
  }
  return false;
}

/** The vertices a footprint keeps (the light bench's own cap): the footprint texture's rows hold no more. */
export const FOOTPRINT_MAX_VERTICES = 16;
/** RGBA32F texels a footprint row: its vertex count, then two vertices a texel. */
export const FOOTPRINT_TEXELS = 1 + FOOTPRINT_MAX_VERTICES / 2;

/**
 * A frame's footprint as a sheet's json gives it (meta.footprints, or meta.light3d.footprints as the light bench's
 * converter writes them): a polygon in floor px around the frame's anchor ([[x, y], ...], y towards the camera), its
 * first FOOTPRINT_MAX_VERTICES vertices; null when it is not one.
 * @param {unknown} poly
 * @returns {Array<[number, number]> | null}
 */
export function readFootprint(poly) {
  if (!Array.isArray(poly) || poly.length < 3) return null;
  const out = [];
  for (const v of poly.slice(0, FOOTPRINT_MAX_VERTICES)) {
    if (!Array.isArray(v) || !Number.isFinite(v[0]) || !Number.isFinite(v[1])) return null;
    out.push([+v[0], +v[1]]);
  }
  return out;
}

/**
 * The northmost floor y where a footprint's boundary crosses x (floor px around the anchor): where a cell of the frame at
 * that x, swept north at its own height, ends (the light bench's heightmap solid). Infinity when the boundary does not
 * cross x. The shaders' footprintNorth.
 * @param {Array<[number, number]>} poly
 * @param {number} x
 */
export function footprintNorthY(poly, x) {
  let ym = Infinity;
  const n = poly.length;
  for (let k = 0; k < n; k++) {
    const p = poly[k];
    const q = poly[k + 1 < n ? k + 1 : 0];
    if (x >= Math.min(p[0], q[0]) && x <= Math.max(p[0], q[0]) && Math.abs(q[0] - p[0]) > 1e-4) {
      const y = p[1] + ((x - p[0]) / (q[0] - p[0])) * (q[1] - p[1]);
      if (y < ym) ym = y;
    }
  }
  return ym;
}

/**
 * One footprint into row `row` of the footprint texture's floats (FOOTPRINT_TEXELS RGBA texels a row): texel 0 its
 * vertex count, then the vertices two a texel (x, y, x, y).
 * @param {Float32Array} out
 * @param {number} row
 * @param {Array<[number, number]>} poly
 */
export function writeFootprintRow(out, row, poly) {
  const at = row * FOOTPRINT_TEXELS * 4;
  out.fill(0, at, at + FOOTPRINT_TEXELS * 4);
  const n = Math.min(poly.length, FOOTPRINT_MAX_VERTICES);
  out[at] = n;
  for (let k = 0; k < n; k++) {
    out[at + 4 + k * 2] = poly[k][0];
    out[at + 4 + k * 2 + 1] = poly[k][1];
  }
}
