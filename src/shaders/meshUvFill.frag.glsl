#version 300 es
precision highp float;
in vec4 vColor;
in vec2 vLocal;
in vec2 vWorld;
in vec4 vAtlasUV;
in vec3 vTileInv;
in vec2 vTileOff;
in float vHasTex;
in vec2 vMeshUV;
uniform lowp sampler2DArray uTexture;
out vec4 finalColor;

vec2 weedUv() {
  return mix(vAtlasUV.xy, vAtlasUV.zw, vMeshUV);
}
// DX-ONEPATH step 5: on the frame's page (vTileInv.z, atlasPages.js).
vec3 weedAt() {
  return vec3(weedUv(), vTileInv.z);
}

void main() {
  if (vHasTex < 0.5) {
    if (vColor.a < 0.01) discard;
    finalColor = vec4(vColor.rgb * vColor.a, vColor.a);
    return;
  }
  vec4 t = texture(uTexture, weedAt());
  float a = t.a * vColor.a;
  if (a < 0.01) discard;
  finalColor = vec4(t.rgb * vColor.rgb * vColor.a, a);
}
