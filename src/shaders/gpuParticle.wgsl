// GPU particles (LAYER_KIND.PARTICLES), WebGPU: the same evaluation as gpuParticle.vert.glsl, from the particle's
// call and its index in it (src/util/gpuParticleLayout.js) and its age. They are read from storage buffers by
// instance_index: as instance attributes, their fetch bound the vertex stage on the GTX 1650 (E-570).
// #include pixiGroups.wgsl

struct GpuParticleUniforms {
  uGpuParticles: vec4<f32>, // x: now (ms on this ring's epoch), y: pixel snap, z: the camera's heightScaleY
  // Where height points at the camera: how much larger (x) and fainter (y) a px of it makes a particle. 0 elsewhere.
  // z: the floor's y scale, for the particles' lights (gpuParticleLights.js).
  uTowardsCamera: vec4<f32>,
  // DX-GPUDECALS: x: the last frame's now on this ring's epoch (prevNow), y: 1 with particle.decals on, z: the ring's
  // capacity - 1.
  uLanding: vec4<f32>,
}
@group(2) @binding(0) var uTexture: texture_2d_array<f32>;
@group(2) @binding(1) var uSampler: sampler;
@group(2) @binding(2) var uTexLut: texture_2d<f32>;
@group(2) @binding(3) var<uniform> uniforms: GpuParticleUniforms;
@group(2) @binding(4) var uAnimStart: texture_2d<f32>;

// GPU_RECIPE, a vec4 a name. The first five every live particle reads, and one that is not alive only the first.
struct GpuRecipe {
  when: vec4<u32>, // birth, seed, life, delay
  start: vec4<u32>, // x, y, their spans, the heading
  motion: vec4<u32>, // speed, turn, z, vz
  body: vec4<u32>, // drag, scale x, alpha, gravity
  look: vec4<u32>, // tint, tint max, eases and flags, frame 0 under HAS
  ends: vec4<u32>, // scale x to, scale y, scale y to, alpha to
  ground: vec4<u32>, // tint to, its max, the floor, the bounces' spans
  turns: vec4<u32>, // rotation, rotation to, spin, spin to
  ids: vec4<u32>, // frames 2-3, 4-5, 6-7, then frame 1
}
@group(2) @binding(5) var<storage, read> uWords: array<u32>; // the particles to draw: each its call's row over its index in it
@group(2) @binding(6) var<storage, read> uRecipes: array<GpuRecipe>; // a call's row
// DX-GPUBULLETS: the bullets' ends (GPU_ENDS), two words a bullet slot: its generation, its end.
@group(2) @binding(7) var<storage, read> uEnds: array<u32>;
// DX-GPUDECALS: where the particles that stay on the floor land (see gpuParticle.vert.glsl): a call row's first slot in
// the ring, and the landing table, a texel a slot, 2048 a row.
@group(2) @binding(8) var<storage, read> uLandingSlots: array<u32>;
@group(2) @binding(9) var uLandings: texture_2d<u32>;

struct VertexOut {
  @builtin(position) position: vec4<f32>,
  @location(0) vLocal: vec2<f32>,
  @location(1) vColor: vec4<f32>,
  @location(2) vAtlasUV: vec4<f32>,
  // DX-ONEPATH step 5: the frame's page of the atlas (atlasPages.js), over its trim x in the table.
  @location(3) @interpolate(flat) vPage: f32,
}

// GPU_RECIPE_HAS (its FRAMES is not read here: the count of frames, in the eases' bits, says as much)
const HAS_AIMED = 1u; const HAS_SCALE_X_TO = 2u; const HAS_SCALE_Y = 4u; const HAS_SCALE_Y_TO = 8u;
const HAS_ALPHA_TO = 16u;
const HAS_MORE = 30u; // those four: their fields are in `ends`
const HAS_TINT_TO = 32u; const HAS_BOUNCE_SPANS = 64u; const HAS_TURNS = 128u; const HAS_ROT_TO = 256u;
const HAS_SPIN_TO = 512u; const HAS_FRAME_PICK = 2048u; const HAS_LINE = 4096u; const HAS_FACE = 8192u;
const HAS_STREAK = 16384u; const HAS_ENDS = 32768u;
// GPU_DRAW: which of a particle's draws each number is
const DRAW_X = 0u; const DRAW_Y = 1u; const DRAW_SPEED = 2u; const DRAW_TURN = 3u; const DRAW_Z = 4u;
const DRAW_VZ = 5u; const DRAW_DRAG = 6u; const DRAW_LIFE = 7u; const DRAW_SCALE_X = 8u; const DRAW_ALPHA = 9u;
const DRAW_TINT = 10u; const DRAW_SCALE_X_TO = 11u; const DRAW_SCALE_Y = 12u; const DRAW_SCALE_Y_TO = 13u;
const DRAW_ALPHA_TO = 14u; const DRAW_TINT_TO = 15u; const DRAW_ROT = 16u; const DRAW_ROT_TO = 17u;
const DRAW_SPIN = 18u; const DRAW_SPIN_TO = 19u; const DRAW_DELAY = 20u; const DRAW_FRAME = 21u;
const DRAW_BOUNCES = 22u; const DRAW_BOUNCINESS = 23u; const DRAW_FRICTION = 24u;

// A particle's draws: see gpuParticle.vert.glsl.
fn stir(h: u32, shift: u32, factor: u32) -> u32 {
  return (h ^ (h >> shift)) * factor;
}

fn baseOf(seed: u32, index: u32) -> u32 {
  let h = stir(stir(seed ^ (index * 0x9E3779B9u), 16u, 0x85EBCA6Bu), 13u, 0xC2B2AE35u);
  return h ^ (h >> 16u);
}

fn draw(base: u32, k: u32) -> f32 {
  return f32(stir(base + k * 0x9E3779B9u, 15u, 0x85EBCA6Bu) >> 8u) / 16777216.0;
}

fn drawIn(base: u32, range: u32, k: u32) -> f32 {
  let r = unpack2x16float(range);
  return r.x + r.y * draw(base, k);
}

fn bouncesDrawn(base: u32, spans: u32) -> u32 {
  let bounces = u32(f32((spans >> 12u) & 15u) * draw(base, DRAW_BOUNCES) + 0.5);
  let bounciness = u32(f32((spans >> 24u) & 127u) * draw(base, DRAW_BOUNCINESS) + 0.5);
  let friction = u32(f32((spans >> 16u) & 127u) * draw(base, DRAW_FRICTION) + 0.5);
  return (bounces << 12u) | (friction << 16u) | (bounciness << 24u);
}

// E-570: an if chain, as the GLSL has it. As a switch it cost gpuGalaxy's draws on the Radeon (Vega, Ryzen 7 4800H)
// 9.8 -> 7.8 ns a particle (their vertex stage alone, zero-size quads, 9.19 -> 6.92), level on the GTX 1650.
fn easeOf(t: f32, id: u32) -> f32 {
  if (t <= 0.0) { return 0.0; }
  if (t >= 1.0) { return 1.0; }
  if (id == 0u) { return t; }
  if (id == 1u) { return t * t; }
  if (id == 2u) { return t * (2.0 - t); }
  if (id == 3u) { return select(-1.0 + (4.0 - 2.0 * t) * t, 2.0 * t * t, t < 0.5); }
  if (id == 4u) { return t * t * t; }
  if (id == 5u) { let c5 = t - 1.0; return c5 * c5 * c5 + 1.0; }
  if (id == 6u) {
    if (t < 0.5) { return 4.0 * t * t * t; }
    let c6 = 2.0 * t - 2.0;
    return (t - 1.0) * c6 * c6 + 1.0;
  }
  if (id == 7u) { return pow(2.0, 10.0 * (t - 1.0)); }
  if (id == 8u) { return 1.0 - pow(2.0, -10.0 * t); }
  if (id == 9u) {
    if (t < 0.5) { return 0.5 * pow(2.0, 20.0 * t - 10.0); }
    return 1.0 - 0.5 * pow(2.0, -20.0 * t + 10.0);
  }
  if (id == 10u) { return t * t * (2.70158 * t - 1.70158); }
  if (id == 11u) { let c11 = t - 1.0; return c11 * c11 * (2.70158 * c11 + 1.70158) + 1.0; }
  if (id == 12u) {
    let s12 = 1.70158 * 1.525;
    let h12 = t * 2.0;
    if (t < 0.5) { return 0.5 * (h12 * h12 * ((s12 + 1.0) * h12 - s12)); }
    let k12 = h12 - 2.0;
    return 0.5 * (k12 * k12 * ((s12 + 1.0) * k12 + s12) + 2.0);
  }
  if (id == 13u) {
    if (t < 1.0 / 2.75) { return 7.5625 * t * t; }
    if (t < 2.0 / 2.75) { let b1 = t - 1.5 / 2.75; return 7.5625 * b1 * b1 + 0.75; }
    if (t < 2.5 / 2.75) { let b2 = t - 2.25 / 2.75; return 7.5625 * b2 * b2 + 0.9375; }
    let b3 = t - 2.625 / 2.75;
    return 7.5625 * b3 * b3 + 0.984375;
  }
  return t;
}

fn travel(p0: f32, v0: f32, a: f32, d: f32, t: f32) -> f32 {
  if (d < 1e-5) { return p0 + v0 * t + a * (t * t + t) * 0.5; }
  let terminal = a / d;
  return p0 + terminal * t + (v0 - terminal) * (1.0 - exp(-d * t)) / d;
}

// The floor of a heighted particle: see gpuParticle.vert.glsl.
fn flightFrames(z0: f32, vz: f32, g: f32, d: f32) -> f32 {
  let dragged = d >= 1e-5;
  let rise = select(vz - 0.5 * g, vz, dragged);
  let under = rise * rise + 2.0 * g * z0;
  if (select(g <= 0.0, under < 0.0, rise < 0.0)) { return select(0.0, 1e9, z0 + rise - g > 0.0); }
  var n: f32;
  if (rise < 0.0) { n = 2.0 * z0 / (sqrt(under) - rise); } else { n = (rise + sqrt(under)) / g; }
  if (dragged) {
    let terminal = -g / d;
    let extra = vz - terminal;
    if (g > 0.0) {
      let line = (z0 + extra / d) / -terminal;
      n = select(max(n, line), min(n, line), extra > 0.0);
    }
    for (var k = 0; k < 4; k++) {
      let left = exp(-d * n);
      n -= (z0 + terminal * n + extra * (1.0 - left) / d) / min(terminal + extra * left, -1e-6);
    }
  }
  return ceil(n - 0.0001);
}

fn floorWalk(age: f32, height: f32, speed: f32, g: f32, d: f32, floorBits: u32) -> vec3<f32> {
  let bounces = (floorBits >> 12u) & 15u;
  let friction = f32((floorBits >> 16u) & 127u) / 100.0;
  let bounciness = f32((floorBits >> 24u) & 127u) / 100.0;
  let dragged = d >= 1e-5;
  let euler = select(g, 0.0, dragged);
  let weakest = max(2.0002 * g, 0.050005);
  var t = age;
  var z0 = height;
  var vz = speed;
  var run = 0.0;
  var ground = 1.0;
  for (var k = 0u; k <= bounces; k++) {
    let n = flightFrames(z0, vz, g, d);
    if (t < n) { return vec3<f32>(travel(run, ground, 0.0, d, t), max(travel(z0, vz, -g, d, t), 0.0), -1.0); }
    t -= n;
    var slowed = 1.0;
    var reach = n;
    if (dragged) {
      slowed = exp(-d * n);
      reach = (1.0 - slowed) / d;
    }
    run += ground * reach;
    let rebound = (g * reach + euler - vz * slowed) * bounciness;
    if (rebound <= weakest) { break; }
    ground *= friction * slowed;
    z0 = 0.0;
    vz = rebound + max(euler, 0.0);
  }
  return vec3<f32>(run, 0.0, t);
}

fn rgbOf(bits: u32) -> vec3<f32> {
  return vec3<f32>(f32((bits >> 16u) & 255u), f32((bits >> 8u) & 255u), f32(bits & 255u)) / 255.0;
}

@vertex
fn mainVert(
  @location(0) aQuad: vec2<f32>,
  @builtin(instance_index) instance: u32,
) -> VertexOut {
  var out: VertexOut;
  out.vLocal = aQuad;
  out.vColor = vec4<f32>(0.0);
  out.vAtlasUV = vec4<f32>(0.0);
  out.vPage = 0.0;
  let particle = uWords[instance];
  let call = particle >> 12u;
  let when = uRecipes[call].when;
  let base = baseOf(when.y, particle & 4095u);
  let birth = bitcast<f32>(when.x) + max(drawIn(base, when.w, DRAW_DELAY), 0.0) * 16.0;
  let life = drawIn(base, when.z, DRAW_LIFE) * 16.0; // endless: a half float's infinity
  var age = uniforms.uGpuParticles.x - birth;
  if (age < 0.0 || age >= life) {
    out.position = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }
  let start = uRecipes[call].start;
  let motion = uRecipes[call].motion;
  let body = uRecipes[call].body;
  let look = uRecipes[call].look;
  let bits = look.z;
  let has = look.w >> 16u;
  var lp = age / life;
  let t = age / 16.67;
  let heighted = (bits & 0x1000000u) != 0u;
  let d = drawIn(base, body.x, DRAW_DRAG);
  let g = bitcast<f32>(body.w);
  let spans = unpack2x16float(start.z);
  // The steps of the line it stands on, or its share of the two spans.
  var steps = vec2<f32>(f32((particle & 4095u) + 1u));
  if ((has & HAS_LINE) == 0u) { steps = vec2<f32>(draw(base, DRAW_X), draw(base, DRAW_Y)); }
  let x0 = bitcast<f32>(start.x) + spans.x * 16.0 * steps.x;
  let y0 = bitcast<f32>(start.y) + spans.y * 16.0 * steps.y;
  var vx = drawIn(base, motion.x, DRAW_SPEED);
  var vy = drawIn(base, motion.y, DRAW_TURN);
  var facing = unpack2x16float(start.w); // where HAS_FACE turns it
  if ((has & HAS_AIMED) != 0u) {
    // They are a speed, and a turn from the heading.
    let speed = vx;
    let turnCos = cos(vy);
    let turnSin = sin(vy);
    facing = vec2<f32>(facing.x * turnCos - facing.y * turnSin, facing.x * turnSin + facing.y * turnCos);
    vx = facing.x * speed;
    vy = facing.y * speed;
  } else if (facing.x == 0.0 && facing.y == 0.0) {
    facing = vec2<f32>(vx, vy);
  }
  // DX-GPUBULLETS: see gpuParticle.vert.glsl.
  var streak = 0.0;
  var head = t;
  if ((has & (HAS_STREAK | HAS_ENDS)) != 0u) {
    let streaks = uRecipes[call].turns; // streak ms, slot, vx, vy
    streak = bitcast<f32>(streaks.x);
    if ((has & HAS_ENDS) != 0u) {
      vx = bitcast<f32>(streaks.z);
      vy = bitcast<f32>(streaks.w);
      facing = vec2<f32>(vx, vy);
      var ended = life - streak;
      let told = streaks.y * 2u;
      let newer = bitcast<i32>(uEnds[told] - start.w);
      if (newer == 0) { ended = min(ended, bitcast<f32>(uEnds[told + 1u])); }
      if (newer > 0 || age - streak >= ended) {
        out.position = vec4<f32>(2.0, 2.0, 2.0, 1.0);
        return out;
      }
      head = min(age, ended) / 16.67;
    }
  }
  var x = travel(x0, vx, 0.0, d, head);
  var y = travel(y0, vy, select(g, 0.0, heighted), d, head);
  var z = 0.0;
  var z0 = 0.0;
  var vz = 0.0;
  var floorBits = 0u;
  var alphaLp = lp; // the life progress its alpha is at
  var lit = 1.0; // the share of its alpha a fade on the floor leaves
  if (heighted) {
    // DX-WORLD3D 1e: the height is Transform.z's, px of height, positive up (gravity takes from vz).
    z0 = max(drawIn(base, motion.z, DRAW_Z), 0.0); // born under the floor is born on it
    vz = drawIn(base, motion.w, DRAW_VZ);
    z = travel(z0, vz, -g, d, t);
    // It has been at the floor (one that gravity lifts, thrown down, may be above it again). A bullet has no floor.
    if ((has & HAS_ENDS) == 0u && (z <= 0.0 || (g < 0.0 && vz < 0.0))) {
      let ground = uRecipes[call].ground;
      floorBits = ground.z;
      if ((has & HAS_BOUNCE_SPANS) != 0u) { floorBits += bouncesDrawn(base, ground.w); }
      let walk = floorWalk(t, z0, vz, g, d, floorBits);
      x = x0 + vx * walk.x;
      y = y0 + vy * walk.x;
      z = walk.y;
      // It lands the frame after it came to rest. Then it is gone (despawnOnGroundContact); or lies still until the
      // frame whose window holds its landing stamps it (stayOnTheFloor: see gpuParticle.vert.glsl); or fades
      // (fadeOnTheFloor); or lies there.
      let landed = min(age, (t - walk.z + 1.0) * 16.67);
      var drawn = 1e9;
      if ((floorBits & 0x80000000u) != 0u) {
        drawn = 1.0;
      } else if ((floorBits & 0x800000u) != 0u) {
        drawn = select(1.0, 1e9, uniforms.uLanding.y > 0.5);
        if (walk.z >= 0.0) {
          age = landed; lp = age / life; alphaLp = lp;
          if (uniforms.uLanding.y > 0.5) {
            // Stamped by an earlier frame: its landing is at or before that frame's now, and the texel is its own.
            let landingSlot = (uLandingSlots[call] + (particle & 4095u)) & u32(uniforms.uLanding.z);
            let landing = textureLoad(uLandings, vec2<u32>(landingSlot & 2047u, landingSlot >> 11u), 0);
            if (landing.w == base && bitcast<f32>(landing.x) <= uniforms.uLanding.x) { drawn = 0.0; }
          }
        }
      } else if ((floorBits & 4095u) != 0u) {
        drawn = f32(floorBits & 4095u) * 16.0 / 16.67;
        if (walk.z >= 0.0) { alphaLp = landed / life; lit = 1.0 - walk.z / drawn; }
      }
      if (walk.z >= drawn) { out.position = vec4<f32>(2.0, 2.0, 2.0, 1.0); return out; }
    }
  }
  // Its tail: where it was `streak` ms ago, by the same flight (bounces and all).
  var tailX = x;
  var tailY = y;
  var tailZ = z;
  if (streak > 0.0) {
    let back = min(max(age - streak, 0.0) / 16.67, head);
    tailX = travel(x0, vx, 0.0, d, back);
    tailY = travel(y0, vy, select(g, 0.0, heighted), d, back);
    if (heighted) {
      tailZ = travel(z0, vz, -g, d, back);
      if ((has & HAS_ENDS) == 0u && (tailZ <= 0.0 || (g < 0.0 && vz < 0.0))) {
        let tailWalk = floorWalk(back, z0, vz, g, d, floorBits);
        tailX = x0 + vx * tailWalk.x;
        tailY = y0 + vy * tailWalk.x;
        tailZ = tailWalk.y;
      }
      tailZ = max(tailZ, 0.0);
    }
  }

  var sx = drawIn(base, body.y, DRAW_SCALE_X);
  var sy = sx;
  var alpha = drawIn(base, body.z, DRAW_ALPHA);
  if ((has & HAS_MORE) != 0u) {
    let ends = uRecipes[call].ends;
    if ((has & HAS_SCALE_X_TO) != 0u) { sx = mix(sx, drawIn(base, ends.x, DRAW_SCALE_X_TO), easeOf(lp, (bits >> 4u) & 15u)); }
    sy = sx;
    if ((has & HAS_SCALE_Y) != 0u) {
      sy = drawIn(base, ends.y, DRAW_SCALE_Y);
      if ((has & HAS_SCALE_Y_TO) != 0u) { sy = mix(sy, drawIn(base, ends.z, DRAW_SCALE_Y_TO), easeOf(lp, (bits >> 8u) & 15u)); }
    }
    if ((has & HAS_ALPHA_TO) != 0u) { alpha = mix(alpha, drawIn(base, ends.w, DRAW_ALPHA_TO), easeOf(alphaLp, bits & 15u)); }
  }
  alpha *= lit * (1.0 - min(z * uniforms.uTowardsCamera.y, 1.0));
  sx *= 1.0 + z * uniforms.uTowardsCamera.x;
  sy *= 1.0 + z * uniforms.uTowardsCamera.x;
  if ((bits & 0x2000000u) != 0u) { sx = -sx; }
  if ((bits & 0x4000000u) != 0u) { sy = -sy; }
  var rgb = mix(rgbOf(look.x), rgbOf(look.y), draw(base, DRAW_TINT));
  if ((has & HAS_TINT_TO) != 0u) {
    let tints = uRecipes[call].ground;
    rgb = mix(rgb, mix(rgbOf(tints.x), rgbOf(tints.y), draw(base, DRAW_TINT_TO)), easeOf(lp, (bits >> 12u) & 15u));
  }
  var angle = 0.0;
  if ((has & HAS_TURNS) != 0u) {
    let turns = uRecipes[call].turns;
    var spin = drawIn(base, turns.z, DRAW_SPIN);
    angle = drawIn(base, turns.x, DRAW_ROT);
    if ((has & HAS_ROT_TO) != 0u) { angle = mix(angle, drawIn(base, turns.y, DRAW_ROT_TO), easeOf(lp, (bits >> 16u) & 15u)); }
    if ((has & HAS_SPIN_TO) != 0u) { spin = mix(spin, drawIn(base, turns.w, DRAW_SPIN_TO), easeOf(lp, (bits >> 20u) & 15u)); }
    angle += spin * age;
  }
  var c = cos(angle);
  var s = sin(angle);
  if ((has & HAS_FACE) != 0u && (facing.x != 0.0 || facing.y != 0.0)) {
    facing = normalize(facing);
    c = facing.x * cos(angle) - facing.y * sin(angle);
    s = facing.y * cos(angle) + facing.x * sin(angle);
  }

  // Its frame: the first, or where it is through them in its life, or (HAS_FRAME_PICK) the one it drew.
  let frames = ((bits >> 27u) & 7u) + 1u;
  var through = lp;
  if ((has & HAS_FRAME_PICK) != 0u) { through = draw(base, DRAW_FRAME); }
  let f = min(u32(through * f32(frames)), frames - 1u);
  var anim = look.w & 65535u;
  if (f > 0u) {
    let ids = uRecipes[call].ids;
    var pair = ids.x;
    if (f >= 4u) { pair = ids.y; }
    if (f >= 6u) { pair = ids.z; }
    if (f == 1u) { anim = ids.w; } else { anim = select(pair & 65535u, pair >> 16u, (f & 1u) == 1u); }
  }
  // E-570: no signed division (WGSL guards each against 0 and -1), 7.8 -> 7.6 ns a particle on the Radeon: the anim
  // lookup is 64 a row (gpuParticleBatch.js GPU_ANIM_LUT_WIDTH), so a mask and a shift; the atlas lookup's row by one
  // unsigned division and its column from it.
  let animSize = textureDimensions(uAnimStart);
  var tid = -1;
  if (anim < animSize.x * animSize.y) {
    tid = i32(textureLoad(uAnimStart, vec2<u32>(anim & 63u, anim >> 6u), 0).r + 0.5);
  }
  let lutSize = textureDimensions(uTexLut);
  // N-111: lutPerRow textureIds a row, so no side of the LUT passes the device's limit (instancedSpriteBatch.js).
  let lutPerRow = select(lutSize.x / 3u, lutSize.x * 96u / 290u, lutSize.x > 290u);
  var size = vec2<f32>(0.0);
  var uv = vec4<f32>(0.0);
  var trim = vec4<f32>(0.0);
  if (tid >= 0 && u32(tid) < lutPerRow * lutSize.y) {
    let row = u32(tid) / lutPerRow;
    let lutAt = vec2<i32>(i32(3u * (u32(tid) - row * lutPerRow)), i32(row));
    let t0 = textureLoad(uTexLut, lutAt, 0);
    let t1 = textureLoad(uTexLut, lutAt + vec2<i32>(1, 0), 0);
    let t2 = textureLoad(uTexLut, lutAt + vec2<i32>(2, 0), 0);
    size = t0.xy;
    uv = vec4<f32>(t0.zw, t1.xy);
    out.vPage = floor(t1.z / 65536.0);
    trim = vec4<f32>(t1.z - out.vPage * 65536.0, t1.w, t2.xy);
  }

  var center = vec2<f32>(x, y - z * uniforms.uGpuParticles.z);
  if (uniforms.uGpuParticles.y > 0.5) { center = floor(center) + 0.5; }
  let content = trim.xy + aQuad * trim.zw;
  var local = (content - 0.5 * size) * vec2<f32>(sx, sy);
  if (streak > 0.0) {
    // The picture stretched from the tail (its left edge) to the head (its right), as thick as its height times its scale.
    let tail = vec2<f32>(tailX, tailY - tailZ * uniforms.uGpuParticles.z);
    let along = center - tail;
    let span = sqrt(dot(along, along));
    c = select(1.0, along.x / span, span > 0.0);
    s = select(0.0, along.y / span, span > 0.0);
    local.x = (content.x / max(size.x, 1e-6) - 0.5) * span;
    center = 0.5 * (center + tail);
  }
  let world = vec2<f32>(local.x * c - local.y * s, local.x * s + local.y * c) + center;
  let mvp = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix;
  let clip = mvp * vec3<f32>(world, 1.0);
  out.position = vec4<f32>(clip.xy, 0.0, 1.0);
  out.vColor = vec4<f32>(rgb, alpha * localUniforms.uColor.a); // the mesh's group alpha: the layer's
  out.vAtlasUV = uv;
  return out;
}

@fragment
fn mainFrag(in: VertexOut) -> @location(0) vec4<f32> {
  let t = textureSample(uTexture, uSampler, mix(in.vAtlasUV.xy, in.vAtlasUV.zw, in.vLocal), i32(in.vPage + 0.5));
  return vec4<f32>(t.rgb * in.vColor.rgb * in.vColor.a, t.a * in.vColor.a);
}

@fragment
fn mainFragAdd(in: VertexOut) -> @location(0) vec4<f32> {
  let t = textureSample(uTexture, uSampler, mix(in.vAtlasUV.xy, in.vAtlasUV.zw, in.vLocal), i32(in.vPage + 0.5));
  return vec4<f32>(t.rgb * in.vColor.rgb * in.vColor.a, 0.0);
}
