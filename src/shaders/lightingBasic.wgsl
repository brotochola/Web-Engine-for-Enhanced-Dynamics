// #include pixiGroups.wgsl

struct LightingUniforms {
  uCameraPos: vec2<f32>,
  uZoom: f32,
  uViewport: vec2<f32>,
  uFullCanvasSize: vec2<f32>,
  uCameraRot: vec2<f32>,
  uInvResolution: f32,
  uBaseAmbient: f32,
  uSunIntensity: f32,
  uSunR: f32,
  uSunG: f32,
  uSunB: f32,
  uFlipY: f32,
  // 1 / config.lighting.groundScaleY: the lights' y arrive in floor units, the fragment's is scaled here once.
  uGroundInvScaleY: f32,
  // The night light, color already multiplied by its strength and Sun.nightFactor.
  uNightR: f32,
  uNightG: f32,
  uNightB: f32,
  // DX-SPOT: the first uConeCount lights are cones, with a third row (direction on the floor times the cosine of its tilt,
  // cos of the half aperture, 1 / the soft edge's width, negative where the cone leans up); they loop apart, so a point light runs the loop it always ran. A float (see pixiWorker).
  uConeCount: f32,
  uTileGrid: vec4<f32>, // E-205: a tile's px, the border's tiles, the grid's columns and rows (border included)
  uTileWords: vec4<f32>, // words in use, texel rows a word's band (the grid's rows + 1)
// #if FACES
  uFaceLight: vec4<f32>, // heightScaleY, 0, 0, the sun's direct share (1 - Sun.skyLight)
  uFaceSun: vec4<f32>, // towards the sun in the floor's space; w: 1 / its height, so a flat surface reads as the floor
  uNormalShade: vec4<f32>, // OL-6 (lighting.normalShading): the sun's strength and subtract, the lamps' strength and subtract
// #endif FACES
// #if SUNMAP
  uSunMapK: vec4<f32>, // kx, ky (a px of height's landing shift on the floor), groundScaleY, the shadow's opacity
  uSunMapRect: vec4<f32>, // N-317: the screen's uv into the map, which reaches past the screen: times xy, plus zw
// #endif SUNMAP
// #if SELFSHADOW
  uSelfShadow: vec4<f32>, // a step's length (floor px), steps, bias (px)
// #endif SELFSHADOW
// #if LAMPMAP
  uLampAtlas: vec4<f32>, // tiles a row, a tile's texels, the atlas's width and height in texels
// #endif LAMPMAP
// #if WALLS
  uWalls: vec4<f32>, // OL-4: lighting.wallDepth (px the light enters a wall from its edge; 0: its own sprite, whole), lighting.lightBehindWalls
// #endif WALLS
// #if FLOORNORMALS
  uFloorRelief: vec4<f32>, // DX-FLOORNORMALS: x how much of the floor's relief shows (0..1: it fades out as a light texel covers more world)
// #endif FLOORNORMALS
}
@group(2) @binding(0) var uLightData: texture_2d<f32>;
@group(2) @binding(1) var<uniform> uniforms: LightingUniforms;
// #if FACES
// DX-FACES: this pixel's face, in the face map, drawn at this pass's size.
@group(2) @binding(4) var uFaceMap: texture_2d<f32>;
// #endif FACES
// #if SUNMAP
// DX-SHADOW3D: the sun's shadow map (sunShadowMap.js), laid out on the screen as the castedShadows layer is.
@group(2) @binding(5) var uSunMap: texture_2d<f32>;
// #endif SUNMAP
// #if LAMPMAP
// DX-SHADOW3D (F7): the lamps' shadow map (lampShadowMap.js), a tile a lamp.
@group(2) @binding(6) var uLampMap: texture_2d<f32>;
// #endif LAMPMAP
// #if IDS
// DX-GBUF (plan §6.4): the G-buffer's entity ids (faceMap.js FACE_IDS_SELF), drawn with the face map.
@group(2) @binding(7) var uFaceIds: texture_2d<f32>;
// #endif IDS
// E-205: the lights by tile (src/render/lightTiles.js; lightingBasic.frag.glsl says how they are read).
@group(2) @binding(8) var uLightTiles: texture_2d<u32>;
// #if WALLS
// OL-4: the walls' rows (src/render/visibility/lampWallRow.js), a row a lamp with walls in its reach.
@group(2) @binding(9) var uWallRows: texture_2d<f32>;
// #endif WALLS
// #if FLOORNORMALS
// DX-FLOORNORMALS (src/render/floorNormals.js): the floor's relief at this pass's size and place (the face map's).
@group(2) @binding(10) var uFloorNormals: texture_2d<f32>;
// #endif FLOORNORMALS

struct VertexOut {
  @builtin(position) position: vec4<f32>,
}

@vertex
fn mainVert(@location(0) aPosition: vec2<f32>) -> VertexOut {
  var out: VertexOut;
  out.position = vec4<f32>(aPosition, 0.0, 1.0);
  return out;
}

fn weedScreenToWorld(screenPos: vec2<f32>) -> vec2<f32> {
  let focus = uniforms.uCameraPos + uniforms.uFullCanvasSize / (2.0 * uniforms.uZoom);
  let sxy = screenPos - uniforms.uFullCanvasSize * 0.5;
  let rot = uniforms.uCameraRot;
  return focus + vec2<f32>(
    rot.x * sxy.x + rot.y * sxy.y,
    -rot.y * sxy.x + rot.x * sxy.y,
  ) / uniforms.uZoom;
}

// #if WALLS
// OL-4: the walls' rows (lampWallRow.js; lightingBasic.frag.glsl says how a row is laid out). lampWallRow.js's numbers.
const WALL_BINS: i32 = 256;
const WALL_VERT0: i32 = 65;
const WALL_WALK: i32 = 32;

// A direction's place around the lamp, 0..4, rising with atan2 (lampWallRow.js wallAngle).
fn wallAngle(v: vec2<f32>) -> f32 {
  let t = v.x / max(abs(v.x) + abs(v.y), 1e-6);
  return select(3.0 + t, 1.0 - t, v.y >= 0.0);
}

// The share of a lamp's light that reaches floor point p past the walls (lightingBasic.frag.glsl's wallVisibility).
fn wallVisibility(p: vec2<f32>, tag: f32, selfId: f32) -> f32 {
  if (tag < 0.5) { return 1.0; }
  let row = i32(tag + 0.5) - 1;
  let head = textureLoad(uWallRows, vec2<i32>(0, row), 0);
  let n = i32(head.x + 0.5);
  if (n < 3) { return 1.0; }
  let v = p - head.zw;
  var a = wallAngle(v);
  if (a < head.y) { a += 4.0; }
  let b = clamp(i32((a - head.y) * (f32(WALL_BINS) * 0.25)), 0, WALL_BINS - 1);
  let starts = textureLoad(uWallRows, vec2<i32>(1 + b / 4, row), 0);
  var e = i32(starts[b % 4] + 0.5);
  var v0 = textureLoad(uWallRows, vec2<i32>(WALL_VERT0 + e, row), 0);
  var v1 = textureLoad(uWallRows, vec2<i32>(WALL_VERT0 + e + 1, row), 0);
  for (var s = 0; s < WALL_WALK; s++) {
    if (e + 1 >= n || v1.z > a) { break; }
    e++;
    v0 = v1;
    v1 = textureLoad(uWallRows, vec2<i32>(WALL_VERT0 + e + 1, row), 0);
  }
  if (v0.w < 0.5) { return 1.0; }
  let edge = v1.xy - v0.xy;
  let rel = v - v0.xy;
  // N-409: how far inside is the distance to the edge's segment (the line's own wherever the point
  // faces it): an edge all but along a ray from the lamp has a line that passes by the lamp, and a point far along the ray
  // from the edge read a part of the light.
  let along = clamp(dot(rel, edge) / max(dot(edge, edge), 1e-8), 0.0, 1.0);
  let dist = length(rel - edge * along);
  let inside = select(-dist, dist, edge.x * rel.y - edge.y * rel.x >= 0.0);
  let lit = clamp(inside + 0.5, 0.0, 1.0);
  if (lit >= 1.0) { return 1.0; }
  let owner = floor(v0.w / 256.0);
  let opacity = (v0.w - owner * 256.0) / 255.0;
  let behind = uniforms.uWalls.y;
  var beyond = behind + (1.0 - behind) * (1.0 - opacity);
  let depth = uniforms.uWalls.x;
  if (depth > 0.0) {
    let into = clamp(1.0 + inside / depth, 0.0, 1.0);
    beyond += (1.0 - beyond) * into * into * (3.0 - 2.0 * into);
  // #if WIDEIDS
  } else if (selfId > 0.5 && abs(owner - ((selfId - 1.0) % 65535.0 + 1.0)) < 0.5) {
  // #endif WIDEIDS
  // #if !WIDEIDS
  } else if (selfId > 0.5 && abs(owner - selfId) < 0.5) {
  // #endif !WIDEIDS
    beyond = 1.0;
  }
  return mix(beyond, 1.0, lit);
}
// #endif WALLS

// DX-SPOT: how far inside its cone a point at offset delta from the light is (DX-CONE3D: in 3D, z its height less the
// light's): 1 inside, 0 outside, smooth across the soft edge. At the light itself, 1. The axis leans down by the tilt, whose
// cosine is the length of cone.xy (1e-6: a level cone's rounding).
fn coneFactor(delta: vec3<f32>, cone: vec4<f32>) -> f32 {
  let len2 = dot(delta, delta);
  let lean = sqrt(max(1.0 - 1e-6 - dot(cone.xy, cone.xy), 0.0)) * select(-1.0, 1.0, cone.w < 0.0);
  let cosA = select(1.0, (dot(delta.xy, cone.xy) + delta.z * lean) * inverseSqrt(len2), len2 > 0.0);
  let t = clamp((cosA - cone.z) * abs(cone.w), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

// A light ends at its radius (I' = (radius / 10)² + h², h its height): its falloff times (1 - (d / radius)⁴)², d on the
// floor, 1 at the light and nearly 1 halfway, 0 at the radius and past it, as Unreal's and Godot's lights end at theirs. Its
// shadows fade out with it: near its radius there is little of its light left to take out.
fn reachWindow(floorD2: f32, iPrime: f32, h: f32) -> f32 {
  let q = floorD2 / (100.0 * max(iPrime - h * h, 1e-6));
  let w = clamp(1.0 - q * q, 0.0, 1.0);
  return w * w;
}

// A world point's place on the canvas, 0..1 (weedScreenToWorld's inverse).
fn weedWorldToNorm(world: vec2<f32>) -> vec2<f32> {
  let focus = uniforms.uCameraPos + uniforms.uFullCanvasSize / (2.0 * uniforms.uZoom);
  let d = (world - focus) * uniforms.uZoom;
  let rot = uniforms.uCameraRot;
  let sxy = vec2<f32>(rot.x * d.x - rot.y * d.y, rot.y * d.x + rot.x * d.y);
  return (sxy + uniforms.uFullCanvasSize * 0.5) / uniforms.uFullCanvasSize;
}

// E-205: the tile of a point of this pass's target in unflipped px (weedWorldToNorm × uViewport); past the grid, the
// every-light row (lightingBasic.frag.glsl lightTile).
fn lightTile(px: vec2<f32>) -> vec2<i32> {
  let g = uniforms.uTileGrid;
  let t = floor(px / g.x) + g.y;
  if (t.x >= 0.0 && t.y >= 0.0 && t.x < g.z && t.y < g.w) { return vec2<i32>(t); }
  return vec2<i32>(0, i32(g.w));
}

// Word k of a tile: its lights 32k to 32k + 31.
fn tileWord(tile: vec2<i32>, k: i32) -> u32 {
  return textureLoad(uLightTiles, vec2<i32>(tile.x, tile.y + k * i32(uniforms.uTileWords.y)), 0).r;
}

// DX-GBUF: whether a shadow map's texel keeps the pixel's own entity (selfId, 0 none) as its highest caster
// (lightingBasic.frag.glsl ownTexel): a caster's own shadow never paints its own sprite.
fn ownTexel(m: vec4<f32>, selfId: f32) -> bool {
  // #if WIDEIDS
  return selfId > 0.5 && abs(floor(m.b * 255.0 + 0.5) * 256.0 + floor(m.a * 255.0 + 0.5) + (floor(m.g * 255.0 + 0.5) % 16.0) * 65536.0 - selfId) < 0.5;
  // #endif WIDEIDS
  // #if !WIDEIDS
  return selfId > 0.5 && abs(floor(m.b * 255.0 + 0.5) * 256.0 + floor(m.a * 255.0 + 0.5) - selfId) < 0.5;
  // #endif !WIDEIDS
}

// #if SUNMAP
// How much of the sun reaches floor point p (x, y on the floor, z up): 1 lit, 1 - opacity in the shade, from
// lighting.shadowSamples' taps (lightingBasic.frag.glsl's sunVisibility, the map read texel by texel); the pixel's own
// entity's shade skipped.
fn sunMapLit(c: vec2<i32>, size: vec2<i32>, above: f32, selfId: f32) -> f32 {
  let q = clamp(c, vec2<i32>(0), size - vec2<i32>(1));
  let m = textureLoad(uSunMap, q, 0);
  // Under a higher caster not its own: what the caster's opacity (G, DX-CASTER) leaves.
  // #if WIDEIDS
  return select(1.0, 1.0 - floor(floor(m.g * 255.0 + 0.5) / 16.0) / 15.0, m.r * 512.0 > above && !ownTexel(m, selfId));
  // #endif WIDEIDS
  // #if !WIDEIDS
  return select(1.0, 1.0 - m.g, m.r * 512.0 > above && !ownTexel(m, selfId));
  // #endif !WIDEIDS
}

fn sunVisibility(p: vec3<f32>, selfId: f32) -> f32 {
  let k = uniforms.uSunMapK;
  let land = p.xy - p.z * k.xy;
  let uv = weedWorldToNorm(vec2<f32>(land.x, land.y * k.z)) * uniforms.uSunMapRect.xy + uniforms.uSunMapRect.zw;
  // N-317: a ray that lands past the map's margins has nothing to read: lit (lightingBasic.frag.glsl says why).
  if (any(uv < vec2<f32>(0.0)) || any(uv > vec2<f32>(1.0))) { return 1.0; }
  let size = vec2<i32>(textureDimensions(uSunMap, 0));
  let c = vec2<i32>(floor(uv * vec2<f32>(size)));
  // N-192: a floor point (z 0) takes no bias: the floor casts nothing, so its only shade is other casters', and with
  // the bias their bottom 4 px cast none (each shadow stood 4 |k| px off its caster's base). A pixel above the floor keeps it.
  // N-210: a pixel of an entity keeps only the map's height step (lightingBasic.frag.glsl says why).
  let above = select(0.0, p.z + select(4.0 + p.z * 0.03, 2.0, selfId > 0.5), p.z > 0.0);
  // lighting.shadowSamples: the average of the taps it takes of the 3 x 3 texels around the point (lightingSource keeps
  // their blocks and writes SHADOW_TAP_WEIGHT, 1 over their count). DX-PIXELSHADOW: pixelArt takes the centre alone (main
  // snapped the point to the art pixel's), so the shade is crisp on the art's grid.
  var lit = 0.0;
// #if SHADOW_TAP_CENTER
  lit += sunMapLit(c, size, above, selfId);
// #endif SHADOW_TAP_CENTER
// #if SHADOW_TAPS_X
  lit += sunMapLit(c + vec2<i32>(1, 0), size, above, selfId);
  lit += sunMapLit(c - vec2<i32>(1, 0), size, above, selfId);
// #endif SHADOW_TAPS_X
// #if SHADOW_TAPS_Y
  lit += sunMapLit(c + vec2<i32>(0, 1), size, above, selfId);
  lit += sunMapLit(c - vec2<i32>(0, 1), size, above, selfId);
// #endif SHADOW_TAPS_Y
// #if SHADOW_TAPS_DIAGONAL
  lit += sunMapLit(c + vec2<i32>(1, 1), size, above, selfId);
  lit += sunMapLit(c - vec2<i32>(1, 1), size, above, selfId);
// #endif SHADOW_TAPS_DIAGONAL
// #if SHADOW_TAPS_ANTIDIAGONAL
  lit += sunMapLit(c + vec2<i32>(1, -1), size, above, selfId);
  lit += sunMapLit(c - vec2<i32>(1, -1), size, above, selfId);
// #endif SHADOW_TAPS_ANTIDIAGONAL
  return 1.0 - k.w * (1.0 - lit * SHADOW_TAP_WEIGHT);
}
// #endif SUNMAP

// #if LAMPMAP
// DX-SHADOW3D (F7): the lamps' shadow map (lightingBasic.frag.glsl's lampVisibility, the atlas read texel by texel).
// A tag is -(tile + 1). DX-GBUF: the lamp's entity id is in its light's fourth row's w (lampOwner; N-189: it rode in the
// tag, which held 256 tiles only).
// E-551: a lamp's tile from its tag, -(code + 1) (lampShadowMap.js lampRectCode): its floor half's corner (x, y) and its
// side (z) in the atlas, texels.
fn lampRect(tag: f32) -> vec3<i32> {
  let code = u32(-tag - 1.0 + 0.5);
  return vec3<i32>(i32(code & 255u), i32((code >> 8u) & 255u), i32(code >> 16u)) * 16;
}

fn lampOwner(li: i32) -> f32 {
  return textureLoad(uLightData, vec2<i32>(li, 3), 0).w;
}

// DX-LAMPPANO: a landing into its half tile, 0..1 (lightingBasic.frag.glsl's lampPanoUv).
fn lampPanoUv(v: vec2<f32>, reach: f32) -> vec2<f32> {
  let r2 = dot(v, v);
  // E-409: within the reach the landing is linear (0.8 of the half's radius at the reach): no length.
  if (r2 <= reach * reach) { return vec2<f32>(0.5) + v * (0.40 / reach); }
  let r = sqrt(r2);
  return vec2<f32>(0.5) + v * (0.5 * (0.80 + 0.20 * (1.0 - reach / r)) / r);
}

// E-593: the fade at the cut and the floor px the lamp's tile spans, from its fourth row (lightingBasic.frag.glsl says how).
fn lampFadeSpan(cut: vec4<f32>) -> vec2<f32> {
  let step = floor(0.5 * cut.x);
  let reach = abs(cut.y);
  return vec2<f32>(cut.x - 2.0 * step, select(reach, reach * exp2(-0.5 * step), step > 0.0));
}

// One tap: a point is shaded under a caster nearer the lamp on its ray than `bound` (N-211: lightingBasic.frag.glsl).
fn lampTap(c: vec2<i32>, lo: vec2<i32>, hi: vec2<i32>, bound: f32, selfId: f32) -> f32 {
  let m = textureLoad(uLampMap, clamp(c, lo, hi), 0);
  // #if WIDEIDS
  return select(1.0, 1.0 - floor(floor(m.g * 255.0 + 0.5) / 16.0) / 15.0, m.r > bound && !ownTexel(m, selfId));
  // #endif WIDEIDS
  // #if !WIDEIDS
  return select(1.0, 1.0 - m.g, m.r > bound && !ownTexel(m, selfId));
  // #endif !WIDEIDS
}

// li: the light's column in the light data, whose fourth row holds its fade at the cut (N-212; lightingBasic.frag.glsl).
fn lampVisibility(p: vec3<f32>, l: vec2<f32>, e: f32, tag: f32, selfId: f32, li: i32) -> f32 {
  if (tag >= 0.0 || e <= 0.0) { return 1.0; }
  // E-510, E-409: the fade at the cut and the shadows' reach, packed once a light (lightingBasic.frag.glsl says how).
  let cut = textureLoad(uLightData, vec2<i32>(li, 3), 0);
  let reach = abs(cut.y);
  // DX-LAMPPANO: past the reach on the floor the lamp casts nothing, so nothing to read.
  let fromLamp = p.xy - l;
  let farSq = dot(fromLamp, fromLamp);
  if (farSq >= reach * reach) { return 1.0; }
  let fadeSpan = lampFadeSpan(cut);
  let fade = select(fadeSpan.x, fadeSpan.x * clamp(5.0 * (1.0 - sqrt(farSq) / reach), 0.0, 1.0), cut.y > 0.0);
  if (fade <= 0.0) { return 1.0; }
  // DX-LAMPPANO: a point higher than the lamp reads the ceiling's half, landing as its mirror (2E - z) does.
  let upper = p.z > e;
  let room = max(abs(e - p.z), e / 64.0);
  let uv = lampPanoUv(fromLamp * (e / room), fadeSpan.y);
  let rect = lampRect(tag);
  let size = rect.z;
  let lo = vec2<i32>(rect.x + select(0, size, upper), rect.y);
  let hi = lo + vec2<i32>(size - 1);
  let c = lo + vec2<i32>(floor(uv * f32(size)));
  // N-192: a floor point (z 0) takes no bias: the floor casts nothing, so its only shade is other casters', and with
  // the bias their bottom 4 px cast none (each shadow stood 4 |k| px off its caster's base). A pixel above the floor keeps it.
  // On the ceiling's half the bias goes under the point (towards lit there); 1 px and 4 floor px along the ray in height
  // (lightingBasic.frag.glsl says why).
  // N-211: against the point's own place along the ray (lightingBasic.frag.glsl says how).
  let bound = 1.0 / (1.0 + abs(e - p.z) / e) + select(0.5, select(4.0, 1.5, selfId > 0.5), p.z > 0.0) / 255.0;
  // lighting.shadowSamples' taps of the 3 x 3 texels around the point, laid out as the sun's map takes them.
  var lit = 0.0;
// #if SHADOW_TAP_CENTER
  lit += lampTap(c, lo, hi, bound, selfId);
// #endif SHADOW_TAP_CENTER
// #if SHADOW_TAPS_X
  lit += lampTap(c + vec2<i32>(1, 0), lo, hi, bound, selfId);
  lit += lampTap(c - vec2<i32>(1, 0), lo, hi, bound, selfId);
// #endif SHADOW_TAPS_X
// #if SHADOW_TAPS_Y
  lit += lampTap(c + vec2<i32>(0, 1), lo, hi, bound, selfId);
  lit += lampTap(c - vec2<i32>(0, 1), lo, hi, bound, selfId);
// #endif SHADOW_TAPS_Y
// #if SHADOW_TAPS_DIAGONAL
  lit += lampTap(c + vec2<i32>(1, 1), lo, hi, bound, selfId);
  lit += lampTap(c - vec2<i32>(1, 1), lo, hi, bound, selfId);
// #endif SHADOW_TAPS_DIAGONAL
// #if SHADOW_TAPS_ANTIDIAGONAL
  lit += lampTap(c + vec2<i32>(1, -1), lo, hi, bound, selfId);
  lit += lampTap(c - vec2<i32>(1, -1), lo, hi, bound, selfId);
// #endif SHADOW_TAPS_ANTIDIAGONAL
  return 1.0 - (1.0 - lit * SHADOW_TAP_WEIGHT) * fade;
}

// DX-LAMPPANO: lampVisibility for a floor point (z 0, the flat path): the floor's half, no bias (lightingBasic.frag.glsl
// says why it has its own body).
fn lampVisibilityFloor(p: vec2<f32>, l: vec2<f32>, e: f32, tag: f32, li: i32) -> f32 {
  if (tag >= 0.0 || e <= 0.0) { return 1.0; }
  // N-212, E-510: its fade at the cut and its shadows' reach.
  let cut = textureLoad(uLightData, vec2<i32>(li, 3), 0);
  let reach = abs(cut.y);
  let fromLamp = p - l;
  let farSq = dot(fromLamp, fromLamp);
  if (farSq >= reach * reach) { return 1.0; }
  let fadeSpan = lampFadeSpan(cut);
  let fade = select(fadeSpan.x, fadeSpan.x * clamp(5.0 * (1.0 - sqrt(farSq) / reach), 0.0, 1.0), cut.y > 0.0);
  if (fade <= 0.0) { return 1.0; }
  // Within the span (every floor point in view): lampPanoUv's linear part.
  let uv = vec2<f32>(0.5) + fromLamp * (0.40 / fadeSpan.y);
  let rect = lampRect(tag);
  let size = rect.z;
  let lo = vec2<i32>(rect.x, rect.y);
  let hi = lo + vec2<i32>(size - 1);
  let c = lo + vec2<i32>(floor(uv * f32(size)));
  // lighting.shadowSamples' taps of the 3 x 3 texels around the point, laid out as the sun's map takes them.
  var lit = 0.0;
// #if SHADOW_TAP_CENTER
  lit += lampTap(c, lo, hi, 0.5 + 0.5 / 255.0, 0.0);
// #endif SHADOW_TAP_CENTER
// #if SHADOW_TAPS_X
  lit += lampTap(c + vec2<i32>(1, 0), lo, hi, 0.5 + 0.5 / 255.0, 0.0);
  lit += lampTap(c - vec2<i32>(1, 0), lo, hi, 0.5 + 0.5 / 255.0, 0.0);
// #endif SHADOW_TAPS_X
// #if SHADOW_TAPS_Y
  lit += lampTap(c + vec2<i32>(0, 1), lo, hi, 0.5 + 0.5 / 255.0, 0.0);
  lit += lampTap(c - vec2<i32>(0, 1), lo, hi, 0.5 + 0.5 / 255.0, 0.0);
// #endif SHADOW_TAPS_Y
// #if SHADOW_TAPS_DIAGONAL
  lit += lampTap(c + vec2<i32>(1, 1), lo, hi, 0.5 + 0.5 / 255.0, 0.0);
  lit += lampTap(c - vec2<i32>(1, 1), lo, hi, 0.5 + 0.5 / 255.0, 0.0);
// #endif SHADOW_TAPS_DIAGONAL
// #if SHADOW_TAPS_ANTIDIAGONAL
  lit += lampTap(c + vec2<i32>(1, -1), lo, hi, 0.5 + 0.5 / 255.0, 0.0);
  lit += lampTap(c - vec2<i32>(1, -1), lo, hi, 0.5 + 0.5 / 255.0, 0.0);
// #endif SHADOW_TAPS_ANTIDIAGONAL
  return 1.0 - (1.0 - lit * SHADOW_TAP_WEIGHT) * fade;
}
// #endif LAMPMAP

// #if FACES
// A face map texel's height (px): 15 bits in eighths of a px, the top bit a sprite's own normal (faceMap.js FACE_K_BIT).
fn faceHeight(face: vec4<f32>) -> f32 {
  return ((floor(face.b * 255.0 + 0.5) * 256.0 + floor(face.a * 255.0 + 0.5)) % 32768.0) / 8.0;
}
// #if SELFSHADOW
// DX-SELFSHADOW: steps towards the sun over the face map's heights (lightingBasic.frag.glsl's selfShadow): a surface
// that rises above the ray shades this pixel from the sun.

// #if !SELFSHADOW_DDA
// lighting.selfShadowMarch 'steps'. Towards unit direction l, no further than reach (a lamp's distance; the sun's is
// unbounded). DX-GBUF: with the ids map, only the heights of the pixel's own entity (selfId) count; a pixel of no entity
// counts every height.
fn selfShadowToward(p: vec3<f32>, l: vec3<f32>, reach: f32, selfId: f32) -> f32 {
  let s = 1.0 / uniforms.uGroundInvScaleY;
  let size = vec2<f32>(textureDimensions(uFaceMap, 0));
  // E-424: a step's place in the face map is affine in t (lightingBasic.frag.glsl says how): the pixel's own place plus
  // a step's delta.
  let n0 = weedWorldToNorm(vec2<f32>(p.x, p.y * s - p.z * uniforms.uFaceLight.x));
  let wl = vec2<f32>(l.x, l.y * s - l.z * uniforms.uFaceLight.x) * uniforms.uSelfShadow.x;
  let rot = uniforms.uCameraRot;
  let dn = vec2<f32>(rot.x * wl.x - rot.y * wl.y, rot.y * wl.x + rot.x * wl.y) * uniforms.uZoom / uniforms.uFullCanvasSize;
  let flip = uniforms.uFlipY > 0.5;
  let fcStart = vec2<f32>(n0.x, select(n0.y, 1.0 - n0.y, flip));
  let fcStep = vec2<f32>(dn.x, select(dn.y, -dn.y, flip));
  for (var i = 2; i <= 9; i++) {
    if (f32(i) > uniforms.uSelfShadow.y + 1.0) { break; }
    let t = f32(i) * uniforms.uSelfShadow.x;
    if (t >= reach) { break; }
    let fc = fcStart + fcStep * f32(i);
    let qz = p.z + l.z * t;
    // N-708: a step past the map reads its edge texel, as WebGL's clamp-to-edge sampler does (N-272 keeps that ring empty).
    let tc = vec2<i32>(clamp(fc * size, vec2<f32>(0.0), size - 1.0));
    let f = textureLoad(uFaceMap, tc, 0);
// #if IDS
    if (selfId > 0.5) {
      let g = textureLoad(uFaceIds, tc, 0);
      // #if WIDEIDS
      if (abs(floor(g.r * 255.0 + 0.5) * 256.0 + floor(g.g * 255.0 + 0.5) + floor(floor(g.b * 255.0 + 0.5) / 2.0) * 65536.0 - selfId) > 0.5) { continue; }
      // #endif WIDEIDS
      // #if !WIDEIDS
      if (abs(floor(g.r * 255.0 + 0.5) * 256.0 + floor(g.g * 255.0 + 0.5) - selfId) > 0.5) { continue; }
      // #endif !WIDEIDS
    }
// #endif IDS
    if (f.r > 0.0 && faceHeight(f) > qz + uniforms.uSelfShadow.z + t * 0.25) { return 0.0; }
  }
  return 1.0;
}
// #endif !SELFSHADOW_DDA
// #if SELFSHADOW_DDA
// E-423 (lighting.selfShadowMarch 'everyCell'): every cell the ray crosses on the picture plane, in order (lightingBasic.frag.glsl
// says how): a world px, or a face map texel where that is coarser; the steps' reach and bias; two cells under the ray in a
// row shade, a lone one (a one-texel spike) does not.
const SELF_DDA_CELLS: i32 = 48;
fn selfShadowToward(p: vec3<f32>, l: vec3<f32>, reach: f32, selfId: f32) -> f32 {
  let s = 1.0 / uniforms.uGroundInvScaleY;
  let size = vec2<f32>(textureDimensions(uFaceMap, 0));
  let cell = max(1.0, uniforms.uFullCanvasSize.x / (uniforms.uZoom * size.x));
  let a = vec2<f32>(p.x, p.y * s - p.z * uniforms.uFaceLight.x) / cell;
  let d = vec2<f32>(l.x, l.y * s - l.z * uniforms.uFaceLight.x) / cell;
  let c0 = floor(a);
  let sgn = select(vec2<f32>(1.0), vec2<f32>(-1.0), d < vec2<f32>(0.0));
  let inv = 1.0 / max(abs(d), vec2<f32>(1e-6));
  var tNext = (0.5 + sgn * (c0 + 0.5 - a)) * inv;
  let n0 = weedWorldToNorm((c0 + 0.5) * cell);
  let flip = uniforms.uFlipY > 0.5;
  let fy = select(1.0, -1.0, flip);
  let g = (uniforms.uZoom * cell) * size / uniforms.uFullCanvasSize;
  let rot = uniforms.uCameraRot;
  let stepX = vec2<f32>(rot.x, rot.y * fy) * g * sgn.x;
  let stepY = vec2<f32>(-rot.y, rot.x * fy) * g * sgn.y;
  var texel = vec2<f32>(n0.x, select(n0.y, 1.0 - n0.y, flip)) * size;
  let last = size - 1.0;
  let tFar = min(reach, uniforms.uSelfShadow.x * (uniforms.uSelfShadow.y + 1.0));
  let rise = l.z + 0.25;
  let base = p.z + uniforms.uSelfShadow.z;
  // Cells under the ray in a row (another entity's cell, skipped, neither counts nor breaks it).
  var run = 0.0;
  for (var i = 0; i < SELF_DDA_CELLS; i++) {
    let tIn = min(tNext.x, tNext.y);
    if (tIn >= tFar) { break; }
    let m = step(tNext, tNext.yx);
    tNext += m * inv;
    texel += m.x * stepX + m.y * stepY;
    let tOut = min(min(tNext.x, tNext.y), tFar);
    let tc = vec2<i32>(clamp(texel, vec2<f32>(0.0), last));
    let f = textureLoad(uFaceMap, tc, 0);
// #if IDS
    if (selfId > 0.5) {
      let gi = textureLoad(uFaceIds, tc, 0);
      // #if WIDEIDS
      if (abs(floor(gi.r * 255.0 + 0.5) * 256.0 + floor(gi.g * 255.0 + 0.5) + floor(floor(gi.b * 255.0 + 0.5) / 2.0) * 65536.0 - selfId) > 0.5) { continue; }
      // #endif WIDEIDS
      // #if !WIDEIDS
      if (abs(floor(gi.r * 255.0 + 0.5) * 256.0 + floor(gi.g * 255.0 + 0.5) - selfId) > 0.5) { continue; }
      // #endif !WIDEIDS
    }
// #endif IDS
    run = select(0.0, run + 1.0, f.r > 0.0 && faceHeight(f) > base + rise * select(tIn, tOut, rise < 0.0));
    if (run > 1.5) { return 0.0; }
  }
  return 1.0;
}
// #endif SELFSHADOW_DDA

fn selfShadow(p: vec3<f32>, selfId: f32) -> f32 {
  return selfShadowToward(p, normalize(uniforms.uFaceSun.xyz), 1e9, selfId);
}
// #endif SELFSHADOW

// DX-GBUF (plan §5.4): a face's normal, a FLAT pixel lit as drawn, a sprite's own normal as drawn less its shading
// (OL-6, lighting.normalShading; lightingBasic.frag.glsl's faceLight says how).
fn faceLight(world: vec2<f32>, face: vec4<f32>, selfId: f32, selfOn: bool) -> vec3<f32> {
  let q = floor(face.b * 255.0 + 0.5) * 256.0 + floor(face.a * 255.0 + 0.5);
  let kRule = q >= 32768.0;
  let isFlat = face.r > 253.5 / 255.0 && face.g > 253.5 / 255.0;
  let both = kRule || isFlat;
  let f = (face.rg * 255.0 - 127.0) / 126.0;
  var n = vec3<f32>(f, 1.0 - abs(f.x) - abs(f.y));
  let t = max(-n.z, 0.0);
  n.x += select(t, -t, n.x >= 0.0);
  n.y += select(t, -t, n.y >= 0.0);
  n = normalize(n);
  let z = select(q, q - 32768.0, kRule) / 8.0;
  let lit = uniforms.uFaceLight;
  let p = vec3<f32>(world.x, (world.y + z * lit.x) * uniforms.uGroundInvScaleY, z);
  // DX-CONE3D: in a flat view a picture's height is no height (the GLSL says why).
  let coneZ = select(0.0, z, uniforms.uGroundInvScaleY > 1.0);
  // E-205: the tile of the floor point under p, where a light's reach is measured (lightTiles.js bins the floor's).
  let tile = lightTile(weedWorldToNorm(vec2<f32>(world.x, world.y + z * lit.x)) * uniforms.uViewport);
  let tileWords = i32(uniforms.uTileWords.x);
  var sunDirect = min(max(dot(n, uniforms.uFaceSun.xyz), 0.0) * uniforms.uFaceSun.w, 1.6);
  // The sun on a pixel lit as drawn: the floor's, its map's shade and its own shade.
  var sunFlat = 1.0;
// #if SUNMAP
  let sunVis = sunVisibility(p, selfId);
  sunDirect *= sunVis;
  // N-208: a face the sun does not reach, on an entity that shades itself, takes no other caster's shadow; a card and an
  // entity that does not shade itself (a person) take it whole (lightingBasic.frag.glsl says why).
  sunFlat = select(mix(1.0, sunVis, smoothstep(0.0, 0.15, dot(n, uniforms.uFaceSun.xyz))), sunVis, isFlat || !selfOn);
// #endif SUNMAP
// #if SELFSHADOW
  // Faded out at the terminator, where the cosine already shades and a step either way flips the test. A FLAT pixel has
  // no shape of its own to shade itself with.
  var selfSun = 1.0;
  // A face turned away from the light steps into its own body and always reads shaded: only a face the light reaches
  // takes its own shade (by day a sprite looks as drawn; the bench's barn walls went black and freckled with kRule here).
  if (selfOn && !isFlat && sunDirect > 0.05) { selfSun = selfShadow(p, selfId); }
  if (sunDirect > 0.05) { sunDirect *= mix(1.0, selfSun, smoothstep(0.05, 0.3, sunDirect)); }
  sunFlat *= selfSun;
// #endif SELFSHADOW
  var total = vec3<f32>(uniforms.uBaseAmbient) + vec3<f32>(uniforms.uNightR, uniforms.uNightG, uniforms.uNightB);
  total += vec3<f32>(uniforms.uSunR, uniforms.uSunG, uniforms.uSunB) * uniforms.uSunIntensity * (1.0 - lit.w + lit.w * sunDirect);
  // The lamps on a pixel lit as drawn (cosine 1): a FLAT pixel's. OL-6: on a sprite's own normal each lamp loses its
  // shading, 1 - cosine, less the amount subtracted, times the strength (uNormalShade.w and .z).
  var lampDrawn = vec3<f32>(0.0);
  let lampShading = select(uniforms.uNormalShade.z, 0.0, isFlat);
  let nCones = i32(uniforms.uConeCount);
  let DISTANCE_SCALE = 1.0 / 1024.0;
  // The cones first, then every other light as before.
  // E-205: one loop over the tile's lights, a step a light or a step on to the next word (each word read once); the
  // cones are the first slots, so they come first.
  var tw = -1;
  var bits = 0u;
  for (var ts = 0; ts < 2 * MAX_LIGHTS; ts++) {
    if (bits == 0u) {
      tw++;
      if (tw >= tileWords) { break; }
      bits = tileWord(tile, tw);
      continue;
    }
    let i = tw * 32 + i32(firstTrailingBit(bits));
    bits &= bits - 1u;
    if (i < nCones) {
    // E-408: both rows asked for at once. A shader compiler may sink a fetch below a test that does not read it, so the
    // test reads both (a light's height is never under -1e30) and the second fetch does not wait out the first.
    let posInt = textureLoad(uLightData, vec2<i32>(i, 0), 0);
    let col = textureLoad(uLightData, vec2<i32>(i, 1), 0);
    if (posInt.z <= 0.0 || col.a < -1e30) { continue; }
    let toLight = vec3<f32>(posInt.xy, col.a) - p;
    let d = length(toLight);
    let cosine = dot(n, toLight) / max(d, 0.001);
    if (cosine <= 0.0 && !both) { continue; }
    let scaled = DISTANCE_SCALE * DISTANCE_SCALE;
    let intensityScaled = posInt.z * scaled;
    var cone = coneFactor(vec3<f32>(-toLight.xy, coneZ - col.a), textureLoad(uLightData, vec2<i32>(i, 2), 0))
      * reachWindow(dot(toLight.xy, toLight.xy), posInt.z, col.a);
// #if LAMPMAP
    cone *= lampVisibility(p, posInt.xy, col.a, posInt.w, selfId, i);
// #endif LAMPMAP
// #if WALLS
    // OL-4: a wall between the lamp and the pixel's floor point (its own entity's wall leaves it lit).
    if (cone > 0.0) { cone *= wallVisibility(p.xy, textureLoad(uLightData, vec2<i32>(i, 3), 0).z, selfId); }
// #endif WALLS
    if (cosine > 0.0) {
      total += col.rgb * cosine * cone * intensityScaled / (intensityScaled + (d * d - col.a * col.a) * scaled);
    }
    if (both) {
      lampDrawn += col.rgb * (cone * (1.0 - min(max(1.0 - max(cosine, 0.0) - uniforms.uNormalShade.w, 0.0) * lampShading, 1.0 - max(cosine, 0.0))))
        * intensityScaled / (intensityScaled + (d * d - col.a * col.a) * scaled);
    }
    } else {
    // E-408: both rows asked for at once. A shader compiler may sink a fetch below a test that does not read it, so the
    // test reads both (a light's height is never under -1e30) and the second fetch does not wait out the first.
    let posInt = textureLoad(uLightData, vec2<i32>(i, 0), 0);
    let col = textureLoad(uLightData, vec2<i32>(i, 1), 0);
    if (posInt.z <= 0.0 || col.a < -1e30) { continue; }
    let toLight = vec3<f32>(posInt.xy, col.a) - p;
    let d = length(toLight);
    let cosine = dot(n, toLight) / max(d, 0.001);
    if (cosine <= 0.0 && !both) { continue; }
    // The source's height is folded into I' and the colour (I' = I + h²): I / (I + d²) = k I' / (I' - h² + d²).
    let scaled = DISTANCE_SCALE * DISTANCE_SCALE;
    let intensityScaled = posInt.z * scaled;
    var shade = 1.0;
    var lampSelf = 1.0;
// #if LAMPMAP
    shade = lampVisibility(p, posInt.xy, col.a, posInt.w, selfId, i);
// #if SELFSHADOW
    // DX-SELFSHADOW (F8): a lamp with a tile in the lamps' map steps over the face map towards it too, unless the pixel is
    // of the lamp's own entity.
    let lampOwn = selfId > 0.5 && abs(lampOwner(i) - selfId) < 0.5;
    // Only inside the lamp's radius (its tile's reach: I' = (radius / 10)² + h²): past it the lamp gives under
    // 1 % of its light and its map casts nothing, while the steps cost what they cost near it (E-365: with 32 lamps they were
    // 96 % of the pass).
    // E-510: within its shadows' reach (the fourth row's y: its shadowRange or minus its radius).
    if (posInt.w < 0.0 && selfOn && !lampOwn && !isFlat && cosine * shade > 0.05) {
      let fromLamp = p.xy - posInt.xy;
      let shadowReach = textureLoad(uLightData, vec2<i32>(i, 3), 0).y;
      let nearSq = shadowReach * shadowReach;
      if (dot(fromLamp, fromLamp) < nearSq) {
        lampSelf = selfShadowToward(p, toLight / max(d, 0.001), d, selfId);
      }
    }
    let flatShade = shade * lampSelf;
    if (cosine * shade > 0.05) { shade *= lampSelf; }
// #endif SELFSHADOW
// #endif LAMPMAP
    // The light ends at its radius (reachWindow), and its shadows fade out with it.
    var win = reachWindow(dot(toLight.xy, toLight.xy), posInt.z, col.a);
// #if WALLS
    // OL-4: a wall between the lamp and the pixel's floor point (its own entity's wall leaves it lit).
    if (win > 0.0) { win *= wallVisibility(p.xy, textureLoad(uLightData, vec2<i32>(i, 3), 0).z, selfId); }
// #endif WALLS
    if (cosine > 0.0) {
      total += col.rgb * cosine * shade * win * intensityScaled / (intensityScaled + (d * d - col.a * col.a) * scaled);
    }
    if (both) {
      var lampShade = shade * win;
// #if LAMPMAP
// #if SELFSHADOW
      lampShade = flatShade * win;
// #endif SELFSHADOW
// #endif LAMPMAP
      lampDrawn += col.rgb * (lampShade * (1.0 - min(max(1.0 - max(cosine, 0.0) - uniforms.uNormalShade.w, 0.0) * lampShading, 1.0 - max(cosine, 0.0))))
        * intensityScaled / (intensityScaled + (d * d - col.a * col.a) * scaled);
    }
    }
  }
  if (!both) { return total; }
  // A FLAT pixel gets the sun as drawn (sunFlat). OL-6: on a sprite's own normal, less the sun's shading (what the
  // normal takes from that, less the amount subtracted, times the strength), or plus its gain by the strength alone
  // (lightingBasic.frag.glsl's faceLight says how). The lamps lost their shading in their loops (lampDrawn).
  var sunLit = sunFlat;
  if (!isFlat) {
    let sunByNormal = 1.0 - lit.w + lit.w * sunDirect;
    // A strength over 1 darkens what is left after the subtraction faster, up to the whole shading and never past it;
    // a gain keeps at most its own size.
    let sunShade = max(sunFlat - sunByNormal, 0.0);
    sunLit += max(sunByNormal - sunFlat, 0.0) * min(uniforms.uNormalShade.x, 1.0)
      - min(max(sunShade - uniforms.uNormalShade.y, 0.0) * uniforms.uNormalShade.x, sunShade);
  }
  return vec3<f32>(uniforms.uBaseAmbient) + vec3<f32>(uniforms.uNightR, uniforms.uNightG, uniforms.uNightB)
    + vec3<f32>(uniforms.uSunR, uniforms.uSunG, uniforms.uSunB) * uniforms.uSunIntensity * sunLit + lampDrawn;
}
// #endif FACES

// #if FLOORNORMALS
// DX-FLOORNORMALS: the floor's normal at this texel as its tilt from flat times the relief's share, 0 where no layer drew
// (lightingBasic.frag.glsl's floorReliefTilt says how).
fn floorReliefTilt(at: vec2<i32>) -> vec3<f32> {
  let m = textureLoad(uFloorNormals, at, 0);
  if (m.a < 0.5) { return vec3<f32>(0.0); }
  var d = m.rgb * 255.0 - 127.5;
  d = select(d, vec3<f32>(0.0), abs(d) <= vec3<f32>(0.5));
  let n = normalize(vec3<f32>(d.x, -d.y / uniforms.uGroundInvScaleY, d.z));
  return uniforms.uFloorRelief.x * (n - vec3<f32>(0.0, 0.0, 1.0));
}

// A lamp's light on the floor tilted by the relief (lightingBasic.frag.glsl's floorReliefLamp).
fn floorReliefLamp(tilt: vec3<f32>, toLamp: vec2<f32>, h: f32) -> f32 {
  let l = vec3<f32>(toLamp, h) * inverseSqrt(max(dot(toLamp, toLamp) + h * h, 1e-6));
  return clamp(1.0 + dot(tilt, l) / max(l.z, 0.3), 0.0, 2.0);
}

// The sun on the floor tilted by the relief, as a face takes it (lightingBasic.frag.glsl's floorReliefSun).
fn floorReliefSun(tilt: vec3<f32>) -> f32 {
  let lit = uniforms.uFaceLight.w;
  return 1.0 - lit + lit * clamp(1.0 + dot(tilt, uniforms.uFaceSun.xyz) * uniforms.uFaceSun.w, 0.0, 1.6);
}
// #endif FLOORNORMALS

// N-277 (lighting.dither): half an 8-bit step of noise on the light before its 8-bit target stores it (lightingBasic.frag.glsl
// says how). Without DITHER, the light as it is.
fn weedDither(c: vec3<f32>, p: vec2<f32>) -> vec3<f32> {
// #if DITHER
  let n = fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715))));
  return c + (n - 0.5) / 255.0;
// #endif DITHER
// #if !DITHER
  return c;
// #endif !DITHER
}

@fragment
fn mainFrag(in: VertexOut) -> @location(0) vec4<f32> {
  // Framebuffer origin is top-left (WebGPU + Pixi Y-down). Same as GLSL
  // gl_FragCoord / uViewport — do not invert Y (that mirrors lights).
  let vp = uniforms.uViewport;
  var y = in.position.y;
  if (uniforms.uFlipY > 0.5) { y = vp.y - y; }
  let normCoord = vec2<f32>(in.position.x, y) / vp;
  let screenPos = normCoord * uniforms.uFullCanvasSize;
  var fragWorld = weedScreenToWorld(screenPos);
// #if PIXELART
  // DX-PIXELSHADOW (lighting.pixelArt): every term at the art pixel's centre (lightingBasic.frag.glsl says why).
  fragWorld = floor(fragWorld) + 0.5;
// #endif PIXELART
  var ditherAt = in.position.xy;
// #if PIXELART
  ditherAt = fragWorld;
// #endif PIXELART
// #if FACES
  // N-272: the face map's edge ring is empty (lightingBasic.frag.glsl says why): a pixel on the screen's edge reads its
  // neighbour inside.
  let faceAt = vec2<i32>(clamp(in.position.xy, vec2<f32>(1.5), vec2<f32>(textureDimensions(uFaceMap, 0)) - 1.5));
  let face = textureLoad(uFaceMap, faceAt, 0);
  // DX-UNSHADED: an unshaded pixel keeps its own colour (the face pass's (1/255, 0)).
  if (face.r > 0.0 && face.g < 0.5 / 255.0) {
    return vec4<f32>(1.0);
  }
  if (face.r > 0.0) {
    // DX-GBUF: the pixel's entity and whether it shades itself (a pixel of no entity does, as every height did before).
    var selfId = 0.0;
    var selfOn = true;
    // N-510: how much of the texel it covers, over one half, for the light's edges (lightEdges.js).
    var cover = 1.0;
// #if IDS
    let ids = textureLoad(uFaceIds, faceAt, 0);
    // #if WIDEIDS
    selfId = floor(ids.r * 255.0 + 0.5) * 256.0 + floor(ids.g * 255.0 + 0.5) + floor(floor(ids.b * 255.0 + 0.5) / 2.0) * 65536.0;
    // #endif WIDEIDS
    // #if !WIDEIDS
    selfId = floor(ids.r * 255.0 + 0.5) * 256.0 + floor(ids.g * 255.0 + 0.5);
    // #endif !WIDEIDS
    selfOn = selfId < 0.5 || (floor(ids.b * 255.0 + 0.5) % 2.0) > 0.5;
// #if EDGES
    cover = ids.a;
// #endif EDGES
// #endif IDS
    return vec4<f32>(weedDither(min(faceLight(fragWorld, face, selfId, selfOn), vec3<f32>(1.0)), ditherAt), cover);
  }
  // N-482: a decoration's pixel is lit as the floor at its foot (lightingBasic.frag.glsl says why).
  fragWorld.y += faceHeight(face) * uniforms.uFaceLight.x;
// #if FLOORNORMALS
  // DX-FLOORNORMALS: the floor's relief where nothing stands on it and while it shows at this zoom
  // (lightingBasic.frag.glsl says why).
  var reliefTilt = vec3<f32>(0.0);
  if (face.g < 0.5 / 255.0 && uniforms.uFloorRelief.x > 0.0) { reliefTilt = floorReliefTilt(faceAt); }
// #endif FLOORNORMALS
// #endif FACES
  fragWorld.y *= uniforms.uGroundInvScaleY;
  var totalLight = vec3<f32>(uniforms.uBaseAmbient);
// #if SUNMAP
// #if !FLOORNORMALS
  totalLight += vec3<f32>(uniforms.uSunR, uniforms.uSunG, uniforms.uSunB) * uniforms.uSunIntensity * sunVisibility(vec3<f32>(fragWorld, 0.0), 0.0);
// #endif !FLOORNORMALS
// #if FLOORNORMALS
  totalLight += vec3<f32>(uniforms.uSunR, uniforms.uSunG, uniforms.uSunB) * uniforms.uSunIntensity * sunVisibility(vec3<f32>(fragWorld, 0.0), 0.0)
    * floorReliefSun(reliefTilt);
// #endif FLOORNORMALS
// #endif SUNMAP
// #if !SUNMAP
// #if !FLOORNORMALS
  totalLight += vec3<f32>(uniforms.uSunR, uniforms.uSunG, uniforms.uSunB) * uniforms.uSunIntensity;
// #endif !FLOORNORMALS
// #if FLOORNORMALS
  totalLight += vec3<f32>(uniforms.uSunR, uniforms.uSunG, uniforms.uSunB) * uniforms.uSunIntensity * floorReliefSun(reliefTilt);
// #endif FLOORNORMALS
// #endif !SUNMAP
  totalLight += vec3<f32>(uniforms.uNightR, uniforms.uNightG, uniforms.uNightB);
// #if WALLS
  // OL-4: whose pixel this is (the G-buffer's id: a sprite lying on the floor writes no face, but its entity).
  let wallIds = textureLoad(uFaceIds, vec2<i32>(in.position.xy), 0);
  // #if WIDEIDS
  let wallSelf = floor(wallIds.r * 255.0 + 0.5) * 256.0 + floor(wallIds.g * 255.0 + 0.5) + floor(floor(wallIds.b * 255.0 + 0.5) / 2.0) * 65536.0;
  // #endif WIDEIDS
  // #if !WIDEIDS
  let wallSelf = floor(wallIds.r * 255.0 + 0.5) * 256.0 + floor(wallIds.g * 255.0 + 0.5);
  // #endif !WIDEIDS
// #endif WALLS
  let nCones = i32(uniforms.uConeCount);
  // E-205: this pixel's tile (a floor pixel: its own place).
  let tile = lightTile(vec2<f32>(in.position.x, y));
  let tileWords = i32(uniforms.uTileWords.x);
  // The cones first (each times its cone), then every other light as before.
  // E-205: one loop over the tile's lights, a step a light or a step on to the next word (each word read once); the
  // cones are the first slots, so they come first.
  var tw = -1;
  var bits = 0u;
  for (var ts = 0; ts < 2 * MAX_LIGHTS; ts++) {
    if (bits == 0u) {
      tw++;
      if (tw >= tileWords) { break; }
      bits = tileWord(tile, tw);
      continue;
    }
    let i = tw * 32 + i32(firstTrailingBit(bits));
    bits &= bits - 1u;
    if (i < nCones) {
    let posInt = textureLoad(uLightData, vec2<i32>(i, 0), 0);
    if (posInt.z <= 0.0) { continue; }
    let col = textureLoad(uLightData, vec2<i32>(i, 1), 0);
    let cone = textureLoad(uLightData, vec2<i32>(i, 2), 0);
    let DISTANCE_SCALE = 1.0 / 1024.0;
    let deltaScaled = (fragWorld - posInt.xy) * DISTANCE_SCALE;
    let d2Scaled = dot(deltaScaled, deltaScaled);
    let intensityScaled = posInt.z * DISTANCE_SCALE * DISTANCE_SCALE;
    var attenuation = intensityScaled / (intensityScaled + d2Scaled)
      * reachWindow(dot(fragWorld - posInt.xy, fragWorld - posInt.xy), posInt.z, col.a);
// #if LAMPMAP
    attenuation *= lampVisibilityFloor(fragWorld, posInt.xy, col.a, posInt.w, i);
// #endif LAMPMAP
// #if WALLS
    if (attenuation > 0.0) { attenuation *= wallVisibility(fragWorld, textureLoad(uLightData, vec2<i32>(i, 3), 0).z, wallSelf); }
// #endif WALLS
// #if FLOORNORMALS
    attenuation *= floorReliefLamp(reliefTilt, posInt.xy - fragWorld, col.a);
// #endif FLOORNORMALS
    totalLight += col.rgb * attenuation * coneFactor(vec3<f32>(deltaScaled, -col.a * DISTANCE_SCALE), cone);
    } else {
    let posInt = textureLoad(uLightData, vec2<i32>(i, 0), 0);
    let col = textureLoad(uLightData, vec2<i32>(i, 1), 0);
    let lightWorld = posInt.xy;
    let intensity = posInt.z;
    let DISTANCE_SCALE = 1.0 / 1024.0;
    if (intensity > 0.0) {
      let deltaScaled = (fragWorld - lightWorld) * DISTANCE_SCALE;
      let d2Scaled = dot(deltaScaled, deltaScaled);
      let intensityScaled = intensity * DISTANCE_SCALE * DISTANCE_SCALE;
      var attenuation = intensityScaled / (intensityScaled + d2Scaled)
        * reachWindow(dot(fragWorld - lightWorld, fragWorld - lightWorld), intensity, col.a);
// #if LAMPMAP
      attenuation *= lampVisibilityFloor(fragWorld, lightWorld, col.a, posInt.w, i);
// #endif LAMPMAP
// #if WALLS
      if (attenuation > 0.0) { attenuation *= wallVisibility(fragWorld, textureLoad(uLightData, vec2<i32>(i, 3), 0).z, wallSelf); }
// #endif WALLS
// #if FLOORNORMALS
      attenuation *= floorReliefLamp(reliefTilt, lightWorld - fragWorld, col.a);
// #endif FLOORNORMALS
      totalLight += col.rgb * attenuation;
    }
    }
  }
  totalLight = weedDither(min(totalLight, vec3<f32>(1.0)), ditherAt);
// #if EDGES
  // DX-LIGHTEDGES: alpha says the floor lit this texel (0); a G-buffer entry's texels keep 1 (lightEdges.js).
  return vec4<f32>(totalLight, 0.0);
// #endif EDGES
// #if !EDGES
  // DBG-3: multiplied over the canvas when drawn there, so alpha 0 applies no light (a render target's pass draws at 1).
  return vec4<f32>(mix(vec3<f32>(1.0), totalLight, localUniforms.uColor.a), 1.0);
// #endif !EDGES
}
