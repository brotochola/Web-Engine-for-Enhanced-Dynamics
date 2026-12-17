#version 300 es
precision highp float;
// DX-GPUDECALS: a stamp's texel in a decal page, premultiplied, for blend ONE, ONE_MINUS_SRC_ALPHA (Pixi's 'normal'). The
// ring's stamps (decalStamp.vert.glsl) and the GPU particles' landings both draw with it, so its inputs are fixed:
// vUv the atlas uv, vPage the atlas page, vColor the tint and alpha, vMode 0 normal or 1 multiply, vPagePos and vSlot
// (x0, y0, x1, y1) in page texels. Only the slot's texels are kept: a stamp over a tile edge is an instance a tile.
//
// The atlas holds premultiplied texels (atlasPages.js). Normal is the texture over the floor at alpha a = t.a * alpha:
// (straight * tint * a, a). Multiply darkens by e, black over at e, as wasm/decalStamp.c did: e = t.a * (1 - luminance
// of the tinted colour) * alpha, the kernel's weights 77, 150, 29 of 256, and nothing under 2 of 255.
in vec2 vUv;
flat in float vPage;
in vec4 vColor;
flat in float vMode;
in vec2 vPagePos;
flat in vec4 vSlot;
uniform lowp sampler2DArray uTexture;
out vec4 finalColor;

void main() {
  // Sampled before any discard: the level of detail takes its derivatives from the whole quad.
  vec4 t = texture(uTexture, vec3(vUv, vPage));
  if (vPagePos.x < vSlot.x || vPagePos.y < vSlot.y || vPagePos.x >= vSlot.z || vPagePos.y >= vSlot.w) discard;
  float alpha = vColor.a;
  if (vMode > 0.5) {
    vec3 straight = t.a > 0.0 ? t.rgb / t.a : vec3(0.0);
    float luminance = dot(straight * vColor.rgb, vec3(77.0, 150.0, 29.0) / 256.0);
    float e = t.a * (1.0 - luminance) * alpha;
    if (e < 2.0 / 255.0) discard;
    finalColor = vec4(0.0, 0.0, 0.0, e);
    return;
  }
  finalColor = vec4(t.rgb * vColor.rgb * alpha, t.a * alpha);
}
