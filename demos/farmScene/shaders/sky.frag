#version 300 es
// What falls from the sky, over everything: streaks of rain that end in a splash, or flakes of snow, on a world that stands still
// under them; and the light of a flash.
precision highp float;
in vec2 vWorld;
out vec4 finalColor;
uniform float uRain;
uniform float uSnow;
uniform float uTime;
uniform float uFlash;

float hash(vec2 p) {
  p = fract(p * vec2(0.1031, 0.1030));
  p += dot(p, p.yx + 33.33);
  return fract((p.x + p.y) * p.x);
}

/** One sheet of drops: `wide` px between two, `quick` px a second. */
float drops(vec2 w, float wide, float quick, float share) {
  w.x += w.y * 0.16;
  float column = floor(w.x / wide);
  float v = w.y / 150.0 - uTime * quick / 150.0 + hash(vec2(column, 3.0)) * 17.0;
  float k = floor(v);
  float f = fract(v);
  float there = step(hash(vec2(column, k)), share);
  float line = step(abs(fract(w.x / wide) - 0.5) * wide, 0.65);
  return there * line * smoothstep(0.80, 0.96, f) * step(f, 0.985);
}

/** Rings where a drop has just fallen. */
float splash(vec2 w) {
  vec2 c = floor(w / 26.0);
  float beat = uTime * 2.6 + hash(c) * 9.0;
  float t = fract(beat);
  vec2 at = (vec2(hash(c + floor(beat)), hash(c + 7.0 + floor(beat))) * 0.6 + 0.2) * 26.0;
  vec2 d = (mod(w, 26.0) - at) * vec2(1.0, 1.9);
  float r = length(d);
  return step(hash(c + floor(beat) * 1.7), uRain * 0.55) * step(abs(r - t * 6.0), 0.8) * (1.0 - t);
}

float flakes(vec2 w, float wide, float quick, float share) {
  w.x += sin(w.y / 60.0 + uTime * 0.7) * 9.0;
  w.y -= uTime * quick;
  vec2 c = floor(w / wide);
  vec2 at = vec2(hash(c), hash(c + 5.0)) * 0.7 + 0.15;
  vec2 d = abs(fract(w / wide) - at) * wide;
  return step(hash(c + 9.0), share) * step(max(d.x, d.y), 1.0 + hash(c + 2.0));
}

void main() {
  vec4 col = vec4(0.0);
  if (uRain > 0.01) {
    vec2 w = floor(vWorld / 1.5) * 1.5;
    float a = drops(w, 9.0, 620.0, uRain * 0.35) * 0.5 + drops(w + 40.0, 13.0, 760.0, uRain * 0.3) * 0.42;
    a = max(a, splash(w) * 0.5);
    float grey = uRain * 0.2;
    col = vec4(mix(vec3(0.10, 0.14, 0.22) * grey, vec3(0.78, 0.86, 0.95) * a + vec3(0.10, 0.14, 0.22) * grey * (1.0 - a), 1.0), max(a, grey));
  }
  if (uSnow > 0.01) {
    vec2 w = floor(vWorld / 1.5) * 1.5;
    float a = max(flakes(w, 22.0, 34.0, uSnow * 0.6), flakes(w + 31.0, 33.0, 52.0, uSnow * 0.7)) * 0.95;
    col = vec4(vec3(0.96, 0.98, 1.0) * a, a);
  }
  if (uFlash > 0.0) col = mix(col, vec4(1.0), uFlash * uFlash * 0.55);
  finalColor = col;
}
