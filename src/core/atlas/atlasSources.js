// What a scene's atlas is made from: its assets' textures, spritesheets and piece characters (.lpc and Adobe Animate), as
// it declares them. With a bake (assets.bigAtlas) the same declaration is the bake's list of sources, and none is fetched.

import { resolvedAssetUrl } from '../../util/fetchAsset.js';

/** The files an entry of each kind names: a URL, or an object with the URL as its `png` (a height map, a relief map). */
const SHEET_FILES = ['json', 'png', 'normalMap', 'heightMap', 'reliefMap'];
const LPC_FILES = ['url'];
const ADOBE_FILES = ['atlas', 'animation', 'png'];

/** @param {object | null} [assets] a scene's assets */
export function atlasSourcesOf({ textures, spritesheets, LpcCharacters, AdobeAnimateAnimations } = {}) {
  return {
    textures: textures ?? {}, spritesheets: spritesheets ?? {}, LpcCharacters: LpcCharacters ?? {}, AdobeAnimateAnimations: AdobeAnimateAnimations ?? {},
  };
}

const mapValues = (map, fn) => Object.fromEntries(Object.entries(map).map(([name, value]) => [name, fn(value)]));

function withFiles(entry, fields, change) {
  if (entry === null || typeof entry !== 'object') return entry;
  const out = { ...entry };
  for (const field of fields) {
    const file = out[field];
    if (typeof file === 'string') out[field] = change(file);
    else if (typeof file?.png === 'string') out[field] = { ...file, png: change(file.png) };
  }
  return out;
}

/**
 * The sources with every file's URL changed, the rest as it is.
 * @param {ReturnType<typeof atlasSourcesOf>} sources
 * @param {(url: string) => string} [change] default: resolved against the page, as a worker must get them
 */
export function withSourceUrls(sources, change = resolvedAssetUrl) {
  return {
    textures: mapValues(sources.textures, (url) => (typeof url === 'string' ? change(url) : url)),
    spritesheets: mapValues(sources.spritesheets, (entry) => withFiles(entry, SHEET_FILES, change)),
    LpcCharacters: mapValues(sources.LpcCharacters, (entry) => withFiles(entry, LPC_FILES, change)),
    AdobeAnimateAnimations: mapValues(sources.AdobeAnimateAnimations, (entry) => withFiles(entry, ADOBE_FILES, change)),
  };
}

/** The files the sources name, sorted, each once. */
export function sourceFiles(sources) {
  const urls = new Set();
  withSourceUrls(sources, (url) => {
    urls.add(url);
    return url;
  });
  return [...urls].sort();
}

/** The files of its piece characters alone. */
export function characterFiles({ LpcCharacters, AdobeAnimateAnimations }) {
  return sourceFiles(atlasSourcesOf({ LpcCharacters, AdobeAnimateAnimations }));
}

/**
 * What an atlas was baked from, in a few letters: the sources' names and settings and their files' names, without the
 * folders, which depend on where a page is served.
 * @param {ReturnType<typeof atlasSourcesOf>} sources
 */
export function declarationHash(sources) {
  const text = JSON.stringify(withSourceUrls(sources, (url) => url.replace(/[?#].*/, '').replace(/.*\//, '')));
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16);
}
