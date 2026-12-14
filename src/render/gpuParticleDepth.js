/**
 * The programs of a GPU particle layer that stands among the entities (`sortWithEntities`: pixi/sortedParticles.js): the
 * engine's GPU particle shaders with each particle's place on the floor. A particle stands at its ground y (a heighted
 * one's height is in z, so it does not move it), and its depth is that place by pixelDepth.js's formula, which the sprites'
 * pixels have written (their pixel depth, or placeMark.js in a view without it): one floor step nearer than a sprite on
 * the same row, so it stands in front of it.
 *
 * Nothing is sorted: a solid pixel (alpha 0.5 and up) writes its depth, so the solid ones sort themselves, and a soft one
 * is hidden by what stands in front of it. Two soft ones over each other blend in the order they were emitted.
 *   - GPU_PARTICLE_PASS.SOLID, SOFT: a plain layer's two draws, the solid pixels (depth written) and then the others
 *     (depth tested). A particle whose alpha is under 0.5 has no solid pixel, whatever its picture: SOLID leaves it out.
 *     An additive layer has none at all: SOFT alone, over its own fragment shader.
 *   - GPU_PARTICLE_PASS.COLOUR, PLACES: a look layer's two. The first is any look layer's draw into its picture. The second
 *     draws the same particles into a small texture (PLACES_SCALE) of the places they stand at: each adds its place times
 *     its cover, and its cover, with the picture's blend, so their quotient is the mean place of what shows there
 *     (placedPicture.js reads it). Places are from the middle of the view, where a 16-bit float holds them finest.
 * Beside them, in a scene whose particles light it, any layer has GPU_PARTICLE_PASS.LIGHT (gpuParticleLights.js).
 */
import { DEPTH_FORMULA_FACES, PIXEL_DEPTH_FLOOR_STEPS, PIXEL_DEPTH_PAINTER_STEPS } from './pixelDepth.js';
import { replaceOnce } from './shaderEdit.js';

export const GPU_PARTICLE_PASS = Object.freeze({
  COLOUR: 'colour', SOLID: 'solid', SOFT: 'soft', PLACES: 'places', LIGHT: 'light',
  // DX-GPUBULLETS: the unshaded particles (GPU_FLAG.UNSHADED) again, into the unshaded target (unshadedComposite.js),
  // at their depth where they stand among the entities: no light touches them there.
  UNSHADED: 'unshaded',
});

/**
 * Texels of the places' texture a canvas px, along a side. Clouds are soft and wide, so one for 16 px shows the same. The
 * pass costs what it fills: Blastforge at 5 explosions a second, GTX 1650, 1920 x 1080: 0.56 ms at one for 8 px with
 * whole quads, 0.20 ms so; a texture of the picture's own size, filled beside it, 1.5 ms.
 */
export const PLACES_SCALE = 1 / 16;
/** A particle is drawn this share of its size there: its rim is thin, and takes the place beside it (placedPicture.js). */
const PLACES_SHARE = 0.8;
/** And this many of those texels wider on each side, so the smallest leaves its place in the nearest one. */
export const PLACES_PAD = 0.5;

/** setFloorView's numbers: pixelDepthTerms (4), then these. */
export const FLOOR_VIEW = Object.freeze({
  BAND: 4, // the zIndex band the layer stands in
  PAD: 5, // world px a particle is wider by on each side in the places' texture
  WORDS: 6,
});

/** The draws of a layer: `sorted` among the entities, with a `look`, `additive`. */
export function gpuParticlePasses(sorted, look, additive) {
  if (!sorted) return [GPU_PARTICLE_PASS.COLOUR];
  if (look) return [GPU_PARTICLE_PASS.COLOUR, GPU_PARTICLE_PASS.PLACES];
  return additive ? [GPU_PARTICLE_PASS.SOFT] : [GPU_PARTICLE_PASS.SOLID, GPU_PARTICLE_PASS.SOFT];
}

/**
 * A depth (0 to 1) from a floor place (0 to 1 down the view's span) and a zIndex band, as statements and an expression.
 * @param {'float'|'let'} decl how a local is declared, GLSL or WGSL
 * @param {string} place
 * @param {string} band
 * @returns {{ locals: string, depth: string }}
 */
export function particleDepthText(decl, place, band) {
  return {
    locals: `  ${decl} band = ${band};\n  ${decl} painter = ${PIXEL_DEPTH_PAINTER_STEPS - 1}.0;\n`
      + `  ${decl} u = min(${place} + 1.0 / ${PIXEL_DEPTH_FLOOR_STEPS - 1}.0, 1.0);\n`,
    depth: DEPTH_FORMULA_FACES,
  };
}

const VERTEX = 'the GPU particles\' vertex shader';
const FRAGMENT = 'the GPU particles\' fragment shader';
const WGSL = 'the GPU particles\' WGSL';

const PLACE_GLSL = '  float place = clamp((y * uDepth.x - uDepth.z) * uDepth.w, 0.0, 1.0);\n';
const PLACE_WGSL = '  let place = clamp((y * uniforms.uDepth.x - uniforms.uDepth.z) * uniforms.uDepth.w, 0.0, 1.0);\n';
const DEPTH_UNIFORM_GLSL = 'uniform vec4 uDepth; // pixelDepth.js pixelDepthTerms\n';
const DEPTH_UNIFORM_WGSL = '  uDepth: vec4<f32>, // pixelDepth.js pixelDepthTerms\n';
const POSITION_GLSL = '  gl_Position = vec4(clip.xy, 0.0, 1.0);\n';
const POSITION_WGSL = '  out.position = vec4<f32>(clip.xy, 0.0, 1.0);\n';
const COLOR_OUT_GLSL = '  vColor = vec4(rgb, alpha * uColor.a);\n';
const COLOR_OUT_WGSL = '  out.vColor = vec4<f32>(rgb, alpha * localUniforms.uColor.a);';

/**
 * gpuParticle.vert.glsl at the particle's depth, for a plain layer's SOLID or SOFT pass.
 * @param {string} source
 * @param {string} pass GPU_PARTICLE_PASS.SOLID or SOFT
 * @param {string} [band] the zIndex band's expression: the layer's (uGpuParticles.w), or the place mark's
 */
export function sortedParticleVertex(source, pass, band = 'uGpuParticles.w') {
  const { locals, depth } = particleDepthText('float', 'place', band);
  let out = replaceOnce(source, 'flat out float vPage;\n', `flat out float vPage;\n${DEPTH_UNIFORM_GLSL}`, VERTEX);
  out = replaceOnce(out, POSITION_GLSL, `${PLACE_GLSL}${locals}  gl_Position = vec4(clip.xy, (${depth}) * 2.0 - 1.0, 1.0);\n`, VERTEX);
  if (pass !== GPU_PARTICLE_PASS.SOLID) return out;
  return replaceOnce(out, COLOR_OUT_GLSL, `${COLOR_OUT_GLSL}  if (vColor.a < 0.5) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);\n`, VERTEX);
}

const COLOR_GLSL = '  finalColor = vec4(t.rgb * vColor.rgb * vColor.a, t.a * vColor.a);\n';

const UNSHADED_GLSL = '  if ((bits & 0x40000000u) == 0u) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // not unshaded\n';
const UNSHADED_WGSL = '\n  if ((bits & 0x40000000u) == 0u) { out.position = vec4<f32>(2.0, 2.0, 2.0, 1.0); }';

/**
 * The UNSHADED pass's zIndex band: the place mark's (placeMark.js, band 0), which the unshaded target holds in any view
 * (N-665: lighting.js _renderUnshaded). In a view without pixel depth the layer's band is 0 too.
 */
const UNSHADED_BAND = '0.0';

/**
 * gpuParticle.vert.glsl for the UNSHADED pass: only the unshaded particles, at their depth in a `sorted` layer (as its
 * SOFT pass: tested, not written, against the place mark: UNSHADED_BAND). Its fragment shader is the layer's own.
 */
export function unshadedParticleVertex(source, sorted) {
  const out = sorted ? sortedParticleVertex(source, GPU_PARTICLE_PASS.SOFT, UNSHADED_BAND) : source;
  return replaceOnce(out, COLOR_OUT_GLSL, `${COLOR_OUT_GLSL}${UNSHADED_GLSL}`, VERTEX);
}

/** unshadedParticleVertex for gpuParticle.wgsl; its fragment entry is the source's mainFrag. */
export function unshadedParticleWgsl(source, sorted) {
  let out = source;
  if (sorted) {
    const { locals, depth } = particleDepthText('let', 'place', UNSHADED_BAND);
    out = replaceOnce(out, UNIFORMS_END_WGSL, `${DEPTH_UNIFORM_WGSL}${UNIFORMS_END_WGSL}`, WGSL);
    out = replaceOnce(out, POSITION_WGSL, `${PLACE_WGSL}${locals}  out.position = vec4<f32>(clip.xy, ${depth}, 1.0);\n`, WGSL);
  }
  return replaceOnce(out, COLOR_OUT_WGSL, `${COLOR_OUT_WGSL}${UNSHADED_WGSL}`, WGSL);
}

/** gpuParticle.frag.glsl for a plain layer's SOLID or SOFT pass. */
export function sortedParticleFragment(source, pass) {
  const drop = pass === GPU_PARTICLE_PASS.SOLID ? 'finalColor.a < 0.5' : 'finalColor.a >= 0.5';
  return replaceOnce(source, COLOR_GLSL, `${COLOR_GLSL}  if (${drop}) discard;\n`, FRAGMENT);
}

/** The quad's corner round the particle, and the same for the places: PLACES_SHARE of it, uPlacesPad world px wider. */
const CORNER_GLSL = '(content - 0.5 * size) * vec2(sx, sy);\n';
const CORNER_WGSL = '(content - 0.5 * size) * vec2<f32>(sx, sy);\n';
const PLACES_CORNER = `(content - (aQuad - 0.5) * trim.zw * ${(1 - PLACES_SHARE).toFixed(3)} - 0.5 * size)`;
const PLACES_GLSL = `${PLACES_CORNER} * vec2(sx, sy) + (aQuad * 2.0 - 1.0) * sign(vec2(sx, sy)) * uPlacesPad;\n`;
const PLACES_WGSL = `${PLACES_CORNER} * vec2<f32>(sx, sy) + (aQuad * 2.0 - 1.0) * sign(vec2<f32>(sx, sy)) * uniforms.uPlacesPad;\n`;

/** gpuParticle.vert.glsl for the PLACES pass: the place, over the places' quad. */
export function particlePlacesVertex(source) {
  let out = replaceOnce(source, 'flat out float vPage;\n', `flat out float vPage;\nflat out float vPlace;\n${DEPTH_UNIFORM_GLSL}uniform float uPlacesPad;\n`, VERTEX);
  out = replaceOnce(out, '  vPage = 0.0;\n', '  vPage = 0.0;\n  vPlace = 0.0;\n', VERTEX);
  out = replaceOnce(out, CORNER_GLSL, PLACES_GLSL, VERTEX);
  return replaceOnce(out, POSITION_GLSL, `${POSITION_GLSL}${PLACE_GLSL}  vPlace = place - 0.5;\n`, VERTEX);
}

/** How much of a particle covers a place: its alpha, round its middle (its picture is not read for this). */
const COVER = 'vColor.a * max(1.0 - dot(p, p), 0.05)';

/** The PLACES pass's fragment shader. */
export const PARTICLE_PLACES_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vLocal;
in vec4 vColor;
flat in float vPlace;
out vec4 finalPlace;

void main() {
  vec2 p = vLocal * 2.0 - 1.0;
  float cover = ${COVER};
  finalPlace = vec4(vPlace * cover, cover, 0.0, cover);
}
`;

/**
 * The fragment entry of each pass, in its module: sortedParticleWgsl's or particlePlacesWgsl's (an additive SOFT pass
 * takes the source's mainFragAdd).
 */
export const SORTED_PARTICLE_ENTRIES = Object.freeze({
  [GPU_PARTICLE_PASS.SOLID]: 'mainFragSolid',
  [GPU_PARTICLE_PASS.SOFT]: 'mainFragSoft',
  [GPU_PARTICLE_PASS.PLACES]: 'mainFragPlaces',
});

const UNIFORMS_END_WGSL = '}\n@group(2) @binding(0) var uTexture';

/** sortedParticleVertex and sortedParticleFragment for gpuParticle.wgsl: a module a pass, with its entry. */
export function sortedParticleWgsl(source, pass) {
  const solid = pass === GPU_PARTICLE_PASS.SOLID;
  const { locals, depth } = particleDepthText('let', 'place', 'uniforms.uGpuParticles.w');
  let out = replaceOnce(source, UNIFORMS_END_WGSL, `${DEPTH_UNIFORM_WGSL}${UNIFORMS_END_WGSL}`, WGSL);
  out = replaceOnce(out, POSITION_WGSL, `${PLACE_WGSL}${locals}  out.position = vec4<f32>(clip.xy, ${depth}, 1.0);\n`, WGSL);
  if (solid) out = replaceOnce(out, COLOR_OUT_WGSL, `${COLOR_OUT_WGSL}\n  if (out.vColor.a < 0.5) { out.position = vec4<f32>(2.0, 2.0, 2.0, 1.0); }`, WGSL);
  return `${out}
@fragment
fn ${SORTED_PARTICLE_ENTRIES[pass]}(in: VertexOut) -> @location(0) vec4<f32> {
  let t = textureSample(uTexture, uSampler, mix(in.vAtlasUV.xy, in.vAtlasUV.zw, in.vLocal), i32(in.vPage + 0.5));
  let c = vec4<f32>(t.rgb * in.vColor.rgb * in.vColor.a, t.a * in.vColor.a);
  if (${solid ? 'c.a < 0.5' : 'c.a >= 0.5'}) { discard; }
  return c;
}
`;
}

/** particlePlacesVertex and PARTICLE_PLACES_FRAGMENT for gpuParticle.wgsl. */
export function particlePlacesWgsl(source) {
  let out = replaceOnce(source, UNIFORMS_END_WGSL, `${DEPTH_UNIFORM_WGSL}  uPlacesPad: f32,\n${UNIFORMS_END_WGSL}`, WGSL);
  const page = '  @location(3) @interpolate(flat) vPage: f32,\n';
  out = replaceOnce(out, page, `${page}  @location(4) @interpolate(flat) vPlace: f32,\n`, WGSL);
  out = replaceOnce(out, '  out.vPage = 0.0;\n', '  out.vPage = 0.0;\n  out.vPlace = 0.0;\n', WGSL);
  out = replaceOnce(out, CORNER_WGSL, PLACES_WGSL, WGSL);
  out = replaceOnce(out, POSITION_WGSL, `${POSITION_WGSL}${PLACE_WGSL}  out.vPlace = place - 0.5;\n`, WGSL);
  return `${out}
@fragment
fn mainFragPlaces(in: VertexOut) -> @location(0) vec4<f32> {
  let p = in.vLocal * 2.0 - 1.0;
  let cover = in.${COVER};
  return vec4<f32>(in.vPlace * cover, cover, 0.0, cover);
}
`;
}
