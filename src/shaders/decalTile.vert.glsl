// DX-GPUDECALS: the decal tiles of one decal page in view, an instance a tile (src/render/pixi/decalPages.js). A tile's
// texels are its slot's in the page: slot s at column s % slotsPerSide, row s / slotsPerSide, a slot's texels a side.
in vec2 aPosition;  // the quad's corner, 0..1
in vec3 aTile;      // the tile's corner (world px) and its slot in the page

uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
uniform vec4 uPage;      // the page's index, its slots a side, a slot's texels a side, the page's texels a side
uniform float uTileSize; // a tile's side, world px

out vec2 vTileUv;
flat out vec2 vSlotCorner;

void main() {
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  vec3 clip = mvp * vec3(aTile.xy + aPosition * uTileSize, 1.0);
  gl_Position = vec4(clip.xy, 0.0, 1.0);
  vTileUv = aPosition;
  float row = floor((aTile.z + 0.5) / uPage.y);
  vSlotCorner = vec2(aTile.z - row * uPage.y, row) * uPage.z;
}
