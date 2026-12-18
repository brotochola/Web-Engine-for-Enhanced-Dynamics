/**
 * The particles' lights (lightRadius, with lighting.particleLights): one more draw of a GPU particle layer, into the
 * light's target once the lamps are in it. The same particles at the same moment, from the engine's own vertex shader:
 * each a round pool on the floor where the particle is drawn, in its tint and as strong as its alpha. It falls off and
 * ends at its radius as a lamp's light does (lightingBasic.frag.glsl), and nothing stands in its way: no shadows, no walls.
 *
 * The draw goes over the layer's list, so a particle with no light is out after five reads of its call; a layer with none
 * alive does not draw (gpuParticleBatch.js).
 */
import { requireMarks } from './shaderEdit.js';
import { GPU_LIGHT_MOST_PX } from '../util/gpuParticleLayout.js';

const VERTEX = 'the particles\' lights need the GPU particles\' vertex shader';
const WGSL = 'the particles\' lights need the GPU particles\' WGSL';

/** Where a call's look is read, and where a particle's picture starts. */
const LOOK_GLSL = '  uvec4 look = texelFetch(uRecipes, recipe + ivec2(4, 0), 0);';
const LOOK_WGSL = '  let look = uRecipes[call].look;';
const PICTURE_GLSL = '  uint frames = ((bits & FLAG_FRAMES_MASK) >> FLAG_FRAMES_SHIFT) + 1u;';
const PICTURE_WGSL = '  let frames = ((bits & FLAG_FRAMES_MASK) >> FLAG_FRAMES_SHIFT) + 1u;';

/** gpuParticle.vert.glsl up to where a particle's picture starts; then the pool of its light. */
export function particleLightVertex(source) {
  requireMarks(source, [LOOK_GLSL, PICTURE_GLSL], VERTEX);
  const look = source.indexOf(LOOK_GLSL);
  return `${source.slice(0, look)}${LOOK_GLSL}
  if (look.y < 0x1000000u) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; } // its call has no light
${source.slice(look + LOOK_GLSL.length, source.indexOf(PICTURE_GLSL))}  // Its light's radius: gpuLightBits of the least and the most of the call's, over the tints.
  float least = float(look.x >> 24u) / 255.0;
  float most = float(look.y >> 24u) / 255.0;
  float radius = mix(least * least, most * most, draw(base, DRAW_LIGHT)) * ${GPU_LIGHT_MOST_PX}.0;
  vLocal = aQuad * 2.0 - 1.0;
  vec2 world = vec2(x, y - z * uGpuParticles.z) + vLocal * vec2(radius, radius * uTowardsCamera.z);
  vec3 clip = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix * vec3(world, 1.0);
  gl_Position = vec4(clip.xy, 0.0, 1.0);
  vColor = vec4(rgb, alpha * uColor.a);
}
`;
}

// A light of radius r has I = (r / 10)²: I / (I + d²) is the first term, whatever r; the second ends it at r.
// Past the radius there is nothing to add: a quad's corners, a fifth of it, skip the blend.
const STRENGTH = (decl, local) => `  ${decl} d2 = dot(${local}, ${local});
  if (d2 >= 1.0) { discard; }
  ${decl} end = 1.0 - d2 * d2;
  ${decl} strength = 0.01 / (0.01 + d2) * end * end`;

/** The light adds to the target's colour; its alpha, the light pass's mark of the floor, stays. */
export const PARTICLE_LIGHT_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vLocal;
in vec4 vColor;
out vec4 finalLight;

void main() {
${STRENGTH('float', 'vLocal')} * vColor.a;
  finalLight = vec4(vColor.rgb * strength, 0.0);
}
`;

export const PARTICLE_LIGHT_ENTRY = 'mainFragLight';

/** particleLightVertex and PARTICLE_LIGHT_FRAGMENT for gpuParticle.wgsl. */
export function particleLightWgsl(source) {
  requireMarks(source, [LOOK_WGSL, PICTURE_WGSL], WGSL);
  const look = source.indexOf(LOOK_WGSL);
  return `${source.slice(0, look)}${LOOK_WGSL}
  if (look.y < 0x1000000u) { out.position = vec4<f32>(2.0, 2.0, 2.0, 1.0); return out; }
${source.slice(look + LOOK_WGSL.length, source.indexOf(PICTURE_WGSL))}  let least = f32(look.x >> 24u) / 255.0;
  let most = f32(look.y >> 24u) / 255.0;
  let radius = mix(least * least, most * most, draw(base, DRAW_LIGHT)) * ${GPU_LIGHT_MOST_PX}.0;
  out.vLocal = aQuad * 2.0 - 1.0;
  let world = vec2<f32>(x, y - z * uniforms.uGpuParticles.z) + out.vLocal * vec2<f32>(radius, radius * uniforms.uTowardsCamera.z);
  let mvp = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix;
  let clip = mvp * vec3<f32>(world, 1.0);
  out.position = vec4<f32>(clip.xy, 0.0, 1.0);
  out.vColor = vec4<f32>(rgb, alpha * localUniforms.uColor.a);
  return out;
}

@fragment
fn ${PARTICLE_LIGHT_ENTRY}(in: VertexOut) -> @location(0) vec4<f32> {
${STRENGTH('let', 'in.vLocal')} * in.vColor.a;
  return vec4<f32>(in.vColor.rgb * strength, 0.0);
}
`;
}
