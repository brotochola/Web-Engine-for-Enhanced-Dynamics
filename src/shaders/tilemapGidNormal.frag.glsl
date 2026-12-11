#version 300 es
precision highp float;
precision highp int;

// DX-FLOORNORMALS: a tilemap page's relief for the floor normal target (src/render/floorNormals.js), over
// tilemapGid.vert.glsl. tilemapGid.frag.glsl's walk of each tile's stack, front to back: the first layer whose texel is
// opaque there (alpha 0.5 or more, its opacity included) is what the pixel shows, and its normal is the tileset's normal
// page at that texel (n · 0.5 + 0.5, x right, y up), turned by the cell's flips as its picture is. No opaque layer:
// nothing is written. The page holds no normal there (alpha under 0.5): flat.
in vec2 vPageUv;
uniform vec2 uTileSize;
uniform vec2 uPageOrigin;
uniform vec2 uPageSize;
uniform float uFirstGid;
uniform float uColumns;
uniform vec2 uAtlasSize;
uniform float uStackDepth;
uniform vec4 uOpacityLo;
uniform vec4 uOpacityHi;
uniform sampler2D uGid;
uniform sampler2D uTileset;
uniform sampler2D uTileNormals;
out vec4 finalColor;

uint unpackGid(vec4 c) {
  uint r = uint(round(c.r * 255.0));
  uint g = uint(round(c.g * 255.0));
  uint b = uint(round(c.b * 255.0));
  uint a = uint(round(c.a * 255.0));
  return r | (g << 8u) | (b << 16u) | (a << 24u);
}

void main() {
  vec2 tileSize = uTileSize;
  if (tileSize.x <= 0.0 || tileSize.y <= 0.0) discard;
  vec2 pageSize = uPageSize;
  if (pageSize.x <= 0.0 || pageSize.y <= 0.0) discard;
  int columns = int(uColumns);
  if (columns <= 0) discard;

  vec2 tileF = vPageUv * pageSize + 1e-5;
  ivec2 local = ivec2(floor(tileF));
  ivec2 page = ivec2(pageSize);
  if (local.x < 0 || local.y < 0 || local.x >= page.x || local.y >= page.y) discard;
  vec2 tileUv = fract(tileF);
  int firstGid = int(uFirstGid);
  int depth = int(uStackDepth);

  for (int s = 0; s < 8; s++) {
    if (s >= depth) break;
    uint raw = unpackGid(texelFetch(uGid, ivec2(local.x, local.y + s * page.y), 0));
    // The tile's stack ends.
    if (raw == 0u) break;
    int l = int((raw >> 26u) & 7u);
    int tileId = int(raw & 0x03ffffffu) - firstGid;
    if (tileId < 0) continue;

    vec2 localUv = tileUv;
    if ((raw & 0x20000000u) != 0u) localUv = localUv.yx;
    if ((raw & 0x80000000u) != 0u) localUv.x = 1.0 - localUv.x;
    if ((raw & 0x40000000u) != 0u) localUv.y = 1.0 - localUv.y;

    int col = tileId % columns;
    int row = tileId / columns;
    vec2 atlasPx = vec2(float(col), float(row)) * tileSize + vec2(0.5) + localUv * (tileSize - vec2(1.0));
    vec2 atlasUv = atlasPx / uAtlasSize;
    // Level 0: neither picture has mipmaps, and a sample in a loop that leaves early has no derivatives to choose one.
    float a = textureLod(uTileset, atlasUv, 0.0).a * (l < 4 ? uOpacityLo[l] : uOpacityHi[l - 4]);
    if (a < 0.5) continue;
    vec4 m = textureLod(uTileNormals, atlasUv, 0.0);
    if (m.a < 0.5) {
      finalColor = vec4(0.5, 0.5, 1.0, 1.0);
      return;
    }
    // The picture's gradient at the cell is the tile's taken through V, then H, then D
    // (tests/reference/shaderReads.mjs tileNormalInCell): with y down (1 - g), a flip is 1 - its component and D swaps them.
    vec2 n = vec2(m.r, 1.0 - m.g);
    if ((raw & 0x40000000u) != 0u) n.y = 1.0 - n.y;
    if ((raw & 0x80000000u) != 0u) n.x = 1.0 - n.x;
    if ((raw & 0x20000000u) != 0u) n = n.yx;
    finalColor = vec4(n.x, 1.0 - n.y, m.b, 1.0);
    return;
  }
  discard;
}
