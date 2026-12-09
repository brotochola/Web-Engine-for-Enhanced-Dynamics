// #include pixiGroups.wgsl

@group(2) @binding(0) var uTexture: texture_2d_array<f32>;
@group(2) @binding(1) var uSampler: sampler;
@group(2) @binding(2) var uTexLut: texture_2d<f32>;
@group(2) @binding(3) var uPoseTable: texture_2d<f32>;

// DX-SUNMESH: xy, the screen shift a px of height gives a vertex on a sunProjected layer, whose U holds each vertex's
// height (N-468: where the sun's map lands that point, sunProjectedShift); 0 on any other.
// DX-VOLUME: z, 1 on the volumes' layer.
struct SunShadowUniforms {
  uSunShadow: vec4<f32>,
}
@group(2) @binding(4) var<uniform> sunShadow: SunShadowUniforms;

struct VertexOut {
  @builtin(position) position: vec4<f32>,
  @location(0) vColor: vec4<f32>,
  @location(1) vLocal: vec2<f32>,
  @location(2) vWorld: vec2<f32>,
  @location(3) vAtlasUV: vec4<f32>,
  @location(4) vTileInv: vec3<f32>, // z: the frame's page of the atlas (atlasPages.js)
  @location(5) vTileOff: vec2<f32>,
  @location(6) vHasTex: f32,
  @location(7) vMeshUV: vec2<f32>,
}

fn meshUv(vMeshUV: vec2<f32>, vAtlasUV: vec4<f32>) -> vec2<f32> {
  return mix(vAtlasUV.xy, vAtlasUV.zw, vMeshUV);
}
// DX-ONEPATH step 5: the frame's page of the atlas (atlasPages.js), the read's array index.
fn weedPage(vTileInv: vec3<f32>) -> i32 {
  return i32(vTileInv.z + 0.5);
}

@vertex
fn mainVert(
  // E-453: each mesh's vertices once, drawn through an index buffer: a vertex record (MESH_UV_VERT) as 4 vec4
  // (meshUvFill.vert.glsl says why).
  @location(0) aVert0: vec4<f32>,
  @location(1) aVert1: vec4<f32>,
  @location(2) aVert2: vec4<f32>,
  @location(3) aVert3: vec4<f32>,
) -> VertexOut {
  var out: VertexOut;
  let local = aVert0.xy;
  let aUV = aVert0.zw;
  let aInstXY = aVert1.xy;
  let aInstRotCS = aVert1.zw;
  let aInstTintBits = aVert2.x;
  // The lamps' map's cull reads it (volumeShadowMap.js): how far from the anchor the entity's farthest vertex stands.
  let aInstReach = aVert2.y;
  let aInstTexId = aVert2.z;
  let aInstBody = aVert2.w;
  let aInstTileInv = aVert3.xy;
  let aInstTileOff = aVert3.zw;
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
  var rotated = vec2<f32>(local.x * c - local.y * s, local.x * s + local.y * c);
  let f = aInstTileOff.x;
  if (sunShadow.uSunShadow.z > 0.0 && f > 0.0 && f != 1.0) {
    // meshUvFill.vert.glsl: the floor under a volume, and its heading on it.
    if (s == 0.0) {
      rotated.y *= f;
    } else {
      let heading = normalize(vec2<f32>(f * c, s));
      rotated = vec2<f32>(local.x * heading.x - local.y * heading.y, f * (local.x * heading.y + local.y * heading.x));
    }
  }
  // DX-SUNMESH: a sunProjected layer's U is the vertex's height; the lift as meshUvFill.vert.glsl adds it.
  let projected = sunShadow.uSunShadow.z != 0.0 || sunShadow.uSunShadow.w != 0.0;
  let height = aUV.x + select(0.0, lift, projected);
  var world = rotated + xy + height * sunShadow.uSunShadow.xy;
  if (!projected) {
    world.y -= lift;
  }
  let mvp = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix;
  let clip = mvp * vec3<f32>(world, 1.0);
  let tintBits = bitcast<u32>(aInstTintBits);
  var rgb = vec3<f32>(
    f32((tintBits >> 16u) & 255u),
    f32((tintBits >> 8u) & 255u),
    f32(tintBits & 255u)
  ) / 255.0;
  let instA = f32((tintBits >> 24u) & 255u) / 255.0;
  // No depth: the layer's draw neither tests nor writes it (N-119).
  out.position = vec4<f32>(clip.xy, 0.5, 1.0);
  // A volume's shadow is black whatever its entity's tint: GameObject.tint reaches the mesh too.
  if (sunShadow.uSunShadow.z > 0.0) {
    rgb = vec3<f32>(0.0);
  }
  out.vColor = vec4<f32>(rgb, instA * localUniforms.uColor.a); // the layer's alpha
  out.vLocal = local;
  out.vWorld = world;
  out.vTileOff = aInstTileOff;
  out.vMeshUV = aUV;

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
  if (hasTex > 0.5 && aInstTileInv.x == 0.0 && orig.x > 0.0) {
    out.vTileInv = vec3<f32>(1.0 / orig, page);
  } else {
    out.vTileInv = vec3<f32>(aInstTileInv, page);
  }
  return out;
}

@fragment
fn mainFrag(in: VertexOut) -> @location(0) vec4<f32> {
  // Sample first: WGSL forbids textureSample after a non-uniform vHasTex branch.
  let t = textureSample(uTexture, uSampler, meshUv(in.vMeshUV, in.vAtlasUV), weedPage(in.vTileInv));
  let useTex = in.vHasTex >= 0.5;
  let a = select(in.vColor.a, t.a * in.vColor.a, useTex);
  let rgb = select(in.vColor.rgb * in.vColor.a, t.rgb * in.vColor.rgb * in.vColor.a, useTex);
  if (a < 0.01) { discard; }
  return vec4<f32>(rgb, a);
}
