/**
 * DX-LIGHTTICK: the light's target copied whole texels at a time, moved with the camera, for the frames that do not compute
 * the light (lighting.updateInterval above 1: pixi/lightTick.js). The light target is the screen's, so when the camera
 * moves or zooms between two computations its texels are where the screen was: each texel of the target written takes the
 * kept copy's texel under the same world point, (q - centre) · uShift.z + centre + uShift.xy (the zoom's ratio about the
 * target's centre, then the camera's move on the screen in light texels), the edge's texel where that falls outside it.
 * With the zoom held (ratio 1) that is the texel a whole number of texels further. Whole texels with no filter: a texel's
 * alpha says what it lit (lightingSource's EDGES: 0 the floor, over a half an entity) and the light's edges (lightEdges.js)
 * read it as it is; a filtered copy would blur it.
 *
 * A quad over the whole target in clip space (as the light pass's), its texel by the fragment's own position: the same
 * texel in both targets on either backend, both being render targets of one size (row 0 is the screen's top in both, as
 * the light pass reads gl_FragCoord unflipped into a target). No blending: the copy is the texel, alpha too.
 */

import { gpuStageVF, pixiGroupsGpuLayout, pixiGroupsLayout } from './webgpu/pixiMeshWgsl.js';
import { PIXI_GROUPS_WGSL } from './shaderChunks.js';

/** The quad's corners in clip space. */
export const LIGHT_SHIFT_QUAD = Object.freeze([-1, -1, 1, -1, 1, 1, -1, 1]);

export const LIGHT_SHIFT_VERT = `in vec2 aPosition;
void main() {
  gl_Position = vec4(aPosition, 0.0, 1.0);
}
`;

export const LIGHT_SHIFT_FRAG = `#version 300 es
precision highp float;
uniform highp sampler2D uSource;
uniform vec4 uShift;
out vec4 finalColor;

// DX-LIGHTTICK (lightShift.js): this texel of the target is the source's texel under the same world point (the zoom's
// ratio uShift.z about the centre, the move uShift.xy), the edge's past it.
void main() {
  ivec2 size = textureSize(uSource, 0);
  vec2 centre = vec2(size) * 0.5;
  ivec2 at = ivec2(floor((gl_FragCoord.xy - centre) * uShift.z + centre + uShift.xy));
  finalColor = texelFetch(uSource, clamp(at, ivec2(0), size - 1), 0);
}
`;

export const LIGHT_SHIFT_WGSL = `${PIXI_GROUPS_WGSL}

@group(2) @binding(0) var uSource: texture_2d<f32>;
struct LightShift {
  uShift: vec4<f32>,
}
@group(2) @binding(1) var<uniform> lightShift: LightShift;

@vertex
fn mainVert(@location(0) aPosition: vec2<f32>) -> @builtin(position) vec4<f32> {
  return vec4<f32>(aPosition, 0.0, 1.0);
}

// DX-LIGHTTICK (lightShift.js): LIGHT_SHIFT_FRAG's twin.
@fragment
fn mainFrag(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
  let size = vec2<i32>(textureDimensions(uSource));
  let centre = vec2<f32>(size) * 0.5;
  let at = vec2<i32>(floor((position.xy - centre) * lightShift.uShift.z + centre + lightShift.uShift.xy));
  return textureLoad(uSource, clamp(at, vec2<i32>(0), size - vec2<i32>(1)), 0);
}
`;

/** The copy's WebGPU program: Pixi's mesh groups, then the source (read with textureLoad) and the shift in group 2. */
export function lightShiftGpuProgram(GpuProgram) {
  const vf = gpuStageVF();
  return GpuProgram.from({
    name: 'weed-light-shift',
    vertex: { source: LIGHT_SHIFT_WGSL, entryPoint: 'mainVert' },
    fragment: { source: LIGHT_SHIFT_WGSL, entryPoint: 'mainFrag' },
    layout: pixiGroupsLayout({ uSource: 0, lightShift: 1 }),
    gpuLayout: [
      ...pixiGroupsGpuLayout(),
      [
        { binding: 0, visibility: vf, texture: { sampleType: 'unfilterable-float', viewDimension: '2d', multisampled: false } },
        { binding: 1, visibility: vf, buffer: { type: 'uniform' } },
      ],
    ],
  });
}

/**
 * The copy's terms for a camera that moved and zoomed since the light was computed (its turn the same): a world point P at
 * light texel q1 now was at q0 = (q1 - centre) · ratio + centre + shift, the centre the view's focus (the camera's corner
 * plus half the canvas over the zoom, as the camera's transform turns about it: pixiWorker _writeCameraRtTransform), ratio
 * the zoom then over the zoom now, shift the focus's move on the screen then (turned by the camera's turn, times the zoom
 * then), in light texels (texelsPerPx a canvas px). With the zoom held this is the camera's move: q0 = q1 + shift.
 * @param {Float64Array} seen the camera when the light was computed: [x, y, zoom, turn]
 * @param {number} camX the camera now (its corner, world px)
 * @param {number} camY
 * @param {number} zoom
 * @param {number} halfW half the canvas, px
 * @param {number} halfH
 * @param {number} texelsPerPx the light target's texels per canvas px
 * @param {Float64Array} out [shift x, shift y, ratio]
 * @returns {Float64Array} out
 */
export function lightShiftOf(seen, camX, camY, zoom, halfW, halfH, texelsPerPx, out) {
  const zoomThen = seen[2];
  const rot = seen[3];
  const dx = camX + halfW / zoom - (seen[0] + halfW / zoomThen);
  const dy = camY + halfH / zoom - (seen[1] + halfH / zoomThen);
  const c = rot !== 0 ? Math.cos(rot) : 1;
  const s = rot !== 0 ? Math.sin(rot) : 0;
  const k = zoomThen * texelsPerPx;
  out[0] = (c * dx - s * dy) * k;
  out[1] = (s * dx + c * dy) * k;
  out[2] = zoomThen / zoom;
  return out;
}
