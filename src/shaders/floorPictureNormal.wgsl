// #include pixiGroups.wgsl

// DX-FLOORNORMALS: a tiling or static layer's picture's relief for the floor normal target (floorPictureNormal.vert.glsl
// and .frag.glsl say how). The page's sampler repeats for a TILING picture and clamps for a STATIC one.
struct PictureUniforms {
  uUvMap: vec4<f32>,
}
@group(2) @binding(0) var uNormals: texture_2d<f32>;
@group(2) @binding(1) var uNormalsSampler: sampler;
@group(2) @binding(2) var<uniform> uniforms: PictureUniforms;

struct VertexOut {
  @builtin(position) position: vec4<f32>,
  @location(0) vUv: vec2<f32>,
}

@vertex
fn mainVert(@location(0) aPosition: vec2<f32>) -> VertexOut {
  var out: VertexOut;
  out.vUv = aPosition * uniforms.uUvMap.xy + uniforms.uUvMap.zw;
  let mvp = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix;
  let clip = mvp * vec3<f32>(aPosition, 1.0);
  out.position = vec4<f32>(clip.xy, 0.0, 1.0);
  return out;
}

@fragment
fn mainFrag(in: VertexOut) -> @location(0) vec4<f32> {
  let m = textureSample(uNormals, uNormalsSampler, in.vUv);
  if (m.a < 0.5) { discard; }
  return vec4<f32>(m.rgb, 1.0);
}
