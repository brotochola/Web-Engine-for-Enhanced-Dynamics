import { warnOnce } from '../util/dxWarn.js';
import { onSceneReset } from '../util/sceneReset.js';

export class AdobeAnimRegistry {
  static assets = new Map();
  static assetNames = [''];
  static assetNameToId = new Map([['', 0]]);
  // Assets by id: pre-render looks one up per character per frame, and a name lookup hashed a
  // string each time (E-84).
  static assetById = [null];

  static clearForSceneUnload() {
    this.assets.clear();
    this.assetNames = [''];
    this.assetNameToId.clear();
    this.assetNameToId.set('', 0);
    this.assetById = [null];
  }

  static register(name, asset) {
    if (!name || !asset) return 0;

    let assetId = this.assetNameToId.get(name);
    if (assetId == null) {
      assetId = this.assetNames.length;
      this.assetNames[assetId] = name;
      this.assetNameToId.set(name, assetId);
    }

    asset.id = assetId;
    asset.name = name;
    this.assets.set(name, asset);
    this.assetById[assetId] = asset;
    return assetId;
  }

  static getAssetId(name) {
    return this.assetNameToId.get(name) ?? 0;
  }

  /**
   * setAsset's id of character `name`; a name no loaded asset has is 0, which draws nothing, and is said once.
   * @param {string} who the component's name
   */
  static assetIdOrWarn(who, name) {
    const id = this.getAssetId(name);
    if (id === 0 && name) {
      const loaded = this.assetNames.slice(1).join(', ') || 'none';
      warnOnce(`${who}:${name}`, 'animation-asset', `${who}.setAsset('${name}'): no such character is loaded (${loaded}), so it draws nothing.`);
    }
    return id;
  }

  /** getClipId; a name the asset's clips do not have plays its first, and is said once. */
  static clipIdOrWarn(who, assetId, clipName) {
    const asset = this.getAsset(assetId);
    if (asset !== null && clipName && asset.clipNameToId?.[clipName] === undefined) {
      const names = asset.clipNames || [];
      warnOnce(`${who}:${asset.name}:${clipName}`, 'animation-clip',
        `${who}: "${asset.name}" has no clip '${clipName}' (${names.join(', ')}), so it plays '${names[0]}'.`);
    }
    return this.getClipId(assetId, clipName);
  }

  static getAsset(assetOrId) {
    if (typeof assetOrId === 'string') {
      return this.assets.get(assetOrId) || null;
    }
    return this.assetById[assetOrId] || null;
  }

  static getClipId(assetOrId, clipName) {
    const asset = this.getAsset(assetOrId);
    if (!asset || !clipName) return 0;
    return asset.clipNameToId?.[clipName] ?? 0;
  }

  static getClipName(assetOrId, clipId) {
    const asset = this.getAsset(assetOrId);
    return asset?.clipNames?.[clipId] ?? null;
  }

  static getClipFrameCount(assetOrId, clipId) {
    const asset = this.getAsset(assetOrId);
    return asset?.clipFrameCount?.[clipId] ?? 0;
  }

  static getClipFrameRate(assetOrId, clipId) {
    const asset = this.getAsset(assetOrId);
    return asset?.clipFrameRate?.[clipId] ?? 0;
  }

  static _clipBoundsResult = { minX: 0, minY: 0, maxX: 0, maxY: 0, halfW: 0, halfH: 0 };

  static getClipBounds(assetOrId, clipId) {
    const asset = this.getAsset(assetOrId);
    if (!asset) return null;
    const r = this._clipBoundsResult;
    r.minX = asset.clipBoundsMinX?.[clipId] ?? 0;
    r.minY = asset.clipBoundsMinY?.[clipId] ?? 0;
    r.maxX = asset.clipBoundsMaxX?.[clipId] ?? 0;
    r.maxY = asset.clipBoundsMaxY?.[clipId] ?? 0;
    r.halfW = asset.clipBoundsHalfW?.[clipId] ?? 0;
    r.halfH = asset.clipBoundsHalfH?.[clipId] ?? 0;
    return r;
  }

  static _assetBoundsResult = { minX: 0, minY: 0, maxX: 0, maxY: 0 };

  static getAssetBounds(assetOrId) {
    const asset = this.getAsset(assetOrId);
    if (!asset) return null;
    const r = this._assetBoundsResult;
    r.minX = asset.assetBoundsMinX ?? 0;
    r.minY = asset.assetBoundsMinY ?? 0;
    r.maxX = asset.assetBoundsMaxX ?? 0;
    r.maxY = asset.assetBoundsMaxY ?? 0;
    return r;
  }

  /** The registry as a worker's init carries it: the assets' tables are shared memory (pieceTables.js), so by reference. */
  static serialize() {
    return { assetNames: this.assetNames, assets: Object.fromEntries(this.assets) };
  }

  static deserialize(serialized) {
    this.clearForSceneUnload();
    if (!serialized) return;

    const assetNames = serialized.assetNames || [''];
    this.assetNames = assetNames.slice();
    for (let i = 0; i < this.assetNames.length; i++) {
      this.assetNameToId.set(this.assetNames[i], i);
    }

    const assets = serialized.assets || {};
    for (const [name, asset] of Object.entries(assets)) {
      this.assets.set(name, asset);
      const id = this.assetNameToId.get(name);
      if (id) this.assetById[id] = asset;
    }
  }
}

onSceneReset(() => AdobeAnimRegistry.clearForSceneUnload());
