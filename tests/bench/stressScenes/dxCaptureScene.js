import { mulberry32 } from '../benchMath.js';
import { DxCaptureLamp, DxCaptureProp, DxCaptureShade, DxCaptureWalker } from './dxCapture/dxCaptureEntities.js';

const { Scene, Camera, Sun, Decoration, LAYER_KIND, BLEND_MODES } = WEED;

/**
 * A still, seeded scene for byte-for-byte captures (compareCaptures.mjs): sprites that cast shadows over a light
 * ground, point lights, the sun stopped at an hour. `?lampCone=` degrees: the lamps as cones (DX-SPOT), pointing away from
 * the view's centre. A revision without a knob ignores its key, so the defaults compare
 * across revisions, and a knob compares against its own absence.
 *
 * `?pack=preRender` (pre-render packs the sprites), `?ysort=1` (renderer.ySort), `?skipCull=0|1`, `?opaquePass=0|1` (DX-DUALPATH:
 * a capture of each path a game can pick for one job against the other). `?hour=` (default 12), `?lights=` (default 8), `?backend=webgpu`, `?walls=1` (lighting.walls: every light sweeps for walls, and none is there to stop it), `?propWalls=1` (N-299: every prop a wall, lighting.walls on), `?lightRes=` (lighting.resolution, default 1), `?pitch=` (N-473: camera.pitch, an oblique camera under 90), `?night=1` (lighting.sun.night),
 * `?colors=1` (lighting.sun.colors), `?propSprite=`, `?propAlpha=` and `?propShadow=` (a frame of its own: setSprite({ frame })). `?shade=1`: overlapping black squares on a MESH layer, `?shadeLook=1` with a look
 * shader that passes its RT through, `?shadeAlpha=` (default 1) the layer's alpha, `?shadeMeshAlpha=` (default 1) each
 * mesh's, `?shadeSun=` its alphaBySun (shadow, night, or ramp for { from: 0.1, to: 0.4 }). `?deco=1`: decorations on a
 * sprite layer, `?screen=1` a SCREEN layer that copies the frame. `?lookPasses=<n>` (default 1) runs every look of the
 * scene as n copies (DX-LAYERPASSES), `?passScale=` (default 1) the earlier ones' resolution, `?lookLast=source` the last
 * one returning uSource. `?postVignette=<n>` (default 0) puts n SCREEN layers that darken and warm the frame, each with its own
 * uAmount, over it; `?postPoint=1` as pointwise maps the renderer fuses (DX-POSTFUSE). `?shadeHeight= the squares' far corners at that height on a sunProjected layer, `?decoAlpha=` (default 1) the layer's alpha, `?decoLook=1` through a look, `?decoSun=` its alphaBySun.
 */
const SEED = 0xd7ca;
const WORLD_W = 1280;
const WORLD_H = 720;
const PROPS = 48;

function query(key) {
  try {
    return new URLSearchParams(globalThis.location?.search || '').get(key);
  } catch {
    return null;
  }
}

function queryNumber(key, fallback) {
  const raw = query(key);
  const n = raw === null || raw === '' ? NaN : Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

export const HOUR = queryNumber('hour', 12);
export const LIGHTS = Math.max(0, Math.floor(queryNumber('lights', 8)));
export const BACKEND = query('backend') === 'webgpu' ? 'webgpu' : 'webgl';
export const WALLS = queryNumber('walls', 0) === 1;
/** N-299: `?propWalls=1` makes every prop a wall (shadowCaster.setWall: the lamps stop at its outline), lighting.walls on. */
export const PROP_WALLS = queryNumber('propWalls', 0) === 1;
/** N-299: `?lightRes=` lighting.resolution (default 1): under 1, the light drawn at that share of the canvas, stretched. */
export const LIGHT_RES = queryNumber('lightRes', 1);
/** N-473: `?pitch=` camera.pitch in degrees (left out: the engine's flat view); under 90 an oblique camera. */
export const PITCH = queryNumber('pitch', NaN);
/**
 * DX-ONEPATH step 1(c): `?pack=preRender` has pre-render pack the sprites (preRender.packGpuSprites and sortSprites
 * 'preRender'), for a capture against Pixi's pack (the default, 'pixi'): the same keyed frames from the other worker.
 */
export const PACK = query('pack') === 'preRender' ? 'preRender' : 'pixi';
/** DX-DUALPATH: `?ysort=1` turns renderer.ySort on, so the painter of the worker that packs (?pack=) orders the sprites. */
export const YSORT = queryNumber('ysort', 0) === 1;
/** DX-DUALPATH: `?skipCull=0|1` sets preRender.skipCull (left out: the engine's null, automatic). */
export const SKIP_CULL = query('skipCull') === null ? null : queryNumber('skipCull', 0) === 1;
/** DX-DUALPATH: `?opaquePass=0|1` sets debug.opaquePass (left out: 'auto'). */
export const OPAQUE_PASS = query('opaquePass') === null ? 'auto' : queryNumber('opaquePass', 0) === 1;
export const NIGHT = queryNumber('night', 0) === 1;
export const COLORS = queryNumber('colors', 0) === 1;
export const SHADE = queryNumber('shade', 0) === 1;
export const SHADE_LOOK = queryNumber('shadeLook', 0) === 1;
export const SHADE_ALPHA = queryNumber('shadeAlpha', 1);
export const SHADE_MESH_ALPHA = queryNumber('shadeMeshAlpha', 1);
export const DECO = queryNumber('deco', 0) === 1;
/**
 * DX-GPUANIM phase 4: `?animated=1` adds 24 animated sprites held on frames of their animations (DxCaptureWalker): the
 * keyed frames' GPU must draw the frames the CPU picks. `?animated=2` plays them at speeds of their own (a film's).
 */
export const ANIMATED = queryNumber('animated', 0) >= 1;
const ANIMATED_PLAYING = queryNumber('animated', 0) === 2;
/**
 * DX-WORLD3D: `?lift=` px of height (default 0): every third prop and walker flies that high (Transform.z), drawn raised,
 * its shadow and its light from that height. The seeded places are the same with or without it.
 */
export const LIFT = queryNumber('lift', 0);
export const DECO_ALPHA = queryNumber('decoAlpha', 1);
export const DECO_LOOK = queryNumber('decoLook', 0) === 1;
/** The scene's looks as ?lookPasses= copies (DX-LAYERPASSES): the layer's picture must come out the same. */
const LOOK_PASSES = Math.max(1, Math.min(8, Math.floor(queryNumber('lookPasses', 1))));
const PASS_SCALE = queryNumber('passScale', 1);
const SCREEN = queryNumber('screen', 0) === 1;
const POST_VIGNETTE = Math.max(0, Math.min(6, Math.floor(queryNumber('postVignette', 0))));
const POST_POINT = queryNumber('postPoint', 0) === 1;
function vignetteLayers() {
  const layers = {};
  for (let i = 0; i < POST_VIGNETTE; i++) {
    layers[`vignette${i}`] = {
      kind: LAYER_KIND.SCREEN,
      zIndex: 200 + i,
      shader: {
        fragment: POST_POINT ? 'dxVignettePoint' : 'dxVignette',
        ...(POST_POINT ? { pointwise: true } : {}),
        uniforms: { uAmount: { value: [0.35, 0.2, 0.5, 0.1, 0.4, 0.25][i], type: 'f32' } },
      },
    };
  }
  return layers;
}
function copyLook() {
  if (LOOK_PASSES === 1) return { fragment: 'dxPass' };
  const passes = [];
  for (let i = 0; i < LOOK_PASSES - 1; i++) passes.push({ fragment: 'dxPass', resolution: PASS_SCALE });
  passes.push({ fragment: query('lookLast') === 'source' ? 'dxSource' : 'dxPass' });
  return { passes };
}
const sunSpec = (key) => {
  const raw = query(key);
  return raw === 'ramp' ? { from: 0.1, to: 0.4 } : raw;
};
/** Moves the lamps down, for a picture to hold `?lampOffset=` against. */
export const LAMP_SHIFT = queryNumber('lampShift', 0);
/** `?worldFloor=1`: a procedural floor (a worldRect layer) over the ground; `?worldFloorCache=0` paints it every frame (E-504). */
export const WORLD_FLOOR = queryNumber('worldFloor', 0) === 1;
export const WORLD_FLOOR_CACHE = queryNumber('worldFloorCache', 1) === 1;
/**
 * E-703: `?panX=` and `?panY=` (world px): the camera moves that far from the centre, evenly over `?panFrames=` frames
 * (default 90), then holds; `?panFrom=end` starts it there instead, held from the first frame. The two captures of a
 * cached worldRect floor (`?worldFloor=1`): the picture scrolled frame by frame against the one painted whole there.
 */
export const PAN_X = queryNumber('panX', 0);
export const PAN_Y = queryNumber('panY', 0);
export const PAN_FRAMES = Math.max(1, queryNumber('panFrames', 90));
export const PAN_FROM_END = query('panFrom') === 'end';
/** `?zoom=` (default 1): the camera's zoom; past 1 the view is smaller than the world (1 280 x 720, the canvas's), so a pan can move it. */
export const ZOOM = queryNumber('zoom', 1);
/** N-185: `?ids32=1` binds 32-bit entity ids (config.entityIdWidth), as a scene past 65 535 entities does: its shadow maps and light pass take the wide G-buffer ids. */
export const IDS32 = queryNumber('ids32', 0) === 1;
export const stressSceneConfig = {
  requested: {
    hour: HOUR,
    lights: LIGHTS,
    backend: BACKEND,
    walls: WALLS ? 1 : 0,
    propWalls: PROP_WALLS ? 1 : 0,
    lightRes: LIGHT_RES,
    pitch: Number.isFinite(PITCH) ? PITCH : 'flat',
    night: NIGHT ? 1 : 0,
    colors: COLORS ? 1 : 0,
    shade: SHADE ? 1 : 0,
    shadeLook: SHADE_LOOK ? 1 : 0,
    shadeAlpha: SHADE_ALPHA,
    shadeMeshAlpha: SHADE_MESH_ALPHA,
    deco: DECO ? 1 : 0,
    decoAlpha: DECO_ALPHA,
    worldFloor: WORLD_FLOOR ? 1 : 0,
    worldFloorCache: WORLD_FLOOR_CACHE ? 1 : 0,
    ids32: IDS32 ? 1 : 0,
    pack: PACK,
    ysort: YSORT ? 1 : 0,
    skipCull: SKIP_CULL === null ? 'auto' : SKIP_CULL ? 1 : 0,
    opaquePass: OPAQUE_PASS === 'auto' ? 'auto' : OPAQUE_PASS ? 1 : 0,
  },
};

export class DxCaptureScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    seed: SEED,
    ...(IDS32 ? { entityIdWidth: 32 } : {}),
    ...(Number.isFinite(PITCH) ? { camera: { pitch: (PITCH * Math.PI) / 180 } } : {}), // ?pitch= is degrees; the config, radians
    spatial: { numberOfSpatialWorkers: 1, cellSize: 128, maxNeighbors: 64, maxEntitiesPerCell: 255, noLimitFPS: false },
    logic: { noLimitFPS: false, numberOfLogicWorkers: 1, staggeredUpdates: false },
    physics: { subStepCount: 1, noLimitFPS: false, gravity: { x: 0, y: 0 } },
    particle: { maxParticlesPerThread: 0, decals: false },
    decoration: { maxDecorations: 64 },
    renderer: {
      backend: BACKEND,
      noLimitFPS: false,
      maxVisibleRenderables: 4000,
      ySort: YSORT,
      maxMeshVerts: 4096,
      maxMeshIndices: 8192,
    },
    preRender: { noLimitFPS: false, packGpuSprites: PACK, sortSprites: PACK, skipCull: SKIP_CULL },
    debug: { opaquePass: OPAQUE_PASS },
    layers: {
      ground: { kind: LAYER_KIND.TILING, texture: 'ground', tileScale: 1, parallax: 1, zIndex: 0 },
      ...(WORLD_FLOOR
        ? {
            worldFloor: {
              zIndex: 0.5,
              shader: {
                fragment: {
                  webgl: '/tests/bench/stressScenes/shaders/floorProbe.frag',
                  webgpu: '/tests/bench/stressScenes/shaders/floorProbe.wgsl',
                },
                worldRect: { width: WORLD_W, height: WORLD_H },
                cache: WORLD_FLOOR_CACHE,
                textures: [{ name: 'cells', format: 'r8unorm', size: { width: 1, height: 1 } }],
              },
            },
          }
        : {}),
      overlay: {
        zIndex: 1.6,
        ySort: false,
        alpha: DECO_ALPHA,
        ...(DECO_LOOK ? { shader: { ...copyLook(), containerBlend: BLEND_MODES.NORMAL } } : {}),
        ...(sunSpec('decoSun') ? { alphaBySun: sunSpec('decoSun') } : {}),
      },
      shade: {
        kind: LAYER_KIND.MESH,
        zIndex: 1.5,
        alpha: SHADE_ALPHA,
        ...(sunSpec('shadeSun') ? { alphaBySun: sunSpec('shadeSun') } : {}),
        ...(query('shadeHeight') !== null ? { sunProjected: true } : {}),
        ...(SHADE_LOOK ? { shader: { ...copyLook(), containerBlend: BLEND_MODES.NORMAL } } : {}),
      },
      ...(SCREEN ? { post: { kind: LAYER_KIND.SCREEN, zIndex: 100, shader: copyLook() } } : {}),
      ...vignetteLayers(),
    },
    lighting: {
      enabled: true,
      // ?walls=1: the walls' sweep and the light pass's walls path on, with no wall to stop a light (no prop calls
      // setWall): a capture of that path against the scene without it.
      ...(WALLS || PROP_WALLS ? { walls: true } : {}),
      baseAmbient: 0.1,
      maxLights: 32,
      shadows: true,
      maxShadowCastingLights: 8,
      maxShadowsPerLight: 32,
      resolution: LIGHT_RES,
      shadowResolution: 1,
      sun: {
        enabled: true,
        startHour: HOUR,
        shadowAlpha: 0.6,
        dayCycle: { enabled: false },
        ...(NIGHT ? { night: { intensity: 0.3, color: 0x5473f2, from: 0.4, to: 0.1 } } : {}),
        ...(COLORS ? { colors: [{ hour: 0, color: 0xff00ff }, { hour: 24, color: 0x00ff00 }] } : {}),
      },
    },
  };
  static assets = {
    textures: {
      ground: '/demos/img/box_100_100.png',
      barrel1: '/demos/img/bola.png',
    },
    ...(ANIMATED ? { spritesheets: { civil1: { json: '/demos/img/civil1.json', png: '/demos/img/civil1.png' } } } : {}),
    shaders: {
      dxPass: { webgl: '/tests/bench/stressScenes/shaders/dxPass.frag', webgpu: '/tests/bench/stressScenes/shaders/dxPass.wgsl' },
      dxVignette: { webgl: '/tests/bench/stressScenes/shaders/dxVignette.frag', webgpu: '/tests/bench/stressScenes/shaders/dxVignette.wgsl' },
      dxVignettePoint: { webgl: '/tests/bench/stressScenes/shaders/dxVignettePoint.frag', webgpu: '/tests/bench/stressScenes/shaders/dxVignettePoint.wgsl' },
      dxSource: { webgl: '/tests/bench/stressScenes/shaders/dxSource.frag', webgpu: '/tests/bench/stressScenes/shaders/dxSource.wgsl' },
    },
  };
  static entities = [
    [DxCaptureProp, PROPS],
    [DxCaptureLamp, 64],
    [DxCaptureShade, 8],
    [DxCaptureWalker, 24],
  ];

  create() {
    const rng = mulberry32(SEED);
    Sun.setTimeOfDay(HOUR);
    for (let i = 0; i < PROPS; i++) {
      DxCaptureProp.spawn({ x: 40 + rng() * (WORLD_W - 80), y: 40 + rng() * (WORLD_H - 80), z: LIFT > 0 && i % 3 === 0 ? LIFT : 0 });
    }
    for (let i = 0; i < LIGHTS; i++) {
      DxCaptureLamp.spawn({ x: 80 + rng() * (WORLD_W - 160), y: 80 + rng() * (WORLD_H - 160) + LAMP_SHIFT });
    }
    if (ANIMATED) {
      // Each kind of hold: frames inside the animation, past its end looping (wrapped) and once (held on the last).
      const animations = ['walk_down', 'slash_left', 'thrust_right', 'spellcast_up', 'shoot_down', 'walk_right'];
      for (let i = 0; i < 24; i++) {
        DxCaptureWalker.spawn({
          x: 60 + (i % 8) * 150, y: 120 + Math.floor(i / 8) * 220,
          animation: animations[i % animations.length], frame: (i * 5) % 17, loop: i % 3 !== 0, flip: i % 4 === 1,
          speed: ANIMATED_PLAYING ? 0.1 + 0.05 * (i % 5) : 0, z: LIFT > 0 && i % 3 === 0 ? LIFT : 0,
        });
      }
    }
    if (DECO) {
      for (let i = 0; i < 4; i++) {
        Decoration.spawn({ x: 800 + i * 60, y: 200 + i * 30, texture: 'ground', layer: 'overlay', tint: 0x000000, scaleX: 1.5, scaleY: 1.5 });
      }
    }
    if (SHADE) {
      for (let i = 0; i < 4; i++) {
        DxCaptureShade.spawn({ x: 400 + i * 120, y: 300 + i * 40, alpha: SHADE_MESH_ALPHA });
      }
    }
    if (ZOOM !== 1) Camera.setZoom(ZOOM);
    this.panFrame = PAN_FROM_END ? PAN_FRAMES : 0;
    this.placeCamera();
  }

  /** The camera at the pan's frame (`?panX=`, `?panY=`): the centre at 0, the pan's end from PAN_FRAMES on. */
  placeCamera() {
    const k = Math.min(this.panFrame, PAN_FRAMES) / PAN_FRAMES;
    Camera.centerOn(WORLD_W * 0.5 + PAN_X * k, WORLD_H * 0.5 + PAN_Y * k);
  }

  update() {
    if ((PAN_X === 0 && PAN_Y === 0) || this.panFrame >= PAN_FRAMES) return;
    this.panFrame++;
    this.placeCamera();
  }
}
