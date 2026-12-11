// N-567: a packed atlas as a file, for a bake and for the atlas cache: its tables (atlasTables.js) and its piece characters'
// (pieceTables.js), as they lie in memory, gzipped (util/typedTree.js). The pictures are files of their own beside it, which
// it names. An atlas file of another version does not load: the scene says how to bake it again.

import { decodeTree, encodeTree, shareTree, treeFileVersion } from '../../util/typedTree.js';
import { AtlasTables } from './atlasTables.js';

const KIND = 'WEBA';
/** Bump it when the tables, or what reads them, change. */
export const ATLAS_FILE_VERSION = 2;

export const BAKE_AGAIN = 'Bake it again: open the scene without assets.bigAtlas and press Bake in the debug UI (Scene tab, Atlas), '
  + 'or in the engine\'s repository npm run bake:atlas.';

/**
 * @param {{ atlas: AtlasTables, characters: Record<string, object>, images?: string[], maps?: string | null, declared?: string }} content
 *   characters: the piece characters' tables by name, their texture ids resolved (pieceAssets.js); images: the pages' files
 *   beside this one, maps: the twin page's (null: none); declared: what it was baked from (atlasSources.js declarationHash)
 * @returns {Promise<Uint8Array>}
 */
export function encodeAtlasFile({ atlas, characters, images = [], maps = null, declared = '' }) {
  // A copy: shareTree moves the arrays of what it is given.
  const copy = (asset) => ({ ...asset });
  const tree = {
    declared,
    images,
    maps,
    atlas: copy(atlas.data),
    characters: Object.fromEntries(Object.entries(characters).map(([name, asset]) => [name, copy(asset)])),
  };
  return encodeTree(KIND, ATLAS_FILE_VERSION, shareTree(tree));
}

/**
 * Read an atlas file.
 * @param {ArrayBuffer} bytes
 * @param {string} url for the error of a file this engine does not read
 * @returns {Promise<{ atlas: AtlasTables, characters: Record<string, object>, images: string[], maps: string | null, declared: string }>}
 */
export async function decodeAtlasFile(bytes, url) {
  const version = treeFileVersion(KIND, bytes);
  if (version !== ATLAS_FILE_VERSION) {
    throw new Error(version === null
      ? `WeedJS: ${url} is no baked atlas of this engine's. ${BAKE_AGAIN}`
      : `WeedJS: ${url} is a baked atlas of version ${version}; this engine reads version ${ATLAS_FILE_VERSION}. ${BAKE_AGAIN}`);
  }
  const { atlas, ...rest } = await decodeTree(bytes);
  return { atlas: new AtlasTables(atlas), ...rest };
}
