#version 300 es
precision highp float;
in vec2 vLocal;
in vec4 vColor;
in vec2 vWorld;
in vec4 vAtlasUV;
in vec3 vTileInv;
in vec2 vTileOff;
uniform lowp sampler2DArray uTexture;
out vec4 finalColor;

// #include weedUv.glsl

void main() {
  vec4 t = texture(uTexture, weedAt());
  // N-418: a negative alpha is an additive frame's: its colour added, alpha 0.
  float ia = abs(vColor.a);
  float a = vColor.a < 0.0 ? 0.0 : t.a * ia;
  finalColor = vec4(t.rgb * vColor.rgb * ia, a);
}
