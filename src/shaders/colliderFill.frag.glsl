#version 300 es
precision highp float;
in vec4 vColor;
in vec4 vAtlasUV;
in vec3 vRepeat;
in vec2 vPlace;
in float vHasTex;
uniform lowp sampler2DArray uTexture;
out vec4 finalColor;
// 2 to the renderer's mipmapBias (mipmapBias.js).
const float WEED_GRAD = 1.0;

// #include weedUv.glsl
// #include weedRepeat.glsl

void main() {
  if (vHasTex < 0.5) {
    if (vColor.a < 0.01) discard;
    finalColor = vec4(vColor.rgb * vColor.a, vColor.a);
    return;
  }
  vec4 t = weedRepeat(dFdx(vPlace) * WEED_GRAD, dFdy(vPlace) * WEED_GRAD);
  float a = t.a * vColor.a;
  if (a < 0.01) discard;
  finalColor = vec4(t.rgb * vColor.rgb * vColor.a, a);
}
