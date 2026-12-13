// The atlas's built-in textures: small canvases the engine draws itself (the empty pixel, the light gradients, the
// metaball, the bullet trail, the bullets' tracer, the white square and circles), in every atlas whatever the scene declares. A baked atlas from
// before one of them does not load (bakedAtlas.js). Drawn on the page (they need utils.js's canvases, which a worker
// does not import), handed to the atlas worker as ImageBitmaps.

import {
  create2dCanvas,
  createBulletTrailCanvas,
  createCircularGradientCanvas,
  createMetaballCanvas,
  createTracerCanvas,
  LIGHT_GLOW_COMPACT_SPAN,
  LIGHT_GRADIENT_TEXTURE_RADIUS,
  METABALL_TEXTURE_RADIUS,
} from '../../util/utils.js';

/**
 * Every built-in, in the order the atlas holds them (their animations follow the scene's own, _empty's first). `glow`: unshaded where the halos join the entities (DX-GLOWRADIUS's unshadedGlows).
 * @type {ReadonlyArray<{ name: string, glow?: boolean }>}
 */
export const BUILTIN_TEXTURES = Object.freeze([
  { name: '_empty' },
  { name: '_lightGradient', glow: true },
  // E-498: the compact glow, the halos with their own size (glowRadius): the same curve, its visible part over the whole
  // texture.
  { name: '_lightGlow', glow: true },
  // N-418: the lights' halos' own frame, the compact glow's pixels: in a 'sorted' scene the texture table marks it additive
  // (it adds its light, as the 'add' layer does), which a sprite drawing _lightGlow is not.
  { name: '_lightHalo', glow: true },
  { name: '_metaball' },
  { name: '_bulletTrail' },
  // DX-GPUBULLETS: the engine's tracer, the default bullet's picture.
  { name: '_tracer' },
  { name: '_white' },
  { name: '_whiteCircle' },
  { name: '_whiteCircle_64x64' },
]);

/** A built-in's canvas, drawn now. */
function drawBuiltin(name) {
  switch (name) {
    case '_empty': {
      // Empty transparent pixel: animation index 0, so an accidental textureId 0 draws nothing.
      const canvas = create2dCanvas(1, 1);
      canvas.getContext('2d').clearRect(0, 0, 1, 1);
      return canvas;
    }
    case '_lightGradient':
      // Light glow gradient (a white radial gradient 200 px across).
      return createCircularGradientCanvas(LIGHT_GRADIENT_TEXTURE_RADIUS, 0xffffff);
    case '_lightGlow':
    case '_lightHalo':
      return createCircularGradientCanvas(LIGHT_GRADIENT_TEXTURE_RADIUS, 0xffffff, LIGHT_GLOW_COMPACT_SPAN);
    case '_metaball':
      // Fluid / metaball density splat (64 px, alpha = 1 - d²).
      return createMetaballCanvas(METABALL_TEXTURE_RADIUS, 0xffffff);
    case '_bulletTrail':
      // Bullet trail line (10 × 1 white, its alpha a gradient from the previous position to the current one).
      return createBulletTrailCanvas(10, 1, 0xffffff);
    case '_tracer':
      return createTracerCanvas();
    case '_white': {
      // White square (8 × 8 solid white: a default or background texture).
      const canvas = create2dCanvas(8, 8);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 8, 8);
      return canvas;
    }
    case '_whiteCircle':
    case '_whiteCircle_64x64': {
      // A white circle filling its frame: 8 × 8 (particles, bullets), 64 × 64 (a larger centred circle).
      const size = name === '_whiteCircle' ? 8 : 64;
      const canvas = create2dCanvas(size, size);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
      ctx.fill();
      return canvas;
    }
    default:
      throw new Error(`no built-in texture "${name}"`);
  }
}

/**
 * The built-ins, drawn: { name, canvas, unshaded? } in BUILTIN_TEXTURES's order.
 * @param {{ unshadedGlows?: boolean }} [opts] unshadedGlows: the glows are unshaded (configDefaults.js unshadedGlowsOf)
 * @returns {Array<{ name: string, canvas: HTMLCanvasElement | OffscreenCanvas, unshaded?: boolean }>}
 */
export function drawBuiltinTextures({ unshadedGlows = false } = {}) {
  return BUILTIN_TEXTURES.map(({ name, glow }) => ({ name, canvas: drawBuiltin(name), ...(glow ? { unshaded: unshadedGlows === true } : {}) }));
}

/**
 * The built-ins an atlas lacks: none in one this engine's version packed.
 * @param {import('./atlasTables.js').AtlasTables} atlas
 * @returns {string[]}
 */
export function missingBuiltins(atlas) {
  return BUILTIN_TEXTURES.map((b) => b.name).filter((name) => atlas.animationOf(name) < 0);
}
