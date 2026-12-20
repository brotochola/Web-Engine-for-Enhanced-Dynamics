// N-699: the light pass's WGSL (lightingBasic.wgsl through lightingSource) run for one pixel on the CPU, over
// wgslRun.mjs: lightEdges.test.js and lightDither.test.js read its output.
import { lightingSource } from '../../src/render/faceMap.js';
import { readEngineShader } from '../node/engineShaderSources.mjs';
import { runWgsl, wgslResources, wgslTexture } from './wgslRun.mjs';

/**
 * The light pass's WGSL with faces and the ids map, as the renderer makes it (pixi/lighting.js: lightingSource, then its
 * lights' cap), run for one pixel (`position`, (2.5, 2.5) unless given) of a 4 x 4 target whose face map and ids map hold
 * `face` and `ids` everywhere (`faces` and `idTexels`, 16 texels row by row, maps of their own): a 100 x 100 canvas at zoom 1, ambient 0.1, a white sun of 0.5 straight overhead, no light in
 * any tile, the layer's alpha `alpha`; `uniforms` over those; `resources` by name over those (the lights' data and tiles);
 * `source` the pass's WGSL before lightingSource (the engine's).
 * @returns {number[]} the pixel's colour
 */
export function lightPassPixel(flags, { face = [0, 0, 0, 0], ids = [0, 0, 0, 1], alpha = 1, uniforms = {}, position = [2.5, 2.5],
  faces = null, idTexels = null, resources: more = {}, source = readEngineShader('lightingBasic.wgsl') } = {}) {
  const wgsl = lightingSource(source, { faces: true, sunMap: false, ids: true, ...flags }).replace(/MAX_LIGHTS/g, '64');
  const everywhere = (texel) => wgslTexture(4, 4, new Float32Array(Array(16).fill(texel).flat()));
  const values = {
    uCameraPos: [0, 0], uZoom: 1, uViewport: [100, 100], uFullCanvasSize: [100, 100], uCameraRot: [1, 0],
    uBaseAmbient: 0.1, uSunIntensity: 0.5, uSunR: 1, uSunG: 1, uSunB: 1, uGroundInvScaleY: 1, uFaceLight: [1, 0, 0, 1], uFaceSun: [0, 0, 1, 1],
    ...uniforms,
  };
  const resources = { uniforms: values, uFaceMap: faces ? wgslTexture(4, 4, new Float32Array(faces.flat())) : everywhere(face), localUniforms: { uColor: [1, 1, 1, alpha] } };
  if (wgslResources(wgsl).uFaceIds) resources.uFaceIds = idTexels ? wgslTexture(4, 4, new Float32Array(idTexels.flat())) : everywhere(ids);
  return runWgsl(wgsl, 'mainFrag', { position: [...position, 0, 1] }, { ...resources, ...more }).out;
}
