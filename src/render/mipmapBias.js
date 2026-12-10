/**
 * E-204: the atlas's mip levels read sharper. With renderer.mipmaps a sprite zoomed out reads a small level
 * instead of level 0 scattered (Predator's people at crowd 2.5 on a Radeon iGPU: 3.73 ms of GPU a frame without them),
 * but the level the GPU picks blurs it (1.26 ms, the trees' leaves gone soft). A bias of -1 reads one level up: 1.94 ms,
 * the picture close to no mip levels at all. renderer.mipmapBias sets it (0: the GPU's own level).
 *
 * The engine's shaders that draw the atlas's colour (the sprites, their additive variant, the shadows' sprites, the
 * collider and mesh fills) get the bias in their texture reads, before any program is made from them.
 */

/** The GLSL read of the atlas's colour, as the engine's fragment shaders write it. */
const GLSL_READ = /texture\(uTexture, weedAt\(\)\)/g;
/** The WGSL one: textureSample over weedUv's or meshUv's arguments (no parentheses inside them) on weedPage's page. */
const WGSL_READ = /textureSample\(uTexture, uSampler, ((?:weedUv|meshUv)\([^()]*\)), (weedPage\([^()]*\))\)/g;

/** A repeated texture's read takes its gradients times this constant (shaderChunks.js weedRepeat), GLSL and WGSL. */
const GRAD_SCALE = /const (float WEED_GRAD|WEED_GRAD: f32) = 1\.0;/g;

/**
 * A number as a float literal both languages read.
 * @param {number} value
 * @returns {string}
 */
function floatLiteral(value) {
  return value.toFixed(3);
}

/**
 * One shader source with its atlas reads biased.
 * @param {string} source
 * @param {number} bias
 * @returns {string}
 */
export function mipmapBiasSource(source, bias) {
  const b = floatLiteral(bias);
  return source
    .replace(GLSL_READ, () => `texture(uTexture, weedAt(), ${b})`)
    .replace(WGSL_READ, (_, uv, page) => `textureSampleBias(uTexture, uSampler, ${uv}, ${page}, ${b})`)
    .replace(GRAD_SCALE, (_, name) => `const ${name} = ${floatLiteral(2 ** bias)};`);
}

/**
 * Every engine shader source (the worker's _engineShaders, by name) with its atlas reads biased; a bias of 0 leaves
 * them as they are.
 * @param {Record<string, unknown>} shaders
 * @param {number} bias
 */
export function applyMipmapBias(shaders, bias) {
  if (!(bias !== 0 && Number.isFinite(bias))) return;
  for (const key of Object.keys(shaders)) {
    const source = shaders[key];
    if (typeof source === 'string') shaders[key] = mipmapBiasSource(source, bias);
  }
}
