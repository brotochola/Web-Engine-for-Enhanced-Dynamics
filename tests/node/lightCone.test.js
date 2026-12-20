// DX-SPOT: cone lights. The setters store what the frame reads (cos/sin, the cosine of the half aperture, 1 / the soft
// edge's width); on a real Pixi worker a cone light takes the first slot with a third row (its direction on the floor)
// and uConeCount; the lighting shader's cone term (coneTerm below, which both light passes run on the CPU to match) is 1
// inside, 0 outside, smooth between; followFlip mirrors a light's offsetX and direction when its entity's flipX changes,
// and only then.
import { bitsOfFlags } from '../../src/core/entityTypes.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { Collider } from '../../src/components/collider.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { LightEmitter, NO_CONE } from '../../src/components/lightEmitter.js';
import { GameObject } from '../../src/core/gameObject.js';
import { lightDataTextureFloatCount } from '../../src/util/utils.js';
import { loadWorker } from '../bench/workerHarness.mjs';
import { GPU_CASTER_FLOATS, GPU_CASTER_LIGHT_FLOAT } from '../../src/render/gpuQueueLayout.js';
import { stampLightRange } from '../reference/shadowStamp.mjs';
import { lightPassGlslPixel, lightPassPixel } from '../helpers/lightPassRun.mjs';
import { wgslTexture } from '../helpers/wgslRun.mjs';

const N = 4;
const MAX_LIGHTS = 4;

function lights() {
  LightEmitter.initializeArrays(new SharedArrayBuffer(LightEmitter.getBufferSize(N)), N);
  for (let i = 0; i < N; i++) {
    LightEmitter.brightness[i] = 1;
    LightEmitter.resetCone(i);
  }
}

test('the setters store cos/sin and the cone\'s cosines; 2π is no cone', () => {
  lights();
  const L = new LightEmitter(1);
  assert.equal(LightEmitter.coneCos[1], NO_CONE, 'no cone by default');
  L.coneAngle = Math.PI / 2;
  assert.ok(Math.abs(LightEmitter.coneCos[1] - Math.cos(Math.PI / 4)) < 1e-7);
  // A hard edge: a quarter of a degree across it, sin(half) times that in cosine.
  const quarter = (0.25 * Math.PI) / 180;
  assert.ok(Math.abs(LightEmitter.coneInvSpan[1] - 1 / (Math.sin(Math.PI / 4) * quarter)) < 0.05, 'a hard edge: a quarter degree');
  L.coneSoftness = 0.5;
  const inner = Math.cos((Math.PI / 4) * 0.5);
  assert.ok(Math.abs(LightEmitter.coneInvSpan[1] - 1 / (inner - Math.cos(Math.PI / 4))) < 1e-3);
  assert.ok(Math.abs(L.coneAngle - Math.PI / 2) < 1e-6);
  L.direction = Math.PI / 2;
  assert.ok(Math.abs(LightEmitter.dirC[1]) < 1e-7 && Math.abs(LightEmitter.dirS[1] - 1) < 1e-7);
  assert.ok(Math.abs(L.direction - Math.PI / 2) < 1e-6);
  L.coneAngle = Math.PI * 2;
  assert.equal(LightEmitter.coneCos[1], NO_CONE, 'a full turn is a point light');
  L.coneSoftness = 4;
  assert.equal(L.coneSoftness, 1, 'softness is clamped to 0..1');
});

test('followFlip: offsetX and direction are stored mirrored while the entity is flipped, and read back as written', () => {
  lights();
  const L = new LightEmitter(2);
  let flipped = false;
  const saved = LightEmitter.isFlippedX;
  LightEmitter.isFlippedX = () => flipped;
  try {
    L.offsetX = 10;
    L.direction = 0.3;
    flipped = true;
    assert.equal(LightEmitter.offsetX[2], 10, 'without followFlip a flip changes nothing');
    L.followFlip = 1; // turned on while flipped: the stored side flips with it
    assert.equal(LightEmitter.offsetX[2], -10);
    assert.ok(Math.abs(LightEmitter.dirC[2] + Math.cos(0.3)) < 1e-6);
    assert.equal(L.offsetX, 10, 'read back as written');
    assert.ok(Math.abs(L.direction - 0.3) < 1e-6);
    L.offsetX = 4; // written while flipped
    assert.equal(LightEmitter.offsetX[2], -4);
  } finally {
    LightEmitter.isFlippedX = saved;
  }
});

test('GameObject flipX mirrors a followFlip light once per change, and leaves other lights', () => {
  lights();
  SpriteRenderer.flip = new Uint8Array(N);
  SpriteRenderer.scaleX = new Float32Array(N).fill(1);
  SpriteRenderer.scaleY = new Float32Array(N).fill(1);
  SpriteRenderer.renderDirty = new Uint8Array(N);
  SpriteRenderer.keyedDirty = new Uint8Array(N);
  const savedBounds = SpriteRenderer.updateBounds;
  SpriteRenderer.updateBounds = () => {};
  try {
    const go = Object.create(GameObject.prototype);
    Object.defineProperty(go, 'index', { value: 1 });
    Object.defineProperty(go, '_hasComponents', { value: { SpriteRenderer: true, LightEmitter: true } });
    Object.defineProperty(go, '_componentBits', { value: bitsOfFlags(go._hasComponents) });
    LightEmitter.offsetX[1] = 12;
    LightEmitter.followFlip[1] = 1;
    go.flipX = true;
    assert.equal(LightEmitter.offsetX[1], -12);
    assert.equal(LightEmitter.dirC[1], -1);
    go.flipX = true; // no change, no mirror
    assert.equal(LightEmitter.offsetX[1], -12);
    go.flipX = false;
    assert.equal(LightEmitter.offsetX[1], 12);
    assert.equal(LightEmitter.dirC[1], 1);
    LightEmitter.followFlip[1] = 0;
    go.flipX = true;
    assert.equal(LightEmitter.offsetX[1], 12, 'a light that does not follow the flip stays (a car whose flip is art)');
  } finally {
    SpriteRenderer.updateBounds = savedBounds;
  }
});

/** lightingBasic's cone term for an offset (dx, dy on the floor, dz up) from the light, as the shader writes it. */
function coneTerm(cone, dx, dy, dz = 0) {
  const len2 = dx * dx + dy * dy + dz * dz;
  const lean = Math.sqrt(Math.max(1 - 1e-6 - (cone[0] * cone[0] + cone[1] * cone[1]), 0)) * (cone[3] < 0 ? 1 : -1);
  const cosA = len2 > 0 ? (dx * cone[0] + dy * cone[1] + dz * lean) / Math.sqrt(len2) : 1;
  const t = Math.min(Math.max((cosA - cone[2]) * Math.abs(cone[3]), 0), 1);
  return t * t * (3 - 2 * t);
}

test('a cone light takes the first slot with its third row, on the floor; the cone is 1 inside and 0 outside', async () => {
  lights();
  Transform.active = new Uint8Array(N).fill(1);
  Transform.x = new Float32Array([100, 300, 0, 0]);
  Transform.y = new Float32Array([100, 300, 0, 0]);
  // Light 1's entity faces down the screen (90 degrees); its own direction is 0, its cone 60 degrees, soft 0.5.
  Transform.rotC = new Float32Array([1, 0, 1, 1]);
  Transform.rotS = new Float32Array([0, 1, 0, 0]);
  Collider.visualRange = new Float32Array(N);
  LightEmitter.active.fill(1);
  LightEmitter.radius.set([400, 400, 0, 0]);
  LightEmitter.color.set([0xffffff, 0xffffff, 0, 0]);
  const L = new LightEmitter(1);
  L.coneAngle = Math.PI / 3;
  L.coneSoftness = 0.5;
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  px.lightingEnabled = true;
  px._groundScaleY = 0.5;
  px._groundInvScaleY = 2;
  px.maxLights = MAX_LIGHTS;
  px.lighting.lightDataFloats = new Float32Array(lightDataTextureFloatCount(MAX_LIGHTS));
  px.lighting.lightDataSource = null;
  px.lighting.visibleLightsAll = [{ entityId: 0, distSq: 0 }, { entityId: 1, distSq: 0 }];
  px.lighting.visibleLightsAllCount = 2;
  px.lighting._stampLightCamera = () => {};
  px.lighting.applyLightingViewport = () => {};
  px.lighting.lightingShader = { resources: { uniforms: { uniforms: { uConeCount: 0 }, update() {} } } };
  px.lighting.updateLighting();
  const d = px.lighting.lightDataFloats;
  const u = px.lighting.lightingShader.resources.uniforms.uniforms;
  assert.equal(u.uConeCount, 1);
  assert.equal(d[0], 300, 'the cone light first');
  assert.equal(d[4], 100, 'then the point light');
  const cone = Array.from(d.subarray(MAX_LIGHTS * 8, MAX_LIGHTS * 8 + 4));
  assert.ok(Math.abs(cone[0]) < 1e-6 && Math.abs(cone[1] - 1) < 1e-6, `pointing down the floor: ${cone}`);
  assert.equal(cone[2], Math.fround(Math.cos(Math.PI / 6)));
  // On its axis, at its edge's outside, behind it.
  assert.equal(coneTerm(cone, 0, 50), 1);
  assert.equal(coneTerm(cone, 50, 20), 0, 'outside the 30-degree half aperture');
  assert.equal(coneTerm(cone, 0, -50), 0, 'behind');
  const edge = coneTerm(cone, Math.sin(0.4), Math.cos(0.4));
  assert.ok(edge > 0 && edge < 1, `the soft edge (about 23 degrees off the axis): ${edge}`);
  assert.equal(coneTerm(cone, 0, 0), 1, 'the light itself');
});

test('the shadow stamp: a cone light keeps the casters inside its cone, full inside, fainter on the soft edge', () => {
  // One light at (0, 0) pointing +x on a floor of groundScaleY 0.5, half aperture 30 degrees, soft from 15 degrees.
  // Casters: ahead on the axis, behind, beside (90 degrees), on the soft edge (about 23 degrees off the axis).
  const invG = 2;
  const half = Math.PI / 6;
  const L = {
    x: 0, y: 0, intensity: 900, rangeSq: 400 * 400, maxShadows: 0,
    coneDirX: 1, coneDirYW: 0, coneCos: Math.cos(half), coneInvSpan: 1 / (Math.cos(half / 2) - Math.cos(half)),
    invG2: invG * invG,
  };
  // On the floor the soft-edge caster is at 0.4 rad: x = cos, y_floor = sin, so its world y is sin / invG.
  const casters = [[100, 0], [-100, 0], [0, 100], [100 * Math.cos(0.4), (100 * Math.sin(0.4)) / invG]];
  const sf = GPU_CASTER_FLOATS;
  const sun = new Float32Array(casters.length * sf);
  casters.forEach(([x, y], c) => { sun[c * sf] = x; sun[c * sf + 1] = y; });
  const stamp = new Float32Array(16 * sf).fill(-1);
  const n = stampLightRange({
    sun, sunN: casters.length, sunFloats: sf, lights: [L], lightBegin: 0, lightEnd: 1, lightStride: 1,
    maxPerLight: 0, maxPerEntity: 0, tmpIdx: new Uint32Array(16), dist: new Float64Array(16), order: new Uint32Array(16),
    keepIdx: new Uint32Array(16), gridCounts: null, gridStarts: null, gridItems: null,
    stamp, stampFloats: sf, stampCap: 16, stampBase: 0, stampLightIdx: null, lightVec: new Float32Array(4),
  });
  assert.equal(n, 2, 'the caster ahead and the one on the soft edge, not the one behind or beside');
  const rows = [0, 1].map((k) => ({ x: stamp[k * sf], I: stamp[k * sf + GPU_CASTER_LIGHT_FLOAT + 2] }));
  const ahead = rows.find((r) => r.x === 100);
  const edge = rows.find((r) => r.x !== 100);
  assert.equal(ahead.I, 900, 'inside the full cone: the light\'s own intensity');
  assert.ok(edge.I > 0 && edge.I < 900, `on the soft edge, fainter: ${edge.I}`);
  // Its alpha I/(I+D²) is f times the light's at that distance (D on the floor: 100 here).
  const t = (Math.cos(0.4) - L.coneCos) * L.coneInvSpan;
  const f = t * t * (3 - 2 * t);
  const want = f * (900 / (900 + 100 * 100));
  const got = edge.I / (edge.I + 100 * 100);
  assert.ok(Math.abs(got - want) < 1e-5, `alpha ${got} vs f × alpha ${want}`);
});

test('the shadow stamp: a light of brightness 0.5 casts shadows of half the alpha, a full one as before', () => {
  const sf = GPU_CASTER_FLOATS;
  const casters = [[100, 0], [0, 60]];
  const sun = new Float32Array(casters.length * sf);
  casters.forEach(([x, y], c) => { sun[c * sf] = x; sun[c * sf + 1] = y; });
  const run = (shade) => {
    const L = { x: 0, y: 0, intensity: 900, rangeSq: 400 * 400, maxShadows: 0, coneCos: -2, invG2: 1, shade };
    const stamp = new Float32Array(8 * sf);
    const n = stampLightRange({
      sun, sunN: 2, sunFloats: sf, lights: [L], lightBegin: 0, lightEnd: 1, lightStride: 1,
      maxPerLight: 0, maxPerEntity: 0, tmpIdx: new Uint32Array(8), dist: new Float64Array(8), order: new Uint32Array(8),
      keepIdx: new Uint32Array(8), gridCounts: null, gridStarts: null, gridItems: null,
      stamp, stampFloats: sf, stampCap: 8, stampBase: 0, stampLightIdx: null, lightVec: new Float32Array(4),
    });
    return Array.from({ length: n }, (_, k) => ({ x: stamp[k * sf], y: stamp[k * sf + 1], I: stamp[k * sf + GPU_CASTER_LIGHT_FLOAT + 2] }));
  };
  const full = run(1);
  const dim = run(0.5);
  assert.equal(dim.length, 2, 'a dim light keeps its casters');
  for (const r of full) assert.equal(r.I, 900);
  for (const r of dim) {
    const d2 = r.x * r.x + r.y * r.y;
    const alpha = r.I / (r.I + d2);
    const want = 0.5 * (900 / (900 + d2));
    assert.ok(Math.abs(alpha - want) < 1e-6, `alpha ${alpha} vs half ${want}`);
  }
});

test('updateLighting reads each light\'s coneCos once: a light the logic worker turns into a cone mid-frame takes one slot', async () => {
  lights();
  Transform.active = new Uint8Array(N).fill(1);
  Transform.x = new Float32Array([100, 200, 300, 0]);
  Transform.y = new Float32Array([10, 20, 30, 0]);
  Transform.rotC = new Float32Array(N).fill(1);
  Transform.rotS = new Float32Array(N);
  Collider.visualRange = new Float32Array(N);
  LightEmitter.active.fill(1);
  LightEmitter.radius.set([400, 400, 400, 0]);
  LightEmitter.color.set([0xffffff, 0xffffff, 0xffffff, 0]);
  new LightEmitter(0).coneAngle = Math.PI / 3;
  // Light 1 becomes a cone after its first read (the logic worker's setter landing between Pixi's two passes).
  const column = LightEmitter.coneCos;
  const reads = new Map();
  const cos = Math.fround(Math.cos(Math.PI / 6));
  LightEmitter.coneCos = new Proxy(column, {
    get(t, k) {
      if (typeof k === 'string' && /^\d+$/.test(k)) {
        const i = +k;
        reads.set(i, (reads.get(i) || 0) + 1);
        if (i === 1 && reads.get(i) > 1) return cos;
        return t[i];
      }
      const v = t[k];
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
  try {
    const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
    px.lightingEnabled = true;
    px._groundScaleY = 1;
    px._groundInvScaleY = 1;
    px.maxLights = MAX_LIGHTS;
    px.lighting.lightDataFloats = new Float32Array(lightDataTextureFloatCount(MAX_LIGHTS)).fill(-7);
    px.lighting.lightDataSource = null;
    px.lighting.visibleLightsAll = [{ entityId: 0, distSq: 0 }, { entityId: 1, distSq: 0 }, { entityId: 2, distSq: 0 }];
    px.lighting.visibleLightsAllCount = 3;
    px.lighting._stampLightCamera = () => {};
    px.lighting.applyLightingViewport = () => {};
    px.lighting.lightingShader = { resources: { uniforms: { uniforms: { uConeCount: 0 }, update() {} } } };
    px.lighting.updateLighting();
    const d = px.lighting.lightDataFloats;
    const u = px.lighting.lightingShader.resources.uniforms.uniforms;
    assert.equal(u.uConeCount, 1, 'the cone count of the one read');
    // Each light in exactly one of the three slots, none left with the old fill.
    const xs = [d[0], d[4], d[8]].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    assert.deepEqual(xs, [100, 200, 300]);
    assert.equal(d[0], 100, 'the cone light first');
    for (const i of [0, 1, 2]) assert.equal(reads.get(i), 1, `light ${i}'s coneCos read once`);
  } finally {
    LightEmitter.coneCos = column;
  }
});

test('a narrow cone is at full light on its axis: the soft edge never reaches past it', () => {
  lights();
  const L = new LightEmitter(1);
  const term = (angleOff) => {
    const cone = [1, 0, LightEmitter.coneCos[1], LightEmitter.coneInvSpan[1]];
    return coneTerm(cone, Math.cos(angleOff), Math.sin(angleOff));
  };
  for (const deg of [0.5, 2, 4, 7, 15]) {
    L.coneAngle = (deg * Math.PI) / 180;
    L.coneSoftness = 0;
    assert.equal(term(0), 1, `${deg} degrees, hard: full on its axis`);
    assert.equal(term((deg * Math.PI) / 180), 0, `${deg} degrees: nothing past its edge`);
    L.coneSoftness = 1;
    // Fully soft, the edge ends on the axis: full there but for float32 rounding (the shader's too).
    assert.ok(term(0) > 1 - 1e-6, `${deg} degrees, fully soft: full on its axis (${term(0)})`);
  }
  // A cone of no width lights nothing but its axis.
  L.coneAngle = 0;
  assert.equal(term(0.01), 0);
});

/** The row of light 1 on a real Pixi worker: entity 1 at (300, 300), facing +x, a floor drawn as tall as it is wide. */
async function coneRow(setUp) {
  lights();
  Transform.active = new Uint8Array(N).fill(1);
  Transform.x = new Float32Array([100, 300, 0, 0]);
  Transform.y = new Float32Array([100, 300, 0, 0]);
  Transform.rotC = new Float32Array([1, 1, 1, 1]);
  Transform.rotS = new Float32Array([0, 0, 0, 0]);
  Collider.visualRange = new Float32Array(N);
  LightEmitter.active.fill(1);
  LightEmitter.radius.set([400, 400, 0, 0]);
  LightEmitter.color.set([0xffffff, 0xffffff, 0, 0]);
  setUp(new LightEmitter(1));
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  px.lightingEnabled = true;
  px._groundScaleY = 1;
  px._groundInvScaleY = 1;
  px.maxLights = MAX_LIGHTS;
  px.lighting.lightDataFloats = new Float32Array(lightDataTextureFloatCount(MAX_LIGHTS));
  px.lighting.lightDataSource = null;
  px.lighting.visibleLightsAll = [{ entityId: 1, distSq: 0 }];
  px.lighting.visibleLightsAllCount = 1;
  px.lighting._stampLightCamera = () => {};
  px.lighting.applyLightingViewport = () => {};
  px.lighting.lightingShader = { resources: { uniforms: { uniforms: { uConeCount: 0 }, update() {} } } };
  px.lighting.updateLighting();
  return Array.from(px.lighting.lightDataFloats.subarray(MAX_LIGHTS * 8, MAX_LIGHTS * 8 + 4));
}

test('DX-CONE3D: a level cone above the floor meets it ahead, and a wall at its own height', async () => {
  const cone = await coneRow((L) => {
    L.coneAngle = (44 * Math.PI) / 180;
    L.elevation = 12;
  });
  assert.equal(cone[0], 1, 'level: its row is the one it always was');
  assert.equal(cone[1], 0);
  const floor = (ahead, side = 0) => coneTerm(cone, ahead, side, -12);
  const meets = 12 / Math.tan((22 * Math.PI) / 180); // 29.7 px
  assert.equal(floor(0), 0, 'the floor under the lamp is dark');
  assert.equal(floor(meets - 1), 0);
  assert.equal(floor(meets + 1), 1);
  assert.equal(floor(300), 1);
  assert.equal(coneTerm(cone, 100, 0, 0), 1, 'a wall at the lamp\'s height');
  assert.equal(coneTerm(cone, 100, 0, 39), 1);
  assert.equal(coneTerm(cone, 100, 0, 42), 0, 'and not above its aperture (100 tan 22 = 40.4)');
  // On the floor (elevation 0) it is the wedge it always was, right from the light.
  assert.equal(coneTerm(cone, 1, 0, 0), 1);
  assert.equal(coneTerm(cone, 10, 5, 0), 0);
});

test('DX-CONE3D: tilt leans the cone down or up; straight down is a round pool', async () => {
  const down = await coneRow((L) => {
    L.coneAngle = Math.PI / 3;
    L.tilt = Math.PI / 2;
  });
  for (const [x, y] of [[1, 0], [0, 1], [-1, 0], [0.6, -0.8]]) {
    // 100 above the floor: the pool is 100 tan 30 = 57.7 px round, whatever way it faces.
    assert.equal(coneTerm(down, x * 55, y * 55, -100), 1);
    assert.equal(coneTerm(down, x * 60, y * 60, -100), 0);
  }
  assert.equal(coneTerm(down, 0, 0, 50), 0, 'nothing above it');
  const up = await coneRow((L) => {
    L.coneAngle = Math.PI / 6;
    L.tilt = -Math.PI / 4;
  });
  assert.equal(coneTerm(up, 100, 0, 100), 1, 'a searchlight at 45 degrees');
  assert.equal(coneTerm(up, 100, 0, -100), 0);
  const L = new LightEmitter(1);
  L.tilt = 9;
  assert.ok(Math.abs(L.tilt - Math.PI / 2) < 1e-6, 'held at straight down');
  L.tilt = NaN;
  assert.equal(L.tilt, 0);
});

test('DX-CONE3D: the wedge on the floor holds the whole cone, and no more than it needs', () => {
  lights();
  const L = new LightEmitter(1);
  for (const half of [5, 15, 22, 40, 60]) {
    for (const tilt of [0, 5, 20, 45, 70, -30]) {
      L.coneAngle = (2 * half * Math.PI) / 180;
      L.tilt = (tilt * Math.PI) / 180;
      const wedge = LightEmitter.floorCos[1];
      if (tilt === 0) {
        assert.equal(wedge, LightEmitter.coneCos[1], 'a level cone\'s is its own');
        continue;
      }
      // Every direction of the cone's edge, its angle round from the axis on the floor.
      const c = Math.cos(L.tilt);
      const s = Math.sin(L.tilt);
      const h = (half * Math.PI) / 180;
      let least = 1;
      for (let k = 0; k < 720; k++) {
        const a = (k * Math.PI) / 360;
        // The axis (c, 0, -s), and the edge around it: a side (0, 1, 0), and up (s, 0, c).
        const x = Math.cos(h) * c + Math.sin(h) * Math.sin(a) * s;
        const y = Math.sin(h) * Math.cos(a);
        const flat = Math.sqrt(x * x + y * y);
        if (flat > 1e-9) least = Math.min(least, x / flat);
      }
      if (Math.abs(tilt) + half >= 90) {
        assert.equal(wedge, NO_CONE, `half ${half}, tilt ${tilt}: all around`);
      } else {
        assert.ok(wedge <= least + 1e-6, `half ${half}, tilt ${tilt}: holds the cone (${wedge} against ${least})`);
        assert.ok(wedge > least - 1e-3, `half ${half}, tilt ${tilt}: no wider (${wedge} against ${least})`);
      }
    }
  }
  L.coneAngle = Math.PI * 2;
  assert.equal(LightEmitter.floorCos[1], NO_CONE, 'round');
});

// N-699: both light passes, run for one pixel on the CPU (lightPassRun.mjs) with one light, no ambient and no sun: the share
// of the light a cone leaves on the pixel, against the same light as a point light (uConeCount 0).
const LAMP_ONLY = { uBaseAmbient: 0, uSunIntensity: 0, uTileGrid: [1000, 0, 1, 1], uTileWords: [1, 1, 0, 0], uNormalShade: [0, 0, 0, 0] };
/** The face map's texel of a FLAT face (every light at full cosine) at height `z` px (in eighths), or the floor's (null). */
const faceAt = (z) => (z === null ? [0, 0, 0, 0] : [254 / 255, 254 / 255, Math.floor((z * 8) / 256) / 255, ((z * 8) % 256) / 255]);

/**
 * The share of a cone light (its third row `cone`, `h` px up) on the pixel at screen (90.5, 50.5), a face `z` px up there
 * or the floor, the floor drawn `g` times as tall as it is wide (uGroundInvScaleY): the light stands `ahead` = (dx, dy)
 * behind the pixel's point in the pass's space (a face's y is (y + z) g); and coneTerm's for that offset (a face's height
 * counted only when g > 1).
 */
function coneShare(lang, cone, { h, ahead: [dx, dy], z = null, g = 1 }) {
  const position = [90.5, 50.5];
  const y = z === null ? position[1] : (position[1] + z) * g;
  const lights = {
    uLightData: wgslTexture(1, 4, new Float32Array([position[0] - dx, y - dy, 1744 + h * h, 0, 1, 1, 1, h, ...cone, 1, -400, 0, 0])),
    uLightTiles: wgslTexture(1, 2, new Uint32Array([1, 0, 0, 0, 1, 0, 0, 0])),
  };
  const run = lang === 'WGSL' ? lightPassPixel : lightPassGlslPixel;
  const red = (cones) => run({}, {
    position, face: faceAt(z), uniforms: { ...LAMP_ONLY, uConeCount: cones, uGroundInvScaleY: g }, resources: lights,
  })[0];
  const point = red(0);
  assert.ok(point > 0.01, `${lang}: the point light reaches the pixel (${point})`);
  return { share: red(1) / point, term: coneTerm(cone, dx, dy, (z !== null && g > 1 ? z : 0) - h) };
}

for (const lang of ['GLSL', 'WGSL']) {
  test(`DX-CONE3D (${lang}): the light pass's cone is coneTerm in 3D: the floor below the light, a face at its height`, async () => {
    const level = await coneRow((L) => { L.coneAngle = (44 * Math.PI) / 180; });
    const level45 = await coneRow((L) => { L.coneAngle = (44 * Math.PI) / 180; L.direction = Math.PI / 4; });
    const down = await coneRow((L) => { L.coneAngle = Math.PI / 3; L.tilt = Math.PI / 2; });
    const up = await coneRow((L) => { L.coneAngle = Math.PI / 6; L.tilt = -Math.PI / 4; });
    const soft = await coneRow((L) => { L.coneAngle = Math.PI / 3; L.coneSoftness = 0.5; });
    const cases = [
      // A level cone 12 px up meets the floor 29.7 px ahead; a face 80 px ahead is lit 80 tan 22 = 32.3 px over and under
      // the light's height, and in a flat view (g 1) a picture's height is none: the face is lit as its floor point.
      ['level, the floor 20 px ahead: under the light', level, { h: 12, ahead: [20, 0] }, 0],
      ['level, the floor 40 px ahead', level, { h: 12, ahead: [40, 0] }, 1],
      ['level, a face 40 px up', level, { h: 12, ahead: [80, 0], z: 40, g: 2 }, 1],
      ['level, a face 50 px up: over the aperture', level, { h: 12, ahead: [80, 0], z: 50, g: 2 }, 0],
      ['level, a face 50 px up in a flat view', level, { h: 12, ahead: [80, 0], z: 50, g: 1 }, 1],
      // Straight down from 100 px up: a pool 100 tan 30 = 57.7 px round. Leaning up 45 degrees: the floor ahead is out of
      // it, a face as far up as ahead in it.
      ['down, the floor 55 px aside', down, { h: 100, ahead: [0, 55] }, 1],
      ['down, the floor 60 px ahead', down, { h: 100, ahead: [60, 0] }, 0],
      ['up, the floor 80 px ahead', up, { h: 0, ahead: [80, 0] }, 0],
      ['up, a face 80 px up', up, { h: 0, ahead: [80, 0], z: 80, g: 2 }, 1],
      // The soft edge (15 to 30 degrees) at 23 degrees; and a level cone's hard edge (a quarter degree) on a face, its
      // direction 45 degrees, whose float32 cos/sin fall 3e-8 short of length 1: unguarded, that would lean the axis 2e-4
      // radians, a fifth of the edge's width.
      ['soft, its edge', soft, { h: 0, ahead: [40 * Math.cos(0.4), 40 * Math.sin(0.4)] }, NaN],
      ['level at 45 degrees, on its hard edge', level45, { h: 12, ahead: [80 * level45[0], 80 * level45[1]], z: 44.125, g: 2 }, NaN],
    ];
    for (const [what, cone, place, want] of cases) {
      const { share, term } = coneShare(lang, cone, place);
      assert.ok(Math.abs(share - term) < 1e-4, `${what}: the pass's ${share} against coneTerm's ${term}`);
      if (Number.isNaN(want)) assert.ok(term > 0.05 && term < 0.95, `${what}: inside the edge (${term})`);
      else assert.equal(term, want, what);
    }
  });
}
