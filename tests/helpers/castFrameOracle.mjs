// DX-ONEPATH (the owner's decision 1 of 2026-12-06): pre-render's JS frame passes as they were when the kernels took every
// row (gpuPack.c's scan and lamp_frames), verbatim from preRenderWorker.js but for these lines and the exports: the
// sun's frames of keyed caster rows (applyKeyedSunFramesFor, sunFrameFor) and the lamps' frames of keyed stamp rows
// (applyKeyedLampFramesInto, lampFrameFor). Production no longer calls them; the tests hold the kernels to them
// (castFramesParity.test.js, lampFrameKinds.test.js), as castFramesParity's own ref* passes hold them to bdcca2e7's.
// useWorker(m) first: the passes build a table's slots with the shadows' pack's sunFrameSlotsOf (prepareSunFrames, which
// the sun's pass needs run, is the caller's). DX-ONEPATH decision 1's u16 directions: no direction drawn is NO_DIRECTION
// (65535), not 255, where the passes pick one.
import { DirectionalSprite, NO_DIRECTION } from '../../src/components/directionalSprite.js';
import { PICK_ARGS, pickDirectionArgs, wrapAngle } from '../../src/core/spriteDirections.js';
import {
  GPU_KEYED_CASTER_FLOATS, GPU_KEYED_STAMP_FLOATS, frameWordFloat,
} from '../../src/render/gpuQueueLayout.js';
import { keyedFrameWord } from '../reference/gpuPackJs.mjs';

/** The shadows' pack module's sunFrameSlotsOf (useWorker). */
let sunFrameSlotsOf = null;

/**
 * Bind the passes to the shadows' pack module (src/render/shadowPack.js, LW-2; pre-render's before it) the tests loaded
 * after the pre-render worker (tests/bench/workerHarness.mjs loadWorker).
 */
export function useWorker(m) {
    sunFrameSlotsOf = m.sunFrameSlotsOf;
}

/**
 * E-369: atan2 to about 1e-5 rad (a fifth-order odd polynomial on [0, 1], Hastings). Picking one of a sheet's directions
 * (a step of 11.25° at 32) it changes a frame only within 1e-5 rad of a border; Math.atan2 was half the lamps' frames.
 */
export function fastAtan2(y, x) {
    const ax = x < 0 ? -x : x;
    const ay = y < 0 ? -y : y;
    const big = ax > ay ? ax : ay;
    if (big === 0) return 0;
    const a = (ax > ay ? ay : ax) / big;
    const q = a * a;
    let r = a * (0.999866 + q * (-0.3302995 + q * (0.180141 + q * (-0.085133 + q * 0.0208351))));
    if (ay > ax) r = 1.5707963267948966 - r;
    if (x < 0) r = 3.141592653589793 - r;
    return y < 0 ? -r : r;
}

/** E-388: a lamp's turn for sunFrameDirection (lampFrameFor writes it), as a table's `turn` carries the sun's. */
const LAMP_TURN = new Float64Array(1);

/** ShadowCaster's view (shadowCaster.js CAST_VIEW) that casts the frame drawn, and the lamps' two bits' shift. */
const VIEW_FROM_CAMERA = 2;
const VIEW_LAMP_SHIFT = 2;

/** N-197: a caster's kind for a light that casts its card (CAST_KIND.SPRITE, shadowCaster.js). */
const CARD_KIND = 1;

/**
 * N-297: the turn of the frame sunFrameFor last gave, as the fraction its row's sun frame carries (a double the frame
 * passes read, not one they are handed): 0 for none, else a code in 128ths, 32 no turn and a step CARD_TURN_STEP
 * (instancedSpriteShadow.vert.glsl reads it). A render's card shows the direction nearest the sun's view, up to half a
 * step of its sheet's directions to a side (6 degrees for a car's sheet, whose frames are not drawn at even turns); a
 * card that faced the sun turned the whole picture by that much, so the shadow turned with the sun and jumped back at
 * each new frame. With the turn the picture's floor stays where the object is. Only a sheet that stands on a contact (a
 * render with a height map) carries one: a picture of one view is a wall that faces the sun.
 */
const SUN_FRAME_TURN = new Float64Array(1);

const CARD_TURN_STEP = (0.75 * Math.PI) / 180;

const CARD_TURN_CODES = 128;

const CARD_TURN_ZERO = 32;

const CARD_TURN_MOST = 31;

const TURN_WHOLE = 2 * Math.PI;

/**
 * N-297: SUN_FRAME_TURN for a card that shows table t's direction d to a light turned t.turn from the camera, the
 * object drawn at direction cur: how far the frame's own view is from the light's (their headings' difference, wrapped,
 * in steps; past CARD_TURN_MOST steps a side it is held there).
 */
function sunFrameTurnCode(t, cur, d) {
    let a = t.angles[cur] + t.turn[0] - t.angles[d];
    a -= TURN_WHOLE * Math.round(a / TURN_WHOLE);
    let c = Math.round(a / CARD_TURN_STEP);
    if (c > CARD_TURN_MOST) c = CARD_TURN_MOST;
    else if (c < -CARD_TURN_MOST) c = -CARD_TURN_MOST;
    SUN_FRAME_TURN[0] = (c + CARD_TURN_ZERO) / CARD_TURN_CODES;
}

/**
 * N-203: whether directional caster e casts its card for a light kind (`lamps` false: the sun). Its kind for that light
 * says so (CAST_KIND.SPRITE), or it is left to its sheet (AUTO, 0) and the sheet casts no solid for that light, as the
 * columns pass reads it (sunShadowMap.js compactKeyedColumnRows): for the sun a render on a contact whose json keeps its card
 * (`t.solid` false), for the lamps a frame on no contact (`t.contact` false). Every other caster keeps the frame the camera
 * sees: columns are built from it (a height map, a solid), and volumes and walls read no frame.
 */
function castsCard(t, kinds, e, lamps) {
    const k = kinds !== null ? kinds[e] : 0;
    if (k === CARD_KIND) return true;
    if (k !== 0) return false;
    return lamps ? !t.contact : !t.solid;
}

/**
 * E-368: the frame directional caster e shows the sun, ±(textureId + 1), negative mirrored; 0 for the sprite's own (not a
 * directional caster, a render that casts its solid, an animation the atlas lacks). prepareSunFrames ran this call.
 * N-197: a render whose sheet casts its solid shows the sun's frame when its caster casts a card (`kinds`, its kind for the
 * sun, 1) as every card does; only its solid keeps the camera's frame (its columns are built from it). N-203: and so does
 * any caster whose kind for the sun is not a card (castsCard), whatever its sheet: a height map asked of a car's sheet,
 * which casts its card by default, is built from the camera's frame too.
 * N-297: and SUN_FRAME_TURN, the frame's turn from the sun's view for a sheet that stands on a contact (0 for any other),
 * which the frame passes add to the row's frame. Such a sheet's frame is the direction nearest the one drawn turned by
 * the sun, not the facing: the shadow belongs to the picture on the screen. A caster whose view for the sun is fromCamera (`views`,
 * ShadowCaster.view; null for none) casts the frame drawn (0).
 */
export function sunFrameFor(e, active, mode, casts, sheets, dirs, anims, frames, tables, shift, orients, kinds, views = null) {
    if (active[e] !== 1 || mode[e] !== 1 || (casts !== null && casts[e] !== 1)) return 0;
    if (views !== null && (views[e] & 3) === VIEW_FROM_CAMERA) return 0;
    const sheet = sheets[e];
    const t = tables[sheet];
    if (t === undefined || !castsCard(t, kinds, e, false)) return 0;
    const fixed = orients !== null && orients[e] === 1;
    const cur = dirs[e];
    let d = 0;
    SUN_FRAME_TURN[0] = 0;
    if (fixed) {
        // DX-CASTER: a fixed card shows the object face on whatever the light (its axis rides in its code).
        d = t.front;
    } else if (t.uniform && cur < t.count) {
        // E-368 (step 3): the frame resolved for this turn (prepareSunFrames).
        let f = frames !== null ? frames[e] | 0 : 0;
        if (f < 0 || f >= t.maxFrames) f = 0;
        const g = anims[e];
        if (t.contact) {
            let shown = cur + shift[sheet];
            if (shown >= t.count) shown -= t.count;
            sunFrameTurnCode(t, cur, shown);
        }
        return t.frameOf[(cur * t.groups + (g < t.groups ? g : 0)) * t.maxFrames + f];
    } else if (t.contact && cur < t.count) {
        // N-297: the direction nearest the drawn one turned by the sun.
        PICK_ARGS[0] = t.angles[cur] + t.turn[0];
        PICK_ARGS[1] = 0;
        d = pickDirectionArgs(t, NO_DIRECTION);
        sunFrameTurnCode(t, cur, d);
    } else {
        d = sunFrameDirection(t, e, t.turn);
        // DX-ONEPATH 4b: none for a direction past the table's (a NaN facing on a uniform table), as the kernel gives.
        if (!(d < t.count)) return 0;
    }
    const g = anims[e];
    const slot = (g < t.groups ? g : 0) * t.count + d;
    const start = t.slotStart[slot];
    if (start < 0) return 0;
    let f = frames !== null ? frames[e] | 0 : 0;
    if (f < 0 || f >= t.slotCount[slot]) f = 0;
    const tid = start + f + 1;
    return t.flip[slot] === 1 ? -tid : tid;
}

/**
 * DX-SHADOW3D (plan §17.2): the keyed caster rows' sun frames. The kernel wrote a keyed row for each queue row it found
 * casting (type 3 left out, a shadow height above 0), in queue order, with 0 in its fourth float; this walks the queue the
 * same way and writes there the entity's sun frame (sunFrameFor, worked out here: E-368; prepareSunFrames ran).
 * N-297: with a render's card's turn (SUN_FRAME_TURN, its code) in the frame word (B3: tests/reference/gpuPackJs.mjs keyedFrameWord).
 */
export function applyKeyedSunFramesFor(rows, keyedN, count, qType, shadowH, types, entities, active, mode, casts, sheets,
    dirs, anims, frames, tables, shift, orients, kinds = null, views = null) {
    let n = 0;
    for (let i = 0; i < count && n < keyedN; i++) {
        if (qType && qType[i] === 3) continue;
        if (!(shadowH[i] > 0)) continue;
        const k = n++;
        if (types[i] !== 0) continue;
        const v = sunFrameFor(entities[i], active, mode, casts, sheets, dirs, anims, frames, tables, shift, orients, kinds,
            views);
        if (v !== 0) rows[k * GPU_KEYED_CASTER_FLOATS + 3] = frameWordFloat(keyedFrameWord(v, SUN_FRAME_TURN[0] * CARD_TURN_CODES));
    }
}

/** E-369: tables' slots and absolute frames before a lamp pass (built once per proxy map; the sun's pass may not run). */
export function prepareLampFrames(tables, proxy, starts, counts) {
    for (let sheet = 0; sheet < tables.length; sheet++) {
        const t = tables[sheet];
        if (t !== undefined && t.slotsOf !== proxy) sunFrameSlotsOf(t, proxy[sheet], starts, counts, proxy);
    }
}

/**
 * E-369: the frame lamp L sees of directional caster e at floor point (x, y): the direction the logic worker drew turned
 * by the angle from the camera's view to the lamp's (along the shadow, lamp to caster), read from the absolute table;
 * ±(textureId + 1), 0 for the sprite's own. The doubles come in through LAMP_RAY (dx, dy on the scene's floor; a render drawn
 * on another is turned on its own, t.floorRatio).
 */
export function lampFrameFor(e, t, dirs, anims, frames) {
    const cur = dirs[e];
    let d = 0;
    if (t.uniform && cur < t.count) {
        const turn = -1.5707963267948966 - fastAtan2(LAMP_RAY[1] / t.floorRatio, LAMP_RAY[0]);
        d = (cur + Math.round(wrapAngle(turn) / t.step)) % t.count;
        if (d < 0) d += t.count;
    } else {
        LAMP_TURN[0] = -1.5707963267948966 - Math.atan2(LAMP_RAY[1] / t.floorRatio, LAMP_RAY[0]);
        d = sunFrameDirection(t, e, LAMP_TURN);
    }
    // DX-ONEPATH 4b: none for a direction past the table's (a NaN ray), as the kernel gives.
    if (!(d >= 0 && d < t.count)) return 0;
    const g = anims[e];
    let f = frames !== null ? frames[e] | 0 : 0;
    if (f < 0 || f >= t.maxFrames) f = 0;
    return t.frameAt[(d * t.groups + (g < t.groups ? g : 0)) * t.maxFrames + f];
}

/** E-369: the ray from a lamp to its caster on the floor (dx, dy), for lampFrameFor. */
const LAMP_RAY = new Float64Array(2);

/**
 * E-372: how near, as a share of its length, a lamp's ray may pass a border between two directions of its caster's table
 * and still have its direction told without an arctangent (lampTurnGeometry). lampFrameFor's turn puts the borders within
 * fastAtan2's error of the true ones (under 2e-5 rad, castFramesParity.test.js) and the products here are within 1e-14:
 * a ray farther than 1e-4 rad from both borders of its sector gets lampFrameFor's direction; a nearer one, lampFrameFor.
 */
const LAMP_TURN_MARGIN = 1e-4;

/** E-372: a ray shorter than this (|u| + |w|) would leave the borders' products to subnormals: lampFrameFor. */
const LAMP_TURN_MIN = 1e-200;

/** E-372: a quarter turn's rotation back into the first quarter, by quarter (cos and sin of -q·π/2, exact). */
const QUARTER_C = Float64Array.of(1, 0, -1, 0);

const QUARTER_S = Float64Array.of(0, 1, 0, -1);

/**
 * N-203: directional caster e's frame in direction d of its table (no turn), ±(textureId + 1), 0 when the table lacks it:
 * its front for a fixed card (t.front), the camera's (the direction the logic worker drew) for columns.
 */
function frameFacing(e, t, d, anims, frames) {
    if (d >= t.count) return 0;
    const g = anims[e];
    let f = frames !== null ? frames[e] | 0 : 0;
    if (f < 0 || f >= t.maxFrames) f = 0;
    return t.frameAt[(d * t.groups + (g < t.groups ? g : 0)) * t.maxFrames + f];
}

/**
 * DX-SHADOW3D: each keyed stamp row of a directional caster drawn with the frame its lamp sees, in its frame float
 * (±(textureId + 1), negative mirrored): the direction the logic worker drew turned by the angle from the camera's view
 * to the lamp's (along the shadow, from the lamp to the caster, on the floor). E-372: the lamp's place read once a run of
 * its rows (the stamp lists come by light); a uniform table's turn from the ray's quarter and the borders it has passed
 * (lampTurnGeometry), no arctangent, no division, the same direction as lampFrameFor's (which still takes the rays near a
 * border, the other tables and the casters with no direction). E-370: a row whose key is its own lamp's entity is
 * dropped in the same pass (dropOwnKeyedStampsInto's work): the rows are walked once. E-393: from row `begin` (the rows
 * before it the kernel's: applyLampFramesWasm). A caster whose view for the lamps is fromCamera (`views`,
 * ShadowCaster.view; null for none) casts the frame drawn: its frame float 0, the statics'.
 */
export function applyKeyedLampFramesInto(rows, stampN, lightIdx, lights, invG, tables, proxy, starts, counts, frames, dsActive,
    dsMode, dirs, anims, sheets, orients, kinds = null, begin = 0, views = null) {
    prepareLampFrames(tables, proxy, starts, counts);
    const entities = dsActive.length;
    let li = -1;
    let L = null;
    let lid = -1;
    let lx = 0;
    let ly = 0;
    for (let k = begin; k < stampN; k++) {
        const at = k * GPU_KEYED_STAMP_FLOATS;
        const i = lightIdx[k];
        if (i !== li) {
            li = i;
            L = lights[i];
            if (L) {
                lid = L.id;
                lx = L.x;
                ly = L.y;
            }
        }
        const e = rows[at + 2] | 0;
        if (L && e === lid) rows[at + 4] = 0;
        if (e < 0 || e >= entities || dsActive[e] !== 1 || dsMode[e] !== 1) continue;
        if (views !== null && ((views[e] >> VIEW_LAMP_SHIFT) & 3) === VIEW_FROM_CAMERA) {
            if (rows[at + 3] !== 0) rows[at + 3] = 0;
            continue;
        }
        const t = tables[sheets[e]];
        if (t === undefined) continue;
        // N-197, N-203: a card takes the frame its lamp sees (a fixed card its front); columns, the sprite's own frame (0),
        // whatever the sun's row it copied carried.
        if (!castsCard(t, kinds, e, true)) {
            if (rows[at + 3] !== 0) rows[at + 3] = 0;
            continue;
        }
        let v = 0;
        if (orients !== null && orients[e] === 1) {
            v = frameFacing(e, t, t.front, anims, frames);
        } else {
            if (!L) continue;
            const dx = rows[at] - lx;
            const dy = (rows[at + 1] - ly) * invG;
            const quarter = t.lampQuarter;
            const cur = dirs[e];
            let d = -1;
            if (quarter > 0 && cur < t.count) {
                const geo = t.lampGeo;
                const c = geo[0];
                const s = geo[1];
                const X = dx * s - dy * c;
                const Y = -(dx * c + dy * s);
                const below = (Y < 0) & 1;
                const quad = (below << 1) | (((X < 0) & 1) ^ below);
                const qc = QUARTER_C[quad];
                const qs = QUARTER_S[quad];
                const u = qc * X + qs * Y;
                const w = qc * Y - qs * X;
                const len = Math.abs(u) + Math.abs(w);
                let j = 0;
                for (let b = 4; b <= 2 * quarter; b += 2) j += (geo[b] * w - geo[b + 1] * u >= 0) & 1;
                const lo = 2 + 2 * j;
                const margin = LAMP_TURN_MARGIN * len;
                if (len > LAMP_TURN_MIN && geo[lo] * w - geo[lo + 1] * u > margin
                    && geo[lo + 3] * u - geo[lo + 2] * w > margin) {
                    d = cur + quad * quarter + j;
                    if (d >= t.count) d -= t.count;
                }
            }
            if (d >= 0) {
                const g = anims[e];
                let f = frames !== null ? frames[e] | 0 : 0;
                if (f < 0 || f >= t.maxFrames) f = 0;
                v = t.frameAt[(d * t.groups + (g < t.groups ? g : 0)) * t.maxFrames + f];
            } else {
                LAMP_RAY[0] = dx;
                LAMP_RAY[1] = dy;
                v = lampFrameFor(e, t, dirs, anims, frames);
            }
        }
        if (v !== 0) rows[at + 3] = frameWordFloat(keyedFrameWord(v, 0));
    }
}

/** The direction a light turned by turn[0] from the camera sees (turn: a table's or LAMP_TURN, a double not passed). */
function sunFrameDirection(t, e, turn) {
    const ax = DirectionalSprite.aimX[e];
    const ay = DirectionalSprite.aimY[e];
    let facing = DirectionalSprite.facingFrom[e] !== 0 && (ax !== 0 || ay !== 0) ? Math.atan2(ay, ax) : DirectionalSprite.facing[e];
    if (t.facingScaleY !== 1) facing = Math.atan2(Math.sin(facing) / t.facingScaleY, Math.cos(facing));
    // E-388: the turn read here and the facing through PICK_ARGS: no double crosses a call (they were boxed per caster).
    PICK_ARGS[0] = facing + turn[0];
    PICK_ARGS[1] = 0;
    return pickDirectionArgs(t, NO_DIRECTION);
}
