/** What the shadow casters' GPU rows share: the light slot on a caster row and the render target's pixel size and scale. */

import { GPU_CASTER_LIGHT_FLOAT } from './gpuQueueLayout.js';

/** Light vec4 on a caster row: x, y, intensity, rangeSq. Same slot as aInstLight. */
export const CASTER_LIGHT_FLOAT = GPU_CASTER_LIGHT_FLOAT;

/** Integer RT pixels. Nominal resolution is not the framebuffer size. */
export function rtPixelSize(canvasPx, resolution) {
  const r = resolution > 0 ? +resolution : 1;
  return Math.max(1, Math.round((+canvasPx || 0) * r));
}

/** RT pixels / canvas pixels. Projection and display use this, not the nominal resolution. */
export function rtPixelScale(canvasPx, rtPx) {
  return canvasPx > 0 ? rtPx / canvasPx : 1;
}

// The stamp itself (casters against each light, the closest kept) is shadowStamp.wasm (shadowStampClient.js); the
// JS it replaced is tests/reference/shadowStamp.mjs.
