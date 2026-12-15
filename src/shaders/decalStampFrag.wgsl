// DX-GPUDECALS: decalStamp.frag.glsl's twin, a stamp's texel in a decal page, premultiplied, for blend ONE,
// ONE_MINUS_SRC_ALPHA. No bindings of its own: the text it is joined to (decalStamp.wgsl, the GPU particles' landing
// pass) declares the atlas as GPU particles bind it, uTexture (texture_2d_array<f32>) at group 2, binding 0, and
// uSampler at binding 1, and a vertex main that returns DecalStampOut. (No group or binding attribute in a comment:
// Pixi reads them from the text, comments too.)
//
// The atlas holds premultiplied texels (atlasPages.js). Normal: (straight * tint * a, a), a = t.a * alpha. Multiply: black
// over at e = t.a * (1 - luminance of the tinted colour) * alpha, as wasm/decalStamp.c did, nothing under 2 of 255.
struct DecalStampOut {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,                 // the atlas uv
  @location(1) @interpolate(flat) page: f32,  // the atlas page
  @location(2) color: vec4<f32>,              // the tint (rgb, 0..1) and alpha
  @location(3) @interpolate(flat) mode: f32,  // 0 normal, 1 multiply
  @location(4) pagePos: vec2<f32>,            // page texels
  @location(5) @interpolate(flat) slot: vec4<f32>, // the slot's x0, y0, x1, y1 (page texels)
}

@fragment
fn mainStampFrag(in: DecalStampOut) -> @location(0) vec4<f32> {
  // Sampled before any discard, in uniform control flow (its derivatives are the quad's).
  let t = textureSample(uTexture, uSampler, in.uv, i32(in.page + 0.5));
  if (in.pagePos.x < in.slot.x || in.pagePos.y < in.slot.y || in.pagePos.x >= in.slot.z || in.pagePos.y >= in.slot.w) {
    discard;
  }
  let alpha = in.color.a;
  if (in.mode > 0.5) {
    let straight = select(vec3<f32>(0.0), t.rgb / max(t.a, 1e-6), t.a > 0.0);
    let luminance = dot(straight * in.color.rgb, vec3<f32>(77.0, 150.0, 29.0) / 256.0);
    let e = t.a * (1.0 - luminance) * alpha;
    if (e < 2.0 / 255.0) {
      discard;
    }
    return vec4<f32>(0.0, 0.0, 0.0, e);
  }
  return vec4<f32>(t.rgb * in.color.rgb * alpha, t.a * alpha);
}
