// Pre-render's list of the lights in view (preRenderWorker.js _collectVisibleLights, E-66, E-482, E-531, N-151), as it
// was when LW-6 took the light work out of pre-render: the oracle VisibleLights (src/render/visibleLights.js), the list's
// code of its own that Pixi and the lighting worker run since, is held to (tests/node/visibleLights.test.js). The method
// is copied line for line; what it read of pre-render's frame (its camera, whether its screen bounds were made, the
// canvas, preRender.cullingRatio) it reads from the pre-render worker given, and what it kept (its lists, its sort, the
// cap's warning) the oracle keeps.
import { Transform as TransformImport } from '../../src/components/transform.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { FlashComponent } from '../../src/components/flashComponent.js';
import { Query } from '../../src/core/query.js';
import { PrefixSort } from '../../src/util/sortPrefix.js';
import { calculateCameraScreenBounds, screenBoundsToWorldBounds } from '../../src/util/utils.js';

const Transform = TransformImport;
const EMPTY_OWNED_IDS = new Uint32Array(0);

// Light sort orders (E-66). A comparator's double result is boxed on its way back to the sort, and Chrome made a heap
// number per comparison. ±1 has the same sign; ±0 and NaN come back as they are, so Array.prototype.sort and every `> 0`
// / `<= 0` test in PrefixSort.sort read the order `a - b` gave.
export function lightYOrder(a, b) {
  const d = Transform.y[a] - Transform.y[b];
  return d > 0 ? 1 : d < 0 ? -1 : d;
}

/** N-151: the squared distance of each candidate light to the view's centre, by entity, for lightNearOrder. */
let LIGHT_NEAR_DIST = new Float32Array(0);

/** Nearest the view's centre first (LIGHT_NEAR_DIST), then by id: a sign, not a difference. */
export function lightNearOrder(a, b) {
  const d = LIGHT_NEAR_DIST[a] - LIGHT_NEAR_DIST[b];
  return d > 0 ? 1 : d < 0 ? -1 : a > b ? 1 : a < b ? -1 : 0;
}

/** Pre-render's list of lights and what it kept for it (see the top of this file). */
export class PreRenderLightList {
  /**
   * @param {number} cap lighting.maxLights: the list holds [count, cap ids] (pre-render's visibleLightsData)
   * @param {Array} query the lights' query ([LightEmitter])
   */
  constructor(cap, query) {
    this.visibleLightsData = new Uint32Array(cap + 1);
    this._queryLightEmitter = query;
    this._sortedLightEntities = new Uint32Array(0);
    this._lightPersistScratch = new Uint32Array(0);
    this._lightFlashScratch = new Uint32Array(0);
    this._lightNearDist = new Float32Array(0);
    this._lightSort = new PrefixSort();
    this._worldBounds = {};
    this._warnedVisibleLightsCap = false;
  }

  /** The visible-light lists hold n ids or more; they grow only when the scene holds more lights than ever. */
  _growLightLists(n) {
    let cap = this._lightPersistScratch.length || 64;
    while (cap < n) cap *= 2;
    this._sortedLightEntities = new Uint32Array(cap);
    this._lightPersistScratch = new Uint32Array(cap);
    this._lightFlashScratch = new Uint32Array(cap);
  }

  /** LightEmitter list → visibleLightsData, from pre-render worker `pre`'s frame camera (pre-render's method). */
  collect(pre) {
    let lightEntities = this._sortedLightEntities;
    let written = 0;

    const lightEnabled = LightEmitter.active;
    if (lightEnabled && this._queryLightEmitter) {
      const worldX = Transform.x;
      const worldY = Transform.y;
      const offsetX = LightEmitter.offsetX;
      const offsetY = LightEmitter.offsetY;
      const rotC = Transform.rotC;
      const rotS = Transform.rotS;
      const lightRadius = LightEmitter.radius;
      const lightBrightness = LightEmitter.brightness;
      const flashActive = FlashComponent.active;
      const zoom = pre.cameraData ? pre._frameCameraZoom : 1;
      const camX = pre.cameraData ? pre._frameCameraX : 0;
      const camY = pre.cameraData ? pre._frameCameraY : 0;
      const screenBounds = pre._frameCameraBoundsValid
        ? pre._cameraBounds
        : calculateCameraScreenBounds(
          zoom, camX, camY, pre.canvasWidth, pre.canvasHeight, pre.cullingRatio, pre._cameraBounds, pre._frameCameraRot
        );
      const worldBounds = screenBoundsToWorldBounds(screenBounds, 0, 0, this._worldBounds);
      const viewMinX = worldBounds.minX;
      const viewMaxX = worldBounds.maxX;
      const viewMinY = worldBounds.minY;
      const viewMaxY = worldBounds.maxY;

      const lightEntitiesRaw = Query.queryPublishedFrame(this._queryLightEmitter) === -1
        ? EMPTY_OWNED_IDS
        : Query.queryActiveEntities(this._queryLightEmitter);
      // Every visible light fits, past the light cap too: the full list's cut below picks the nearest of them.
      if (this._lightPersistScratch.length < lightEntitiesRaw.length) {
        this._growLightLists(lightEntitiesRaw.length);
        lightEntities = this._sortedLightEntities;
      }
      const persistScratch = this._lightPersistScratch;
      const flashScratch = this._lightFlashScratch;
      let persistN = 0;
      let flashN = 0;
      for (let i = 0; i < lightEntitiesRaw.length; i++) {
        const lightIdx = lightEntitiesRaw[i];
        if (!lightEnabled[lightIdx]) continue;

        const lightInfluenceR = lightRadius[lightIdx];
        if (!(lightInfluenceR > 0)) continue;
        // E-531: brightness 0 scales its colour to nothing; it takes no slot of the light pass or its culling.
        if (lightBrightness[lightIdx] === 0) continue;

        const ox = offsetX[lightIdx];
        const oy = offsetY[lightIdx];
        const lightX = worldX[lightIdx] + ox * rotC[lightIdx] - oy * rotS[lightIdx];
        const lightY = worldY[lightIdx] + ox * rotS[lightIdx] + oy * rotC[lightIdx];
        if (lightX + lightInfluenceR < viewMinX || lightX - lightInfluenceR > viewMaxX ||
          lightY + lightInfluenceR < viewMinY || lightY - lightInfluenceR > viewMaxY) {
          continue;
        }

        const isFlash = flashActive ? flashActive[lightIdx] === 1 : false;
        if (isFlash) flashScratch[flashN++] = lightIdx;
        else persistScratch[persistN++] = lightIdx;
      }
      const maxWrite = this.visibleLightsData.length - 1;

      if (persistN + flashN > maxWrite) {
        // E-482: the message is built only the once it is said (a template each frame over the cap is garbage).
        if (!this._warnedVisibleLightsCap) {
          this._warnedVisibleLightsCap = true;
          console.warn(`[PRE_RENDER] visible light list full (${maxWrite}). Increase lighting.maxLights or reduce visible lights.`);
        }
        // N-151: keep the lights nearest the view's centre (it kept the top of the screen's), persistent first, measured
        // from where each light is (its offset turned with the entity), as the cull above.
        if (this._lightNearDist.length < Transform.x.length) this._lightNearDist = new Float32Array(Transform.x.length);
        const near = this._lightNearDist;
        const cx = (viewMinX + viewMaxX) * 0.5;
        const cy = (viewMinY + viewMaxY) * 0.5;
        for (let k = 0; k < persistN; k++) {
          const id = persistScratch[k];
          const dx = worldX[id] + offsetX[id] * rotC[id] - offsetY[id] * rotS[id] - cx;
          const dy = worldY[id] + offsetX[id] * rotS[id] + offsetY[id] * rotC[id] - cy;
          near[id] = dx * dx + dy * dy;
        }
        for (let k = 0; k < flashN; k++) {
          const id = flashScratch[k];
          const dx = worldX[id] + offsetX[id] * rotC[id] - offsetY[id] * rotS[id] - cx;
          const dy = worldY[id] + offsetX[id] * rotS[id] + offsetY[id] * rotC[id] - cy;
          near[id] = dx * dx + dy * dy;
        }
        LIGHT_NEAR_DIST = near;
        this._lightSort.sort(persistScratch, persistN, lightNearOrder);
        this._lightSort.sort(flashScratch, flashN, lightNearOrder);
        const persistTake = Math.min(persistN, maxWrite);
        for (let i = 0; i < persistTake; i++) lightEntities[written++] = persistScratch[i];
        const flashTake = Math.min(flashN, maxWrite - written);
        for (let i = 0; i < flashTake; i++) lightEntities[written++] = flashScratch[i];
      } else {
        for (let i = 0; i < persistN; i++) lightEntities[written++] = persistScratch[i];
        for (let i = 0; i < flashN; i++) lightEntities[written++] = flashScratch[i];
      }
      this._lightSort.sort(lightEntities, written, lightYOrder);
    }

    this.visibleLightsData[0] = written;
    for (let w = 0; w < written; w++) this.visibleLightsData[1 + w] = lightEntities[w];
  }
}
