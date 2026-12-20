// N-699: one GPU particle through a particle program's vertex on the CPU, a WGSL module's mainVert (wgslRun.mjs) or a
// WebGL program's main (glslAsWgsl.mjs runGlsl), over a ring of that one particle: its call's recipe (particleRecipe),
// its word the call's first. A test asks the program where it draws the particle, not its text.
import { GPU_FLAG, GPU_FRAME_MS, GPU_RECIPE, GPU_RECIPE_WORDS } from '../../src/util/gpuParticleLayout.js';
import { runGlsl } from './glslAsWgsl.mjs';
import { IDENTITY, MATRICES, frameTable } from './spriteRun.mjs';
import { runWgsl, wgslStruct, wgslTexture } from './wgslRun.mjs';

/** Where a particle goes that a program does not draw: off the target. */
export const PARTICLE_OFF = Object.freeze([2, 2, 2, 1]);
/** Ten frames after the particle's birth. */
export const PARTICLE_NOW = 10 * GPU_FRAME_MS;

/** A number's half float bits (exact for the few values used here: whole numbers and halves). */
function half(value) {
  if (value === 0) return 0;
  const size = Math.abs(value);
  const exponent = Math.floor(Math.log2(size));
  return (((exponent + 15) << 10) + Math.round((size / 2 ** exponent - 1) * 1024)) | (value < 0 ? 0x8000 : 0);
}
/** A half float range's word of one value: its low end, no span. */
const ENDLESS = 0x7c00;

/**
 * One call's recipe (gpuParticleLayout.js GPU_RECIPE) of one particle: born at 0 and endless, at (x, y), moving `vy` px a
 * frame down, of alpha `alpha` and scale 1, no frame drawn. `height`: heighted, `height` px up with `gravity` (0 floats it
 * there; a particle at 0 with gravity lies on the floor from its birth). `flags`: more of GPU_FLAG.
 * @returns {Uint32Array}
 */
export function particleRecipe({ x = 100, y = 300, vy = 0, alpha = 1, height = null, gravity = 0.5, flags = 0 } = {}) {
  const bits = new Uint32Array(GPU_RECIPE_WORDS);
  const floats = new Float32Array(bits.buffer);
  floats[GPU_RECIPE.X_F] = x;
  floats[GPU_RECIPE.Y_F] = y;
  bits[GPU_RECIPE.LIFE] = ENDLESS;
  bits[GPU_RECIPE.TURN] = half(vy);
  bits[GPU_RECIPE.ALPHA] = half(alpha);
  bits[GPU_RECIPE.SCALE_X] = half(1);
  bits[GPU_RECIPE.EASES] = ((height === null ? 0 : GPU_FLAG.HEIGHTED) | flags) >>> 0;
  if (height !== null) {
    bits[GPU_RECIPE.Z] = half(height);
    floats[GPU_RECIPE.GRAVITY_F] = gravity;
  }
  return bits;
}

/**
 * The vertex of a particle program (WGSL: its mainVert, the ring in storage buffers; GLSL: its main, the ring in textures)
 * for the one particle of `bits` (particleRecipe) at corner `aQuad`, `now` ms on the ring's epoch, the layer in zIndex
 * `band`, a camera of heightScaleY `heightScale`; `uniforms` more of the program's own (those it declares: uDepth,
 * uTowardsCamera, ...), `frame` a 10 x 20 frame for its picture (frameTable), `alpha` the layer's (the mesh's group alpha).
 * @returns {Record<string, number|number[]>} its outputs by name, WebGL's gl_Position as position (its z WebGL's)
 */
export function particleProgramRun(source, bits, { aQuad = [0.5, 0.5], now = PARTICLE_NOW, band = 2, heightScale = 0, uniforms = {}, frame = false, alpha = 1 } = {}) {
  if (source.includes('@vertex')) {
    const members = wgslStruct(source, 'GpuParticleUniforms');
    const own = Object.fromEntries(Object.entries(uniforms).filter(([name]) => name in members));
    const resources = {
      ...MATRICES,
      localUniforms: { ...MATRICES.localUniforms, uColor: [1, 1, 1, alpha] },
      uniforms: { uGpuParticles: [now, 0, heightScale, band], ...own },
      uWords: new Uint32Array([0]),
      uRecipes: bits,
    };
    if (frame) resources.uTexLut = frameTable(10, 20);
    return runWgsl(source, 'mainVert', { aQuad, instance: 0 }, resources).out;
  }
  const words = (data) => wgslTexture(data.length / 4, 1, data);
  const { gl_Position: position, ...out } = runGlsl(source, 'vertex', { aQuad, gl_InstanceID: 0 }, {
    uWords: words(new Uint32Array(4)), uRecipes: words(bits), uEnds: words(new Uint32Array(4)), uAnimStart: wgslTexture(1, 1, new Float32Array(4)),
    uLandingSlots: words(new Uint32Array(4)), uLandings: words(new Uint32Array(4)), uTexLut: frameTable(10, 20),
    uProjectionMatrix: IDENTITY, uWorldTransformMatrix: IDENTITY, uTransformMatrix: IDENTITY, uColor: [1, 1, 1, alpha],
    uGpuParticles: [now, 0, heightScale, band], ...uniforms,
  }, { pick: true }).out;
  return { position, ...out };
}
