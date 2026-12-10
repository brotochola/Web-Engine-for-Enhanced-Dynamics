// #include pixiGroups.wgsl

@group(2) @binding(0) var uTexture: texture_2d_array<f32>;
@group(2) @binding(1) var uSampler: sampler;
@group(2) @binding(2) var uTexLut: texture_2d<f32>;
@group(2) @binding(3) var uPoseTable: texture_2d<f32>;

struct VertexOut {
  @builtin(position) position: vec4<f32>,
  @location(0) vColor: vec4<f32>,
  @location(1) vAtlasUV: vec4<f32>,
  @location(2) vRepeat: vec3<f32>, // xy: 1 on an axis whose texture repeats; z: the frame's page of the atlas (atlasPages.js)
  @location(3) vPlace: vec2<f32>,
  @location(4) vHasTex: f32,
}

// #include weedUv.wgsl
// #include weedRepeat.wgsl
// 2 to the renderer's mipmapBias (mipmapBias.js).
const WEED_GRAD: f32 = 1.0;

@vertex
fn mainVert(
  // E-452: the corner from the vertex's index, and the row (FILL_ROW) as 4 vec4 and a vec2 in its order, not one attribute
  // a field (colliderFill.vert.glsl says why).
  @builtin(vertex_index) vertexIndex: u32,
  @location(0) aRow0: vec4<f32>,
  @location(1) aRow1: vec4<f32>,
  @location(2) aRow2: vec4<f32>,
  @location(3) aRow3: vec4<f32>,
  @location(4) aRow4: vec2<f32>,
) -> VertexOut {
  var out: VertexOut;
  // The corner: 0, 1, 2 in each instance of 3 vertices.
  let aTri = vec2<f32>(select(0.0, 1.0, vertexIndex == 1u), select(0.0, 1.0, vertexIndex == 2u));
  let aV0 = aRow0.xy;
  let aV1 = aRow0.zw;
  let aV2 = aRow1.xy;
  let aInstXY = aRow1.zw;
  let aInstRotCS = aRow2.xy;
  let aInstTintBits = aRow2.z;
  let aInstDepth = aRow2.w;
  let aInstTexId = aRow3.x;
  let aInstTileInv = aRow3.yz;
  let aInstTileOff = vec2<f32>(aRow3.w, aRow4.x);
  let aInstBody = aRow4.y;
  let local = aV0 + aTri.x * (aV1 - aV0) + aTri.y * (aV2 - aV0);
  var xy = aInstXY;
  var cs = aInstRotCS;
  let id = i32(aInstBody + 0.5);
  let pose = textureLoad(uPoseTable, vec2<i32>(id % 256, id / 256), 0);
  if (pose.z != 0.0 || pose.w != 0.0) {
    xy = pose.xy;
    cs = pose.zw;
  }
  // DX-WORLD3D 1g: the entity's lift (meshUvFill.vert.glsl).
  let poseRows = i32(textureDimensions(uPoseTable).y) * 4 / 5;
  let liftAt = id >> 2u;
  let lift = textureLoad(uPoseTable, vec2<i32>(liftAt % 256, poseRows + liftAt / 256), 0)[id & 3];
  let c = cs.x;
  let s = cs.y;
  let rotated = vec2<f32>(local.x * c - local.y * s, local.x * s + local.y * c);
  let world = rotated + xy - vec2<f32>(0.0, lift);
  let mvp = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix;
  let clip = mvp * vec3<f32>(world, 1.0);
  let tintBits = bitcast<u32>(aInstTintBits);
  let rgb = vec3<f32>(
    f32((tintBits >> 16u) & 255u),
    f32((tintBits >> 8u) & 255u),
    f32(tintBits & 255u)
  ) / 255.0;
  let instA = f32((tintBits >> 24u) & 255u) / 255.0;
  out.position = vec4<f32>(clip.xy, aInstDepth, 1.0);
  out.vColor = vec4<f32>(rgb, instA * localUniforms.uColor.a); // the layer's alpha

  let tid = i32(aInstTexId + 0.5);
  let lutSize = textureDimensions(uTexLut);
  // N-111: lutPerRow textureIds a row, so no side of the LUT passes the device's limit (instancedSpriteBatch.js).
  let lutPerRow = select(i32(lutSize.x) / 3, i32(lutSize.x) * 96 / 290, i32(lutSize.x) > 290);
  var orig = vec2<f32>(0.0);
  var atlasUV = vec4<f32>(0.0);
  // DX-ONEPATH step 5: the frame's page of the atlas, over its trim x in the table (TEX_LUT_PAGE_STRIDE).
  var page = 0.0;
  var hasTex = 0.0;
  if (aInstTexId >= 0.0 && tid >= 0 && tid < lutPerRow * i32(lutSize.y)) {
    let lutAt = vec2<i32>(3 * (tid % lutPerRow), tid / lutPerRow);
    let t0 = textureLoad(uTexLut, lutAt, 0);
    let t1 = textureLoad(uTexLut, lutAt + vec2<i32>(1, 0), 0);
    orig = t0.xy;
    atlasUV = vec4<f32>(t0.zw, t1.xy);
    page = floor(t1.z / 65536.0);
    hasTex = 1.0;
  }
  out.vAtlasUV = atlasUV;
  out.vHasTex = hasTex;
  let tileInv = select(aInstTileInv, 1.0 / orig, hasTex > 0.5 && aInstTileInv.x == 0.0 && orig.x > 0.0);
  out.vRepeat = weedRepeats(tileInv, page);
  out.vPlace = weedPlace(local, world, tileInv, aInstTileOff);
  return out;
}

@fragment
fn mainFrag(in: VertexOut) -> @location(0) vec4<f32> {
  // Sample first: WGSL forbids a derivative after a non-uniform vHasTex branch.
  let t = weedRepeat(in.vAtlasUV, in.vRepeat, in.vPlace, dpdx(in.vPlace) * WEED_GRAD, dpdy(in.vPlace) * WEED_GRAD);
  let useTex = in.vHasTex >= 0.5;
  let a = select(in.vColor.a, t.a * in.vColor.a, useTex);
  let rgb = select(in.vColor.rgb * in.vColor.a, t.rgb * in.vColor.rgb * in.vColor.a, useTex);
  if (a < 0.01) { discard; }
  return vec4<f32>(rgb, a);
}
