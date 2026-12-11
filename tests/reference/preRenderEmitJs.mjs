// The JS emit pre-render ran before preRenderEmit.wasm took every queue (E-112, W4a-W4d, W27; close-out group B): the
// row loop of emitSpriteQueue for every row type and the entities queue's persist path (W4c: the check, the poses-only
// pass, the remember), as they were in src/workers/preRenderWorker.js, the frames on DX-GPUANIM's clocks. A piece root
// (type 6) has no row here, as the kernel holds it back without a pieces column (DX-ONEPATH: the CPU expansion,
// _emitAdobePieces, is gone; the GPU path's root row is the kernel's alone). The kernel's parity tests compare it with them: installEmitJs puts it on a pre-render worker,
// which then emits through this JS while its _emitWasm is null and through its kernel (its own emitSpriteQueue)
// otherwise.
import { BulletComponent } from '../../src/components/bulletComponent.js';
import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { ParticleComponent } from '../../src/components/particleComponent.js';
import { ShadowCaster } from '../../src/components/shadowCaster.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { depthFootCode } from './renderMathJs.mjs';
import { CAMERA_TYPES, SPRITE_TILE_MODE } from '../../src/util/configDefaults.js';
import { clockFrame, clockUnits } from '../../src/util/animationClock.js';
import { LIGHT_GLOW_COMPACT_SPAN, LIGHT_GLOW_RADIUS_SCALE, LIGHT_GRADIENT_TEXTURE_RADIUS } from '../../src/util/utils.js';

// As in preRenderWorker.js (that module installs its worker when it is imported, so it is not imported here).
const INVALID_TEXTURE_ID = 0xFFFFFF;
const TILE_MODE_LOCAL = SPRITE_TILE_MODE.LOCAL;
const ANIM_LABEL_TAG = Object.freeze({
    PARTICLE: 0,
    LIQUID_FUN: 1,
    DECORATION: 2,
    BULLET: 3,
});

/** Stretch / skip tiling on non-entity queue rows (particles, adobe pieces, …). */
function clearTileFields(ref, out) {
    if (ref.tileMode) ref.tileMode[out] = 0;
    if (ref.tileOffsetU) ref.tileOffsetU[out] = 0;
    if (ref.tileOffsetV) ref.tileOffsetV[out] = 0;
    if (ref.tileMulX) ref.tileMulX[out] = 0;
    if (ref.tileMulY) ref.tileMulY[out] = 0;
}

/** Non-caster rows: zero stamp extras instead of fill() of the whole prefix. */
function clearQueueShadow(ref, out) {
    if (ref.shadowH) ref.shadowH[out] = 0;
    if (ref.shadowOffX) ref.shadowOffX[out] = 0;
    if (ref.shadowOffY) ref.shadowOffY[out] = 0;
}

/**
 * Copy SoA tile fields and resolve signed GPU mul:
 * WORLD (or legacy repeatX with mode 0): +1/period
 * LOCAL: -(2 * boundsHalf) / period
 */
function writeEntityTileFields(
    ref, out, idx,
    srTileMode, srTileOffU, srTileOffV,
    srRepeatX, srRepeatY, srBHW, srBHH
) {
    const mode = srTileMode[idx];
    if (ref.tileMode) ref.tileMode[out] = mode;
    if (ref.tileOffsetU) ref.tileOffsetU[out] = srTileOffU[idx];
    if (ref.tileOffsetV) ref.tileOffsetV[out] = srTileOffV[idx];
    const rx = srRepeatX[idx];
    const ry = srRepeatY[idx];
    let mx = 0;
    let my = 0;
    if (rx > 0) mx = mode === TILE_MODE_LOCAL ? -(srBHW[idx] * 2) / rx : 1 / rx;
    if (ry > 0) my = mode === TILE_MODE_LOCAL ? -(srBHH[idx] * 2) / ry : 1 / ry;
    if (ref.tileMulX) ref.tileMulX[out] = mx;
    if (ref.tileMulY) ref.tileMulY[out] = my;
}

/**
 * Write one sprite layer from a collector into SoA columns already bound
 * on this.renderQueue*. Main queue and custom layers share this loop.
 */
function emitSpriteQueue(deltaTime, source) {
    const count = source.count;
    const maxItems = source.maxItems;
    const collectorY = source.collectorY;
    const collectorType = source.collectorType;
    const collectorIndex = source.collectorIndex;
    const stashPx = source.stashX;
    const stashPy = source.stashY;
    const stashRc = source.stashRotC;
    const stashRs = source.stashRotS;
    const stashPz = source.stashZ;

    // sortKey is written for the CPU painter. Pixi reinserts; this pass does not sort.
    const detail = source.persist && this.collectDetailedStats;
    if (detail) this.sortTimeThisFrame = 0;
    const tEmit = detail ? performance.now() : 0;

    // Cache output arrays
    const rqX = this.renderQueueX;
    const rqY = this.renderQueueY;
    const rqScaleX = this.renderQueueScaleX;
    const rqScaleY = this.renderQueueScaleY;
    const rqRotC = this.renderQueueRotC;
    const rqRotS = this.renderQueueRotS;
    const rqZ = this.renderQueueZ;
    const rqAlpha = this.renderQueueAlpha;
    const rqTint = this.renderQueueTint;
    const rqTextureId = this.renderQueueTextureId;
    const rqAnchorX = this.renderQueueAnchorX;
    const rqAnchorY = this.renderQueueAnchorY;
    const rqType = this.renderQueueType;
    const rqSortKey = this.renderQueueSortKey;
    const rqRepeatX = this.renderQueueRepeatX;
    const rqRepeatY = this.renderQueueRepeatY;
    const rqTileMode = this.renderQueueTileMode;
    const rqTileOffsetU = this.renderQueueTileOffsetU;
    const rqTileOffsetV = this.renderQueueTileOffsetV;
    const rqTileMulX = this.renderQueueTileMulX;
    const rqTileMulY = this.renderQueueTileMulY;
    const entityLastTextureId = this.entityLastTextureId;

    // Cache component arrays
    const entityX = Transform.x;
    const entityY = Transform.y;

    const srScaleX = SpriteRenderer.scaleX;
    const srScaleY = SpriteRenderer.scaleY;
    const srAlpha = SpriteRenderer.alpha;
    const srTint = SpriteRenderer.tint;
    const srAnchorX = SpriteRenderer.anchorX;
    const srAnchorY = SpriteRenderer.anchorY;
    const srAnimState = SpriteRenderer.animationState;
    const srSpritesheetId = SpriteRenderer.spritesheetId;
    const srAnimRate = SpriteRenderer.animationRate;
    const srAnimStart = SpriteRenderer.animationStart;
    const srLoop = SpriteRenderer.loop;
    const srIsAnimated = SpriteRenderer.isAnimated;
    const srInheritTransformRotation = SpriteRenderer.inheritTransformRotation;
    const srSpriteRotC = SpriteRenderer.spriteRotC;
    const srSpriteRotS = SpriteRenderer.spriteRotS;
    const srRepeatX = SpriteRenderer.repeatX;
    const srRepeatY = SpriteRenderer.repeatY;
    const srTileMode = SpriteRenderer.tileMode;
    const srTileOffsetU = SpriteRenderer.tileOffsetU;
    const srTileOffsetV = SpriteRenderer.tileOffsetV;
    const srBoundsHalfW = SpriteRenderer.boundsHalfW;
    const srBoundsHalfH = SpriteRenderer.boundsHalfH;

    const particleX = ParticleComponent.x;
    const particleY = ParticleComponent.y;
    const particleZ = ParticleComponent.z;
    const particleScaleX = ParticleComponent.scaleX;
    const particleScaleY = ParticleComponent.scaleY;
    const particleFlipX = ParticleComponent.flipX;
    const particleFlipY = ParticleComponent.flipY;
    const particleRotC = ParticleComponent.rotC;
    const particleRotS = ParticleComponent.rotS;
    const particleAlpha = ParticleComponent.alpha;
    const particleTint = ParticleComponent.tint;
    const particleTextureId = ParticleComponent.textureId;
    const particleFlat = ParticleComponent.flat;
    const particleViewMode = ParticleComponent.viewMode;

    const lightColor = LightEmitter.color;
    const lightRadius = LightEmitter.radius;
    const lightBrightness = LightEmitter.brightness;
    const glowOffsetY = LightEmitter.glowOffsetY;
    const lightOffsetX = LightEmitter.offsetX;
    const lightOffsetY = LightEmitter.offsetY;
    const entityRotC = Transform.rotC;
    const entityRotS = Transform.rotS;
    const glowSprite = LightEmitter.glow;
    const glowRadius = LightEmitter.glowRadius;
    const lightGlowTextureId = this._resolveBuiltinTextureId('_lightHalo');
    const whiteCircleTextureId = this._resolveBuiltinTextureId('_whiteCircle');

    const decoX = DecorationComponent.x;
    const decoY = DecorationComponent.y;
    const decoOffsetX = DecorationComponent.offsetX;
    const decoOffsetY = DecorationComponent.offsetY;
    const decoScaleX = DecorationComponent.scaleX;
    const decoScaleY = DecorationComponent.scaleY;
    const decoRotC = DecorationComponent.rotC;
    const decoRotS = DecorationComponent.rotS;
    const decoAlpha = DecorationComponent.alpha;
    const decoTint = DecorationComponent.tint;
    const decoTextureId = DecorationComponent.textureId;
    const decoAnchorX = DecorationComponent.anchorX;
    const decoAnchorY = DecorationComponent.anchorY;

    const bulletX = BulletComponent.x;
    const bulletY = BulletComponent.y;
    const bulletStartX = BulletComponent.startX ?? BulletComponent.prevX;
    const bulletStartY = BulletComponent.startY ?? BulletComponent.prevY;
    const bulletOffsetY = BulletComponent.offsetY;
    const bulletScale = BulletComponent.scale;
    const bulletAlpha = BulletComponent.alpha;
    const bulletTint = BulletComponent.tint;
    const bulletTextureId = BulletComponent.textureId;
    const bulletSpriteRotC = BulletComponent.spriteRotC;
    const bulletSpriteRotS = BulletComponent.spriteRotS;
    const bulletRotC = BulletComponent.bulletRotC;
    const bulletRotS = BulletComponent.bulletRotS;
    const bulletTrailWidth = BulletComponent.trailWidth;
    const bulletAnchorX = BulletComponent.anchorX;
    const bulletAnchorY = BulletComponent.anchorY;
    const bulletActive = BulletComponent.active;

    const bulletTrailTextureId = this._resolveBuiltinTextureId('_bulletTrail');
    const BULLET_TRAIL_MIN_LENGTH_SQ = 0.01;

    const frameIndex = this.entityFrameIndex;
    const ref = this._emitRef;
    ref.x = rqX; ref.y = rqY; ref.scaleX = rqScaleX; ref.scaleY = rqScaleY;
    ref.rotC = rqRotC; ref.rotS = rqRotS; ref.alpha = rqAlpha; ref.tint = rqTint;
    ref.textureId = rqTextureId; ref.anchorX = rqAnchorX; ref.anchorY = rqAnchorY;
    ref.type = rqType;
    // E-177: the key column only where the scene keys its frames (the kernel's slot is bound then alone).
    ref.key = this._keyedFrames && this.renderQueueKey && this.renderQueueKey.length ? this.renderQueueKey : null;
    ref.sortKey = rqSortKey;
    ref.repeatX = rqRepeatX; ref.repeatY = rqRepeatY;
    ref.tileMode = rqTileMode; ref.tileOffsetU = rqTileOffsetU; ref.tileOffsetV = rqTileOffsetV;
    ref.tileMulX = rqTileMulX; ref.tileMulY = rqTileMulY;
    const tilesDirty = rqTileMode !== null && (this._faces || this._depthFeet || this._tiledTileColumns.has(rqTileMode));
    ref.tilesDirty = tilesDirty;
    let tiledRows = false;
    const rqShadowH = this.renderQueueShadowH;
    const rqShadowOffX = this.renderQueueShadowOffX;
    const rqShadowOffY = this.renderQueueShadowOffY;
    const scActive = ShadowCaster.active;
    const scH = ShadowCaster.heightMultiplier;
    const scOx = ShadowCaster.anchorOffsetX;
    const scOy = ShadowCaster.anchorOffsetY;

    ref.shadowH = rqShadowH;
    ref.shadowOffX = rqShadowOffX;
    ref.shadowOffY = rqShadowOffY;
    ref.scActive = scActive;
    ref.scH = scH;
    ref.scOx = scOx;
    ref.scOy = scOy;

    let writeCount = 0;
    const stashPose = this._displayPoseOut;
    const writeSortKey = !!(rqSortKey && source.hasOrder);
    const ySort = !!source.ySort;
    // -1 when off: buffer 0 is a valid persist target (it used to read as false).
    const persistBuf = source.persist ? this._queueBuf : -1;
    let persistHit = false;
    // Rows other than sprites are rewritten in full on a persist frame too (E-82 staticGen).
    let persistOthers = 0;
    if (persistBuf >= 0) {
        persistHit = this._type0PersistHit(persistBuf, count, collectorType, collectorIndex);
        if (persistHit) {
            persistOthers = this._writeType0PosesOnly(count, collectorType, collectorIndex, collectorY, stashPx, stashPy, stashRc, stashRs, stashPz, deltaTime);
        }
    }
    // E-98b. On a persist frame of sprites only, the loop below would only count the rows.
    let loopCount = count;
    if (persistHit && persistOthers === 0) {
        writeCount = count < maxItems ? count : maxItems;
        loopCount = 0;
    }

    for (let i = 0; i < loopCount && writeCount < maxItems; i++) {
        const type = collectorType[i];
        const idx = collectorIndex[i];

        if (persistHit && type === 0) {
            writeCount++;
            continue;
        }
        const yKey = collectorY[i];
        const sk = writeSortKey ? this._orderKey(type, idx, yKey, ySort) : yKey;

        // A piece root: no row (the kernel's without a pieces column).
        if (type === 6) continue;

        const out = writeCount++;
        if (writeSortKey) rqSortKey[out] = sk;
        if (type !== 0) {
            if (tilesDirty) {
                if (rqRepeatX) rqRepeatX[out] = 0;
                if (rqRepeatY) rqRepeatY[out] = 0;
                clearTileFields(ref, out);
            }
            clearQueueShadow(ref, out);
        }

        if (type === 0) {
            // === ENTITY === (pose stashed at collect when the collector has it)
            let currX;
            let currY;
            let rc;
            let rs;
            if (stashPx) {
                currX = stashPx[i];
                currY = stashPy[i];
                if (srInheritTransformRotation[idx]) {
                    rc = stashRc[i];
                    rs = stashRs[i];
                } else {
                    rc = srSpriteRotC[idx];
                    rs = srSpriteRotS[idx];
                }
            } else {
                this._displayPose(idx, stashPose);
                currX = stashPose[0];
                currY = stashPose[1];
                if (srInheritTransformRotation[idx]) {
                    rc = stashPose[2];
                    rs = stashPose[3];
                } else {
                    rc = srSpriteRotC[idx];
                    rs = srSpriteRotS[idx];
                }
            }
            const sx = srScaleX[idx];
            const sy = srScaleY[idx];
            const a = srAlpha[idx];
            const tint = srTint[idx];
            const ax = srAnchorX[idx];
            const ay = srAnchorY[idx];
            rqAlpha[out] = a;
            this._writeQueueShadow(out, idx);
            const rx0 = srRepeatX[idx];
            const ry0 = srRepeatY[idx];
            if (rx0 !== 0 || ry0 !== 0) {
                tiledRows = true;
                if (rqRepeatX) rqRepeatX[out] = rx0;
                if (rqRepeatY) rqRepeatY[out] = ry0;
                writeEntityTileFields(
                    ref, out, idx,
                    srTileMode, srTileOffsetU, srTileOffsetV,
                    srRepeatX, srRepeatY, srBoundsHalfW, srBoundsHalfH
                );
            } else if (tilesDirty) {
                if (rqRepeatX) rqRepeatX[out] = 0;
                if (rqRepeatY) rqRepeatY[out] = 0;
                if (rqTileOffsetU) rqTileOffsetU[out] = 0;
                if (rqTileOffsetV) rqTileOffsetV[out] = 0;
                if (rqTileMulX) rqTileMulX[out] = 0;
                if (rqTileMulY) rqTileMulY[out] = 0;
            }

            rqX[out] = currX;
            rqZ[out] = stashPz ? stashPz[i] : Transform.z[idx];
            rqY[out] = currY;
            rqScaleX[out] = sx;
            rqScaleY[out] = sy;
            rqRotC[out] = rc;
            rqRotS[out] = rs;
            rqTint[out] = tint;
            rqAnchorX[out] = ax;
            rqAnchorY[out] = ay;

            this._setQueueType(ref, out, 0, idx);
            const sheetId = srSpritesheetId[idx];
            const animState = srAnimState[idx];
            let tex = INVALID_TEXTURE_ID;

            const proxyMap = this.proxyToGlobalAnim?.[sheetId];
            const globalAnimIdx = proxyMap?.[animState];

            if (globalAnimIdx !== undefined) {
                const animFrameCount = this.animationFrameCount?.[globalAnimIdx] ?? 1;
                if (srIsAnimated[idx] && animFrameCount > 1) {
                    // DX-GPUANIM: the frame the clock shows now (the kernel's clock_units and sprite_frame); a play-once
                    // animation holds its last frame.
                    const units = clockUnits(this._clockNow, srAnimStart[idx], srAnimRate[idx]);
                    const frame = clockFrame(units, srLoop[idx] === 1, animFrameCount);
                    if (frame !== frameIndex[idx]) {
                        frameIndex[idx] = frame;
                        // Bounds may change (variable frame sizes)
                        if (this.frameWidth && this.frameHeight && SpriteRenderer.boundsHalfW && SpriteRenderer.boundsHalfH) {
                            const texId = (this.animationFrameStart?.[globalAnimIdx] ?? 0) + frame;
                            const origW = this.frameWidth[texId] || 0;
                            const origH = this.frameHeight[texId] || 0;
                            const sx = Math.abs(srScaleX[idx]) || 1; // flip = negative scale
                            const sy = Math.abs(srScaleY[idx]) || 1;
                            SpriteRenderer.boundsHalfW[idx] = (origW * sx) * 0.5;
                            SpriteRenderer.boundsHalfH[idx] = (origH * sy) * 0.5;
                        }
                    }
                } else if (frameIndex[idx] >= animFrameCount) {
                    frameIndex[idx] = 0;
                }

                const animStart = this.animationFrameStart?.[globalAnimIdx];
                if (animStart === undefined) {
                    this._warnMissingTexture(
                        `animStart:${globalAnimIdx}`,
                        `[PRE_RENDER] animationFrameStart missing for globalAnimIdx=${globalAnimIdx} entity=${idx}`
                    );
                } else {
                    tex = animStart + frameIndex[idx];
                    if (entityLastTextureId) entityLastTextureId[idx] = tex;
                }
            } else {
                // Never reuse stale lastTextureId (pool recycle / spawn before setSprite).
                if (entityLastTextureId) entityLastTextureId[idx] = INVALID_TEXTURE_ID;
                // sheetId 0 = unset sentinel — expected under collect→emit recycle. No warn.
                if (sheetId) {
                    this._warnMissingTexture(
                        `sprite:${sheetId}:${animState}`,
                        `[PRE_RENDER] no global anim for sheetId=${sheetId} animState=${animState} entity=${idx}; using INVALID textureId`
                    );
                }
            }
            rqTextureId[out] = tex;
        } else if (type === 1) {
            // === PARTICLE ===
            rqX[out] = particleX[idx];
            rqY[out] = particleY[idx];
            // Zenithal: height → scale (and alpha). Never fold z into Y.
            // Flat: y only. Else (topdown): its floor point y and its height z in the z column (DX-WORLD3D 1e: px of
            // height, positive up), which the keyed lift draws z x heightScaleY higher.
            if (particleViewMode && particleViewMode[idx] === CAMERA_TYPES.ZENITHAL && !(particleFlat && particleFlat[idx])) {
                rqZ[out] = 0;
                const height = particleZ[idx];
                const heightFactor = 1 + (height / this.zenithalMaxHeight) * this.zenithalScaleFactor;
                rqScaleX[out] = particleScaleX[idx] * heightFactor * (particleFlipX[idx] ? -1 : 1);
                rqScaleY[out] = particleScaleY[idx] * heightFactor * (particleFlipY[idx] ? -1 : 1);
                let a = particleAlpha[idx];
                if (this.zenithalAlphaFade > 0) {
                    const alphaFade = Math.min(1, (height / this.zenithalMaxHeight) * this.zenithalAlphaFade);
                    a *= Math.max(0, 1 - alphaFade);
                }
                rqAlpha[out] = a;
            } else if (particleFlat && particleFlat[idx]) {
                rqZ[out] = 0;
                rqScaleX[out] = particleScaleX[idx] * (particleFlipX[idx] ? -1 : 1);
                rqScaleY[out] = particleScaleY[idx] * (particleFlipY[idx] ? -1 : 1);
                rqAlpha[out] = particleAlpha[idx];
            } else {
                rqZ[out] = particleZ[idx];
                rqScaleX[out] = particleScaleX[idx] * (particleFlipX[idx] ? -1 : 1);
                rqScaleY[out] = particleScaleY[idx] * (particleFlipY[idx] ? -1 : 1);
                rqAlpha[out] = particleAlpha[idx];
            }
            rqRotC[out] = particleRotC[idx];
            rqRotS[out] = particleRotS[idx];
            rqTint[out] = particleTint[idx];
            const pAnimIdx = particleTextureId[idx];
            rqTextureId[out] = pAnimIdx === 0
                ? whiteCircleTextureId
                : this._resolveAnimFrameStart(pAnimIdx, ANIM_LABEL_TAG.PARTICLE);
            rqAnchorX[out] = 0.5;
            rqAnchorY[out] = 0.5;
            this._setQueueType(ref, out, 1, idx);
        } else if (type === 7) {
            const lf = this.liquidFun;
            if (
                this.interpolatePhysicsPose &&
                this._prevLfX &&
                this._prevLfCount > idx
            ) {
                const alpha = this._poseAlpha;
                const px = this._prevLfX[idx];
                const py = this._prevLfY[idx];
                rqX[out] = px + (lf.x[idx] - px) * alpha;
                rqZ[out] = 0;
                rqY[out] = py + (lf.y[idx] - py) * alpha;
            } else {
                rqX[out] = lf.x[idx];
                rqZ[out] = 0;
                rqY[out] = lf.y[idx];
            }
            rqScaleX[out] = lf.scaleX[idx];
            rqScaleY[out] = lf.scaleY[idx];
            rqAlpha[out] = lf.alpha[idx] * (lf.baseAlpha ? lf.baseAlpha[idx] : 1);
            rqRotC[out] = lf.rotC[idx];
            rqRotS[out] = lf.rotS[idx];
            rqTint[out] = lf.tint[idx];
            const lfAnimIdx = lf.textureId[idx];
            rqTextureId[out] = lfAnimIdx === 0
                ? whiteCircleTextureId
                : this._resolveAnimFrameStart(lfAnimIdx, ANIM_LABEL_TAG.LIQUID_FUN);
            rqAnchorX[out] = 0.5;
            rqAnchorY[out] = 0.5;
            this._setQueueType(ref, out, 1, idx);
        } else if (type === 2) {
            // === DECORATION === (world xy + facing stashed at collect when present)
            let decoWorldX;
            let decoWorldY;
            let decoRotCos;
            let decoRotSin;
            if (stashPx) {
                decoWorldX = stashPx[i];
                decoWorldY = stashPy[i];
                decoRotCos = stashRc[i];
                decoRotSin = stashRs[i];
            } else {
                this._decorationWorldXY(idx, stashPose);
                decoWorldX = stashPose[0];
                decoWorldY = stashPose[1];
                decoRotCos = decoRotC[idx];
                decoRotSin = decoRotS[idx];
            }
            if (this._depthFeet) {
                // N-450: one that is no face carries its depth foot code (U 0).
                const oct = this._faces ? DecorationComponent.faceOct[idx] : 0;
                ref.tileOffsetU[out] = oct;
                ref.tileOffsetV[out] = oct !== 0 ? DecorationComponent.faceZ[idx] : depthFootCode(DecorationComponent.depthFootDy[idx]);
            } else if (this._faces) {
                ref.tileOffsetU[out] = DecorationComponent.faceOct[idx];
                ref.tileOffsetV[out] = DecorationComponent.faceZ[idx];
            }
            rqX[out] = decoWorldX;
            rqZ[out] = stashPz ? stashPz[i] : this._decorationZ(idx);
            rqY[out] = decoWorldY;
            rqScaleX[out] = decoScaleX[idx];
            rqScaleY[out] = decoScaleY[idx];
            rqRotC[out] = decoRotCos;
            rqRotS[out] = decoRotSin;
            rqAlpha[out] = decoAlpha[idx] * this._decorationZoomAlpha;
            rqTint[out] = decoTint[idx];
            const dAnimIdx = decoTextureId[idx];
            rqTextureId[out] = this._resolveAnimFrameStart(dAnimIdx, ANIM_LABEL_TAG.DECORATION);
            rqAnchorX[out] = decoAnchorX[idx];
            rqAnchorY[out] = decoAnchorY[idx];
            this._setQueueType(ref, out, 2, idx);
        } else if (type === 4) {
            // === BULLET ===
            if (!bulletActive[idx]) {
                rqAlpha[out] = 0;
                rqScaleX[out] = 0;
                rqScaleY[out] = 0;
                rqX[out] = -10000;
                rqZ[out] = 0;
                rqY[out] = -10000;
            } else {
                rqX[out] = bulletX[idx];
                rqZ[out] = 0;
                rqY[out] = bulletY[idx] + (bulletOffsetY[idx] ?? 0);
                rqScaleX[out] = bulletScale[idx];
                rqScaleY[out] = bulletScale[idx];
                rqRotC[out] = bulletSpriteRotC[idx];
                rqRotS[out] = bulletSpriteRotS[idx];
                rqAlpha[out] = bulletAlpha[idx];
                rqTint[out] = bulletTint[idx];
                const bAnimIdx = bulletTextureId[idx];
                rqTextureId[out] = this._resolveAnimFrameStart(bAnimIdx, ANIM_LABEL_TAG.BULLET);
                rqAnchorX[out] = bulletAnchorX[idx];
                rqAnchorY[out] = bulletAnchorY[idx];
            }
            this._setQueueType(ref, out, 4, idx);
        } else if (type === 5) {
            // === BULLET TRAIL (line from start to curr, 0-alpha at start) ===
            if (!bulletActive[idx]) {
                rqAlpha[out] = 0;
                rqScaleX[out] = 0;
                rqScaleY[out] = 0;
                rqX[out] = -10000;
                rqZ[out] = 0;
                rqY[out] = -10000;
            } else {
                const currX = bulletX[idx];
                const currY = bulletY[idx] + (bulletOffsetY[idx] ?? 0);
                const startX = bulletStartX[idx];
                const startY = bulletStartY[idx] + (bulletOffsetY[idx] ?? 0);
                const dx = currX - startX;
                const dy = currY - startY;
                const lenSq = dx * dx + dy * dy;

                if (lenSq < BULLET_TRAIL_MIN_LENGTH_SQ) {
                    rqAlpha[out] = 0;
                    rqScaleX[out] = 0;
                    rqScaleY[out] = 0;
                    rqX[out] = -10000;
                    rqZ[out] = 0;
                    rqY[out] = -10000;
                } else {
                    const adx = dx < 0 ? -dx : dx;
                    const ady = dy < 0 ? -dy : dy;
                    const max = adx > ady ? adx : ady;
                    const min = adx > ady ? ady : adx;
                    const lengthApprox = 0.96 * max + 0.4 * min;

                    rqX[out] = (startX + currX) * 0.5;
                    rqZ[out] = 0;
                    rqY[out] = (startY + currY) * 0.5;
                    rqScaleX[out] = lengthApprox / 10;
                    rqScaleY[out] = bulletTrailWidth[idx];
                    // Flight dir already in bulletRotC/S (straight bullets)
                    rqRotC[out] = bulletRotC[idx];
                    rqRotS[out] = bulletRotS[idx];
                    rqAlpha[out] = bulletAlpha[idx] * 0.9;
                    rqTint[out] = 0xffffff;
                }
            }
            rqTextureId[out] = bulletTrailTextureId;
            rqAnchorX[out] = 0.5;
            rqAnchorY[out] = 0.5;
            this._setQueueType(ref, out, 5, idx);
        } else {
            // === LIGHT GLOW (type=3) ===
            // DX-GLOWRADIUS: its own radius, or 0.85 of the light's; an own radius is hidden under 1 px.
            // E-547: without one, the compact glow on LIGHT_GLOW_COMPACT_SPAN of that quad.
            const ownRadius = glowRadius[idx] > 0;
            const wide = ((lightRadius[idx] / 10 || 0) * LIGHT_GLOW_RADIUS_SCALE) / LIGHT_GRADIENT_TEXTURE_RADIUS;
            const scale = ownRadius ? glowRadius[idx] / LIGHT_GRADIENT_TEXTURE_RADIUS : wide * LIGHT_GLOW_COMPACT_SPAN;
            const glowAlpha = glowSprite[idx] * lightBrightness[idx];
            let anchorY = 0.5;

            if ((ownRadius ? scale < 0.01 : wide < 0.1) || glowAlpha < 0.001) {
                rqAlpha[out] = 0;
                rqScaleX[out] = 0;
                rqScaleY[out] = 0;
                rqX[out] = -10000;
                rqZ[out] = Transform.z[idx];
                rqY[out] = -10000;
            } else {
                rqX[out] = entityX[idx] + lightOffsetX[idx] * entityRotC[idx] - lightOffsetY[idx] * entityRotS[idx];
                // DX-WORLD3D 1d: the halo rises with its entity (Transform.z), as its light does.
                rqZ[out] = Transform.z[idx];
                // DX-GLOWRADIUS: at its light's foot (its pixel depth is its lamp's); glowOffsetY lifts the picture
                // through its anchor.
                rqY[out] = entityY[idx] + lightOffsetX[idx] * entityRotS[idx] + lightOffsetY[idx] * entityRotC[idx];
                anchorY = 0.5 - (glowOffsetY[idx] || 0) / (2 * LIGHT_GRADIENT_TEXTURE_RADIUS * scale);
                rqScaleX[out] = scale;
                rqScaleY[out] = scale;
                rqAlpha[out] = glowAlpha;
                rqTint[out] = lightColor[idx];
            }
            rqRotC[out] = 1;
            rqRotS[out] = 0;
            // E-498, E-547: every halo draws the compact glow.
            rqTextureId[out] = lightGlowTextureId;
            rqAnchorX[out] = 0.5;
            rqAnchorY[out] = anchorY;
            if (this._lightGlowAsSprite && rqAlpha[out] > 0) rqAlpha[out] *= this._glowLayerAlpha;
            this._setQueueType(ref, out, 3, idx);
        }
    }

    if (detail) this.emitTimeThisFrame = performance.now() - tEmit;
    // E-102b: from now on this queue's other rows must clear what a repeating sprite left.
    if (tiledRows && rqTileMode !== null) this._tiledTileColumns.add(rqTileMode);
    // N-563: the queue's repeats column.
    if (!persistHit) this.renderQueueRepeats[0] = tiledRows ? 1 : 0;
    if (source.persist && !persistHit) {
        this._rememberType0Set(persistBuf, count, collectorType, collectorIndex);
    }
    if (source.persist) {
        // E-82. A frame that only moved sprites keeps the count; anything else is a new one
        // (0 is skipped: it means unknown).
        if (!persistHit || persistOthers > 0 || this._persistFramesMoved > 0 || this._persistFramesRepaired > 0) {
            this._staticGen = ((this._staticGen + 1) >>> 0) || 1;
        }
        if (this.renderQueueStaticGen.length) this.renderQueueStaticGen[0] = this._staticGen;
    }
    return writeCount;
}

function _setQueueType(ref, out, type, idx) {
    if (ref.type) ref.type[out] = type;
    // E-177: a sprite row's statics key is its entity; every other row's has none.
    if (ref.key) ref.key[out] = type === 0 ? idx : 0xffffffff;
}

function _type0PersistHit(bufIdx, count, collectorType, collectorIndex) {
    if (!this._persistEntity || this._persistCount[bufIdx] !== count) return false;
    const prevE = this._persistEntity[bufIdx];
    const prevT = this._persistType[bufIdx];
    const prevF = this._persistFrame[bufIdx];
    const prevA = this._persistAnim[bufIdx];
    const dirty = SpriteRenderer.renderDirty;
    const frameIndex = this.entityFrameIndex;
    const animState = SpriteRenderer.animationState;
    let repaired = 0;
    this._persistFramesRepaired = 0;
    for (let i = 0; i < count; i++) {
        const type = collectorType[i];
        const idx = collectorIndex[i];
        if (prevT[i] !== type || prevE[i] !== idx) return false;
        // A piece root (type 6): persist writes at the collector index, which is not the emit's write index once a
        // root is held back (no row) — skip persist for that frame, as the kernel's walk does.
        if (type === 6) return false;
        if (type !== 0) continue;
        if (dirty && dirty[idx]) return false;
        if (animState && prevA[i] !== (animState[idx] | 0)) return false;
        // E-98g. The frame moved since this buffer last showed the row: the other buffer's emit or
        // persist frame advanced it. The row gets the current frame's texture; a full emit for
        // that made every frame of an animated scene a full one.
        if (frameIndex && prevF[i] !== (frameIndex[idx] | 0)) {
            if (!this._repairPersistFrame(i, idx)) return false;
            prevF[i] = frameIndex[idx];
            repaired++;
        }
    }
    this._persistFramesRepaired = repaired;
    return true;
}

/**
 * E-98g. Row i of the queue being written gets entity idx's current frame, as the full emit
 * writes it (animStart + frame). False when the full emit must decide: no animation entry, or a
 * frame past the animation's end (the emit resets it).
 */
function _repairPersistFrame(i, idx) {
    const proxyMap = this.proxyToGlobalAnim?.[SpriteRenderer.spritesheetId[idx]];
    const globalAnimIdx = proxyMap?.[SpriteRenderer.animationState[idx]];
    if (globalAnimIdx === undefined) return false;
    const animStart = this.animationFrameStart?.[globalAnimIdx];
    if (animStart === undefined) return false;
    const frame = this.entityFrameIndex[idx];
    if (frame >= (this.animationFrameCount?.[globalAnimIdx] ?? 1)) return false;
    const tex = animStart + frame;
    this.renderQueueTextureId[i] = tex;
    if (this.entityLastTextureId) this.entityLastTextureId[idx] = tex;
    return true;
}

function _rememberType0Set(bufIdx, count, collectorType, collectorIndex) {
    if (!this._persistEntity) return;
    const prevE = this._persistEntity[bufIdx];
    const prevT = this._persistType[bufIdx];
    const prevF = this._persistFrame[bufIdx];
    const prevA = this._persistAnim[bufIdx];
    const dirty = SpriteRenderer.renderDirty;
    const frameIndex = this.entityFrameIndex;
    const animState = SpriteRenderer.animationState;
    let clearedDirty = false;
    for (let i = 0; i < count; i++) {
        const type = collectorType[i];
        const idx = collectorIndex[i];
        prevT[i] = type;
        prevE[i] = idx;
        prevF[i] = frameIndex ? (frameIndex[idx] | 0) : 0;
        prevA[i] = type === 0 && animState ? (animState[idx] | 0) : 0;
        if (type === 0 && dirty && dirty[idx]) {
            dirty[idx] = 0;
            clearedDirty = true;
        }
    }
    this._persistCount[bufIdx] = count;
    // The dirty flag is one per entity, but the queue has two buffers. This buffer
    // just took the change; the other one still holds the old columns, so its next
    // emit must be a full one or it flickers the old tint/alpha/scale at 30 Hz.
    if (clearedDirty) this._persistCount[bufIdx ^ 1] = -1;
}

function _writeQueueShadow(out, entityIndex, ref) {
    const shadowH = (ref && ref.shadowH) || this.renderQueueShadowH;
    if (!shadowH) return;
    const i = entityIndex | 0;
    const scActive = (ref && ref.scActive) || ShadowCaster.active;
    const cast = scActive && scActive[i];
    const scH = (ref && ref.scH) || ShadowCaster.heightMultiplier;
    shadowH[out] = cast ? (scH ? (scH[i] || 0) : 0) : 0;
    const offX = (ref && ref.shadowOffX) || this.renderQueueShadowOffX;
    const offY = (ref && ref.shadowOffY) || this.renderQueueShadowOffY;
    const scOx = (ref && ref.scOx) || ShadowCaster.anchorOffsetX;
    const scOy = (ref && ref.scOy) || ShadowCaster.anchorOffsetY;
    if (offX) offX[out] = cast ? (scOx ? (scOx[i] || 0) : 0) : 0;
    if (offY) offY[out] = cast ? (scOy ? (scOy[i] || 0) : 0) : 0;
}

function _writeType0PosesOnly(count, collectorType, collectorIndex, collectorY, stashPx, stashPy, stashRc, stashRs, stashPz, deltaTime) {
    const rqX = this.renderQueueX;
    const rqZ = this.renderQueueZ;
    const rqY = this.renderQueueY;
    const rqRotC = this.renderQueueRotC;
    const rqRotS = this.renderQueueRotS;
    const rqSortKey = this.renderQueueSortKey;
    const writeSortKey = !!(rqSortKey && this._queueHasOrder());
    const ySort = writeSortKey && this._entityYSort();
    const inherit = SpriteRenderer.inheritTransformRotation;
    const spriteC = SpriteRenderer.spriteRotC;
    const spriteS = SpriteRenderer.spriteRotS;
    // Animations advance here too, not only in the full emit: a persist frame skips the
    // sprite rows there, so in a scene whose rows held still every animation froze.
    const animated = SpriteRenderer.isAnimated || null;
    let others = 0;
    let moved = 0;
    if (stashPx === rqX) {
        // E-98d. The collect wrote the poses into these columns: only a sprite drawn with its
        // own facing needs its rotation. A copy of the loop below.
        for (let i = 0; i < count; i++) {
            if (collectorType[i] !== 0) {
                others++;
                continue;
            }
            const idx = collectorIndex[i];
            if (inherit && !inherit[idx] && spriteC && spriteS) {
                rqRotC[i] = spriteC[idx];
                rqRotS[i] = spriteS[idx];
            }
            if (writeSortKey) rqSortKey[i] = this._orderKey(0, idx, collectorY[i], ySort);
            this._writeQueueShadow(i, idx);
            if (animated !== null && animated[idx]) moved += this._advancePersistFrame(i, idx);
        }
        this._persistFramesMoved = moved;
        return others;
    }
    for (let i = 0; i < count; i++) {
        if (collectorType[i] !== 0) {
            others++;
            continue;
        }
        const idx = collectorIndex[i];
        rqX[i] = stashPx[i];
        rqY[i] = stashPy[i];
        rqZ[i] = stashPz[i];
        if (inherit && inherit[idx]) {
            rqRotC[i] = stashRc[i];
            rqRotS[i] = stashRs[i];
        } else if (inherit && spriteC && spriteS) {
            rqRotC[i] = spriteC[idx];
            rqRotS[i] = spriteS[idx];
        }
        if (writeSortKey) rqSortKey[i] = this._orderKey(0, idx, collectorY[i], ySort);
        this._writeQueueShadow(i, idx);
        if (animated !== null && animated[idx]) moved += this._advancePersistFrame(i, idx);
    }
    this._persistFramesMoved = moved;
    return others;
}

/**
 * One animated sprite's clock on a persist frame: the full emit's advance, copied (the emit
 * loop is too hot to share it). When the frame moves, row i gets the new texture.
 * Returns 1 when it did, else 0.
 */
function _advancePersistFrame(i, idx) {
    const animState = SpriteRenderer.animationState[idx];
    const proxyMap = this.proxyToGlobalAnim?.[SpriteRenderer.spritesheetId[idx]];
    const globalAnimIdx = proxyMap?.[animState];
    if (globalAnimIdx === undefined) return 0;
    const animFrameCount = this.animationFrameCount?.[globalAnimIdx] ?? 1;
    if (animFrameCount <= 1) return 0;
    const frameIndex = this.entityFrameIndex;
    // DX-GPUANIM: the full emit's clock and frame rule (a NaN speed holds the frame, N-65).
    const units = clockUnits(this._clockNow, SpriteRenderer.animationStart[idx], SpriteRenderer.animationRate[idx]);
    const frame = clockFrame(units, SpriteRenderer.loop[idx] === 1, animFrameCount);
    if (frame === frameIndex[idx]) return 0;
    frameIndex[idx] = frame;
    const animStart = this.animationFrameStart?.[globalAnimIdx];
    if (animStart === undefined) return 0;
    const tex = animStart + frameIndex[idx];
    this.renderQueueTextureId[i] = tex;
    if (this.entityLastTextureId) this.entityLastTextureId[idx] = tex;
    // This buffer now shows the new frame: its next check needs no repair (E-98g).
    const prevF = this._persistFrame && this._persistFrame[this._queueBuf];
    if (prevF) prevF[i] = frameIndex[idx];
    // Bounds may change (variable frame sizes)
    if (this.frameWidth && this.frameHeight && SpriteRenderer.boundsHalfW && SpriteRenderer.boundsHalfH) {
        const sx = Math.abs(SpriteRenderer.scaleX[idx]) || 1; // flip = negative scale
        const sy = Math.abs(SpriteRenderer.scaleY[idx]) || 1;
        SpriteRenderer.boundsHalfW[idx] = ((this.frameWidth[tex] || 0) * sx) * 0.5;
        SpriteRenderer.boundsHalfH[idx] = ((this.frameHeight[tex] || 0) * sy) * 0.5;
    }
    return 1;
}

const JS_METHODS = { _setQueueType, _type0PersistHit, _repairPersistFrame, _rememberType0Set, _writeQueueShadow, _writeType0PosesOnly, _advancePersistFrame };

/** Put the JS emit on a pre-render worker: it emits through it while its _emitWasm is null, through its kernel otherwise. */
export function installEmitJs(worker) {
    const kernelEmit = Object.getPrototypeOf(worker).emitSpriteQueue;
    Object.assign(worker, JS_METHODS);
    // The objects the JS reused frame after frame (pre-render's constructor made them).
    worker._emitRef = {
        x: null, y: null, scaleX: null, scaleY: null,
        rotC: null, rotS: null, alpha: null, tint: null, textureId: null,
        anchorX: null, anchorY: null, type: null, key: null,
        repeatX: null, repeatY: null,
        tileMode: null, tileOffsetU: null, tileOffsetV: null,
        tileMulX: null, tileMulY: null,
        // E-102b: whether this queue's tile columns may hold a repeating sprite's values.
        tilesDirty: false,
        // Set by emitSpriteQueue each frame; declared so the first frame does not reshape it (N-32).
        sortKey: null, shadowH: null, shadowOffX: null, shadowOffY: null,
        scActive: null, scH: null, scOx: null, scOy: null,
    };
    worker.emitSpriteQueue = function emitSpriteQueueEither(deltaTime, source) {
        return this._emitWasm === null ? emitSpriteQueue.call(this, deltaTime, source) : kernelEmit.call(this, deltaTime, source);
    };
    return worker;
}
