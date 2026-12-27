// river.wgsl: river.frag for WebGPU, line by line. The engine's prelude declares the uniforms (customUniforms), the picture
// (bed) and VertexOut (vWorld).

fn hash(q: vec2<f32>) -> f32 {
  var p = fract(q * vec2<f32>(0.1031, 0.1030));
  p = p + dot(p, p.yx + 33.33);
  return fract((p.x + p.y) * p.x);
}

fn noise(p: vec2<f32>) -> f32 {
  let i = floor(p);
  var f = p - i;
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2<f32>(1.0, 0.0)), f.x), mix(hash(i + vec2<f32>(0.0, 1.0)), hash(i + vec2<f32>(1.0, 1.0)), f.x), f.y);
}

fn cellAt(world: vec2<f32>) -> vec4<f32> {
  let p = world / customUniforms.uCell - 0.5;
  let i = vec2<i32>(floor(p));
  let f = p - floor(p);
  let most = vec2<i32>(textureDimensions(bed)) - 1;
  let o = vec2<i32>(0, 0);
  let a = textureLoad(bed, clamp(i, o, most), 0);
  let b = textureLoad(bed, clamp(i + vec2<i32>(1, 0), o, most), 0);
  let c = textureLoad(bed, clamp(i + vec2<i32>(0, 1), o, most), 0);
  let d = textureLoad(bed, clamp(i + vec2<i32>(1, 1), o, most), 0);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

fn carried(p: vec2<f32>, flow: vec2<f32>, grain: vec2<f32>, pace: f32) -> f32 {
  let t = customUniforms.uTime * pace;
  let a = fract(t);
  let b = fract(t + 0.5);
  let side = vec2<f32>(-flow.y, flow.x);
  let pa = p - flow * a * 90.0;
  let pb = p - flow * b * 90.0 + 57.0;
  let na = noise(vec2<f32>(dot(pa, flow), dot(pa, side)) * grain);
  let nb = noise(vec2<f32>(dot(pb, flow), dot(pb, side)) * grain);
  return mix(na, nb, abs(a * 2.0 - 1.0));
}

@fragment
fn mainFrag(in: VertexOut) -> @location(0) vec4<f32> {
  var cell = cellAt(in.vWorld);
  if (cell.r < 0.36) { discard; }
  let p = floor(in.vWorld * 0.5) * 2.0;
  cell = cellAt(p);
  let rough = (noise(p * 0.035) - 0.5) * 16.0 + (noise(p * 0.11) - 0.5) * 7.0;
  let inside = cell.r * 255.0 - 127.0 + rough;
  if (inside < -20.0) { discard; }
  let ford = cell.a;
  let flow = normalize(cell.gb * 2.0 - 1.0 + 1e-4);
  let waves = carried(p, flow, vec2<f32>(0.022, 0.075), 0.34);
  let small = carried(p + 31.0, flow, vec2<f32>(0.06, 0.16), 0.5);
  if (inside < 0.0) {
    let wet = smoothstep(-20.0, 0.0, inside);
    let earth = mix(vec3<f32>(0.42, 0.35, 0.20), vec3<f32>(0.50, 0.41, 0.25), noise(p * 0.2));
    let a = wet * wet * 0.92;
    return vec4<f32>(earth * (1.0 - 0.28 * wet) * a, a);
  }
  let deep = smoothstep(4.0, 58.0, inside) * (1.0 - 0.74 * ford);
  let step5 = floor((deep + (small - 0.5) * 0.12) * 6.0 + 0.5) / 6.0;
  let shallow = mix(vec3<f32>(0.44, 0.52, 0.38), vec3<f32>(0.58, 0.55, 0.38), ford);
  let middle = vec3<f32>(0.18, 0.42, 0.46);
  let bottom = vec3<f32>(0.09, 0.26, 0.36);
  var color = select(mix(middle, bottom, step5 * 2.0 - 1.0), mix(shallow, middle, step5 * 2.0), step5 < 0.5);
  color = color * (0.93 + 0.14 * floor(waves * 4.0) / 3.0);
  let crest = step(0.735 - 0.05 * ford, waves * 0.62 + small * 0.38);
  color = mix(color, vec3<f32>(0.62, 0.80, 0.82), crest * 0.55);
  let glint = step(0.86, small) * step(0.55, waves);
  color = mix(color, vec3<f32>(0.93, 0.98, 0.96), glint * 0.7);
  let pebble = step(0.80, noise(floor(p / 4.0) * 1.7)) * ford;
  color = mix(color, vec3<f32>(0.42, 0.39, 0.31), pebble * 0.45);
  let lap = inside + sin(customUniforms.uTime * 1.3 + p.x * 0.02 + p.y * 0.016) * 2.2;
  let foam = (1.0 - smoothstep(2.0, 9.0, lap)) * step(0.36, small + (1.0 - smoothstep(0.0, 4.0, lap)) * 0.3);
  color = mix(color, vec3<f32>(0.86, 0.91, 0.86), foam * 0.75);
  let a = mix(0.72, 0.97, smoothstep(0.0, 16.0, inside));
  return vec4<f32>(color * a, a);
}
