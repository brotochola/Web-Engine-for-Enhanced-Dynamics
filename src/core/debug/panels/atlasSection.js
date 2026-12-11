// atlasSection.js — the scene's atlas in the Scene tab: look at it (DBG-6, BigAtlasInspector), or bake it (N-567): pack
// what the scene declares into the files of assets.bigAtlas and write them to a folder the developer picks.

import { createButton, createRow, createStat } from '../ui/debugDom.js';
import { bakeAtlas } from '../../atlas/atlasBake.js';
import { atlasSourcesOf, sourceFiles } from '../../atlas/atlasSources.js';
import { BigAtlasInspector } from '../../bigAtlasInspector.js';
import { SaveStore } from '../../save/saveStore.js';
import { HotReload } from '../hotReload.js';

const sizeText = (bytes) => (bytes < 1048576 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1048576).toFixed(2)} MB`);

/**
 * Where a bake's files go: a folder the developer picks, or the downloads of a browser without a folder picker.
 * @returns {Promise<{ name: string, write: (file: string, blob: Blob) => Promise<void> } | null>} null: they closed the picker
 */
async function pickFolder() {
  if (typeof window.showDirectoryPicker !== 'function') {
    return { name: 'downloads', write: async (file, blob) => SaveStore.downloadSave(blob, file) };
  }
  let folder;
  try {
    folder = await window.showDirectoryPicker({ id: 'weedjs-bake', mode: 'readwrite' });
  } catch (error) {
    if (error.name === 'AbortError') return null;
    throw error;
  }
  return {
    name: folder.name,
    async write(file, blob) {
      const writable = await (await folder.getFileHandle(file, { create: true })).createWritable();
      await writable.write(blob);
      await writable.close();
    },
  };
}

/** What a bake wrote, and the line the scene loads it with. */
export function bakeReport(files, folder) {
  const [data, image] = files;
  const written = files.map(({ name, blob }) => `${name} (${sizeText(blob.size)})`).join(', ');
  return `Written in ${folder}: ${written}.\nThe scene loads it with assets.bigAtlas: `
    + `{ data: '<path to>/${folder}/${data.name}', image: '<path to>/${folder}/${image.name}' }`;
}

export class AtlasSection {
  constructor(debugUI) {
    this.debugUI = debugUI;
    this.bakeButton = null;
    this.status = null;
  }

  create() {
    const root = document.createElement('div');
    root.style.cssText = 'margin-top:8px';
    const row = createRow('gap:8px');
    row.appendChild(createStat('Atlas:'));
    const look = createButton('🗺 Inspect', '', () => this._inspect());
    look.title = 'The atlas, its frames, and its height, normal and relief maps';
    row.appendChild(look);
    this.bakeButton = createButton('📦 Bake', '', () => this._bake());
    this.bakeButton.title = 'Packs the textures, spritesheets and characters of this scene into the files of assets.bigAtlas, '
      + 'in a folder you pick: the scene then downloads those instead';
    row.appendChild(this.bakeButton);
    root.appendChild(row);
    this.status = createStat('');
    this.status.style.cssText = 'display:block;margin-top:6px;white-space:pre-wrap;user-select:text';
    root.appendChild(this.status);
    return root;
  }

  attach() {
    this._say('');
  }

  _say(text, isError = false) {
    this.status.textContent = text;
    this.status.style.color = isError ? '#f88' : '';
  }

  /** DBG-6: the scene's atlas in the inspector (made on demand: the page keeps no canvas of it). */
  async _inspect() {
    const { scene } = this.debugUI;
    if (typeof scene?.bigAtlasInspect !== 'function') return;
    BigAtlasInspector.show(await scene.bigAtlasInspect(), scene.bigAtlasJson, scene.bigAtlasInspectMaps);
  }

  async _bake() {
    const { scene } = this.debugUI;
    if (!scene) return;
    const sources = atlasSourcesOf(scene.imageUrls);
    if (sourceFiles(sources).length === 0) {
      this._say('This scene declares no textures, spritesheets or characters to bake.');
      return;
    }
    this.bakeButton.disabled = true;
    try {
      // First: the browser opens the picker only right after the click.
      const folder = await pickFolder();
      if (folder === null) return;
      this._say('Baking: the page stops for some seconds...');
      const { files } = await bakeAtlas(sources, scene.config);
      // The dev server tells the page of them: a reload here would take the report away.
      HotReload.ownFiles(files.map(({ name }) => name));
      for (const { name, blob } of files) await folder.write(name, blob);
      this._say(bakeReport(files, folder.name));
    } catch (error) {
      console.error(error);
      this._say(`Not baked: ${error.message}`, true);
    } finally {
      this.bakeButton.disabled = false;
    }
  }
}
