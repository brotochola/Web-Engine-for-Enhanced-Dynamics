// The JS collect of the piece roots (PreRenderWorker._collectPieceRoots, the Adobe Animate and .lpc characters) pre-render ran
// before preRenderCollect.wasm's collect_roots took it (E-598), as it was in src/workers/preRenderWorker.js: the kernel's
// parity test compares the two.
import { ShadowCaster } from '../../src/components/shadowCaster.js';
import { Transform } from '../../src/components/transform.js';
import { cameraHeightScaleY } from '../../src/util/cameraView.js';

/** _collectPieceRoots' JS loop on `pre` (a PreRenderWorker whose camera bounds are this frame's). */
export function collectPieceRootsJs(pre, C, entities) {
  const { x, y, z, active } = Transform;
  const casts = ShadowCaster.active;
  const lift = cameraHeightScaleY(pre.config);
  const { zoom, cameraOffsetX, cameraOffsetY, minX, maxX, minY, maxY } = pre._cameraBounds;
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
      let extent = Math.sqrt(hw * hw + hh * hh) * (sx0 > sy0 ? sx0 : sy0) * zoom;
      if (z[i] !== 0) {
        // In the air: as far again as it is drawn up, or as its shadow may land (a sprite's: collectVisibleEntities).
        const up = Math.abs(z[i]);
        extent += Math.max(up * lift, casts && casts[i] ? pre._shadowShift(up) : 0) * zoom;
      }
      if (!(sx >= minX - extent && sx <= maxX + extent && sy >= minY - extent && sy <= maxY + extent)) continue;
    }
    if (C.renderVisible[i]) {
      pre.collectRenderable(6, i);
      pre.visibleEntitiesCount++;
    }
  }
}
