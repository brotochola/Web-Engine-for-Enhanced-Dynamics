// The piece characters of a scene (assets.LpcCharacters and assets.AdobeAnimateAnimations), from their files: each one's
// clip tables (what plays and draws it, AdobeAnimRegistry's shape) and the sprite sheet of its pieces, which the atlas packs.

import { AdobeAnimCompiler } from '../util/adobeAnimCompiler.js';
import { lpcPieceAsset, pieceSheetJson } from './animationClips.js';
import { decodeLpc } from './lpcFile.js';
import { sharePieceTables } from './pieceTables.js';

/**
 * N-523: an `assets.LpcCharacters` entry, `{ url, excludedActions? }`, checked: its url and the actions not to load
 * (none when left out). Anything else throws, naming the character.
 */
function lpcCharacterEntry(assetName, entry) {
  const shape = `{ url: '/path/${assetName}.lpc', excludedActions: ['action', ...] } (excludedActions optional)`;
  if (entry === null || typeof entry !== 'object' || typeof entry.url !== 'string') {
    throw new Error(`assets.LpcCharacters.${assetName} must be ${shape}, got ${JSON.stringify(entry)}`);
  }
  const excluded = entry.excludedActions ?? [];
  if (!Array.isArray(excluded) || excluded.some((a) => typeof a !== 'string')) {
    throw new Error(`assets.LpcCharacters.${assetName}.excludedActions must be an array of action names, got ${JSON.stringify(excluded)}`);
  }
  return { url: entry.url, excludedActions: excluded };
}

/**
 * N-519: an .lpc character's maps for the atlas's twin page, in the shape a sheet's loaded maps take
 * (atlasBuild.js loadSpritesheet): its normal map alone. The .lpc's normals are the card's (x along the piece, y up it, z
 * towards the camera), the frame's camera space a sheet's normal map holds; each layer's turn and flip turn them where
 * the G-buffer writes them. The relief (how far a pixel bulges out of its card) stays out: it is no height above the
 * floor. `key` is the file, so two entries of one file share the twin's rectangles.
 */
function lpcNormalMaps(normalImg, url) {
  return { heightImg: null, normalImg, reliefImg: null, maxHeight: 0, key: JSON.stringify(['lpc', url]), heightScale: 1 };
}

const pictureOf = (bytes) => createImageBitmap(new Blob([bytes], { type: 'image/png' }));

async function loadLpc(assetName, entry, { lit, read }) {
  const { url, excludedActions } = lpcCharacterEntry(assetName, entry);
  const lpc = await decodeLpc(await read(url, `.lpc character "${assetName}"`));
  const asset = lpcPieceAsset(assetName, lpc.doc, excludedActions);
  const [img, normalImg] = await Promise.all([pictureOf(lpc.png), lit && lpc.maps !== null ? pictureOf(lpc.maps.normal) : null]);
  return {
    asset,
    sheet: {
      jsonData: pieceSheetJson(asset, { w: img.width, h: img.height }, lpc.doc.pieces),
      img,
      pieces: true,
      maps: normalImg !== null ? lpcNormalMaps(normalImg, url) : null,
    },
  };
}

async function loadAdobe(assetName, config, { read }) {
  const json = async (url, what) => JSON.parse(new TextDecoder().decode(await read(url, `Adobe asset "${assetName}" ${what} JSON`)));
  const [atlasData, animationData, img] = await Promise.all([
    json(config.atlas, 'atlas'),
    json(config.animation, 'animation'),
    read(config.png, `Adobe asset "${assetName}" picture`).then(pictureOf),
  ]);
  return {
    asset: AdobeAnimCompiler.compile(assetName, animationData, atlasData),
    sheet: { jsonData: AdobeAnimCompiler.buildAtlasSpritesheetJson(atlasData), img, pieces: true },
  };
}

/** Of a compiled character, what only its sheet's making and the tests read. */
function runtimePart({ pieceSpriteNames, rectSprites, partSprites, frameNames, ...asset }) {
  return asset;
}

/**
 * Load a scene's piece characters, the .lpc ones as declared, then the Adobe ones: the atlas ranks sheets by this order
 * (orderAtlasByDeclaration) and their ids follow it, so N-524 none depends on which load ends first. One that fails is
 * reported and left out.
 * @param {{ LpcCharacters: object, AdobeAnimateAnimations: object }} sources
 * @param {{ lit: boolean, read: (url: string, what: string) => Promise<ArrayBuffer> }} opts lit: their normal maps too
 * @returns {Promise<{ characters: Record<string, object>, sheets: Record<string, object>, spriteNames: Record<string, string[]>,
 *   failed: number }>} characters: their tables, in shared memory, the pieces' texture ids 0 until resolvePieceTextures;
 *   sheets: the atlas's, decoded; spriteNames: the picture in its sheet of each one's pieces
 */
export async function loadPieceAssets({ LpcCharacters, AdobeAnimateAnimations }, opts) {
  const orReport = (kind, load) => ([name, entry]) => load(name, entry, opts).then((loaded) => ({ name, ...loaded }), (error) => {
    console.error(`❌ Failed to prepare ${kind} "${name}":`, error);
    return null;
  });
  const loads = await Promise.all([
    ...Object.entries(LpcCharacters).map(orReport('.lpc character', loadLpc)),
    ...Object.entries(AdobeAnimateAnimations).map(orReport('Adobe Animate asset', loadAdobe)),
  ]);
  const loaded = loads.filter((l) => l !== null);
  sharePieceTables(loaded.map(({ asset }) => asset));
  const byName = (value) => Object.fromEntries(loaded.map((l) => [l.name, value(l)]));
  return {
    characters: byName(({ asset }) => runtimePart(asset)),
    sheets: byName(({ sheet }) => sheet),
    spriteNames: byName(({ asset }) => asset.pieceSpriteNames),
    failed: loads.length - loaded.length,
  };
}

/**
 * Write each character's `pieceTextureId`: the texture of each piece's picture in the packed atlas. In the shared tables, so
 * whoever holds them sees it.
 * @param {Awaited<ReturnType<typeof loadPieceAssets>>} loaded
 * @param {import('./atlas/atlasTables.js').AtlasTables} atlas
 */
export function resolvePieceTextures({ characters, spriteNames }, atlas) {
  for (const [name, { pieceTextureId }] of Object.entries(characters)) {
    const sheet = atlas.sheetOf(name);
    spriteNames[name].forEach((sprite, piece) => {
      const animation = sheet > 0 ? atlas.globalOf(sheet, atlas.indexIn(sheet, sprite)) : -1;
      pieceTextureId[piece] = animation < 0 ? 0 : atlas.animationStart[animation];
    });
  }
}
