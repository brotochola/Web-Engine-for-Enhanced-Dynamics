// fog.wgsl: fog.frag for WebGPU, line by line. The engine's prelude declares the uniforms (customUniforms), the picture (shade)
// and VertexOut (vWorld).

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

fn darkness(world: vec2<f32>) -> f32 {
  let p = world / customUniforms.uCell;
  let i = floor(p);
  let f = p - i;
  var wx = vec3<f32>(0.5 * (1.0 - f.x) * (1.0 - f.x), 0.5 + f.x * (1.0 - f.x), 0.5 * f.x * f.x);
  var wy = vec3<f32>(0.5 * (1.0 - f.y) * (1.0 - f.y), 0.5 + f.y * (1.0 - f.y), 0.5 * f.y * f.y);
  let most = vec2<i32>(textureDimensions(shade)) - 1;
  var sum = 0.0;
  for (var r = 0; r < 3; r++) {
    for (var c = 0; c < 3; c++) {
      sum += textureLoad(shade, clamp(vec2<i32>(i) + vec2<i32>(c - 1, r - 1), vec2<i32>(0, 0), most), 0).r * wx[c] * wy[r];
    }
  }
  return sum;
}

@fragment
fn mainFrag(in: VertexOut) -> @location(0) vec4<f32> {
  let drift = vec2<f32>(customUniforms.uTime * 0.045, customUniforms.uTime * -0.03);
  let puff = vec2<f32>(noise(in.vWorld * 0.011 + drift), noise(in.vWorld * 0.011 - drift + 41.0)) - 0.5;
  let a = darkness(in.vWorld + puff * 70.0);
  if (a < 0.004) { discard; }
  let q = vec2<f32>(in.vWorld.x * 0.8 - in.vWorld.y * 0.6, in.vWorld.x * 0.6 + in.vWorld.y * 0.8);
  let r = vec2<f32>(in.vWorld.x * 0.45 + in.vWorld.y * 0.9, in.vWorld.y * 0.45 - in.vWorld.x * 0.9);
  let thick = noise(q * 0.0031 + drift * 0.6) * 0.65 + noise(r * 0.0074 - drift) * 0.35;
  let smoke = mix(vec3<f32>(0.024, 0.032, 0.046), vec3<f32>(0.046, 0.058, 0.080), thick);
  return vec4<f32>(smoke * a, a);
}
