#version 300 es
// What the panel shows of the soil: a colour a plot (soilView.js), over the earth and under the plants.
precision highp float;
in vec2 vWorld;
out vec4 finalColor;
uniform sampler2D plots;
uniform float uShown;
uniform float uEdge;
uniform float uWide;
uniform float uTall;

void main() {
  vec2 at = (vWorld - uEdge) / vec2(uWide, uTall);
  vec2 size = vec2(textureSize(plots, 0));
  if (uShown < 0.5 || at.x < 0.0 || at.y < 0.0 || at.x >= size.x || at.y >= size.y) {
    finalColor = vec4(0.0);
    return;
  }
  finalColor = vec4(texelFetch(plots, ivec2(at), 0).rgb * 0.86, 0.86);
}
