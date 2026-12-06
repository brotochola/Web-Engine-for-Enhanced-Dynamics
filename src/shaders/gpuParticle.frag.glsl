#version 300 es
precision highp float;
// GPU particles (gpuParticle.vert.glsl): the atlas frame, tinted, premultiplied, as instancedSprite.frag.glsl. The
// additive variant (src/render/shaderVariants.js) writes alpha 0.
in vec2 vLocal;
in vec4 vColor;
in vec4 vAtlasUV;
flat in float vPage;
uniform lowp sampler2DArray uTexture;
out vec4 finalColor;

void main() {
  vec4 t = texture(uTexture, vec3(mix(vAtlasUV.xy, vAtlasUV.zw, vLocal), vPage));
  finalColor = vec4(t.rgb * vColor.rgb * vColor.a, t.a * vColor.a);
}
