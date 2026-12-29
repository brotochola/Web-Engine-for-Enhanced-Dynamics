// preRenderCollect.c's shadow test in JS (shadow_in_view and shadow_lands): whether a caster the cull leaves out casts its shadow
// into the view. The kernel's parity tests' reference loops take it (preRenderCollectJs.mjs, preRenderRootsJs.mjs).
import { ShadowCaster } from '../../src/components/shadowCaster.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { spriteCullReach } from '../../src/util/spriteCullReach.js';

/** Pre-render's _land on the axes of a view turned by (rc, rs), in screen px, as writeShadowLanding stores it (float32). */
export function landingOf(pre, zoom, rc, rs) {
    const [sunX, sunY, lampK, lampReach, top, insetX, insetY] = pre._land;
    return {
        sunX: Math.fround((rc * sunX - rs * sunY) * zoom),
        sunY: Math.fround((rs * sunX + rc * sunY) * zoom),
        top: Math.fround(top),
        lampK: Math.fround(lampK * zoom),
        lampReach: Math.fround(lampReach * zoom),
        insetX: Math.fround(insetX),
        insetY: Math.fround(insetY),
    };
}

/** shadow_lands: a caster at (x, y) screen px, from z to `top` px of height, `reach` px of picture round it, and the cull's box. */
export function shadowLands(land, x, y, z, top, reach, box) {
    const loX = box.minX + land.insetX;
    const hiX = box.maxX - land.insetX;
    const loY = box.minY + land.insetY;
    const hiY = box.maxY - land.insetY;
    const footX = x + z * land.sunX;
    const footY = y + z * land.sunY;
    const tipX = x + top * land.sunX;
    const tipY = y + top * land.sunY;
    if (Math.max(footX, tipX) >= loX - reach && Math.min(footX, tipX) <= hiX + reach
        && Math.max(footY, tipY) >= loY - reach && Math.min(footY, tipY) <= hiY + reach) return true;
    const lamp = Math.min(Math.max(Math.abs(z), Math.abs(top)) * land.lampK, land.lampReach);
    const r = reach + lamp;
    return lamp > 0 && x >= loX - r && x <= hiX + r && y >= loY - r && y <= hiY + r;
}

/** shadow_in_view: sprite i, its floor point at (x, y) screen px and its picture's reach (screen px). */
export function shadowInView(pre, land, i, x, y, zoom, reach, box) {
    if (!pre._shadowsLand || !ShadowCaster.active[i] || !(ShadowCaster.heightMultiplier[i] > 0)) return false;
    const half = SpriteRenderer.boundsHalfH ? SpriteRenderer.boundsHalfH[i] : 0;
    let tall = half > 0 ? 2 * half : 0;
    let r = reach;
    const own = ShadowCaster.textureId[i];
    if (own !== 0 && pre._emitWasm && own <= pre._emitWasm.frames) {
        const w = pre.frameWidth[own - 1] * Math.abs(ShadowCaster.textureScaleX[i] || SpriteRenderer.scaleX[i]);
        tall = pre.frameHeight[own - 1] * Math.abs(ShadowCaster.textureScaleY[i] || SpriteRenderer.scaleY[i]);
        const ax = ShadowCaster.textureAnchorX[i];
        const ay = ShadowCaster.textureAnchorY[i];
        r = spriteCullReach(w / 2, tall / 2, Number.isNaN(ax) ? SpriteRenderer.anchorX[i] : ax,
            Number.isNaN(ay) ? SpriteRenderer.anchorY[i] : ay, 0) * zoom;
    }
    const z = Transform.z[i];
    return shadowLands(land, x, y, z, z + tall * ShadowCaster.heightMultiplier[i] * land.top, r, box);
}
