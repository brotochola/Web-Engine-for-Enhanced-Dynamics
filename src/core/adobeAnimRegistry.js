import { warnOnce } from '../util/dxWarn.js';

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

  static serialize() {
    const serializedAssets = {};
    for (const [name, asset] of this.assets) {
      serializedAssets[name] = {
        id: asset.id,
        name: asset.name,
        clipNames: asset.clipNames,
        clipNameToId: asset.clipNameToId,
        clipFrameStart: asset.clipFrameStart,
        clipFrameCount: asset.clipFrameCount,
        clipFrameRate: asset.clipFrameRate,
        assetBoundsMinX: asset.assetBoundsMinX,
        assetBoundsMinY: asset.assetBoundsMinY,
        assetBoundsMaxX: asset.assetBoundsMaxX,
        assetBoundsMaxY: asset.assetBoundsMaxY,
        clipBoundsMinX: asset.clipBoundsMinX,
        clipBoundsMinY: asset.clipBoundsMinY,
        clipBoundsMaxX: asset.clipBoundsMaxX,
        clipBoundsMaxY: asset.clipBoundsMaxY,
        clipBoundsHalfW: asset.clipBoundsHalfW,
        clipBoundsHalfH: asset.clipBoundsHalfH,
        framePieceStart: asset.framePieceStart,
        framePieceCount: asset.framePieceCount,
        pieceTextureId: asset.pieceTextureId,
        pieceX: asset.pieceX,
        pieceY: asset.pieceY,
        pieceRotation: asset.pieceRotation,
        pieceRotC: asset.pieceRotC,
        pieceRotS: asset.pieceRotS,
        pieceScaleX: asset.pieceScaleX,
        pieceScaleY: asset.pieceScaleY,
        pieceAlpha: asset.pieceAlpha,
        pieceAnchorX: asset.pieceAnchorX,
        pieceAnchorY: asset.pieceAnchorY,
        pieceInnerZ: asset.pieceInnerZ,
      };
      // DX-GPUANIM phase 5: a .lpc character's (animationClips.js lpcPieceAsset): its clips' timing rows and LUT, its
      // actions, its frames' events, points, tilts, turns and shadow views.
      if (asset.kind === 'lpc') {
        Object.assign(serializedAssets[name], {
          kind: asset.kind,
          clipTiming: asset.clipTiming,
          lut: asset.lut,
          lpcActions: asset.lpcActions,
          lpcActionClips: asset.lpcActionClips,
          lpcActionIndex: asset.lpcActionIndex,
          // N-523: the actions the scene left out (excludedActions), for play()'s warning.
          lpcExcludedActions: asset.lpcExcludedActions,
          eventNames: asset.eventNames,
          frameEvents: asset.frameEvents,
          stepFrame: asset.stepFrame,
          stepTime: asset.stepTime,
          lpcParts: asset.lpcParts,
          pointNames: asset.pointNames,
          framePoints: asset.framePoints,
          frameTiltCos: asset.frameTiltCos,
          frameTurn: asset.frameTurn,
          frameShadowView: asset.frameShadowView,
        });
      }
    }

    return {
      assetNames: this.assetNames,
      assets: serializedAssets,
    };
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
