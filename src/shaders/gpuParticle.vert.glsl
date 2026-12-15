// GPU particles (LAYER_KIND.PARTICLES): every frame each particle is computed from its emit call's recipe, its
// index in the call and its age; nothing is uploaded but new calls. src/util/gpuParticleLayout.js lays the recipe out.
// Its numbers are drawn as in src/util/gpuParticleRecord.js and moved as in tests/reference/gpuParticleEval.mjs:
// tests/node/gpuParticleRecord.test.js runs this text against both.
in vec2 aQuad;      // corner, 0..1

uniform highp usampler2D uWords;   // the particles to draw: each its call's row over its index in the call
uniform highp usampler2D uRecipes; // a call's row: nine texels (GPU_RECIPE)
// DX-GPUBULLETS: the bullets' ends (GPU_ENDS), two texels a bullet slot (its generation, its end), 1024 slots a row.
uniform highp usampler2D uEnds;

uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
uniform vec4 uColor;          // the mesh's group color, premultiplied: its alpha is the layer's
uniform highp sampler2D uTexLut;
uniform highp sampler2D uAnimStart;
uniform vec4 uGpuParticles; // x: now (ms on this ring's epoch), y: pixel snap, z: the camera's heightScaleY
// Where height points at the camera: how much larger (x) and fainter (y) a px of it makes a particle. 0 elsewhere.
// z: the floor's y scale, for the particles' lights (gpuParticleLights.js).
uniform vec4 uTowardsCamera;
// DX-GPUDECALS: where the particles that stay on the floor land (gpuParticleLayout.js GPU_LANDING_TABLE): a call row's
// first slot in the ring, 1024 rows a texture row, and a texel a slot, 2048 a row (gpuParticleLandings.js writes it).
uniform highp usampler2D uLandingSlots;
uniform highp usampler2D uLandings;
// x: the last frame's now on this ring's epoch (prevNow), y: 1 with particle.decals on, z: the ring's capacity - 1.
uniform vec4 uLanding;

out vec2 vLocal;
out vec4 vColor;
out vec4 vAtlasUV;
// DX-ONEPATH step 5: the frame's page of the atlas (atlasPages.js), over its trim x in the table.
flat out float vPage;

// GPU_RECIPE_HAS (its FRAMES is not read here: the count of frames, in the eases' bits, says as much)
const uint HAS_AIMED = 1u, HAS_SCALE_X_TO = 2u, HAS_SCALE_Y = 4u, HAS_SCALE_Y_TO = 8u, HAS_ALPHA_TO = 16u;
const uint HAS_MORE = 30u; // those four: their fields are in the sixth texel
const uint HAS_TINT_TO = 32u, HAS_BOUNCE_SPANS = 64u, HAS_TURNS = 128u, HAS_ROT_TO = 256u, HAS_SPIN_TO = 512u;
const uint HAS_FRAME_PICK = 2048u, HAS_LINE = 4096u, HAS_FACE = 8192u, HAS_STREAK = 16384u, HAS_ENDS = 32768u;
// GPU_DRAW: which of a particle's draws each number is
const uint DRAW_X = 0u, DRAW_Y = 1u, DRAW_SPEED = 2u, DRAW_TURN = 3u, DRAW_Z = 4u, DRAW_VZ = 5u, DRAW_DRAG = 6u;
const uint DRAW_LIFE = 7u, DRAW_SCALE_X = 8u, DRAW_ALPHA = 9u, DRAW_TINT = 10u, DRAW_SCALE_X_TO = 11u;
const uint DRAW_SCALE_Y = 12u, DRAW_SCALE_Y_TO = 13u, DRAW_ALPHA_TO = 14u, DRAW_TINT_TO = 15u, DRAW_ROT = 16u;
const uint DRAW_ROT_TO = 17u, DRAW_SPIN = 18u, DRAW_SPIN_TO = 19u, DRAW_DELAY = 20u, DRAW_FRAME = 21u;
const uint DRAW_BOUNCES = 22u, DRAW_BOUNCINESS = 23u, DRAW_FRICTION = 24u;

uint stir(uint h, uint shift, uint factor) {
  return (h ^ (h >> shift)) * factor;
}

// What a particle's draws start from: its call's seed and its index, through murmur3's finalizer.
uint baseOf(uint seed, uint index) {
  uint h = stir(stir(seed ^ (index * 0x9E3779B9u), 16u, 0x85EBCA6Bu), 13u, 0xC2B2AE35u);
  return h ^ (h >> 16u);
}

// The particle's draw k, 0 to 1: 24 bits, what a float holds.
float draw(uint base, uint k) {
  return float(stir(base + k * 0x9E3779B9u, 15u, 0x85EBCA6Bu) >> 8u) / 16777216.0;
}

// Its draw k in a range, whose low end and span are two half floats.
float drawIn(uint base, uint range, uint k) {
  vec2 r = unpackHalf2x16(range);
  return r.x + r.y * draw(base, k);
}

// What its draws add to the call's floor bits: a number up to each of the three in `spans`, at the same shifts.
uint bouncesDrawn(uint base, uint spans) {
  uint bounces = uint(float((spans >> 12u) & 15u) * draw(base, DRAW_BOUNCES) + 0.5);
  uint bounciness = uint(float((spans >> 24u) & 127u) * draw(base, DRAW_BOUNCINESS) + 0.5);
  uint friction = uint(float((spans >> 16u) & 127u) * draw(base, DRAW_FRICTION) + 0.5);
  return (bounces << 12u) | (friction << 16u) | (bounciness << 24u);
}

float easeOf(float t, uint id) {
  if (t <= 0.0) return 0.0;
  if (t >= 1.0) return 1.0;
  if (id == 0u) return t;
  if (id == 1u) return t * t;
  if (id == 2u) return t * (2.0 - t);
  if (id == 3u) return t < 0.5 ? 2.0 * t * t : -1.0 + (4.0 - 2.0 * t) * t;
  if (id == 4u) return t * t * t;
  if (id == 5u) { float u = t - 1.0; return u * u * u + 1.0; }
  if (id == 6u) {
    if (t < 0.5) return 4.0 * t * t * t;
    float u = 2.0 * t - 2.0;
    return (t - 1.0) * u * u + 1.0;
  }
  if (id == 7u) return pow(2.0, 10.0 * (t - 1.0));
  if (id == 8u) return 1.0 - pow(2.0, -10.0 * t);
  if (id == 9u) return t < 0.5 ? 0.5 * pow(2.0, 20.0 * t - 10.0) : 1.0 - 0.5 * pow(2.0, -20.0 * t + 10.0);
  if (id == 10u) { float s = 1.70158; return t * t * ((s + 1.0) * t - s); }
  if (id == 11u) { float s = 1.70158; float u = t - 1.0; return u * u * ((s + 1.0) * u + s) + 1.0; }
  if (id == 12u) {
    float s = 1.70158 * 1.525;
    if (t < 0.5) { float u = t * 2.0; return 0.5 * (u * u * ((s + 1.0) * u - s)); }
    float u = t * 2.0 - 2.0;
    return 0.5 * (u * u * ((s + 1.0) * u + s) + 2.0);
  }
  if (id == 13u) {
    float n1 = 7.5625;
    float d1 = 2.75;
    if (t < 1.0 / d1) return n1 * t * t;
    if (t < 2.0 / d1) { float u = t - 1.5 / d1; return n1 * u * u + 0.75; }
    if (t < 2.5 / d1) { float u = t - 2.25 / d1; return n1 * u * u + 0.9375; }
    float u = t - 2.625 / d1;
    return n1 * u * u + 0.984375;
  }
  return t;
}

// Position after t frames with acceleration a and drag d per frame (semi-implicit Euler's closed form without drag).
float travel(float p0, float v0, float a, float d, float t) {
  if (d < 1e-5) return p0 + v0 * t + a * (t * t + t) * 0.5;
  float terminal = a / d;
  return p0 + terminal * t + (v0 - terminal) * (1.0 - exp(-d * t)) / d;
}

// The floor of a heighted particle, from its birth and its age: the numbers are gpuParticleLayout.js GPU_FLOOR and
// GPU_FLIGHT, and the landing pass (gpuParticleLandings.js) walks the same flights to where each one stays.
//
// The whole frames a flight takes from height z0 at speed vz to the floor; 1e9: it does not come down. Without drag,
// the root of travel(); with it, Newton from the sooner of two bounds: the flight without drag, and the line it falls
// along in the end (4 steps: within 2e-5 frames, 5e-3 in float32). Whole: a flight is stepped, and the count of frames makes
// the speed it lands at. An end on a whole frame is that frame, whichever way a float rounds it.
float flightFrames(float z0, float vz, float g, float d) {
  bool dragged = d >= 1e-5;
  float rise = dragged ? vz : vz - 0.5 * g;
  float under = rise * rise + 2.0 * g * z0;
  if (rise < 0.0 ? under < 0.0 : g <= 0.0) return z0 + rise - g > 0.0 ? 1e9 : 0.0; // 0: still, on the floor
  float n = rise < 0.0 ? 2.0 * z0 / (sqrt(under) - rise) : (rise + sqrt(under)) / g;
  if (dragged) {
    float terminal = -g / d;
    float extra = vz - terminal;
    if (g > 0.0) {
      float line = (z0 + extra / d) / -terminal;
      n = extra > 0.0 ? min(n, line) : max(n, line);
    }
    for (int k = 0; k < 4; k++) {
      float left = exp(-d * n);
      n -= (z0 + terminal * n + extra * (1.0 - left) / d) / min(terminal + extra * left, -1e-6);
    }
  }
  return ceil(n - 0.0001);
}

// A particle t frames old that has been at the floor, flight by flight (one, and one a bounce): the frames of ground
// travel it has made at the speed it was born with, its height, and the frames since it came to rest (-1: it is in a
// bounce).
vec3 floorWalk(float t, float z0, float vz, float g, float d, uint floorBits) {
  uint bounces = (floorBits >> 12u) & 15u;
  float friction = float((floorBits >> 16u) & 127u) / 100.0;
  float bounciness = float((floorBits >> 24u) & 127u) / 100.0;
  float euler = d < 1e-5 ? g : 0.0; // a frame takes gravity from vz before it moves; a dragged flight is exact
  float weakest = max(2.0002 * g, 0.050005);
  float run = 0.0;
  float ground = 1.0; // the share of its ground speed it has left
  for (uint k = 0u; k <= bounces; k++) {
    float n = flightFrames(z0, vz, g, d);
    if (t < n) return vec3(travel(run, ground, 0.0, d, t), max(travel(z0, vz, -g, d, t), 0.0), -1.0);
    t -= n;
    float slowed = d < 1e-5 ? 1.0 : exp(-d * n);
    float reach = d < 1e-5 ? n : (1.0 - slowed) / d;
    run += ground * reach;
    float rebound = (g * reach + euler - vz * slowed) * bounciness;
    if (rebound <= weakest) break;
    ground *= friction * slowed;
    z0 = 0.0;
    vz = rebound + max(euler, 0.0);
  }
  return vec3(run, 0.0, t);
}

vec3 rgbOf(uint bits) {
  return vec3(float((bits >> 16u) & 255u), float((bits >> 8u) & 255u), float(bits & 255u)) / 255.0;
}

void main() {
  vLocal = aQuad;
  vColor = vec4(0.0);
  vAtlasUV = vec4(0.0);
  vPage = 0.0;
  uint particle = texelFetch(uWords, ivec2(gl_InstanceID & 1023, gl_InstanceID >> 10), 0).r;
  int call = int(particle >> 12u);
  ivec2 recipe = ivec2((call & 127) * 9, call >> 7);
  // One texel says whether it is alive: a window holds many that are not born yet, or gone.
  uvec4 when = texelFetch(uRecipes, recipe, 0); // birth, seed, life, delay
  uint base = baseOf(when.y, particle & 4095u);
  float birth = uintBitsToFloat(when.x) + max(drawIn(base, when.w, DRAW_DELAY), 0.0) * 16.0;
  float life = drawIn(base, when.z, DRAW_LIFE) * 16.0; // endless: a half float's infinity
  float age = uGpuParticles.x - birth;
  if (age < 0.0 || age >= life) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // unborn or dead: outside clip space, no fragments
    return;
  }
  uvec4 start = texelFetch(uRecipes, recipe + ivec2(1, 0), 0); // x, y, their spans, the heading
  uvec4 motion = texelFetch(uRecipes, recipe + ivec2(2, 0), 0); // speed, turn, z, vz
  uvec4 body = texelFetch(uRecipes, recipe + ivec2(3, 0), 0); // drag, scale x, alpha, gravity
  uvec4 look = texelFetch(uRecipes, recipe + ivec2(4, 0), 0); // tint, tint max, eases and flags, frame 0 under HAS
  uint bits = look.z;
  uint has = look.w >> 16u;
  float lp = age / life;
  float t = age / 16.67;
  bool heighted = (bits & 0x1000000u) != 0u;
  float d = drawIn(base, body.x, DRAW_DRAG);
  float g = uintBitsToFloat(body.w);
  vec2 spans = unpackHalf2x16(start.z);
  // The steps of the line it stands on, or its share of the two spans.
  vec2 steps = vec2(float((particle & 4095u) + 1u));
  if ((has & HAS_LINE) == 0u) steps = vec2(draw(base, DRAW_X), draw(base, DRAW_Y));
  float x0 = uintBitsToFloat(start.x) + spans.x * 16.0 * steps.x;
  float y0 = uintBitsToFloat(start.y) + spans.y * 16.0 * steps.y;
  float vx = drawIn(base, motion.x, DRAW_SPEED);
  float vy = drawIn(base, motion.y, DRAW_TURN);
  vec2 facing = unpackHalf2x16(start.w); // where HAS_FACE turns it
  if ((has & HAS_AIMED) != 0u) {
    // They are a speed, and a turn from the heading.
    float speed = vx;
    float turnCos = cos(vy);
    float turnSin = sin(vy);
    facing = vec2(facing.x * turnCos - facing.y * turnSin, facing.x * turnSin + facing.y * turnCos);
    vx = facing.x * speed;
    vy = facing.y * speed;
  } else if (facing.x == 0.0 && facing.y == 0.0) {
    facing = vec2(vx, vy);
  }
  // DX-GPUBULLETS: a streak's words (GPU_STREAK). A bullet (HAS_ENDS) flies straight at its own float velocity, and its
  // head stops where the particle worker says it ended (GPU_ENDS); its tail drains into it after.
  float streak = 0.0; // ms of flight from its tail to its head
  float head = t; // the frames of flight its head is at
  if ((has & (HAS_STREAK | HAS_ENDS)) != 0u) {
    uvec4 streaks = texelFetch(uRecipes, recipe + ivec2(7, 0), 0); // streak ms, slot, vx, vy
    streak = uintBitsToFloat(streaks.x);
    if ((has & HAS_ENDS) != 0u) {
      vx = uintBitsToFloat(streaks.z);
      vy = uintBitsToFloat(streaks.w);
      facing = vec2(vx, vy); // where one of no streak faces (HAS_FACE)
      float ended = life - streak; // its lifespan
      ivec2 told = ivec2(int(streaks.y & 1023u) * 2, int(streaks.y >> 10u));
      int newer = int(texelFetch(uEnds, told, 0).r - start.w);
      if (newer == 0) ended = min(ended, uintBitsToFloat(texelFetch(uEnds, ivec2(told.x + 1, told.y), 0).r));
      // Its slot was shot again (it is over), or its tail has reached its head.
      if (newer > 0 || age - streak >= ended) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
      }
      head = min(age, ended) / 16.67;
    }
  }
  float x = travel(x0, vx, 0.0, d, head);
  float y = travel(y0, vy, heighted ? 0.0 : g, d, head);
  float z = 0.0;
  float z0 = 0.0;
  float vz = 0.0;
  uint floorBits = 0u;
  float alphaLp = lp; // the life progress its alpha is at
  float lit = 1.0; // the share of its alpha a fade on the floor leaves
  if (heighted) {
    // DX-WORLD3D 1e: the height is Transform.z's, px of height, positive up (gravity takes from vz).
    z0 = max(drawIn(base, motion.z, DRAW_Z), 0.0); // born under the floor is born on it
    vz = drawIn(base, motion.w, DRAW_VZ);
    z = travel(z0, vz, -g, d, t);
    // It has been at the floor (one that gravity lifts, thrown down, may be above it again). A bullet has no floor.
    if ((has & HAS_ENDS) == 0u && (z <= 0.0 || (g < 0.0 && vz < 0.0))) {
      uvec4 ground = texelFetch(uRecipes, recipe + ivec2(6, 0), 0); // the tint's two, the floor, the bounces' spans
      floorBits = ground.z;
      if ((has & HAS_BOUNCE_SPANS) != 0u) floorBits += bouncesDrawn(base, ground.w);
      vec3 walk = floorWalk(t, z0, vz, g, d, floorBits);
      x = x0 + vx * walk.x;
      y = y0 + vy * walk.x;
      z = walk.y;
      // It lands the frame after it came to rest. Then it is gone (despawnOnGroundContact); or lies still until the
      // frame whose window holds its landing stamps it into the floor, and is gone from the next one on (stayOnTheFloor,
      // gpuParticleLandings.js; with particle.decals off it is gone as one that despawns); or fades (fadeOnTheFloor); or
      // lies there.
      float landed = min(age, (t - walk.z + 1.0) * 16.67);
      float drawn = 1e9;
      if ((floorBits & 0x80000000u) != 0u) {
        drawn = 1.0;
      } else if ((floorBits & 0x800000u) != 0u) {
        drawn = uLanding.y > 0.5 ? 1e9 : 1.0;
        if (walk.z >= 0.0) {
          age = landed; lp = age / life; alphaLp = lp;
          if (uLanding.y > 0.5) {
            // Stamped by an earlier frame: its landing is at or before that frame's now, and the texel is its own.
            uint landingSlot = (texelFetch(uLandingSlots, ivec2(call & 1023, call >> 10), 0).r + (particle & 4095u)) & uint(uLanding.z);
            uvec4 landing = texelFetch(uLandings, ivec2(landingSlot & 2047u, landingSlot >> 11u), 0);
            if (landing.w == base && uintBitsToFloat(landing.x) <= uLanding.x) drawn = 0.0;
          }
        }
      } else if ((floorBits & 4095u) != 0u) {
        drawn = float(floorBits & 4095u) * 16.0 / 16.67;
        if (walk.z >= 0.0) { alphaLp = landed / life; lit = 1.0 - walk.z / drawn; }
      }
      if (walk.z >= drawn) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
    }
  }
  // Its tail: where it was `streak` ms ago, by the same flight (bounces and all). A streak that stops shrinks to nothing.
  float tailX = x;
  float tailY = y;
  float tailZ = z;
  if (streak > 0.0) {
    float back = min(max(age - streak, 0.0) / 16.67, head);
    tailX = travel(x0, vx, 0.0, d, back);
    tailY = travel(y0, vy, heighted ? 0.0 : g, d, back);
    if (heighted) {
      tailZ = travel(z0, vz, -g, d, back);
      if ((has & HAS_ENDS) == 0u && (tailZ <= 0.0 || (g < 0.0 && vz < 0.0))) {
        vec3 tailWalk = floorWalk(back, z0, vz, g, d, floorBits);
        tailX = x0 + vx * tailWalk.x;
        tailY = y0 + vy * tailWalk.x;
        tailZ = tailWalk.y;
      }
      tailZ = max(tailZ, 0.0);
    }
  }

  float sx = drawIn(base, body.y, DRAW_SCALE_X);
  float sy = sx;
  float alpha = drawIn(base, body.z, DRAW_ALPHA);
  if ((has & HAS_MORE) != 0u) {
    uvec4 ends = texelFetch(uRecipes, recipe + ivec2(5, 0), 0); // scale x to, scale y, scale y to, alpha to
    if ((has & HAS_SCALE_X_TO) != 0u) sx = mix(sx, drawIn(base, ends.x, DRAW_SCALE_X_TO), easeOf(lp, (bits >> 4u) & 15u));
    sy = sx;
    if ((has & HAS_SCALE_Y) != 0u) {
      sy = drawIn(base, ends.y, DRAW_SCALE_Y);
      if ((has & HAS_SCALE_Y_TO) != 0u) sy = mix(sy, drawIn(base, ends.z, DRAW_SCALE_Y_TO), easeOf(lp, (bits >> 8u) & 15u));
    }
    if ((has & HAS_ALPHA_TO) != 0u) alpha = mix(alpha, drawIn(base, ends.w, DRAW_ALPHA_TO), easeOf(alphaLp, bits & 15u));
  }
  alpha *= lit * (1.0 - min(z * uTowardsCamera.y, 1.0));
  sx *= 1.0 + z * uTowardsCamera.x;
  sy *= 1.0 + z * uTowardsCamera.x;
  if ((bits & 0x2000000u) != 0u) sx = -sx;
  if ((bits & 0x4000000u) != 0u) sy = -sy;
  vec3 rgb = mix(rgbOf(look.x), rgbOf(look.y), draw(base, DRAW_TINT));
  if ((has & HAS_TINT_TO) != 0u) {
    uvec4 tints = texelFetch(uRecipes, recipe + ivec2(6, 0), 0); // tint to, its max, the floor's two
    rgb = mix(rgb, mix(rgbOf(tints.x), rgbOf(tints.y), draw(base, DRAW_TINT_TO)), easeOf(lp, (bits >> 12u) & 15u));
  }
  float angle = 0.0;
  if ((has & HAS_TURNS) != 0u) {
    uvec4 turns = texelFetch(uRecipes, recipe + ivec2(7, 0), 0); // rotation, rotation to, spin, spin to
    float spin = drawIn(base, turns.z, DRAW_SPIN);
    angle = drawIn(base, turns.x, DRAW_ROT);
    if ((has & HAS_ROT_TO) != 0u) angle = mix(angle, drawIn(base, turns.y, DRAW_ROT_TO), easeOf(lp, (bits >> 16u) & 15u));
    if ((has & HAS_SPIN_TO) != 0u) spin = mix(spin, drawIn(base, turns.w, DRAW_SPIN_TO), easeOf(lp, (bits >> 20u) & 15u));
    angle += spin * age;
  }
  float c = cos(angle);
  float s = sin(angle);
  if ((has & HAS_FACE) != 0u && (facing.x != 0.0 || facing.y != 0.0)) {
    facing = normalize(facing);
    c = facing.x * cos(angle) - facing.y * sin(angle);
    s = facing.y * cos(angle) + facing.x * sin(angle);
  }

  // Its frame: the first, or where it is through them in its life, or (HAS_FRAME_PICK) the one it drew.
  uint frames = ((bits >> 27u) & 7u) + 1u;
  float through = (has & HAS_FRAME_PICK) != 0u ? draw(base, DRAW_FRAME) : lp;
  uint f = min(uint(through * float(frames)), frames - 1u);
  int anim = int(look.w & 65535u);
  if (f > 0u) {
    uvec4 ids = texelFetch(uRecipes, recipe + ivec2(8, 0), 0); // frames 2-3, 4-5, 6-7, then frame 1
    uint pair = f < 4u ? ids.x : (f < 6u ? ids.y : ids.z);
    if (f == 1u) anim = int(ids.w);
    else anim = int((f & 1u) == 1u ? (pair >> 16u) : (pair & 65535u));
  }
  // Animation index -> the atlas lookup's texture id.
  ivec2 animSize = textureSize(uAnimStart, 0);
  int tid = -1;
  if (anim < animSize.x * animSize.y) tid = int(texelFetch(uAnimStart, ivec2(anim % animSize.x, anim / animSize.x), 0).r + 0.5);
  ivec2 lutSize = textureSize(uTexLut, 0);
  // N-111: lutPerRow textureIds a row, so no side of the LUT passes MAX_TEXTURE_SIZE (instancedSpriteBatch.js).
  int lutPerRow = lutSize.x > 290 ? lutSize.x * 96 / 290 : lutSize.x / 3;
  vec2 size = vec2(0.0);
  vec4 uv = vec4(0.0);
  vec4 trim = vec4(0.0);
  if (tid >= 0 && tid < lutPerRow * lutSize.y) {
    ivec2 lutAt = ivec2(3 * (tid % lutPerRow), tid / lutPerRow);
    vec4 t0 = texelFetch(uTexLut, lutAt, 0);
    vec4 t1 = texelFetch(uTexLut, lutAt + ivec2(1, 0), 0);
    vec4 t2 = texelFetch(uTexLut, lutAt + ivec2(2, 0), 0);
    size = t0.xy;
    uv = vec4(t0.zw, t1.xy);
    vPage = floor(t1.z / 65536.0);
    trim = vec4(t1.z - vPage * 65536.0, t1.w, t2.xy);
  }

  vec2 center = vec2(x, y - z * uGpuParticles.z);
  if (uGpuParticles.y > 0.5) center = floor(center) + 0.5;
  vec2 content = trim.xy + aQuad * trim.zw;
  vec2 local = (content - 0.5 * size) * vec2(sx, sy);
  if (streak > 0.0) {
    // The picture stretched from the tail (its left edge) to the head (its right), as thick as its height times its scale.
    vec2 tail = vec2(tailX, tailY - tailZ * uGpuParticles.z);
    vec2 along = center - tail;
    float span = sqrt(dot(along, along));
    c = span > 0.0 ? along.x / span : 1.0;
    s = span > 0.0 ? along.y / span : 0.0;
    local.x = (content.x / max(size.x, 1e-6) - 0.5) * span;
    center = 0.5 * (center + tail);
  }
  vec2 world = vec2(local.x * c - local.y * s, local.x * s + local.y * c) + center;
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  vec3 clip = mvp * vec3(world, 1.0);
  gl_Position = vec4(clip.xy, 0.0, 1.0);
  vColor = vec4(rgb, alpha * uColor.a);
  vAtlasUV = uv;
}
