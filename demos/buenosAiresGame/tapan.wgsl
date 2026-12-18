// tapan.wgsl: the look of the `tapan` layer (transparencia.js): the houses' pieces in front of the player, with a soft
// hole round the player (uPX, uPY, in world px), so the player shows through the wall. The engine's prelude declares
// the uniforms (customUniforms), uTexture and uSampler.

@fragment
fn mainFrag(in: VertexOut) -> @location(0) vec4<f32> {
  let U = customUniforms;
  let color = textureSample(uTexture, uSampler, in.vTextureCoord);
  let world = U.uCameraPos + in.vTextureCoord * U.uViewSize;
  let d = length(world - vec2<f32>(U.uPX, U.uPY));
  let keep = mix(U.uMin, 1.0, smoothstep(U.uR - U.uSoft, U.uR, d));
  return color * mix(1.0, keep, U.uOn);
}
