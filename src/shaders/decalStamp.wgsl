// #include pixiGroups.wgsl

// DX-GPUDECALS: decalStamp.vert.glsl's twin, a Decal.stamp into one slot of a decal page (src/render/pixi/decalStamps.js),
// an instance a stamp and tile it reaches. Joined to decalStampFrag.wgsl, which declares DecalStampOut and the fragment
// (mainStampFrag); the atlas is bound as GPU particles bind it.
struct DecalStampUniforms {
  uPage: vec4<f32>, // the page's index, its slots a side, a slot's texels a side, the page's texels a side
}
@group(2) @binding(0) var uTexture: texture_2d_array<f32>;
@group(2) @binding(1) var uSampler: sampler;
@group(2) @binding(2) var<uniform> uniforms: DecalStampUniforms;

@vertex
fn mainVert(
  @location(0) aPosition: vec2<f32>,   // the quad's corner, 0..1
  @location(1) aStampPlace: vec4<f32>, // the centre (page texels), the half width and height (page texels, signed)
  @location(2) aStampTurn: vec4<f32>,  // the turn's cosine and sine; the slot's top-left corner (page texels)
  @location(3) aStampUv: vec4<f32>,    // the frame's rectangle in the atlas
  @location(4) aStampLook: vec4<f32>,  // the atlas page, the tint (0xRRGGBB as a number), alpha, mode
) -> DecalStampOut {
  var out: DecalStampOut;
  let local = (aPosition * 2.0 - 1.0) * aStampPlace.zw;
  let c = aStampTurn.x;
  let s = aStampTurn.y;
  let pagePos = aStampPlace.xy + vec2<f32>(local.x * c - local.y * s, local.x * s + local.y * c);
  let mvp = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix;
  let clip = mvp * vec3<f32>(pagePos, 1.0);
  out.position = vec4<f32>(clip.xy, 0.0, 1.0);
  out.uv = mix(aStampUv.xy, aStampUv.zw, aPosition);
  out.page = aStampLook.x;
  let tint = aStampLook.y;
  let r = floor(tint / 65536.0);
  let g = floor((tint - r * 65536.0) / 256.0);
  let b = tint - r * 65536.0 - g * 256.0;
  out.color = vec4<f32>(vec3<f32>(r, g, b) / 255.0, aStampLook.z);
  out.mode = aStampLook.w;
  out.pagePos = pagePos;
  out.slot = vec4<f32>(aStampTurn.zw, aStampTurn.zw + uniforms.uPage.z);
  return out;
}
