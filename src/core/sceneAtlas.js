// A scene's atlas, loaded and installed: from its bake (assets.bigAtlas), or packed from the textures, spritesheets and
// piece characters it declares. One or the other: with a bake none of those is fetched.

import { artFloorRatio, foreignArtFloor } from '../render/frameBase.js';
import { probeGpuLimits } from '../render/gpuLimits.js';
import { RENDERER_BACKEND_WEBGPU, normalizeRendererBackend, textureSideMax } from '../render/rendererBackend.js';
import { cameraFloorScaleY } from '../util/cameraView.js';
import { ASSETS_DEFAULTS } from '../util/configDefaults.js';
import { warnOnce } from '../util/dxWarn.js';
import { AdobeAnimRegistry } from './adobeAnimRegistry.js';
import { startAssetWorker } from './assetWorkerClient.js';
import { atlasSourcesOf } from './atlas/atlasSources.js';
import { loadBakedAtlas } from './atlas/bakedAtlas.js';
import { loadPackedAtlas } from './atlas/packedAtlas.js';
import { buildDirectionTable } from './spriteDirections.js';
import { SpriteSheetRegistry } from './spriteSheetRegistry.js';

/**
 * Load the scene's atlas, in the atlas worker where there is one.
 * @param {import('./scene.js').Scene} scene
 * @param {(characters: Record<string, object>) => void} onCharacters gets its piece characters' tables before the pictures
 * @returns {ReturnType<typeof loadPackedAtlas>}
 */
export async function loadSceneAtlas(scene, onCharacters) {
  const bake = scene.imageUrls?.bigAtlas;
  const worker = await startAssetWorker('atlasWorker');
  try {
    return await (bake ? loadBaked(scene, bake, worker, onCharacters) : loadPacked(scene, worker, onCharacters));
  } finally {
    scene._finishAssetWorker('atlas', worker);
  }
}

async function loadBaked(scene, bake, worker, onCharacters) {
  const sceneName = scene.constructor.name;
  const loaded = await loadBakedAtlas(bake, atlasSourcesOf(scene.imageUrls), {
    sceneName, decals: Boolean(scene.config.particle.decals), worker, onCharacters,
  });
  // DX-ONEPATH step 5: a bake's pages are what it baked; a GPU whose textures are smaller cannot hold them.
  const { w, h } = loaded.atlas.size;
  const gpuSide = await gpuSideUnder(scene, loaded.atlas.size);
  if (gpuSide > 0) {
    throw new Error(`${sceneName}: its baked bigAtlas's pages are ${w}x${h} px, past this GPU's largest texture (${gpuSide} px). `
      + `Bake it with assets.maxAtlasWidth and maxAtlasHeight at most ${gpuSide}.`);
  }
  await refuseMapsPastGpu(scene, loaded.atlas);
  return loaded;
}

async function loadPacked(scene, worker, onCharacters) {
  const { config } = scene;
  const pack = (limits) => loadPackedAtlas(atlasSourcesOf(scene.imageUrls), config, { worker, limits, onCharacters });
  const loaded = await pack();
  await refuseMapsPastGpu(scene, loaded.atlas);
  const gpuSide = await gpuSideUnder(scene, loaded.atlas.size);
  if (gpuSide === 0) return loaded;
  // DX-ONEPATH step 5: pages within the GPU's largest texture: past it, packed again on pages of its side.
  for (const bitmap of [...loaded.imageBitmaps, loaded.mapsBitmap]) bitmap?.close?.();
  const within = (key) => Math.min(config.assets?.[key] ?? ASSETS_DEFAULTS[key], gpuSide);
  return pack({ maxAtlasWidth: within('maxAtlasWidth'), maxAtlasHeight: within('maxAtlasHeight') });
}

/**
 * DX-ONEPATH step 5: the GPU's largest texture side when a page of this size passes it, else 0. The GPU is asked only for
 * pages past the side every GPU of the scene's backend holds (rendererBackend.js textureSideMax: 4 096 on WebGL, 8 192
 * on WebGPU), so a scene whose atlas fits it starts without the question.
 * @param {{ w: number, h: number } | null} size the atlas's pages', or the twin page's (N-540: one page, so past the
 *   atlas's largest side when its maps need it)
 */
async function gpuSideUnder({ config, gpuLimits }, size) {
  const side = Math.max(size?.w || 0, size?.h || 0);
  if (side <= textureSideMax(config, null)) return 0;
  const limits = gpuLimits ?? await probeGpuLimits(normalizeRendererBackend(config.renderer?.backend) === RENDERER_BACKEND_WEBGPU);
  const max = limits?.maxTextureSize || 0;
  return max > 0 && side > max ? max : 0;
}

/** N-540: the height and normal maps are one page; a GPU that cannot hold it cannot draw the scene. */
async function refuseMapsPastGpu(scene, { mapsSize }) {
  const gpuSide = await gpuSideUnder(scene, mapsSize);
  if (gpuSide === 0) return;
  throw new Error(`${scene.constructor.name}: its sheets' height and normal maps take a ${mapsSize.w}x${mapsSize.h} px page, past this GPU's `
    + `largest texture (${gpuSide} px): fewer sheets with maps, or smaller ones (a .lpc character's excludedActions leave actions out).`);
}

/**
 * DX-DIRSPRITE: a sheet's direction table, from its assets entry, else its json, else its <name>_<direction> animations;
 * null for a sheet without directions.
 */
function directionsOf(scene, atlas, sheet) {
  const { name, directions: spec, artCamera } = atlas.sheets[sheet - 1];
  const declared = scene.imageUrls?.spritesheets?.[name];
  const animations = Array.from({ length: atlas.animationsIn(sheet) }, (_, i) => atlas.nameIn(sheet, i));
  const problems = [];
  const table = buildDirectionTable(name, declared?.directions !== undefined ? declared.directions : spec, animations, problems, artCamera?.floorScaleY, declared?.excludeAnimations);
  for (const text of problems) warnOnce(`${name}:${text}`, 'DX-DIRSPRITE', text);
  if (!table) return null;
  // DX-SHADOW3D: a render with height maps stands on a contact (frameBase.js) and casts its solid, which is built from the
  // frame the camera sees: pre-render leaves such a sheet's frame alone in the sun rows. N-203: and for the lamps when left
  // to its sheet, even if the sun takes its card.
  if (atlas.sheetCastsSolid(sheet)) table.solid = true;
  if (atlas.sheetStandsOnContact(sheet)) table.contact = true;
  // A render drawn for another camera than the scene's: the lights' turns around it are its own floor's.
  const floor = cameraFloorScaleY(scene.config);
  table.floorRatio = artFloorRatio(foreignArtFloor(atlas.sheetArtFloor(sheet), scene.config, floor), floor);
  return table;
}

/** The loaded atlas in the registries: its sheets and their directions, its piece characters. */
export function installSceneAtlas(scene, { atlas, characters }) {
  const marks = {};
  atlas.sheets.forEach(({ name, pieces }, i) => {
    if (pieces) return;
    marks[name] = { directions: directionsOf(scene, atlas, i + 1), castsSolid: atlas.sheetCastsSolid(i + 1) };
  });
  SpriteSheetRegistry.installAtlas(atlas, marks);
  AdobeAnimRegistry.clearForSceneUnload();
  for (const [name, asset] of Object.entries(characters)) AdobeAnimRegistry.register(name, asset);
}
