#version 300 es
precision highp float;

// DX-GPUDECALS: a decal tile's texels (premultiplied) in its slot of the page (decalTile.vert.glsl). The page's texels
// run from its top-left corner, y down, as Pixi samples any render texture on either backend. The place in the slot is
// kept half a texel inside it, so the linear filter never takes a neighbouring slot's texels.
in vec2 vTileUv;
flat in vec2 vSlotCorner;
uniform highp sampler2D uTiles;
uniform vec4 uPage;  // the page's index, its slots a side, a slot's texels a side, the page's texels a side
uniform vec4 uColor; // the layer's colour, premultiplied: its alpha is the layer's
out vec4 finalColor;

void main() {
  vec2 inSlot = clamp(vTileUv * uPage.z, vec2(0.5), vec2(uPage.z - 0.5));
  finalColor = texture(uTiles, (vSlotCorner + inSlot) / uPage.w) * uColor;
}
