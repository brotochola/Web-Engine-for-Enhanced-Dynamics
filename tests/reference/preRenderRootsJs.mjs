// The JS collect of the piece roots (PreRenderWorker._collectPieceRoots, the Adobe Animate and .lpc characters) pre-render ran
// before preRenderCollect.wasm's collect_roots took it (E-598), as it was in src/workers/preRenderWorker.js: the kernel's
// parity test compares the two.
import { ShadowCaster } from '../../src/components/shadowCaster.js';
import { Transform } from '../../src/components/transform.js';
import { cameraHeightScaleY } from '../../src/util/cameraView.js';
import { landingOf, shadowLands } from './shadowLandsJs.mjs';

/** _collectPieceRoots' JS loop on `pre` (a PreRenderWorker whose camera bounds are this frame's). */
export function collectPieceRootsJs(pre, C, entities) {
  const { x, y, z, active } = Transform;
  const casts = ShadowCaster.active;
  const lift = cameraHeightScaleY(pre.config);
  const { zoom, cameraOffsetX, cameraOffsetY, minX, maxX, minY, maxY } = pre._cameraBounds;
  const land = landingOf(pre, zoom, 1, 0);
  for (let idx = 0; idx < entities.length; idx++) {
    const i = entities[idx];
    if (!active[i] || !C.active[i]) continue;
    if (!pre.skipCull) {
      const sx = x[i] * zoom - cameraOffsetX;
      const sy = y[i] * zoom - cameraOffsetY;
      // The bounds' radius round the pivot (any rotation) at the larger scale, on screen.
      const hw = C.boundsHalfW[i];
      const hh = C.boundsHalfH[i];
      const sx0 = Math.abs(C.scaleX[i]);
      const sy0 = Math.abs(C.scaleY[i]);
      const reach = Math.sqrt(hw * hw + hh * hh) * (sx0 > sy0 ? sx0 : sy0) * zoom;
      // In the air: as far again as it is drawn up. Or by its shadow, as tall as its clip reaches from the pivot.
      const extent = reach + Math.abs(z[i]) * lift * zoom;
      const tall = ShadowCaster.heightMultiplier[i];
      if (!(sx >= minX - extent && sx <= maxX + extent && sy >= minY - extent && sy <= maxY + extent)
          && !(pre._shadowsLand && casts[i] && tall > 0
            && shadowLands(land, sx, sy, z[i], z[i] + hh * sy0 * tall * land.top, reach, pre._cameraBounds))) continue;
    }
    if (C.renderVisible[i]) {
      pre.collectRenderable(6, i);
      pre.visibleEntitiesCount++;
    }
  }
}
