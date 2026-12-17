// The list of lights in view (LW-6, LIGHTING_WORKER_PLAN.md): every enabled LightEmitter whose reach touches the view,
// persistent lights before flashes when the list is full (N-151: the nearest the view's centre kept), in the lights'
// y order (E-66). It was pre-render's _collectVisibleLights, which published it in visibleLightsData; in LW-6 Pixi makes
// it at the start of its frame, from its own camera with a margin, and the lighting worker makes its own for the walls.
//
// Its inputs are explicit: what a scene binds once (bind: the light cap, the LightEmitter query, the culling ratio, the
// warning's label) and what each call gives (collect: the camera, the canvas, whether there is a camera, the screen bounds
// the caller already has for that camera, a margin in world px). The components' columns (Transform, LightEmitter,
// FlashComponent) are their classes' statics, as everywhere. Its output is [count, entity...] in the array collect is
// given.

import { Transform as TransformImport } from '../components/transform.js';
import { LightEmitter as LightEmitterImport } from '../components/lightEmitter.js';
import { FlashComponent as FlashComponentImport } from '../components/flashComponent.js';
import { Query as QueryImport } from '../core/query.js';
import { PrefixSort } from '../util/sortPrefix.js';
import { calculateCameraScreenBounds, screenBoundsToWorldBounds } from '../util/utils.js';

// Hot code reads these as module consts, not imports (preRenderWorker.js says why).
const Transform = TransformImport;
const LightEmitter = LightEmitterImport;
const FlashComponent = FlashComponentImport;
const Query = QueryImport;

const EMPTY_OWNED_IDS = new Uint32Array(0);

// The lights' orders (E-66). A comparator's double result is boxed on its way back to the sort, and Chrome made a heap
// number per comparison. ±1 has the same sign; ±0 and NaN come back as they are, so every `> 0` / `<= 0` test in
// PrefixSort.sort reads the order `a - b` gave.
function lightYOrder(a, b) {
    const d = Transform.y[a] - Transform.y[b];
    return d > 0 ? 1 : d < 0 ? -1 : d;
}

/** N-151: the squared distance of each candidate light to the view's centre, by entity, for lightNearOrder. */
let LIGHT_NEAR_DIST = new Float32Array(0);

/** Nearest the view's centre first (LIGHT_NEAR_DIST), then by id: a sign, not a difference. */
function lightNearOrder(a, b) {
    const d = LIGHT_NEAR_DIST[a] - LIGHT_NEAR_DIST[b];
    return d > 0 ? 1 : d < 0 ? -1 : a > b ? 1 : a < b ? -1 : 0;
}

/**
 * The list of lights in view (see the top of this file). Its owner makes one, binds it at init (bind) and calls
 * collect() once a frame.
 */
export class VisibleLights {
    constructor() {
        // ---- What bind gives.
        /** The most lights the list holds (lighting.maxLights: lighting.visibleLightsData.length - 1). */
        this.cap = 0;
        /** The LightEmitter query ([LightEmitter]); null: the list is empty. */
        this._query = null;
        /** preRender.cullingRatio: the view grows by this share of the canvas on each side (zoomed out, times the zoom). */
        this._cullingRatio = NaN;
        /** Who says the full list's warning ('[RENDERER]' in Pixi, '[LIGHTING]' in the lighting worker). */
        this._warnLabel = '';

        // ---- Its scratch, never made again on a steady frame.
        // Entity ids as Uint32, the list's type, so their map never changes (as arrays, buenosaires showed 124 "wrong
        // map" deopts in 10 s of play at the copy of the persistent lights). bind sizes them to the cap; _grow, to the
        // scene's lights when there are more.
        this._sorted = new Uint32Array(0);
        this._persist = new Uint32Array(0);
        this._flash = new Uint32Array(0);
        /** N-151: each light's squared distance to the view's centre, by entity, on the full list's path only. */
        this._nearDist = new Float32Array(0);
        this._yOrder = lightYOrder;
        this._nearOrder = lightNearOrder;
        /** The two sorts, with their own merge scratch. */
        this._sort = new PrefixSort();
        /** The view on the screen (calculateCameraScreenBounds' shape) when the caller has none, and in the world. */
        this._screenBounds = {
            zoom: NaN, cameraOffsetX: NaN, cameraOffsetY: NaN, minX: NaN, maxX: NaN, minY: NaN, maxY: NaN,
        };
        this._worldBounds = { minX: NaN, maxX: NaN, minY: NaN, maxY: NaN };
        /** The full list was said (E-482: its message is built only the once it is said). */
        this._warnedCap = false;
    }

    /**
     * A scene's inputs, once (its init). The lists are made the cap's size again; the warning stays said.
     * @param {{ cap: number, query: Array|null, cullingRatio: number, warnLabel: string }} b
     */
    bind(b) {
        this.cap = b.cap | 0;
        this._query = b.query;
        this._cullingRatio = +b.cullingRatio;
        this._warnLabel = b.warnLabel;
        const n = this.cap > 1 ? this.cap : 1;
        this._sorted = new Uint32Array(n);
        this._persist = new Uint32Array(n);
        this._flash = new Uint32Array(n);
    }

    /** The lists hold n ids or more; they grow only when the scene holds more lights than ever. */
    _grow(n) {
        let cap = this._persist.length || 64;
        while (cap < n) cap *= 2;
        this._sorted = new Uint32Array(cap);
        this._persist = new Uint32Array(cap);
        this._flash = new Uint32Array(cap);
    }

    /**
     * This frame's lights in view into `out`: [count, entity...], at most the cap (and out's room); returns the count.
     * @param {Uint32Array} out the list (Pixi's lighting.visibleLightsData, the lighting worker's own): room for cap + 1 words
     * @param {Float64Array} camera [zoom, x, y, rotation] (Pixi's drawn camera, the queue slot's in the lighting worker)
     * @param {number} canvasWidth
     * @param {number} canvasHeight
     * @param {boolean} hasCamera false: zoom 1 at 0, 0 (the rotation is still camera[3]), as a scene without cameraData
     * @param {object|null} screenBounds the view on the screen the caller made for this camera, canvas and culling ratio
     *   (calculateCameraScreenBounds' shape); null: made here
     * @param {number} marginPx world px added around the view on each side (0: the view as it is culled)
     */
    collect(out, camera, canvasWidth, canvasHeight, hasCamera, screenBounds, marginPx) {
        let lightEntities = this._sorted;
        let written = 0;

        const lightEnabled = LightEmitter.active;
        if (lightEnabled && this._query) {
            const worldX = Transform.x;
            const worldY = Transform.y;
            const offsetX = LightEmitter.offsetX;
            const offsetY = LightEmitter.offsetY;
            const rotC = Transform.rotC;
            const rotS = Transform.rotS;
            const lightRadius = LightEmitter.radius;
            const lightBrightness = LightEmitter.brightness;
            const flashActive = FlashComponent.active;
            const margin = +marginPx;
            const bounds = screenBounds !== null
                ? screenBounds
                : calculateCameraScreenBounds(
                    hasCamera ? camera[0] : 1, hasCamera ? camera[1] : 0, hasCamera ? camera[2] : 0,
                    canvasWidth, canvasHeight, this._cullingRatio, this._screenBounds, camera[3]
                );
            const worldBounds = screenBoundsToWorldBounds(bounds, margin, margin, this._worldBounds);
            const viewMinX = worldBounds.minX;
            const viewMaxX = worldBounds.maxX;
            const viewMinY = worldBounds.minY;
            const viewMaxY = worldBounds.maxY;

            const lightEntitiesRaw = Query.queryPublishedFrame(this._query) === -1
                ? EMPTY_OWNED_IDS
                : Query.queryActiveEntities(this._query);
            // Every visible light fits, past the light cap too: the full list's cut below picks the nearest of them.
            if (this._persist.length < lightEntitiesRaw.length) {
                this._grow(lightEntitiesRaw.length);
                lightEntities = this._sorted;
            }
            const persistScratch = this._persist;
            const flashScratch = this._flash;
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
            // The cap, and no more than out holds (the shared list is the cap's size).
            const room = out.length - 1;
            const maxWrite = this.cap < room ? this.cap : room;

            if (persistN + flashN > maxWrite) {
                if (!this._warnedCap) {
                    this._warnedCap = true;
                    console.warn(
                        `${this._warnLabel} visible light list full (${maxWrite}). Increase lighting.maxLights or reduce visible lights.`
                    );
                }
                // N-151: keep the lights nearest the view's centre (it kept the top of the screen's), persistent first,
                // measured from where each light is (its offset turned with the entity), as the cull above.
                if (this._nearDist.length < Transform.x.length) this._nearDist = new Float32Array(Transform.x.length);
                const near = this._nearDist;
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
                this._sort.sort(persistScratch, persistN, this._nearOrder);
                this._sort.sort(flashScratch, flashN, this._nearOrder);
                const persistTake = Math.min(persistN, maxWrite);
                for (let i = 0; i < persistTake; i++) lightEntities[written++] = persistScratch[i];
                const flashTake = Math.min(flashN, maxWrite - written);
                for (let i = 0; i < flashTake; i++) lightEntities[written++] = flashScratch[i];
            } else {
                for (let i = 0; i < persistN; i++) lightEntities[written++] = persistScratch[i];
                for (let i = 0; i < flashN; i++) lightEntities[written++] = flashScratch[i];
            }
            this._sort.sort(lightEntities, written, this._yOrder);
        }

        out[0] = written;
        for (let w = 0; w < written; w++) out[1 + w] = lightEntities[w];
        return written;
    }
}
