// DX-GPUANIM: N characters of demos/img/lpc (m01 alone by default), each playing one of the LPC fork bench's
// actions (three walks, a shot, a death) at a seeded rate; the walkers go back and forth and turn. Phase 5 draws them on
// the CPU path (one queue row per layer); phase 6 will on the GPU.
//   ?characters=<n>   the characters (default 2000, at most 400 000; the bench runner takes ?count for itself)
//   ?zoom=<z>    the camera's zoom (default 1; 2 with ?lit=1, whose small crowd would be tiny)
//   ?seed=<n>    the layout's seed (default 1)
//   ?walk=0      the walkers play their walks standing
//   ?keyed=1     Pixi packs and sorts the sprites (preRender.packGpuSprites 'pixi'), so its frames go keyed: the mode
//                phase 6 expands the pieces on the GPU in (the engine's default since DX-ONEPATH)
//   ?pack=preRender   pre-render packs and sorts the sprites (no keyed frames: the pieces expand on the CPU)
//   ?variety=<n> n different characters dealt round the crowd, demos/img/lpc's in its index.json's order: m01, w01, m02,
//                w02... then the police (lpcCrowd/lpcCharacters.js; at most 47); the atlas may grow to 8192 a side.
//                Default 1 (m01 alone)
//   ?atlas=<side>     the atlas's largest side (default 4096, 8192 with ?variety=), and an opaque filler picture of about
//                side × (side - 3600) in it, never drawn, so the atlas is about side × side whatever the characters need
//                (tests/results/lpcCrowd/atlas-fill-<side>.png, made by lpcCrowd/atlasFillPng.mjs): what a GPU does with
//                a 16384² atlas
//   ?page=<side>  the atlas's pages' largest side (assets.maxAtlasWidth and maxAtlasHeight), no filler: an atlas larger
//                than one goes on several pages, the layers of one texture array (DX-ONEPATH step 5)
//   ?baked=1     the atlas is a bake of this ?variety= and ?atlas= and ?lit= (scripts/bakeBigAtlas.mjs) instead of
//                packed at boot: no .lpc file is read. Errors, naming the command, when the bake is missing
//   ?backend=webgpu   the renderer's backend (default webgl)
//   ?still=1     a still crowd for captures (compareCaptures): nobody walks, and each action is held at a seeded point
//                of its clock
//   ?lit=1       lit and still: a fixed low sun and 4 lamps cast every character's shadow (each root a ShadowCaster) over
//                a grass floor; implies ?still=1, and ?characters defaults to 60 instead of 2000 (lighting is off without it)
//   ?shareNormals=<degrees>  with ?lit=1: assets.shareNormalsWithinAngle, here in degrees: the mean angle within which
//                the characters share their normal maps (default: the engine's; 0: identical maps only)
//   ?casterWays=1  with ?lit=1: the characters take, in turn, the ShadowCaster ways a character of layers honours (N-487,
//                casterWaysKnob.js): the default, sun.clear(), lamps.clear(), opacity 0.4, heightScale 1.8, baseRadius 10
//   ?glow=add    lighting.lightGlow 'add': the halos in the lightGlows layer's batch, added over everything (the engine
//                lays out its rows whatever lighting.enabled says); with ?lit=1 the lamps carry a halo (glow 0.9) drawn
//                there. Default: the engine's ('sorted'), the lamps without a halo
//   ?ends=1      the characters' type has a static onAnimationEnd that counts (lpcCrowdEntities.js LpcCrowdEndCharacter),
//                so the logic workers' end pass scans the crowd every frame, as a game listening to its characters' ends
//                does: the shots and deaths are told once each, the walks loop (WS-4's owner load)
//   ?events=1    every character plays m16_shoot looping (a fire and an eject event three times a pass) and the type has a
//                static onAnimationEvent that counts (lpcCrowdEntities.js LpcCrowdEventCharacter), so the logic workers'
//                step-event pass tells the crowd's events every frame (WS-6's owner load)
import { CASTER_WAYS } from './casterWaysKnob.js';
import {
  LPC_CROWD_ACTIONS, LPC_EVENT_ACTION, LpcCrowdCharacter, LpcCrowdEndCharacter, LpcCrowdEventCharacter, LpcCrowdLamp,
} from './lpcCrowd/lpcCrowdEntities.js';
import { LPC_CHARACTERS, LPC_GENERATED_DIR, lpcCharacterAssets } from './lpcCrowd/lpcCharacters.js';

const { Scene, Camera, Sun, seededRandom, LAYER_KIND } = WEED;

const LIT = WEED.params?.get('lit') === '1';
const COUNT = Math.min(Math.max(parseInt(WEED.params?.get('characters') ?? '', 10) || (LIT ? 60 : 2000), 1), 400000);
const ZOOM = Number(WEED.params?.get('zoom') ?? (LIT ? 2 : 1)) || 1;
const SEED = (parseInt(WEED.params?.get('seed') ?? '', 10) || 1) >>> 0;
const KEYED = WEED.params?.get('keyed') === '1';
const VARIETY = Math.min(Math.max(parseInt(WEED.params?.get('variety') ?? '', 10) || 1, 1), LPC_CHARACTERS.length);
/** The characters' asset names: the first VARIETY of demos/img/lpc (m01, w01, m02, ...). */
const CHARACTERS = LPC_CHARACTERS.slice(0, VARIETY);
const ENDS = WEED.params?.get('ends') === '1';
const EVENTS = WEED.params?.get('events') === '1';
/** The crowd's type: ?events=1 the one that hears its steps' events, ?ends=1 the one that hears its ends. */
const CHARACTER = EVENTS ? LpcCrowdEventCharacter : ENDS ? LpcCrowdEndCharacter : LpcCrowdCharacter;
/** ?atlas=: the atlas's largest side, and its filler's size (a band of 3600 rows left for the characters). */
const ATLAS_SIDE = Math.min(Math.max(parseInt(WEED.params?.get('atlas') ?? '', 10) || 0, 0), 16384);
const ATLAS_FILL = ATLAS_SIDE > 0 ? { w: ATLAS_SIDE - 8, h: ATLAS_SIDE - 3600 } : null;
/** ?page=: the pages' largest side, without a filler (0: ?atlas='s, or the default). */
const PAGE_SIDE = Math.min(Math.max(parseInt(WEED.params?.get('page') ?? '', 10) || 0, 0), 16384);
/** ?shareNormals=: assets.shareNormalsWithinAngle, in degrees (NaN: the engine's default). */
const SHARE_NORMALS = parseFloat(WEED.params?.get('shareNormals') ?? '');
/** ?baked=1: where this variety's bake is (out of git). */
const BAKED = WEED.params?.get('baked') === '1';
const BAKED_DIR = `${LPC_GENERATED_DIR}/baked/v${VARIETY}${ATLAS_SIDE > 0 ? `-a${ATLAS_SIDE}` : ''}${LIT ? '-lit' : ''}`;
if (BAKED) {
  const found = await fetch(`${BAKED_DIR}/bigAtlas.bin`, { method: 'HEAD' }).then((r) => r.ok, () => false);
  if (!found) {
    const query = `--query variety=${VARIETY}${ATLAS_SIDE > 0 ? ` --query atlas=${ATLAS_SIDE}` : ''}${LIT ? ' --query lit=1' : ''}`;
    throw new Error(`lpcCrowdScene ?baked=1: no baked atlas in ${BAKED_DIR}. Run: node scripts/bakeBigAtlas.mjs `
      + `--scene /tests/bench/stressScenes/lpcCrowdScene.js --export LpcCrowdScene --out ${BAKED_DIR.slice(1)} ${query}`);
  }
}
const PACK_PRERENDER =WEED.params?.get('pack') === 'preRender';
const STILL = LIT || WEED.params?.get('still') === '1';
const BACKEND = WEED.params?.get('backend') === 'webgpu' ? 'webgpu' : 'webgl';
/** ?glow=add: the halos added over everything (lighting.lightGlow 'add'), not sorted among the characters. */
const GLOW_ADD = WEED.params?.get('glow') === 'add';
/** A character every 48 px of a 16:9 grid in a 16:9 world with a margin: zoomed out as far as the world allows (the
 * camera stops at its edges), a 16:9 view shows every character. */
const COLS = Math.ceil(Math.sqrt((COUNT * 16) / 9));
const ROWS = Math.ceil(COUNT / COLS);
const WORLD_W = Math.max(2000, COLS * 48 + 400, Math.ceil(((ROWS * 48 + 400) * 16) / 9));
const WORLD_H = Math.ceil((WORLD_W * 9) / 16);
/** ?lit=1: the sun's fixed direction (degrees: 0 east, 90 south) and elevation, low so the shadows are long. */
/** The sun, radians: 3π/4 (135°, its shadows down-left), 0.49 above the horizon (28°). */
const SUN_ANGLE = (3 * Math.PI) / 4;
const SUN_ELEVATION = 0.49;
/** ?lit=1: the lamps' height over the floor and reach (px), their places in fractions of the crowd's width and height. */
const LAMP_ELEVATION = 110;
const LAMP_RADIUS = 200;
const LAMP_AT = [[0.2, 0.3], [0.8, 0.3], [0.2, 0.8], [0.8, 0.8]];
/** ?glow=add with ?lit=1: the lamps' halo alpha. */
const LAMP_GLOW = 0.9;

export const stressSceneConfig = {
  requested: {
    characters: COUNT, zoom: ZOOM, seed: SEED, keyed: KEYED ? 1 : 0, still: STILL ? 1 : 0, backend: BACKEND, lit: LIT ? 1 : 0,
    variety: VARIETY, atlas: ATLAS_SIDE, page: PAGE_SIDE, baked: BAKED ? 1 : 0, shareNormals: SHARE_NORMALS >= 0 ? SHARE_NORMALS : 'default', casterWays: CASTER_WAYS ? 1 : 0,
    glow: GLOW_ADD ? 'add' : 'default', ends: ENDS ? 1 : 0, events: EVENTS ? 1 : 0,
  },
};

export class LpcCrowdScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    physics: { gravity: { x: 0, y: 0 } },
    particle: { maxParticlesPerThread: 0, decals: false },
    renderer: { ySort: true, backend: BACKEND },
    // ?variety=: about 0.8 M atlas px a character (its pieces packed), so more than about 20 need more than 4096 a side.
    assets: {
      ...(PAGE_SIDE > 0
        ? { maxAtlasWidth: PAGE_SIDE, maxAtlasHeight: PAGE_SIDE }
        : ATLAS_SIDE > 0
          ? { maxAtlasWidth: ATLAS_SIDE, maxAtlasHeight: ATLAS_SIDE }
          : VARIETY > 1 ? { maxAtlasWidth: 8192, maxAtlasHeight: 8192 } : {}),
      ...(SHARE_NORMALS >= 0 ? { shareNormalsWithinAngle: (SHARE_NORMALS * Math.PI) / 180 } : {}),
    },
    ...(LIT
      ? {
          // The floor the shadows fall on (the light pass multiplies it).
          layers: { ground: { kind: LAYER_KIND.TILING, texture: 'pasto', tileScale: 1, parallax: 1, zIndex: 0 } },
          lighting: {
            enabled: true,
            baseAmbient: 0.12,
            shadows: true,
            maxLights: 16,
            maxShadowCastingLights: 8,
            maxShadowsPerLight: 64,
            sun: {
              enabled: true, angle: SUN_ANGLE, elevation: SUN_ELEVATION, intensity: 0.45, color: 0xfff4e0,
              shadowAlpha: 0.75, dayCycle: { enabled: false },
            },
            ...(GLOW_ADD ? { lightGlow: 'add' } : {}),
          },
        }
      : { lighting: { enabled: false, ...(GLOW_ADD ? { lightGlow: 'add' } : {}) } }),
    preRender: {
      ...(KEYED ? { packGpuSprites: 'pixi', sortSprites: 'pixi' } : {}),
      ...(PACK_PRERENDER ? { packGpuSprites: 'preRender', sortSprites: 'preRender' } : {}),
    },
  };

  static assets = {
    LpcCharacters: lpcCharacterAssets(CHARACTERS),
    textures: {
      ...(LIT ? { pasto: '/demos/lightBenchScene/assets/pasto.png' } : {}),
      ...(ATLAS_FILL ? { atlasFill: `${LPC_GENERATED_DIR}/atlas-fill-${ATLAS_SIDE}.png` } : {}),
    },
    ...(BAKED ? { bigAtlas: { data: `${BAKED_DIR}/bigAtlas.bin`, image: `${BAKED_DIR}/bigAtlas.webp` } } : {}),
  };

  static entities = LIT ? [[CHARACTER, COUNT], [LpcCrowdLamp, LAMP_AT.length]] : [[CHARACTER, COUNT]];

  create() {
    // The layout's numbers, the same every run of a seed.
    const rng = seededRandom(SEED);
    const startX = (WORLD_W - COLS * 48) * 0.5;
    const startY = (WORLD_H - ROWS * 48) * 0.5;
    for (let i = 0; i < COUNT; i++) {
      const action = LPC_CROWD_ACTIONS[(rng() * LPC_CROWD_ACTIONS.length) | 0];
      const angle = rng() * Math.PI * 2;
      const speed = 0.6 + rng() * 0.6;
      CHARACTER.spawn({
        x: startX + (i % COLS) * 48 + 24,
        y: startY + Math.floor(i / COLS) * 48 + 48,
        // ?events=1: the action with events for everyone, looping (the seed's draws as without it).
        action: EVENTS ? LPC_EVENT_ACTION : action,
        ...(EVENTS ? { loop: true } : {}),
        asset: CHARACTERS[i % CHARACTERS.length],
        direction: (rng() * 4) | 0,
        rate: 0.8 + rng() * 0.4,
        walkVx: STILL ? 0 : Math.cos(angle) * speed,
        walkVy: STILL ? 0 : Math.sin(angle) * speed,
        // One more draw of the seed a character: a still crowd's layout is its own.
        ...(STILL ? { stillUnits: Math.floor(rng() * 3000) } : {}),
        // ?casterWays=1: its turn in the crowd, which picks its ShadowCaster way (no draw of the seed).
        order: i,
      });
    }
    if (LIT) {
      Sun.angle = SUN_ANGLE;
      Sun.elevation = SUN_ELEVATION;
      for (const [fx, fy] of LAMP_AT) {
        LpcCrowdLamp.spawn({
          x: startX + fx * COLS * 48, y: startY + fy * ROWS * 48, radius: LAMP_RADIUS, elevation: LAMP_ELEVATION,
          // ?glow=add: a halo on each lamp, which the lightGlows layer's batch draws.
          glow: GLOW_ADD ? LAMP_GLOW : 0,
        });
      }
    }
    // A still camera on the crowd's centre (a free one eases in from the origin: captures would catch it on its way).
    Camera.centerOn(WORLD_W * 0.5, WORLD_H * 0.5);
    Camera.setZoom(ZOOM);
    // The zoom moves the view off its centre (a still camera is set again once zoomed).
    if (LIT) Camera.centerOn(WORLD_W * 0.5, WORLD_H * 0.5);
  }
}
