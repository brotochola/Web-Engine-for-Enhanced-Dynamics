/**
 * DX-GUARDS C1: the keys a scene's config may hold. A key the engine never reads does nothing, and a misspelt one
 * (`ligthing`, `renderer.backed`) used to be ignored in silence. The scene now names each one at load, once, with the
 * nearest key it may have meant (Scene._applyConfigDefaults).
 *
 * The schema is built from the defaults (configDefaults.js), so a key with a default is known without being listed
 * here; the lists below are the keys the engine reads that have no default. tests/node/configKeys.test.js checks both
 * ways: every default is known, and every `config.<section>.<key>` the engine's source reads is known.
 *
 * A node is an object of key → true (a value), another node (a section), or ANY (anything below is the game's: a
 * shader's uniforms, the sun's colour table). NAMED in a node means its keys are names the game chooses (layers, audio
 * channels), each checked against the node NAMED points to.
 *
 * Top-level keys the schema does not know are the game's own data (a scene may carry its own settings in config), so
 * only one that looks like a misspelt engine key is named.
 */
import {
  ASSETS_DEFAULTS,
  AUDIO_DEFAULTS,
  BULLET_DEFAULTS,
  CAMERA_DEFAULTS,
  DEBUG_DEFAULTS,
  DECORATION_DEFAULTS,
  LAYER_DEFAULTS,
  LIGHTING_DEFAULTS,
  LOGIC_DEFAULTS,
  NAVIGATION_DEFAULTS,
  PARTICLE_DEFAULTS,
  PHYSICS_DEFAULTS,
  PRE_RENDER_DEFAULTS,
  RENDERER_DEFAULTS,
  SCENE_DEFAULTS,
  SPATIAL_DEFAULTS,
  SUN_DEFAULTS,
  TWEEN_DEFAULTS,
} from './configDefaults.js';

export const ANY = 'any';
export const NAMED = '*';

function keys(...sources) {
  const node = {};
  for (const src of sources) {
    for (const k of Array.isArray(src) ? src : Object.keys(src)) node[k] = true;
  }
  return node;
}

const XY = keys(['x', 'y']);
const COMPRESSOR = keys(['threshold', 'ratio', 'attack', 'release']);

/** A layer's own keys (config.layers.<name>); its shader block is the shader's. Keys from `_` on are the engine's. */
const LAYER = {
  ...keys(LAYER_DEFAULTS, [
    'zIndex', 'kind', 'maxItems', 'alphaBySun', 'dynamicResolution', 'margin', 'parallax', 'zoomParallax', 'pixelSnap',
    'resource', 'scale', 'sortWithEntities', 'sunProjected', 'volumeFloor', 'texture', 'textureId', 'tileScale',
    'tilemap', 'maxParticles', 'gpuRings',
  ]),
  shader: ANY,
};

export const SCENE_CONFIG_SCHEMA = Object.freeze({
  ...keys(SCENE_DEFAULTS, ['canvasWidth', 'canvasHeight']),
  gravity: XY,
  physics: {
    ...keys(PHYSICS_DEFAULTS, ['publishContactRing', 'deriveSpeed', 'box2dWorkerCount']),
    gravity: XY,
    liquidFun: keys(PHYSICS_DEFAULTS.liquidFun),
  },
  spatial: keys(SPATIAL_DEFAULTS),
  // The kernel switches have their own warning (Scene._applyConfigDefaults).
  wasm: ANY,
  particle: keys(PARTICLE_DEFAULTS, ['decalsTilePixelSize']),
  decoration: keys(DECORATION_DEFAULTS),
  bullet: keys(BULLET_DEFAULTS),
  tween: keys(TWEEN_DEFAULTS),
  audio: {
    ...keys(AUDIO_DEFAULTS),
    compressor: COMPRESSOR,
    channels: { [NAMED]: { ...keys(['volume', 'pan', 'maxVoices']), compressor: COMPRESSOR } },
  },
  assets: keys(ASSETS_DEFAULTS),
  logic: keys(LOGIC_DEFAULTS, ['tickBuckets']),
  renderer: keys(RENDERER_DEFAULTS),
  preRender: keys(PRE_RENDER_DEFAULTS),
  lighting: {
    // directionalCasters and maxShadowSprites: outputs, the scene sets them (sceneWorkerBootstrap, from its classes; the
    // shadow queue's rows from maxShadowCastingLights x maxShadowsPerLight). A game that sets maxShadowSprites is told it is retired.
    ...keys(LIGHTING_DEFAULTS, ['directionalCasters', 'maxShadowSprites']),
    normalShading: {
      sun: keys(LIGHTING_DEFAULTS.normalShading.sun),
      lamps: keys(LIGHTING_DEFAULTS.normalShading.lamps),
    },
    sun: {
      ...keys(SUN_DEFAULTS),
      dayCycle: keys(SUN_DEFAULTS.dayCycle),
      night: keys(SUN_DEFAULTS.night),
      colors: ANY,
    },
  },
  camera: keys(CAMERA_DEFAULTS),
  navigation: keys(NAVIGATION_DEFAULTS),
  debug: keys(DEBUG_DEFAULTS),
  layers: { [NAMED]: LAYER },
});

/**
 * Keys the engine read once and no longer does: path → why. A layer's keys are under `layers.*` (any layer's name).
 * DX-ONEPATH: the format and diagnostic switches that went (each path is the one it always takes now), the renames
 * (the new key is named), and the capacity keys that size themselves.
 */
export const RETIRED_CONFIG_KEYS = Object.freeze({
  'lighting.keyedCasters': 'the caster rows are always keyed (a frame whose casters ask for their own way takes full rows by itself)',
  'lighting.gbuffer': 'the G-buffer is always drawn in one pass with two targets (a pass each where that target cannot be made)',
  'lighting.footprintSolids': 'the sheet footprints decide: a render with them casts its solid swept to them',
  'lighting.wallCache': 'a still lamp among still walls always keeps its row',
  'lighting.lampMapCache': 'a still lamp always keeps the shadows of its volumes in a cache',
  'lighting.lightCullingTileSize': 'the light screen tiles are 16 px',
  'lighting.maxShadowSprites': 'it is maxShadowCastingLights x maxShadowsPerLight, always',
  'lighting.particleLights': 'it is lighting.maxParticleLights now: the most particle lights a frame draws, 0 off',
  'lighting.shadowsEnabled': 'it is lighting.shadows now',
  'lighting.sun.dayCycle.speed': 'dayDurationMinutes says how long a day is',
  'assets.twinFormat': 'the format of the twin page follows the maps the sheets bring',
  'assets.heuristic': 'the atlas packs with best-short-side',
  'debug.collectGpuStats': 'it did nothing: the engine has no GPU clock',
  'camera.yaw': 'nothing read it',
  'particle.expoLutSize': 'the table has 256 entries, made when the engine loads',
  'preRender.backpressure': 'it is debug.preRenderBackpressure now (a switch for benches; a game keeps the default)',
  'preRender.adobeTablesMB': 'the Adobe and .lpc tables are sized from the assets compiled at load',
  'preRender.skipCull': 'the viewport test skips itself while the camera cull box holds the whole world',
  'renderer.autoGenerateMipmaps': 'it is renderer.mipmaps now',
  'layers.*.ySorting': 'it is ySort now, as renderer.ySort is for the entities layer',
  'layers.*.maxItemsPerLayer': 'the rows of a layer are its maxItems (5000 when it sets none)',
  'renderer.tilemapCull': 'tilemaps upload once, there is no chunk stream',
  'preRender.numberOfPreRenderWorkers': 'there is one pre-render worker',
  'lighting.groundScaleY': 'the floor\'s foreshortening is config.camera.floorScaleY now, or camera.pitch (DX-CAMERA)',
  'lighting.faces':
    'faces turn on by themselves when a decoration carries a normal (Decoration.spawn\'s faceNormalX...); the sun\'s share ' +
    'from the sky is config.lighting.sun.skyLight (1 - sunDirect), and a px of height rises config.camera.heightScaleY ' +
    '(DX-BARRIOS)',
  'lighting.emissive': 'it is config.lighting.unshaded now, yes or no (DX-UNSHADED)',
  'lighting.raycasted':
    'walls are config.lighting.walls now: a scene asks for them, whatever its camera\'s pitch, and the one light pass reads ' +
    'them (OL-4)',
  'lighting.maxOccluderSelfLit':
    'it capped the fills the old raycast pass drew over its walls; the light pass lights a wall\'s own pixels itself now, ' +
    'and every wall a light reaches is named, without a cap (OL-15)',
  'physics.maxFixtures': 'it is physics.maxFixturePoolSize, the scene\'s one pool of extra shapes (N-303 CR-34)',
  'lighting.sun.shadowMinLengthRatio':
    'a shadow is as long as the sun\'s elevation makes it, up to lighting.sun.shadowMaxLengthRatio; a sun overhead casts ' +
    'none past its caster\'s foot, so lighting.sun.maxElevation under 90 keeps one at noon (N-468)',
  'lighting.sun.shadowStretchAlphaFactor':
    'a long shadow is as dark as a short one: the sun\'s map takes out lighting.sun.shadowAlpha of the sun whatever the ' +
    'length, and a layer\'s shadow (Sun.shadowOpacity) is made as dark as the map\'s (N-468)',
});

/** Optimal string alignment distance, letters compared without case. */
export function keyDistance(a, b) {
  const s = a.toLowerCase();
  const t = b.toLowerCase();
  const m = s.length;
  const n = t.length;
  const d = [];
  for (let i = 0; i <= m; i++) d.push(new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) d[i][0] = i;
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) v = Math.min(v, d[i - 2][j - 2] + 1);
      d[i][j] = v;
    }
  }
  return d[m][n];
}

/** The closest of `candidates` to `key`, if it is close enough to be a misspelling of it; else null. */
export function nearestKey(key, candidates) {
  const limit = key.length <= 4 ? 1 : key.length <= 8 ? 2 : 3;
  let best = null;
  let bestD = Infinity;
  for (const c of candidates) {
    const dist = keyDistance(key, c);
    if (dist < bestD) {
      bestD = dist;
      best = c;
    }
  }
  return bestD <= limit ? best : null;
}

const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && !ArrayBuffer.isView(v);

/** Where else `key` is a key: `decoration.maxDecorations` for a `maxDecorations` put under `particle`. */
function elsewhere(key, here) {
  for (const [section, node] of Object.entries(SCENE_CONFIG_SCHEMA)) {
    if (section === here || !plain(node)) continue;
    if (node[key] === true) return `${section}.${key}`;
  }
  return null;
}

function walk(value, node, path, section, out) {
  for (const key of Object.keys(value)) {
    if (key.startsWith('_')) continue;
    const at = path ? `${path}.${key}` : key;
    // A layer's key is looked up under layers.* (the layer's name is the game's).
    const retiredAt = at.startsWith('layers.') ? `layers.*.${at.split('.').slice(2).join('.')}` : at;
    if (Object.hasOwn(RETIRED_CONFIG_KEYS, retiredAt)) {
      out.push({ path: at, retired: RETIRED_CONFIG_KEYS[retiredAt] });
      continue;
    }
    const child = Object.hasOwn(node, key) ? node[key] : node[NAMED];
    if (child === undefined) {
      const known = Object.keys(node);
      out.push({ path: at, nearest: nearestKey(key, known), elsewhere: elsewhere(key, section), known });
      continue;
    }
    if (child === ANY || child === true || !plain(value[key])) continue;
    walk(value[key], child, at, section, out);
  }
}

/**
 * The keys of a scene's own config (before the defaults) that the engine does not read.
 * @param {object} config
 * @returns {{ path: string, nearest?: string|null, elsewhere?: string|null, retired?: string, known?: string[] }[]}
 */
export function unknownConfigKeys(config) {
  const out = [];
  if (!plain(config)) return out;
  const top = Object.keys(SCENE_CONFIG_SCHEMA);
  for (const key of Object.keys(config)) {
    const node = SCENE_CONFIG_SCHEMA[key];
    if (node === undefined) {
      // The game's own data, unless it looks like a misspelt engine key.
      const nearest = nearestKey(key, top);
      if (nearest) out.push({ path: key, nearest, elsewhere: null, known: top });
      continue;
    }
    if (node === ANY || node === true || !plain(config[key])) continue;
    walk(config[key], node, key, key, out);
  }
  return out;
}

/** The warning's line for one unknown key, without `WeedJS: `. */
export function unknownConfigKeyText(sceneName, item) {
  const where = `${sceneName}.config.${item.path}`;
  if (item.retired) return `${where} does nothing any more (${item.retired}). Remove it.`;
  const parent = item.path.includes('.') ? item.path.slice(0, item.path.lastIndexOf('.')) : '';
  if (item.nearest) {
    return `${where} is not a config key, so it does nothing. Did you mean ${parent ? `${parent}.` : ''}${item.nearest}?`;
  }
  if (item.elsewhere) return `${where} is not a config key there, so it does nothing; ${item.elsewhere} is.`;
  const list = item.known.length > 12 ? `${item.known.slice(0, 12).join(', ')}, …` : item.known.join(', ');
  return `${where} is not a config key, so it does nothing. The keys of ${parent || 'config'}: ${list}.`;
}
