in vec2 aQuad;
in vec2 aInstXY;
in vec2 aInstScale;
in vec2 aInstAnchor;
in vec2 aInstRotCS;
in float aInstDepth;
in float aInstTintBits;
in float aInstTexId;
in vec2 aInstTileInv;
in vec2 aInstTileOff;

uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
uniform vec4 uColor; // the mesh's group color, premultiplied: its alpha is the layer's
uniform highp sampler2D uTexLut;
uniform vec4 uTileWorld;

out vec2 vLocal;
out vec4 vColor;
out vec2 vWorld;
out vec4 vAtlasUV;
out vec3 vRepeat; // xy: 1 on an axis whose texture repeats; z: the frame's page of the atlas (atlasPages.js)
out vec2 vPlace;

// #include weedPlace.glsl

void main() {
  int tid = int(aInstTexId + 0.5);
  ivec2 lutSize = textureSize(uTexLut, 0);
  // N-111: lutPerRow textureIds a row, so no side of the LUT passes MAX_TEXTURE_SIZE (instancedSpriteBatch.js).
  int lutPerRow = lutSize.x > 290 ? lutSize.x * 96 / 290 : lutSize.x / 3;
  vec2 aInstSize = vec2(0.0);
  vec4 aInstUV = vec4(0.0);
  vec4 aInstTrim = vec4(0.0);
  // DX-ONEPATH step 5: the frame's page of the atlas (its layer), over its trim x in the table (TEX_LUT_PAGE_STRIDE).
  float aInstPage = 0.0;
  if (tid >= 0 && tid < lutPerRow * lutSize.y) {
    ivec2 lutAt = ivec2(3 * (tid % lutPerRow), tid / lutPerRow);
    vec4 t0 = texelFetch(uTexLut, lutAt, 0);
    vec4 t1 = texelFetch(uTexLut, lutAt + ivec2(1, 0), 0);
    vec4 t2 = texelFetch(uTexLut, lutAt + ivec2(2, 0), 0);
    aInstSize = t0.xy;
    aInstUV = vec4(t0.zw, t1.xy);
    aInstPage = floor(t1.z / 65536.0);
    aInstTrim = vec4(t1.z - aInstPage * 65536.0, t1.w, t2.xy);
  }

  uint tintBits = floatBitsToUint(aInstTintBits);
  vec3 rgb = vec3(
    float((tintBits >> 16u) & 255u),
    float((tintBits >> 8u) & 255u),
    float(tintBits & 255u)
  ) / 255.0;
  float instA = float((tintBits >> 24u) & 255u) / 255.0;

  vec2 content = aInstTrim.xy + aQuad * aInstTrim.zw;
  vec2 local = (content - aInstAnchor * aInstSize) * aInstScale;
  float c = aInstRotCS.x;
  float s = aInstRotCS.y;
  vec2 spun = vec2(local.x * c - local.y * s, local.x * s + local.y * c);
  // A shear (c past 1.005, which a swayed facing never reaches and every marker does: SKEW_C_MIN): x += s * y, y += ky * x,
  // t = (c - 1.5) / 0.49, ky = t / (1 - |t|) (DX-DECOSKEW: skewMarkerC).
  bool isShear = c > 1.005;
  float t = (c - 1.5) * 2.0408163;
  float ky = isShear ? t / (1.0 - abs(t)) : 0.0;
  vec2 sheared = vec2(local.x + local.y * s, local.y + local.x * ky);
  vec2 world = (isShear ? sheared : spun) + aInstXY;
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  vec3 clip = mvp * vec3(world, 1.0);
  gl_Position = vec4(clip.xy, aInstDepth, 1.0);
  vLocal = aQuad;
  // N-418: a frame the texture table marks additive (its second flags texel, where the table has one: the sorted halos'
  // _lightHalo) sends its alpha negative: the fragment shaders add its colour (alpha 0 out) and read its size as coverage.
  float weedAddSign = 1.0;
  if (tid >= 0 && tid < lutPerRow * lutSize.y && lutSize.x > 3 * lutPerRow + 1) {
    // Past 96 frames a row, each 96 has two flags texels of its own (textureLutLayout).
    int weedArow = tid % lutPerRow;
    int weedAg = weedArow / 96;
    int weedAs = weedArow - 96 * weedAg;
    {
      vec4 weedAf = texelFetch(uTexLut, ivec2(3 * lutPerRow + 2 * weedAg + 1, tid / lutPerRow), 0);
      int weedAc = weedAs / 24;
      float weedAv = weedAc == 0 ? weedAf.x : (weedAc == 1 ? weedAf.y : (weedAc == 2 ? weedAf.z : weedAf.w));
      if (((uint(weedAv) >> uint(weedAs - 24 * weedAc)) & 1u) != 0u) weedAddSign = -1.0;
    }
  }
  vColor = vec4(rgb, instA * uColor.a * weedAddSign);
  // N-640: the halos drawn after the particles (render/haloPass.js). uColor's rgb, which no sprite reads, picks the
  // instances: a mesh tinted HALO_TINT.SKIP draws none of the additive frames, one tinted HALO_TINT.ONLY only those.
  if (weedAddSign < 0.0 ? uColor.g < 0.5 * uColor.a : uColor.r < 0.5 * uColor.a) gl_Position = vec4(0.0, 0.0, -2.0, 1.0);
  vWorld = uTileWorld.w > 0.5 ? world * uTileWorld.z + uTileWorld.xy : world;
  vAtlasUV = aInstUV;
  vRepeat = weedRepeats(aInstTileInv, aInstPage);
  vPlace = weedPlace(vLocal, vWorld, aInstTileInv, aInstTileOff);
}
