// #include pixiGroups.wgsl

struct ShadowUniforms {
  uTileWorld: vec4<f32>,
  uSun: vec4<f32>,
  uLight: vec4<f32>,
  uCam: vec4<f32>,
  uPointScale: f32,
  // 1 / the camera's floorScaleY: a point light's falloff and range are measured on the floor.
  uGroundInvScaleY: f32,
  // DX-SHADOW3D: the sun's terms (sunShadowMap.js sunMapTerms): kx, ky (a px of height's landing shift on the floor), 0,
  // heightScaleY; and the floor directions a card's columns run along, across the sun: xy never mirrored (its x not
  // negative), zw to the right of someone at the sun (a render's frame, the view from it).
  uSunK: vec4<f32>,
  uSunPerp: vec4<f32>,
}
@group(2) @binding(0) var uTexture: texture_2d_array<f32>;
@group(2) @binding(1) var uSampler: sampler;
@group(2) @binding(2) var uTexLut: texture_2d<f32>;
@group(2) @binding(3) var<uniform> uniforms: ShadowUniforms;

struct VertexOut {
  @builtin(position) position: vec4<f32>,
  @location(0) vLocal: vec2<f32>,
  @location(1) vColor: vec4<f32>,
  @location(2) vWorld: vec2<f32>,
  @location(3) vAtlasUV: vec4<f32>,
  @location(4) vRepeat: vec3<f32>, // xy: 1 on an axis whose texture repeats; z: the frame's page of the atlas (atlasPages.js)
  @location(5) vPlace: vec2<f32>,
}

fn clipOff(out: ptr<function, VertexOut>, aQuad: vec2<f32>, aInstXY: vec2<f32>, aInstUV: vec4<f32>, aInstTileInv: vec2<f32>, aInstTileOff: vec2<f32>) {
  (*out).position = vec4<f32>(2.0, 2.0, 0.0, 1.0);
  (*out).vColor = vec4<f32>(0.0);
  (*out).vLocal = aQuad;
  (*out).vWorld = aInstXY;
  (*out).vAtlasUV = aInstUV;
  (*out).vRepeat = weedRepeats(aInstTileInv, 0.0);
  (*out).vPlace = weedPlace(aQuad, aInstXY, aInstTileInv, aInstTileOff);
}

// #include weedUv.wgsl

// A render drawn for another camera than the scene's (frameBase.js ART_FLOOR_CODES): how tall its floor is drawn against the
// scene's, from its base's second float (1: the scene's own).
fn artFloorRatio(y: f32, groundInvScaleY: f32) -> f32 {
  let code = floor(fract(abs(y)) * 2048.0 + 0.5);
  return select(1.0, code / 512.0 * groundInvScaleY, code > 0.5 && code < 1023.5);
}

@vertex
fn mainVert(
  @location(0) aQuad: vec2<f32>,
  @location(1) aInstXY: vec2<f32>,
  @location(2) aInstScale: vec2<f32>,
  @location(3) aInstAnchor: vec2<f32>,
  @location(4) aInstRotCS: vec2<f32>,
  @location(5) aInstDepth: f32,
  @location(6) aInstTintBits: f32,
  @location(7) aInstTexId: f32,
  @location(8) aInstTileInv: vec2<f32>,
  @location(9) aInstTileOff: vec2<f32>,
  // shadowH, the foot's offset and (DX-WORLD3D 1c) the caster's z, px of height above the floor.
  @location(10) aInstShadow: vec4<f32>,
  @location(11) aInstLight: vec4<f32>,
) -> VertexOut {
  var out: VertexOut;
  // N-709: rounded down: an id of -1 (no frame) stays -1, which the guard below skips (i32() truncates -0.5 to 0).
  let tid = i32(floor(aInstTexId + 0.5));
  let lutSize = textureDimensions(uTexLut);
  // N-111: lutPerRow textureIds a row, so no side of the LUT passes the device's limit (instancedSpriteBatch.js).
  let lutPerRow = select(i32(lutSize.x) / 3, i32(lutSize.x) * 96 / 290, i32(lutSize.x) > 290);
  var aInstSize = vec2<f32>(0.0);
  var aInstUV = vec4<f32>(0.0);
  var aInstTrim = vec4<f32>(0.0);
  // DX-ONEPATH step 5: the frame's page of the atlas (its layer), over its trim x in the table (TEX_LUT_PAGE_STRIDE).
  var aInstPage = 0.0;
  // DX-SHADOW3D: where the frame stands (frameBase.js lutBaseFloats), the table's last two floats.
  var aInstBase = vec2<f32>(0.0);
  if (tid >= 0 && tid < lutPerRow * i32(lutSize.y)) {
    let lutAt = vec2<i32>(3 * (tid % lutPerRow), tid / lutPerRow);
    let t0 = textureLoad(uTexLut, lutAt, 0);
    let t1 = textureLoad(uTexLut, lutAt + vec2<i32>(1, 0), 0);
    let t2 = textureLoad(uTexLut, lutAt + vec2<i32>(2, 0), 0);
    aInstSize = t0.xy;
    aInstUV = vec4<f32>(t0.zw, t1.xy);
    aInstPage = floor(t1.z / 65536.0);
    aInstTrim = vec4<f32>(t1.z - aInstPage * 65536.0, t1.w, t2.xy);
    aInstBase = t2.zw;
  }
  let height = aInstShadow.x;
  if (height <= 0.0) {
    clipOff(&out, aQuad, aInstXY, aInstUV, aInstTileInv, aInstTileOff);
    return out;
  }
  let anchor = aInstAnchor + aInstShadow.yz;
  // DX-CASTER (F9): the caster's own way (instancedSpriteShadow.vert.glsl says how).
  var castCode = 0;
  if (aInstDepth < -0.5) { castCode = i32(-aInstDepth - 0.5); }
  let sunKind = castCode & 7;
  let lampKind = (castCode >> 3u) & 7;
  var castOpacity = 1.0;
  if (aInstDepth < -0.5) { castOpacity = f32((castCode >> 7u) & 255) / 255.0; }
  let castFixed = ((castCode >> 6u) & 1) == 1;
  let castAxisA = f32((castCode >> 15u) & 63) * 0.09817477042;
  let castAxis = vec2<f32>(cos(castAxisA), sin(castAxisA));
  // ShadowCaster.baseRadius (px, 0: the measured base), in a tagged row's tile offset (instancedSpriteShadow.vert.glsl).
  let castBaseRadius = select(0.0, max(aInstTileOff.x, 0.0), all(aInstTileInv == vec2<f32>(0.0)));
  // weed:afterAnchor
  let content = aInstTrim.xy + aQuad * aInstTrim.zw;
  var world: vec2<f32>;
  var alpha = select(uniforms.uSun.w * castOpacity, 0.0, sunKind >= 3);
  let light = select(uniforms.uLight, aInstLight, aInstLight.w > 0.0);
  if (light.w > 0.0) {
    let d = aInstXY - light.xy;
    let floorD = vec2<f32>(d.x, d.y * uniforms.uGroundInvScaleY);
    let distSq = dot(floorD, floorD);
    let rangeSq = light.w;
    if (distSq < 1.0 || distSq > rangeSq) {
      clipOff(&out, aQuad, aInstXY, aInstUV, aInstTileInv, aInstTileOff);
      return out;
    }
    let invDist = inverseSqrt(distSq);
    let distRatio = clamp(distSq * invDist * 0.00390625, 0.0, 1.0);
    let sy = -(0.3 + distRatio * 0.9) * abs(aInstScale.y) * height;
    // The shadow points away from the light on screen (the floor's projection keeps straight lines).
    let invScreenDist = inverseSqrt(max(dot(d, d), 1e-6));
    let c = d.y * invScreenDist;
    let s = -d.x * invScreenDist;
    let fade = 1.0 - distSq / rangeSq;
    alpha = clamp(light.z / (light.z + distSq), 0.0, 1.0) * uniforms.uPointScale * fade * castOpacity;
    if (lampKind >= 3) { alpha = 0.0; }
    if (alpha < 0.003) {
      clipOff(&out, aQuad, aInstXY, aInstUV, aInstTileInv, aInstTileOff);
      return out;
    }
    let local = (content - anchor * aInstSize) * vec2<f32>(aInstScale.x, sy);
    world = vec2<f32>(local.x * c - local.y * s, local.x * s + local.y * c) + aInstXY;
  } else {
    // weed:sunCard
    // DX-SHADOW3D: the sun's card (instancedSpriteShadow.vert.glsl says how): standing on the frame's lowest opaque row,
    // its columns across the sun, each point landing on the floor along the sun's ray.
    let bottom = aInstTrim.y + aInstTrim.w;
    // The picture's rows above its lowest opaque row, and what a row is: px of depth on the floor and px of height
    // (instancedSpriteShadow.vert.glsl says how). A picture of one view stands upright: every row is height.
    var rows = (bottom - content.y) * abs(aInstScale.y);
    var rowDepth = 0.0;
    var rowHeight = height / uniforms.uSunK.w;
    // N-530: where the card stands: under the lowest opaque row at anchorY 1, else on its anchor, its heights still
    // counted from the lowest row (the GLSL says why).
    let atAnchor = abs(aInstAnchor.y - 1.0) >= 1e-3 && aInstBase.x >= 0.0 && !castFixed;
    let footRow = select(bottom, aInstAnchor.y * aInstSize.y, atAnchor);
    // The picture's column at the card's foot, and the foot: under the foot row, unless the frame's base says more.
    // N-531: setSprite's anchorX, anchorY without a frame move the foot and its column (the GLSL says how).
    let footOff = aInstShadow.yz * aInstSize * aInstScale;
    var footCol = anchor.x * aInstSize.x;
    var foot = vec2<f32>(aInstXY.x + footOff.x, (aInstXY.y + (footRow - aInstAnchor.y * aInstSize.y) * aInstScale.y + footOff.y) * uniforms.uGroundInvScaleY);
    let kLen = length(uniforms.uSunK.xy);
    var toSun = vec2<f32>(0.0);
    if (kLen > 1e-6) { toSun = uniforms.uSunK.xy / kLen; }
    // Towards where the picture is seen from (the sun, unless a render's frame says otherwise), and its columns' direction.
    var toView = toSun;
    var sunPerp = uniforms.uSunPerp.xy;
    if (aInstBase.x >= 1.0) {
      // One view: an ellipse (the feet; a trunk, round), the card on its edge towards the sun.
      var rx = abs(aInstBase.y) * abs(aInstScale.x);
      var ry = select(0.6 * aInstBase.y, -aInstBase.y, aInstBase.y < 0.0) * abs(aInstScale.y);
      // DX-CASTER: the caster's baseRadius corrects the measured radius, the ellipse's shape kept.
      if (castBaseRadius > 0.0) {
        ry = select(select(0.6 * castBaseRadius, castBaseRadius, aInstBase.y < 0.0), ry * castBaseRadius / rx, rx > 1e-3);
        rx = castBaseRadius;
      }
      // N-530: on its anchor the base's centre is there; else one radius north of the lowest row, over the base's column.
      if (!atAnchor) {
        footCol = aInstBase.x - 1.0 + aInstShadow.y * aInstSize.x;
        foot.y -= ry;
      }
      foot.x = aInstXY.x + (footCol - aInstAnchor.x * aInstSize.x) * aInstScale.x;
      foot += toSun * sqrt(rx * rx * toSun.x * toSun.x + ry * ry * toSun.y * toSun.y);
    } else if (aInstBase.x < 0.0) {
      // A render: the view from the sun, its lowest contact the one nearest the sun. N-297 (the GLSL says how): the
      // base's first float keeps the contact's whole row and the frame's height per row; the row's frame word
      // (weedTurnCode), how far the frame's own view is from the sun's; the card leans back by the one and turns by the
      // other. Its picture is drawn from the sun: its columns run to the sun's right (uSunPerp.zw, the GLSL says why).
      sunPerp = uniforms.uSunPerp.zw;
      let packed = -aInstBase.x - 1.0;
      let contactRow = floor(packed) + 0.5;
      let perRowCode = floor(fract(packed) * 512.0 + 0.5);
      // A render drawn for another camera: worked out on its art's floor (the GLSL says why).
      let art = artFloorRatio(aInstBase.y, uniforms.uGroundInvScaleY);
      if (art != 1.0 && kLen > 1e-6) {
        toView = normalize(vec2<f32>(toSun.x, toSun.y / art));
        sunPerp = vec2<f32>(toView.y, -toView.x);
      }
      let turnCode = weedTurnCode;
      if (turnCode > 0.5) {
        let turn = (turnCode - 32.0) * 0.01308996939;
        let tc = cos(turn);
        let ts = sin(turn);
        toView = vec2<f32>(toView.x * tc - toView.y * ts, toView.x * ts + toView.y * tc);
        sunPerp = vec2<f32>(sunPerp.x * tc - sunPerp.y * ts, sunPerp.x * ts + sunPerp.y * tc);
      }
      toView.y *= art;
      sunPerp.y *= art;
      let artInvScaleY = uniforms.uGroundInvScaleY / art;
      let reach = (contactRow - aInstAnchor.y * aInstSize.y) * abs(aInstScale.y) * artInvScaleY;
      foot = vec2<f32>(aInstXY.x, aInstXY.y * uniforms.uGroundInvScaleY) + toView * reach;
      rows = (contactRow - content.y) * abs(aInstScale.y);
      if (perRowCode > 0.5) {
        let heightShare = clamp((perRowCode - 1.0) / 256.0 * uniforms.uSunK.w, 0.0, 1.0);
        rowDepth = (1.0 - heightShare) * artInvScaleY;
        rowHeight = heightShare * height / uniforms.uSunK.w;
      }
    }
    if (castFixed) {
      // DX-CASTER: a fixed card stands along the object through its anchor, upright.
      foot = vec2<f32>(aInstXY.x, aInstXY.y * uniforms.uGroundInvScaleY);
      footCol = aInstAnchor.x * aInstSize.x;
      sunPerp = castAxis;
      rows = (bottom - content.y) * abs(aInstScale.y);
      rowDepth = 0.0;
      rowHeight = height / uniforms.uSunK.w;
    }
    var sunZ = rows * rowHeight;
    let land = foot + (content.x - footCol) * aInstScale.x * sunPerp - toView * (rows * rowDepth) - sunZ * uniforms.uSunK.xy;
    world = vec2<f32>(land.x, land.y / uniforms.uGroundInvScaleY);
    // weed:sunPiece
    // DX-WORLD3D 1c: a caster aInstShadow.w px of height above the floor (its Transform.z) stands its whole card that
    // much higher: each point lands that much further along the sun's ray, and the map keeps its true height.
    sunZ += aInstShadow.w;
    world -= aInstShadow.w * vec2<f32>(uniforms.uSunK.x, uniforms.uSunK.y / uniforms.uGroundInvScaleY);
    // weed:sunOut
  }
  let screen = (world - uniforms.uCam.xy) * uniforms.uCam.z;
  let mvp = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix;
  let clip = mvp * vec3<f32>(screen, 1.0);
  out.position = vec4<f32>(clip.xy, 0.0, 1.0);
  if (abs(aInstRotCS.x) > 2.0) {
    out.position.x += aInstRotCS.y + aInstDepth + aInstTintBits;
  }
  out.vLocal = aQuad;
  out.vColor = vec4<f32>(0.0, 0.0, 0.0, alpha);
  out.vWorld = world;
  out.vAtlasUV = aInstUV;
  out.vRepeat = weedRepeats(aInstTileInv, aInstPage);
  out.vPlace = weedPlace(out.vLocal, out.vWorld, aInstTileInv, aInstTileOff);
  return out;
}

@fragment
fn mainFrag(in: VertexOut) -> @location(0) vec4<f32> {
  let t = textureSample(uTexture, uSampler, weedUv(in.vAtlasUV, in.vRepeat, in.vPlace), weedPage(in.vRepeat));
  let a = t.a * in.vColor.a;
  if (a < 0.01) { discard; }
  return vec4<f32>(t.rgb * in.vColor.rgb * in.vColor.a, a);
}
