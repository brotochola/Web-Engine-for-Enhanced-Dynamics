// The land seen from above, from its four bytes a cell (land.js): r height, g wet, b warm, a fertile. As land.frag.
const CELL: f32 = 16.0;
const SEA: f32 = 96.0 / 255.0;
const ROCK: f32 = 196.0 / 255.0;

fn landHash(p: vec2<f32>) -> f32 {
  return fract(sin(dot(p, vec2<f32>(12.9898, 78.233))) * 43758.5453);
}

fn landCell(p: vec2<i32>) -> vec4<f32> {
  let most = i32(customUniforms.uSide) - 1;
  return textureLoad(land, clamp(p, vec2<i32>(0), vec2<i32>(most)), 0);
}

@fragment
fn mainFrag(in: VertexOut) -> @location(0) vec4<f32> {
  let g = in.vWorld / CELL - 0.5;
  let c = vec2<i32>(floor(g));
  let f = fract(g);
  let top = mix(landCell(c), landCell(c + vec2<i32>(1, 0)), f.x);
  let bottom = mix(landCell(c + vec2<i32>(0, 1)), landCell(c + vec2<i32>(1, 1)), f.x);
  let t = mix(top, bottom, f.y);
  let h = t.r;
  var col: vec3<f32>;
  if (h < SEA) {
    let deep = clamp((SEA - h) / SEA * 2.2, 0.0, 1.0);
    col = mix(vec3<f32>(0.20, 0.46, 0.53), vec3<f32>(0.06, 0.17, 0.30), sqrt(deep));
  } else {
    let dry = mix(vec3<f32>(0.50, 0.49, 0.44), vec3<f32>(0.73, 0.63, 0.43), t.b);
    let green = mix(vec3<f32>(0.33, 0.42, 0.33), vec3<f32>(0.30, 0.42, 0.20), t.b);
    col = mix(dry, green, smoothstep(0.02, 0.6, t.a));
    col = mix(vec3<f32>(0.80, 0.73, 0.55), col, smoothstep(SEA, SEA + 0.02, h));
    col = mix(col, vec3<f32>(0.40, 0.38, 0.37), smoothstep(ROCK - 0.05, ROCK, h));
    col = mix(col, vec3<f32>(0.90, 0.92, 0.95), smoothstep(ROCK + 0.07, ROCK + 0.13, h));
  }
  col = col * (0.97 + 0.06 * landHash(floor(in.vWorld / 4.0)));
  return vec4<f32>(col, 1.0);
}
