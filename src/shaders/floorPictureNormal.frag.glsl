#version 300 es
precision highp float;

// DX-FLOORNORMALS: a tiling or static layer's picture's relief for the floor normal target, over
// floorPictureNormal.vert.glsl: its normal page's texel (n · 0.5 + 0.5, x right, y up; linear, no mipmaps) where the
// picture is opaque (the page's alpha 0.5 or more), written opaque; nothing where it is not, so the floor under it keeps
// its own relief there.
in vec2 vUv;
uniform sampler2D uNormals;
out vec4 finalColor;

void main() {
  vec4 m = texture(uNormals, vUv);
  if (m.a < 0.5) discard;
  finalColor = vec4(m.rgb, 1.0);
}
