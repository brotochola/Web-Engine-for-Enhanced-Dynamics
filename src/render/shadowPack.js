// The shadows' pack (LW-2, LIGHTING_WORKER_PLAN.md): the sun's keyed caster rows from a render-queue slot's rows (the keyed
// caster scan in gpuPack.wasm, with the directional sprites' sun frames and the casters' ways), the lamps' stamp rows
// against them (shadowStamp.wasm, with the lamps' frames), and the lights' ids and fades, into a GPU queue buffer, on the
// frames lighting.updateInterval asks for (DX-LIGHTTICK; the frames between publish the last pack again). It was
// pre-render's code; pre-render still runs it, in the same place of its frame (preRenderWorker.js _packGpuShadows), and
// the lighting worker is to run it on its own slot later (LW-6).
//
// Its inputs are explicit: what a scene binds once (bind: the kernels and their regions, the keyed header, the direction
// tables, the texture metadata, the light caps, the config values it reads), and what each frame refills (`input`: the GPU
// queue buffer and the slot's rows, the frame number and interval, the camera, the canvas, the entities' frames, the
// collector's rows, the piece roots' flag, the detail flag). The components' columns are their classes' statics, as
// everywhere. Its output is the result object pack() returns and the stamp lights' timer (stampLightsTimeThisFrame).

import { LightEmitter as LightEmitterImport } from '../components/lightEmitter.js';
import { SpriteRenderer as SpriteRendererImport } from '../components/spriteRenderer.js';
import { ShadowCaster as ShadowCasterImport } from '../components/shadowCaster.js';
import { Transform as TransformImport } from '../components/transform.js';
import { DirectionalSprite, NO_DIRECTION } from '../components/directionalSprite.js';
import { pickDirection, wrapAngle } from '../core/spriteDirections.js';
import { Query as QueryImport } from '../core/query.js';
import { Sun } from '../core/sun.js';
import { PIXI_KEYED_HEADER } from '../util/wasmMemoryMap.js';
import { viewWorldBounds } from '../util/viewBounds.js';
import { PrefixSort } from '../util/sortPrefix.js';
import {
    keyedSunPoolWords, lampFramesWasm, packKeyedCastersScanWasm,
    CASTER_WAYS, KEYED_SUN_CONTACT, KEYED_SUN_LAMP_GEO, KEYED_SUN_SHEET, KEYED_SUN_SHEET_WORDS,
    KEYED_SUN_SOLID, KEYED_SUN_TABLE, KEYED_SUN_UNIFORM,
} from './gpuPackClient.js';
import { stampLightRangeWasm, stampScanTarget } from './shadowStampClient.js';
import { GPU_KEYED_CASTER_FLOATS, GPU_KEYED_STAMP_FLOATS, GPU_CASTER_WAY_UPDATE_WORDS } from './gpuQueueLayout.js';

// Hot code reads these as module consts, not imports (preRenderWorker.js says why).
const LightEmitter = LightEmitterImport;
const SpriteRenderer = SpriteRendererImport;
const ShadowCaster = ShadowCasterImport;
const Transform = TransformImport;
const Query = QueryImport;

const EMPTY_OWNED_IDS = new Uint32Array(0);
// Placeholders for the columns and views until bind and the frames give the real ones.
const EMPTY_F32 = new Float32Array(0);
const EMPTY_U8 = new Uint8Array(0);
const EMPTY_U16 = new Uint16Array(0);
const EMPTY_U32 = new Uint32Array(0);
const EMPTY_I32 = new Int32Array(0);

/** DX-SHADOW3D: the direction tables the scene sent (by sheet id), as the sun's and lamps' frames read them; null when none. */
export function sunFrameTables(byId) {
    if (!byId) return null;
    const out = [];
    let any = false;
    for (const [id, src] of Object.entries(byId)) {
        if (!src || !(src.count > 0)) continue;
        // A light's frame is picked on the floor the sheet was drawn on (spriteDirections.js): its angles there.
        const floor = src.floor || src;
        const entry = {
            count: src.count,
            uniform: floor.uniform === true,
            start: +floor.start,
            step: +src.step,
            angles: Float64Array.from(floor.angles),
            // How tall that floor was drawn, where a facing (the world's, as the screen shows it) is another angle; else 1.
            facingScaleY: src.floor ? +src.floor.scaleY : 1,
            anim: Uint16Array.from(src.anim),
            flip: Uint8Array.from(src.flip),
            groups: src.groups.length,
            // A render with height maps casts its solid from the frame the camera sees (frameBase.js sheetCastsSolid).
            solid: src.solid === true,
            // N-203: it stands on a contact (sheetStandsOnContact): left to its sheet, it casts its solid for the lamps.
            contact: src.contact === true,
            // A render drawn for another camera than the scene's: how tall its floor is drawn against the scene's
            // (frameBase.js artFloorRatio; 1: the scene's own), and the sun's turn on its floor (prepareSunFrames).
            floorRatio: src.floorRatio > 0 ? +src.floorRatio : 1,
            turn: new Float64Array(1),
            // DX-CASTER: a fixed card's frame, the object seen face on (facing the camera, south).
            front: 0,
            // E-368: each slot's (group × direction) first texture and frame count (sunFrameSlotsOf), and the proxy map
            // they were read from.
            slotStart: new Int32Array(0),
            slotCount: new Int32Array(0),
            slotsOf: null,
            // E-368 (step 3): a uniform table's frames resolved for its current turn (sunFrameResolve): by (direction drawn,
            // group, frame of the cycle), ±(textureId + 1); maxFrames its frames axis, frameShift the turn it holds.
            maxFrames: 1,
            frameOf: new Int32Array(0),
            frameShift: -1,
            // E-369: the frames by absolute direction (no turn), (direction, group, frame) as frameOf, for the lamps' rows.
            frameAt: new Int32Array(0),
            // E-372: the borders of a uniform table's directions for the lamps' turn (lampTurnGeometry); 0 and empty for a
            // table whose lamp rows take the arctangent's turn (gpuPack.c lamp_frame_cold).
            lampQuarter: 0,
            lampGeo: new Float64Array(0),
        };
        entry.front = pickDirection(entry, Math.PI / 2, NO_DIRECTION, 0);
        // DX-ONEPATH (the owner's decision 1 of 2026-12-06): a fixed card shows its front; a table with none (a start, step
        // or angles that are not numbers) is a load error, not casters left to another path.
        if (!(entry.front < entry.count)) {
            throw new Error(`[PRE_RENDER] sheet ${id}'s direction table has no direction facing the camera (a fixed card's `
                + 'front): its start, step or angles are not numbers');
        }
        lampTurnGeometry(entry);
        out[id | 0] = entry;
        any = true;
    }
    return any ? out : null;
}

/**
 * E-368: table t's slots (group × direction) as the first texture of each one's animation and its frame count, from the
 * sheet's proxy map (its local animation to the atlas's) and the frame tables: two typed reads a caster instead of an
 * object's element and two arrays'. A slot whose animation the atlas lacks starts at -1 (the sprite's own frame).
 * @param {object} t a sunFrameTables entry
 * @param {object|undefined} map proxyToGlobalAnim[sheet]
 * @param {ArrayLike<number>} starts animationFrameStart
 * @param {ArrayLike<number>} counts animationFrameCount
 * @param {object} proxy proxyToGlobalAnim, kept as what the slots were read from
 */
export function sunFrameSlotsOf(t, map, starts, counts, proxy) {
    const slots = t.anim.length;
    const start = new Int32Array(slots).fill(-1);
    const count = new Int32Array(slots);
    for (let s = 0; s < slots; s++) {
        const global = map ? map[t.anim[s]] : undefined;
        if (global === undefined) continue;
        start[s] = starts[global] | 0;
        count[s] = counts[global] | 0;
    }
    t.slotStart = start;
    t.slotCount = count;
    t.slotsOf = proxy;
    let most = 1;
    for (let s = 0; s < slots; s++) if (count[s] > most) most = count[s];
    t.maxFrames = most;
    t.frameOf = new Int32Array(t.count * t.groups * most);
    t.frameShift = -1;
    t.frameAt = new Int32Array(t.count * t.groups * most);
    sunFrameResolve(t, 0, t.frameAt);
}

/**
 * E-368 (step 3): uniform table t's frames for a turn of `shift` steps, by (direction drawn, group, frame of the cycle):
 * the direction turned, its slot's first texture plus the frame (the first past its count), mirrored as its slot says.
 * What sunFrameFor's uniform path computed a caster at a time, a few hundred entries a sheet, again only when the turn
 * moves a step.
 */
function sunFrameResolve(t, shift, out) {
    const count = t.count;
    const groups = t.groups;
    const most = t.maxFrames;
    for (let cur = 0; cur < count; cur++) {
        let d = cur + shift;
        if (d >= count) d -= count;
        for (let g = 0; g < groups; g++) {
            const slot = g * count + d;
            const start = t.slotStart[slot];
            const nf = t.slotCount[slot];
            const at = (cur * groups + g) * most;
            for (let f = 0; f < most; f++) {
                if (start < 0) {
                    out[at + f] = 0;
                    continue;
                }
                const tid = start + (f < nf ? f : 0) + 1;
                out[at + f] = t.flip[slot] === 1 ? -tid : tid;
            }
        }
    }
    if (out === t.frameOf) t.frameShift = shift;
}

/**
 * E-368: once a call per sheet, not per caster: its slots (rebuilt when the proxy map is another), and a uniform
 * table's turn by the sun's angle in whole steps (the direction the logic worker drew, its margin kept, turned by it).
 * The turn is the sun's on the scene's floor; a render drawn on another (t.floorRatio) is turned on its own, where its
 * directions' angles are.
 */
export function prepareSunFrames(tables, proxy, starts, counts, shift, shiftTurn, turn) {
    for (let sheet = 0; sheet < tables.length; sheet++) {
        const t = tables[sheet];
        if (t === undefined) continue;
        if (t.slotsOf !== proxy) sunFrameSlotsOf(t, proxy[sheet], starts, counts, proxy);
        t.turn[0] = t.floorRatio === 1 ? turn : turnOnFloor(turn, t.floorRatio);
        if (t.uniform && shiftTurn[sheet] !== turn) {
            shiftTurn[sheet] = turn;
            shift[sheet] = Math.round(wrapAngle(t.turn[0]) / t.step) % t.count;
        }
        if (t.uniform && t.frameShift !== shift[sheet]) sunFrameResolve(t, shift[sheet], t.frameOf);
    }
}

/** A light's turn from the camera (-π/2 minus the angle of its ray on the scene's floor), on a floor `ratio` as tall. */
function turnOnFloor(turn, ratio) {
    const ray = -Math.PI / 2 - turn;
    return -Math.PI / 2 - Math.atan2(Math.sin(ray) / ratio, Math.cos(ray));
}

/**
 * E-372: the sun frames' tables where pack_casters_keyed_scan reads them (`sun`, gpuPackClient.js keyedSunViews), after
 * prepareSunFrames: by sheet id a descriptor (KEYED_SUN_SHEET) and, in the pool, the table's frames by absolute direction
 * (frameAt, which a fixed card reads at its front) and a uniform table's for this turn (frameOf). Written again, every
 * sheet's, only when a table's frames are not the ones the region holds (a new step of the sun's turn, a new proxy map,
 * other tables): a few hundred words a sheet, now and then. DX-ONEPATH (the owner's decision 1 of 2026-12-06): the pool
 * holds every table (the page sized it from them: gpuPackClient.js keyedSunPoolWords); one that does not is an engine bug.
 * DX-ONEPATH 4b: with every table's angles and its start, step, facingScaleY and floorRatio (doubles), a uniform table's
 * frames for this turn whether or not it stands on a contact, and the turn frameOf holds (KEYED_SUN_SHEET.SHIFT): the
 * kernels give the frames the uniform path does not (a sheet on a contact, a table that is not uniform, a caster with no
 * direction drawn, a lamp's ray near a border). The sun's turn on each sheet's floor goes into its descriptor every call
 * (KEYED_SUN_SHEET.TURN).
 * E-393: and for the lamps' frames (lamp_frames), a sheet that stands on a contact (KEYED_SUN_CONTACT) and, past every
 * sheet's frames, each uniform table's border geometry for the lamps' turn (lampTurnGeometry's
 * lampGeo, doubles; KEYED_SUN_LAMP_GEO): a table without it has its casters' lamp rows turned with the arctangent
 * (gpuPack.c lamp_frame_cold).
 * @param {object} sun the region's views
 * @param {Array} tables the direction tables by sheet id (sunFrameTables)
 */
export function syncKeyedSunTables(sun, tables) {
    if (sun.tables === tables && !keyedSunTablesMoved(sun, tables)) {
        keyedSunTurns(sun, tables);
        return;
    }
    const pool = sun.pool;
    const words = keyedSunPoolWords(tables);
    if (words > pool.length) {
        throw new Error(`[PRE_RENDER] the sun frames' pool holds ${pool.length} words where the direction tables take ${words}`);
    }
    // DX-ONEPATH decision 2: the sheet table at the pool's start, a descriptor a sheet id up to the last table.
    const n = tables.length;
    const desc = new Uint32Array(pool.buffer, pool.byteOffset, n * KEYED_SUN_SHEET_WORDS);
    desc.fill(0);
    sun.sheets = desc;
    sun.sheetsByte = n > 0 ? sun.poolByte : 0;
    sun.sheetCount = n;
    sun.frameOf = new Array(n).fill(null);
    sun.frameAt = new Array(n).fill(null);
    sun.frameShift = new Int32Array(n).fill(-2);
    let at = n * KEYED_SUN_SHEET_WORDS;
    // DX-ONEPATH item 4: first, each table's fixed-card axis codes by direction (a word a direction, from the table's
    // angles), which the keyed scan's caster records read (gpuPack.c caster_way).
    for (let sheet = 0; sheet < n; sheet++) {
        const t = tables[sheet];
        if (t === undefined || !(t.count > 0)) continue;
        desc[sheet * KEYED_SUN_SHEET_WORDS + KEYED_SUN_SHEET.AXES] = sun.poolByte + at * 4;
        for (let d = 0; d < t.count; d++) {
            let q = ((d < t.angles.length ? t.angles[d] : NaN) - Math.PI / 2) / (2 * Math.PI);
            q -= Math.floor(q);
            pool[at + d] = Math.round(q * 64) & 63;
        }
        at += t.count;
    }
    for (let sheet = 0; sheet < n; sheet++) {
        const t = tables[sheet];
        if (t === undefined) continue;
        const w = sheet * KEYED_SUN_SHEET_WORDS;
        const size = t.count * t.groups * t.maxFrames;
        // The frames by direction, a uniform table's for this turn, then (on an even word) the angles and four doubles.
        const frameWords = t.uniform ? 2 * size : size;
        const need = frameWords + ((at + frameWords) & 1) + 2 * (t.count + 4);
        let flags = KEYED_SUN_TABLE | (t.solid ? KEYED_SUN_SOLID : 0) | (t.contact ? KEYED_SUN_CONTACT : 0);
        // Its slots and frames are built (prepareSunFrames or prepareLampFrames ran), its front one of its directions
        // (sunFrameTables): an engine bug otherwise.
        if (!(size > 0 && t.front < t.count && t.frameAt.length >= size && (!t.uniform || t.frameOf.length >= size)
            && t.angles.length >= t.count && at + need <= pool.length)) {
            throw new Error(`[PRE_RENDER] sheet ${sheet}'s direction table is not built for the sun frames' region`);
        }
        desc[w + KEYED_SUN_SHEET.FRAME_AT] = sun.poolByte + at * 4;
        for (let k = 0; k < size; k++) pool[at + k] = t.frameAt[k];
        at += size;
        if (t.uniform) {
            flags |= KEYED_SUN_UNIFORM;
            desc[w + KEYED_SUN_SHEET.FRAME_OF] = sun.poolByte + at * 4;
            for (let k = 0; k < size; k++) pool[at + k] = t.frameOf[k];
            at += size;
            desc[w + KEYED_SUN_SHEET.SHIFT] = t.frameShift >= 0 && t.frameShift < t.count ? t.frameShift : 0;
        }
        at += at & 1;
        desc[w + KEYED_SUN_SHEET.ANGLES] = sun.poolByte + at * 4;
        for (let d = 0; d < t.count; d++) at = poolDouble(pool, at, t.angles[d]);
        desc[w + KEYED_SUN_SHEET.DOUBLES] = sun.poolByte + at * 4;
        at = poolDouble(pool, at, t.start);
        at = poolDouble(pool, at, t.step);
        at = poolDouble(pool, at, t.facingScaleY);
        at = poolDouble(pool, at, t.floorRatio);
        desc[w + KEYED_SUN_SHEET.FLAGS] = flags;
        desc[w + KEYED_SUN_SHEET.COUNT] = t.count;
        desc[w + KEYED_SUN_SHEET.GROUPS] = t.groups;
        desc[w + KEYED_SUN_SHEET.MAX_FRAMES] = t.maxFrames;
        desc[w + KEYED_SUN_SHEET.FRONT] = t.front;
        sun.frameAt[sheet] = t.frameAt;
        sun.frameOf[sheet] = t.frameOf;
        sun.frameShift[sheet] = t.frameShift;
    }
    // E-393: the lamps' border geometries after the frames (each table's own, fixed with it), on an even word: doubles.
    for (let sheet = 0; sheet < n; sheet++) {
        const t = tables[sheet];
        if (t === undefined || !(t.lampQuarter > 0)) continue;
        const w = sheet * KEYED_SUN_SHEET_WORDS;
        const geo = t.lampGeo;
        at += at & 1;
        if (t.lampQuarter !== t.count >> 2 || geo.length !== 4 + 2 * t.lampQuarter || at + 2 * geo.length > pool.length) continue;
        desc[w + KEYED_SUN_SHEET.LAMP_GEO] = sun.poolByte + at * 4;
        for (let k = 0; k < geo.length; k++) at = poolDouble(pool, at, geo[k]);
        desc[w + KEYED_SUN_SHEET.FLAGS] |= KEYED_SUN_LAMP_GEO;
    }
    sun.tables = tables;
    keyedSunTurns(sun, tables);
}

/**
 * DX-ONEPATH (the owner's decision 1 of 2026-12-06): the sun frames' region the page sized holds the scene's tables (their
 * slots and frames built now, as the frame passes would: prepareLampFrames) and a light for each the stamp goes through;
 * an engine bug otherwise (the page's keyedSunTableSizes and the tables here went apart). Nothing without a region.
 */
export function assertKeyedSunRegionFits(region, tables, proxy, starts, counts, lights) {
    if (region === null) return;
    if ((lights | 0) > region.lightCap) {
        throw new Error(`[PRE_RENDER] the sun frames' light table holds ${region.lightCap} lights for ${lights | 0}`);
    }
    if (tables === null) return;
    if (proxy && starts && counts) prepareLampFrames(tables, proxy, starts, counts);
    const need = keyedSunPoolWords(tables);
    if (need > region.pool.length) {
        throw new Error(`[PRE_RENDER] the sun frames' pool holds ${region.pool.length} words where the direction tables take ${need}`);
    }
}

/** E-393: a double's two words, for the doubles syncKeyedSunTables writes through the region's int32 views. */
const LAMP_GEO_F64 = new Float64Array(1);
const LAMP_GEO_I32 = new Int32Array(LAMP_GEO_F64.buffer);

/** DX-ONEPATH 4b: double v in the pool's two words at `at` (an even word): the word past them. */
function poolDouble(pool, at, v) {
    LAMP_GEO_F64[0] = v;
    pool[at] = LAMP_GEO_I32[0];
    pool[at + 1] = LAMP_GEO_I32[1];
    return at + 2;
}

/**
 * DX-ONEPATH 4b: the sun's turn on each sheet's floor (t.turn, which prepareSunFrames moves every call) in its descriptor,
 * for the kernels' frames that read it (gpuPack.c sun_frame_cold: a sheet on a contact, the facing turned by the sun).
 */
function keyedSunTurns(sun, tables) {
    const desc = sun.sheets;
    const n = tables.length < sun.sheetCount ? tables.length : sun.sheetCount;
    for (let sheet = 0; sheet < n; sheet++) {
        const t = tables[sheet];
        if (t === undefined) continue;
        const w = sheet * KEYED_SUN_SHEET_WORDS + KEYED_SUN_SHEET.TURN;
        LAMP_GEO_F64[0] = t.turn[0];
        desc[w] = LAMP_GEO_I32[0];
        desc[w + 1] = LAMP_GEO_I32[1];
    }
}

/** E-372: whether a table's frames are not the ones syncKeyedSunTables last copied for its sheet. */
function keyedSunTablesMoved(sun, tables) {
    const n = tables.length;
    if (n !== sun.sheetCount) return true;
    for (let sheet = 0; sheet < n; sheet++) {
        const t = tables[sheet];
        if (t === undefined) continue;
        if (sun.frameAt[sheet] !== t.frameAt) return true;
        if (t.uniform && (sun.frameOf[sheet] !== t.frameOf || sun.frameShift[sheet] !== t.frameShift)) return true;
    }
    return false;
}

/**
 * DX-CASTER (F9): whether any caster asks for something other than its sheet's way (a kind, a fixed card, an opacity
 * below 1). Scanned in entity order now and then: until one does, the rows carry nothing more. A card (CAST_KIND.SPRITE,
 * 1) on a sheet that casts no solid is what its sheet's way casts anyway (setSprite's options alone, as Predator's people
 * ask for a longer shadow): it keeps the keyed rows. A sheet casts a solid when its direction table says so (a render
 * with height maps; a render always has directions).
 * @param {Uint16Array|null} sheets SpriteRenderer.spritesheetId (u16: DX-ONEPATH decision 2)
 * @param {Array|null} tables the direction tables by sheet id (sunFrameTables), whose `solid` says it
 * @param {Float32Array|null} baseRadius ShadowCaster.baseRadius: a base corrected is a caster's own way too
 * @param {Uint8Array|null} view ShadowCaster.view: a view that is not auto too (a character of layers' records carry it)
 */
function casterKindsInUse(active, sunKind, lampKind, orient, opacity, n, sheets, tables, baseRadius, view) {
    for (let e = 0; e < n; e++) {
        if (active[e] !== 1) continue;
        if (orient[e] !== 0 || opacity[e] < 1) return true;
        if (view !== null && view[e] !== 0) return true;
        if (baseRadius !== null && baseRadius[e] > 0) return true;
        const s = sunKind[e];
        const l = lampKind[e];
        if ((s | l) === 0) continue;
        if (s > 1 || l > 1) return true;
        const t = tables !== null && sheets !== null ? tables[sheets[e]] : undefined;
        if (t !== undefined && t.solid) return true;
    }
    return false;
}

/**
 * N-188: whether any active caster casts a frame of its own (ShadowCaster.textureId, setSprite({ frame })).
 * @param {Uint8Array} active
 * @param {Uint16Array} textureId
 */
export function casterFramesInUse(active, textureId) {
    const n = active.length < textureId.length ? active.length : textureId.length;
    for (let e = 0; e < n; e++) if (active[e] === 1 && textureId[e] !== 0) return true;
    return false;
}

/** E-369: tables' slots and absolute frames before a lamp pass (built once per proxy map; the sun's pass may not run). */
function prepareLampFrames(tables, proxy, starts, counts) {
    for (let sheet = 0; sheet < tables.length; sheet++) {
        const t = tables[sheet];
        if (t !== undefined && t.slotsOf !== proxy) sunFrameSlotsOf(t, proxy[sheet], starts, counts, proxy);
    }
}

/** DX-CONE3D: the stamp's 1 / soft edge for a wedge with none (a hard edge, as LightEmitter's cone of no width). */
const CONE_HARD_INV_SPAN = 1e30;

/**
 * E-372: a uniform table's borders for the lamps' turn without an arctangent. The lamps' turn (gpuPack.c lamp_frame_cold;
 * tests/helpers/castFrameOracle.mjs lampFrameFor) is the angle of
 * (-dy, -dx) rounded to whole steps: turned on by half a step, the sector of j steps starts at j steps, so each quarter of
 * the turn holds count / 4 sectors, whose borders lie i steps into it (i = 0 to count / 4, the ends exact). lampGeo: the
 * cos and sin of half a step, then each border's. Only a count that is a multiple of 4 with a step that is a whole turn's
 * share: any other table (lampQuarter 0) keeps the arctangent's turn, and so does one drawn on another floor than the scene's.
 */
function lampTurnGeometry(t) {
    const n = t.count;
    if (t.floorRatio !== 1 || !t.uniform || n < 4 || (n & 3) !== 0 || !(Math.abs(t.step * n - 2 * Math.PI) < 1e-9)) return;
    const quarter = n >> 2;
    const geo = new Float64Array(4 + 2 * quarter);
    geo[0] = Math.cos(t.step / 2);
    geo[1] = Math.sin(t.step / 2);
    geo[2] = 1;
    geo[3] = 0;
    for (let i = 1; i < quarter; i++) {
        geo[2 + 2 * i] = Math.cos(i * t.step);
        geo[3 + 2 * i] = Math.sin(i * t.step);
    }
    geo[2 + 2 * quarter] = 0;
    geo[3 + 2 * quarter] = 1;
    t.lampQuarter = quarter;
    t.lampGeo = geo;
}

/**
 * DX-SHADOW3D: keyed stamp rows (GPU_KEYED_STAMP_FLOATS: x, y, key, frame, shadowH, offX, offY, z, the light): a row whose
 * key, its entity, is its own light's entity casts nothing for it.
 */
function dropOwnKeyedStampsInto(rows, stampN, lightIdx, lights) {
    for (let k = 0; k < stampN; k++) {
        const at = k * GPU_KEYED_STAMP_FLOATS;
        const L = lights[lightIdx[k]];
        if (L && (rows[at + 2] | 0) === L.id) rows[at + 4] = 0;
    }
}

/**
 * E-393: the keyed stamp rows' lamp frames through the kernel (gpuPackClient.js lampFramesWasm, gpuPack.c lamp_frames:
 * each row's frame and the drops of each lamp's own entity; DX-ONEPATH decision 1: every row, no JS pass). The tables'
 * slots and frames first (prepareLampFrames), brought into the sun frames' region (syncKeyedSunTables: a copy only when
 * they moved).
 * @param {object|null} b the pack kernel (bindGpuPack)
 * @param {Array} lights the stamp's lights, the first `lightCount` the ones its rows name
 * @param {object} cols the columns (lampFramesWasm's)
 * @returns {boolean} whether it ran: false, nothing written (no region, a column the kernel cannot read: an engine bug)
 */
export function applyLampFramesWasm(b, rows, stampN, lightIdx, lights, lightCount, invG, tables, proxy, starts, counts,
    cols) {
    const region = b ? b.keyedSun : null;
    if (!region || !b.lampFrames) return false;
    prepareLampFrames(tables, proxy, starts, counts);
    syncKeyedSunTables(region, tables);
    return lampFramesWasm(b, rows, stampN, lightIdx, lights, lightCount, invG, cols);
}

/**
 * Copy the first n elements of src into dst, two views of one class (copies run per skipped shadow frame), with no view
 * made: one copyWithin over `bytes` (a byte view of their buffer from byte 0) when both lie in it, as both GPU queue
 * buffers lie in the render-queue memory; else a plain loop. The loop cost Predator's pre-render 2.5 % of its busy time
 * by night with light3d (R-2348).
 */
function copyRows(bytes, dst, src, n) {
    if (!(n > 0)) return;
    const buf = bytes.buffer;
    if (src.buffer === buf && dst.buffer === buf) {
        const from = src.byteOffset;
        bytes.copyWithin(dst.byteOffset, from, from + n * src.BYTES_PER_ELEMENT);
        return;
    }
    for (let i = 0; i < n; i++) dst[i] = src[i];
}

/** Nearest first, then id: `a.distSq - b.distSq || a.id - b.id`, unboxed. */
function stampLightOrder(a, b) {
    const d = a.distSq - b.distSq;
    if (d > 0) return 1;
    if (d < 0) return -1;
    return a.id - b.id;
}

/** N-212: the part of the cut's distance over which the kept lights' shadows fade out (fadeStampLightsAtCut). */
export const STAMP_CUT_FADE = 0.2;

/**
 * N-212: lighting.maxShadowCastingLights keeps the `cap` lights nearest the view's centre (`lights` sorted by
 * stampLightOrder, `n` of them); the rest cast no shadows. The kept ones near that cut fade theirs out: each one's `fade`
 * runs from 1 down to 0 at the first light left out, over STAMP_CUT_FADE of its distance, and its `shade` (its stamps'
 * darkness) takes it. A light crossing the cut as the camera moves, or one coming or going,
 * fades in or out instead of its shadows popping. Every light keeps fade 1 when none is left out.
 */
export function fadeStampLightsAtCut(lights, n, cap) {
    if (!(cap > 0) || n <= cap) return;
    const dCut = Math.sqrt(lights[cap].distSq);
    const band = dCut * STAMP_CUT_FADE;
    if (!(band > 0)) return;
    // Sorted: from the last kept light inwards, until one is past the band.
    for (let i = cap - 1; i >= 0; i--) {
        const L = lights[i];
        const f = (dCut - Math.sqrt(L.distSq)) / band;
        if (f >= 1) break;
        const fade = f > 0 ? f : 0;
        L.fade = fade;
        L.shade *= fade;
    }
}

/**
 * E-191 step 2, DX-ONEPATH step 2: whether the sun's and the lamps' rows may go as keyed caster rows: Pixi's shadow
 * maps draw them (its keyed header's LIVE word, registered at load: instancedSpriteBatch.js registerKeyedCasters).
 * DX-ONEPATH 4b: until then a frame sends no caster rows (_packGpuSun).
 * Pixi uploads a queue frame's statics before it draws that frame's casters, so the rows read their own frame's
 * statics; a frame it keeps from before casts from the statics it holds. (The word was the frame of Pixi's last keyed
 * upload, read within two frames of the one written: it covered the split frames and the loss check's pause, both
 * gone, and a stretch of kept frames sent the casters to the full rows and the piece roots to the CPU.) DX-ONEPATH
 * item 4: a caster's own way (DX-CASTER's kinds, N-188's frame of its own, a corrected base) goes by key too
 * (_casterWaysFor), so it no longer takes the full rows.
 */
export function keyedCastersLive(keyedFrames, keyedKeyBase, keyedHeader) {
    if (!keyedFrames || keyedKeyBase <= 0) return false;
    return Atomics.load(keyedHeader, PIXI_KEYED_HEADER.LIVE) !== 0;
}

/**
 * The shadows' pack (see the top of this file). Pre-render makes one and binds it at init (bind); each frame it fills
 * `input` and calls pack().
 */
export class ShadowPack {
    constructor() {
        // ---- What bind gives (a scene's, once; an init without a block keeps what the last one bound, as pre-render's
        // fields did).
        /** Whether the scene's shadows are on (data.shadows with ShadowCaster: pre-render's shadowsEnabled). */
        this.shadowsEnabled = false;
        /** The GPU queue's caps (gpuQueueLayout.js gpuQueueCaps), null without a GPU queue. */
        this.gpuQueueCaps = null;
        /** The instanced-row pack kernel (E-76 W9): the keyed caster scan, the sun frames' region, the lamps' frames. */
        this._gpuPackWasm = null;
        /** The shadow stamp kernel (E-114), on its regions of the render-queue memory (with shadows and sun casters). */
        this._stampWasm = null;
        /** E-331: where the keyed caster scan writes the casters' x, y and bounds for the stamp (stampScanTarget), or null. */
        this._stampScan = null;
        /** E-177: the scene keys its main queue's frames (the resync header laid out). */
        this._keyedFrames = false;
        /** E-177: the keyed frames' resync header (wasmMemoryMap.js PIXI_KEYED_HEADER), empty without them. */
        this._keyedHeader = EMPTY_U32;
        /** E-191 step 2: the keys Pixi's statics texture holds by entity (renderQueueLayout's pixiKeyBase). */
        this._keyedKeyBase = 0;
        // DX-SHADOW3D: a directional sprite's sun shadow shows the frame the sun sees (directionTables, by sheet id).
        this._sunFrameTables = null;
        // The texture metadata's animation tables (proxyToGlobalAnim by sheet, each animation's first frame and count).
        this.proxyToGlobalAnim = null;
        this.animationFrameStart = EMPTY_I32;
        this.animationFrameCount = EMPTY_I32;
        // The light caps (lighting.maxShadowCastingLights, maxShadowsPerLight, maxShadowsPerEntity).
        this.maxShadowCastingLights = 20;
        this.maxShadowsPerLight = 15;
        this.maxShadowsPerEntity = 0;
        /** camera.floorScaleY as cameraFloorScaleY gives it: how tall the screen draws the floor (a cone and the sun on it). */
        this._floorScaleY = NaN;
        /** lighting.shadowResolution (0.25 unset): the lamps' map's texels a world px, for the stamp's budget zoomed out. */
        this._shadowResolution = NaN;
        /** The LightEmitter query (pre-render's [LightEmitter]), null until a scene with a render queue binds one. */
        this._queryLightEmitter = null;

        // ---- What each frame gives (filled before each pack(), never made again).
        this.input = {
            /** The GPU queue buffer this frame's rows go to (createGpuQueueViews), and the slot's rows (the SoA q). */
            dst: null,
            q: null,
            /** The frame number the rows are for (pre-render's renderQueueFrame + 1), and lighting's frame interval. */
            frame: 0,
            interval: 1,
            /** The frame's camera [zoom, x, y, rotation] (pre-render's _frameCamera*), and the canvas [width, height]. */
            camera: new Float64Array([1, 0, 0, 0]),
            canvas: new Float64Array(2),
            /** Each entity's frame of its animation (pre-render's entityFrameIndex; empty: none). */
            entityFrames: EMPTY_U16,
            /** The rows the slot's collect held, and each one's collector type and entity (the sun frames read them). */
            collectedRows: 0,
            rowTypes: EMPTY_U8,
            rowEntities: EMPTY_I32,
            /** Whether this frame's emit left piece roots to the GPU (their rows hold the roots' codes). */
            pieces: false,
            /** Pre-render's collectDetailedStats: the stamp lights' timer runs. */
            collectDetailedStats: false,
        };
        /** STAMP_LIGHTS_MS: the time this frame's pack took choosing the stamp's lights (with `input.collectDetailedStats`), else 0. */
        this.stampLightsTimeThisFrame = -0;

        // ---- The pack's own state.
        this._shadowFramesOn = false; // N-188: a caster casts a frame of its own (its scan, every 30 frames)
        // DX-SHADOW3D: a uniform table's turn towards the sun in whole steps, by sheet id, and the sun's turn it is for.
        this._sunShift = new Int16Array(256);
        this._sunShiftTurn = new Float64Array(256).fill(NaN);
        // E-372: the columns the keyed caster scan reads for the keyed rows' sun frames (packKeyedCastersScanWasm's `sun`,
        // bound by _keyedSunFrames), and whether the scan wrote them.
        this._keyedSun = {
            types: EMPTY_U8,
            entities: EMPTY_I32,
            active: EMPTY_U8,
            mode: EMPTY_U8,
            dirs: EMPTY_U16,
            anims: EMPTY_U16,
            casts: null,
            orients: null,
            kinds: null,
            // ShadowCaster.view: a caster whose view for the sun is fromCamera casts the frame drawn.
            views: null,
            sheets: EMPTY_U16,
            frames: null,
            // DX-ONEPATH 4b: DirectionalSprite's facing columns (gpuPack.c sun_frame_cold's), for the frames the uniform
            // path does not give.
            aimX: EMPTY_F32,
            aimY: EMPTY_F32,
            facingFrom: EMPTY_U8,
            facing: EMPTY_F32,
            framed: false,
        };
        // E-393: the columns the lamps' frames' kernel reads (applyLampFramesWasm's `cols`, bound by _applyLampFrames).
        this._lampCols = {
            active: EMPTY_U8,
            mode: EMPTY_U8,
            dirs: EMPTY_U16,
            anims: EMPTY_U16,
            sheets: EMPTY_U16,
            orients: null,
            kinds: null,
            views: null,
            frames: null,
            aimX: EMPTY_F32,
            aimY: EMPTY_F32,
            facingFrom: EMPTY_U8,
            facing: EMPTY_F32,
        };
        // DX-CASTER (F9): whether casters ask for their own way (rescanned every 30 frames).
        this._casterKindsOn = false;
        this._casterScanTick = 0;
        /**
         * DX-ONEPATH item 4: the keyed caster scan's records by key (packKeyedCastersScanWasm's `ways`: ShadowCaster's,
         * DirectionalSprite's and SpriteRenderer's columns, the sun frames' sheet table, the scan's frame number and the
         * frame Pixi last took, the GPU queue buffer's update list, whether every record goes as the default), the number
         * of the last scan with records (from 1), the updates this frame's scan listed, and whether a scan that could work
         * out no record was said. A scan works out records only while the kinds and frames scan (every 30 frames) finds a
         * caster asking for its own way, or while records Pixi holds are still to go back to the default (main's keyed
         * rows carried none and its full rows every one: the same pictures, and a scene whose casters ask for nothing
         * pays nothing).
         */
        this._casterWays = {
            active: EMPTY_U8, sunKind: EMPTY_U8, lampKind: EMPTY_U8, orient: EMPTY_U8, opacity: EMPTY_F32, baseRadius: EMPTY_F32,
            latheAlphaCut: EMPTY_U8, view: EMPTY_U8,
            textureId: EMPTY_U32, textureScaleX: EMPTY_F32, textureScaleY: EMPTY_F32, textureAnchorX: EMPTY_F32,
            textureAnchorY: EMPTY_F32, dsActive: EMPTY_U8, dsFacing: EMPTY_F32, dsDirection: EMPTY_U16, sheets: EMPTY_U16,
            sheetsByte: 0, sheetCount: 0, frame: 0, since: 0, updates: EMPTY_U32, updated: 0, defaults: false,
        };
        this._casterWaysFrame = 0;
        this._gpuSunWays = 0;
        this._casterWaysWarned = false;
        // DX-ONEPATH 4b: whether a frame whose keyed caster scan declined (last frame's shadows stand) was said.
        this._keyedScanDeclinedWarned = false;
        // DX-ONEPATH decision 1: whether a scan that wrote no sun frame, and a lamps' frames' call the kernel declined, were
        // said (the rows keep the sprite's own frame: an engine bug).
        this._keyedSunUnframedWarned = false;
        this._lampFramesDeclinedWarned = false;
        /** E-191 step 2: whether this frame's sun rows, and so its stamp rows, are keyed caster rows. */
        this._gpuSunKeyed = false;
        /** E-331: whether this frame's keyed caster scan also wrote the casters' x, y and bounds for the stamp. */
        this._gpuSunScanXY = false;
        /** GPU queue buffer that holds the last shadow pack (see _republishGpuShadows). */
        this._gpuShadowsFrom = null;
        /** A byte view of the GPU queue buffers' memory, for _republishGpuShadows' copies (copyRows). */
        this._gpuQueueBytes = new Uint8Array(0);
        // DX-LIGHTTICK: the lighting.updateInterval the last shadow pack ran at, and the frame it packed (pack).
        this._shadowPackInterval = 1;
        this._shadowPackFrame = 0;
        /** What pack() returns: made on its first call. */
        this._gpuShadowsResult = null;
        // The stamp lights' order and its sort (E-08: no allocation on a steady frame).
        this._stampLightCmp = stampLightOrder;
        this._stampSort = new PrefixSort();
        /** The view's bounds in world px (_collectStampLights' viewWorldBounds). */
        this._worldBounds = { minX: 0, maxX: 0, minY: 0, maxY: 0 };
        // Stamp lights and their scratch: the lights' slots made at bind (the light list's capacity), first written when
        // a light first shows.
        this._stampLights = null;
        this._stampLightCount = 0;
        this._stampRangeSpec = null;
        this._gpuLightVec = EMPTY_F32;
        this._gpuStampTmp = EMPTY_U32;
        this._gpuStampDist = EMPTY_F32;
        this._gpuStampOrder = EMPTY_U32;
        this._gpuCasterUsed = EMPTY_U8;
        this._gpuKeepIdx = EMPTY_U32;
        this._stampGridCounts = EMPTY_I32;
        this._stampGridStarts = EMPTY_I32;
        this._stampGridItems = EMPTY_U32;
    }

    /**
     * A scene's inputs, at pre-render's init. The keyed header, the kernel, the caps, the texture metadata, the light query
     * and the config values every init; `queue` (the stamp's kernel and the scratch for the queue's rows) only with a GPU
     * queue, `shadows` (the direction tables and the light caps) only with shadows, `lightCap` (the stamp lights' slots,
     * the light list's capacity) only with a light list: an init without one keeps what the last bound.
     * @param {{ shadowsEnabled: boolean, caps: object|null, gpuPack: object|null, keyedFrames: boolean,
     *   keyedHeader: Uint32Array, keyedKeyBase: number, proxyToGlobalAnim: object|null,
     *   animationFrameStart: ArrayLike<number>|null, animationFrameCount: ArrayLike<number>|null,
     *   query: Array|null, floorScaleY: number, shadowResolution: number,
     *   queue: null | { maxItems: number, stamp: object|null },
     *   shadows: null | { tables: Array|null, maxShadowCastingLights: number, maxShadowsPerLight: number,
     *     maxShadowsPerEntity: number },
     *   lightCap: number }} b
     */
    bind(b) {
        this.shadowsEnabled = b.shadowsEnabled;
        this.gpuQueueCaps = b.caps;
        this._gpuPackWasm = b.gpuPack;
        this._keyedFrames = b.keyedFrames;
        this._keyedHeader = b.keyedHeader;
        this._keyedKeyBase = b.keyedKeyBase;
        this.proxyToGlobalAnim = b.proxyToGlobalAnim;
        this.animationFrameStart = b.animationFrameStart || EMPTY_I32;
        this.animationFrameCount = b.animationFrameCount || EMPTY_I32;
        this._queryLightEmitter = b.query;
        this._floorScaleY = b.floorScaleY;
        this._shadowResolution = b.shadowResolution;
        const queue = b.queue;
        if (queue !== null) {
            const caps = b.caps;
            const maxItems = queue.maxItems;
            this._gpuStampTmp = new Uint32Array(Math.max(1, caps.maxStamp | 0, maxItems));
            this._gpuStampDist = new Float32Array(Math.max(1, caps.maxStamp | 0, maxItems));
            this._gpuStampOrder = new Uint32Array(Math.max(1, caps.maxStamp | 0, maxItems));
            this._gpuCasterUsed = new Uint8Array(Math.max(1, caps.maxSun | 0, maxItems));
            this._gpuKeepIdx = new Uint32Array(Math.max(1, caps.maxStamp | 0, maxItems));
            // E-114: the shadow stamp in WASM, where its scratch and light table are stamp regions (made with
            // shadows and sun casters; without them nothing is stamped).
            this._stampWasm = queue.stamp;
            this._stampScan = queue.stamp !== null ? stampScanTarget(queue.stamp) : null;
        }
        const shadows = b.shadows;
        if (shadows !== null) {
            this._sunFrameTables = shadows.tables;
            this.maxShadowCastingLights = shadows.maxShadowCastingLights;
            this.maxShadowsPerLight = shadows.maxShadowsPerLight;
            this.maxShadowsPerEntity = shadows.maxShadowsPerEntity;
            this._shadowPackInterval = 1;
            this._shadowPackFrame = 0;
        }
        const lightCap = b.lightCap | 0;
        if (lightCap > 0) {
            this._stampLights = new Array(lightCap);
            // Every field _collectStampLights writes, the doubles as doubles: a field added or turned from
            // a small integer to a double in the frame loop moves the slot to a new map (N-32).
            for (let i = 0; i < lightCap; i++) {
                this._stampLights[i] = {
                    id: 0, x: NaN, y: NaN, intensity: NaN, rangeSq: NaN, sqrtI: NaN, distSq: NaN, maxShadows: 0,
                    // DX-SPOT: the cone on the floor (coneCos -2: none), as the stamp's light table takes it.
                    coneDirX: NaN, coneDirYW: NaN, coneCos: NaN, coneInvSpan: NaN, invG2: NaN,
                    // DX-LIGHTAPI: min(brightness, 1), how dark its shadows are.
                    shade: NaN,
                    // N-212: 1, or down to 0 near the cut of maxShadowCastingLights (fadeStampLightsAtCut).
                    fade: NaN,
                };
            }
        }
    }

    _collectStampLights() {
        const out = this._stampLights || (this._stampLights = []);
        let n = 0;
        if (!LightEmitter.active || !this._queryLightEmitter) {
            out.length = 0;
            return;
        }
        const worldX = Transform.x;
        const worldY = Transform.y;
        const lightEnabled = LightEmitter.active;
        const lightRadius = LightEmitter.radius;
        const lightCasts = LightEmitter.castShadows;
        const lightShadowRange = LightEmitter.shadowRange;
        // DX-CONE3D: the wedge on the floor the cone stands in (its own for a level cone, wider for one that leans).
        const lightConeCos = LightEmitter.floorCos;
        const lightOwnConeCos = LightEmitter.coneCos;
        const lightConeInvSpan = LightEmitter.coneInvSpan;
        const lightBrightness = LightEmitter.brightness;
        const lightDirC = LightEmitter.dirC;
        const lightDirS = LightEmitter.dirS;
        // N-265: a light at the floor's height casts nothing into the lamps' map: it takes no tile and no slot
        // of maxShadowCastingLights, and nothing is stamped for it.
        const lightElevation = LightEmitter.elevation;
        // DX-WORLD3D 1d: a source's height is its elevation over its entity's z (lampMap's tiles say the same).
        const lightZ = Transform.z;
        // DX-SPOT: a cone is measured on the floor (y over groundScaleY).
        const invG = 1 / this._floorScaleY;
        const offsetX = LightEmitter.offsetX;
        const offsetY = LightEmitter.offsetY;
        const rotC = Transform.rotC;
        const rotS = Transform.rotS;
        const camera = this.input.camera;
        const canvas = this.input.canvas;
        const zoom = camera[0] || 1;
        const camX = camera[1] || 0;
        const camY = camera[2] || 0;
        const view = viewWorldBounds(
            zoom, camX, camY, canvas[0], canvas[1], camera[3], this._worldBounds
        );
        const viewLeft = view.minX;
        const viewTop = view.minY;
        const viewRight = view.maxX;
        const viewBottom = view.maxY;
        // The view turns about its focus, so the sort center ignores rotation.
        const cx = camX + canvas[0] / (zoom > 0 ? zoom : 1) * 0.5;
        const cy = camY + canvas[1] / (zoom > 0 ? zoom : 1) * 0.5;
        const raw = Query.queryPublishedFrame(this._queryLightEmitter) === -1
            ? EMPTY_OWNED_IDS
            : Query.queryActiveEntities(this._queryLightEmitter);
        for (let i = 0; i < raw.length; i++) {
            const id = raw[i];
            if (!lightEnabled[id] || !lightCasts[id]) continue;
            const influence = lightRadius[id];
            if (!(influence > 0)) continue;
            if (!(lightElevation[id] + lightZ[id] > 0)) continue;
            // E-531: a light at brightness 0 is off (its shadow's strength is its brightness, below): no tile in the
            // lamps' map, no slot of maxShadowCastingLights, nothing stamped. A lamp a game dims by day costs nothing.
            if (lightBrightness[id] === 0) continue;
            const ox = offsetX[id];
            const oy = offsetY[id];
            const x = worldX[id] + ox * rotC[id] - oy * rotS[id];
            const y = worldY[id] + ox * rotS[id] + oy * rotC[id];
            // DX-LIGHTAPI: how far its shadows reach (0: its radius).
            const shadowRange = lightShadowRange[id];
            const range = shadowRange > 0 ? shadowRange : influence;
            // E-518: a light's shadows end at min(shadowRange, radius) in both modes (the stamp's casters and the lamps'
            // tile), so a light whose shadow disc misses the view takes no slot of maxShadowCastingLights: a headlight
            // 900 px off screen with a 160 px reach no longer takes a street lamp's shadows. Its light is drawn either way.
            const reach = range < influence ? range : influence;
            if (
                x + reach < viewLeft ||
                x - reach > viewRight ||
                y + reach < viewTop ||
                y - reach > viewBottom
            ) {
                continue;
            }
            const dx = x - cx;
            const dy = y - cy;
            const slot = out[n];
            if (!slot) break;
            slot.id = id;
            slot.x = x;
            slot.y = y;
            // The falloff's I = (radius / 10)², divided so a whole radius gives it exactly.
            slot.intensity = (influence * influence) / 100;
            slot.rangeSq = range * range;
            slot.sqrtI = influence / 10;
            slot.distSq = dx * dx + dy * dy;
            slot.maxShadows = 0;
            const coneCos = lightConeCos[id];
            if (coneCos > -1) {
                // The entity's facing turns the light's own direction; on the floor, unit length; its y over groundScaleY
                // too, so the stamp's dot product takes world offsets.
                const dc = lightDirC[id];
                const ds = lightDirS[id];
                const wx = rotC[id] * dc - rotS[id] * ds;
                const wy = (rotS[id] * dc + rotC[id] * ds) * invG;
                const len = Math.sqrt(wx * wx + wy * wy);
                slot.coneDirX = len > 0 ? wx / len : 1;
                slot.coneDirYW = len > 0 ? (wy / len) * invG : 0;
                slot.coneCos = coneCos;
                // A leaning cone's wedge has no soft edge of its own: what stands in it casts whole (the light pass cuts it).
                slot.coneInvSpan = coneCos === lightOwnConeCos[id] ? lightConeInvSpan[id] : CONE_HARD_INV_SPAN;
            } else {
                slot.coneDirX = 1;
                slot.coneDirYW = 0;
                slot.coneCos = -2;
                slot.coneInvSpan = 0;
            }
            slot.invG2 = invG * invG;
            const brightness = lightBrightness[id];
            slot.shade = brightness < 1 ? brightness : 1;
            slot.fade = 1;
            n++;
        }
        this._stampLightCount = n;
        // OL-5: ordered, and faded at the cut, without a sun caster too: each one kept takes a tile of the lamps' map,
        // where the volumes are drawn. N-212: the kept lights near the cut fade their shadows out rather than pop.
        this._stampSort.sort(out, n, this._stampLightCmp);
        fadeStampLightsAtCut(out, n, this.maxShadowCastingLights | 0);
    }

    /** keyedCastersLive on what bind gave (tests stand in for it). */
    _keyedCastersLive() {
        return keyedCastersLive(this._keyedFrames, this._keyedKeyBase, this._keyedHeader);
    }

    /**
     * DX-ONEPATH item 4: the keyed caster scan's records for this frame (packKeyedCastersScanWasm's `ways`): ShadowCaster's
     * columns, DirectionalSprite's for a fixed card's axis, SpriteRenderer's sheet and the sun frames' sheet table when it
     * holds this scene's tables (syncKeyedSunTables writes each direction's axis code there; else the facing gives it),
     * the scan's number, the frame whose records Pixi last took (the keyed header's WAYS_DRAWN: every record that moved
     * after it is listed, so a buffer Pixi skips loses none; 0 after a restart of the count) and the GPU queue buffer's
     * update list. Null when no caster asks for its own way (the kinds and frames scan) and Pixi holds every record as
     * the default (none held otherwise, none moved after the frame it took); while some are still to go back, every
     * record goes as the default (`defaults`).
     */
    _casterWaysFor(dst) {
        const drawn = Atomics.load(this._keyedHeader, PIXI_KEYED_HEADER.WAYS_DRAWN) >>> 0;
        const asked = this._casterKindsOn || this._shadowFramesOn;
        if (!asked) {
            const region = this._gpuPackWasm ? this._gpuPackWasm.casterWays : null;
            if (region === null) return null;
            const B = region.block;
            if (B[CASTER_WAYS.SET_COUNT] === 0 && B[CASTER_WAYS.MOVED] <= drawn) return null;
        }
        const w = this._casterWays;
        w.defaults = !asked;
        w.active = ShadowCaster.active;
        w.sunKind = ShadowCaster.sunKind;
        w.lampKind = ShadowCaster.lampKind;
        w.orient = ShadowCaster.orient;
        w.opacity = ShadowCaster.opacity;
        w.baseRadius = ShadowCaster.baseRadius;
        // DX-LATHE: setLathe({ alphaCut }), its record's CASTER_WAY_LATHE_ALPHA.
        w.latheAlphaCut = ShadowCaster.latheAlphaCut || EMPTY_U8;
        // setSprite({ view }): a character of layers' records carry it to the piece casts (spriteIndexed.js weedCastClip).
        w.view = ShadowCaster.view || EMPTY_U8;
        w.textureId = ShadowCaster.textureId;
        w.textureScaleX = ShadowCaster.textureScaleX;
        w.textureScaleY = ShadowCaster.textureScaleY;
        w.textureAnchorX = ShadowCaster.textureAnchorX;
        w.textureAnchorY = ShadowCaster.textureAnchorY;
        w.dsActive = DirectionalSprite.active || EMPTY_U8;
        w.dsFacing = DirectionalSprite.facing || EMPTY_F32;
        w.dsDirection = DirectionalSprite.directionIndex || EMPTY_U16;
        w.sheets = SpriteRenderer.spritesheetId || EMPTY_U16;
        const region = this._gpuPackWasm ? this._gpuPackWasm.keyedSun : null;
        const synced = region && this._sunFrameTables !== null && region.tables === this._sunFrameTables;
        w.sheetsByte = synced ? region.sheetsByte : 0;
        w.sheetCount = synced ? region.sheetCount : 0;
        w.frame = ++this._casterWaysFrame;
        w.since = drawn < w.frame ? drawn : 0;
        w.updates = dst.sunWays;
        w.updated = 0;
        return w;
    }

    _packGpuSun(dst, q) {
        this._gpuSunKeyed = false;
        this._gpuSunScanXY = false;
        const caps = this.gpuQueueCaps;
        if (!this.shadowsEnabled || !caps || !(caps.maxSun > 0)) return 0;
        const count = q.count | 0;
        this._gpuSunWays = 0;
        // DX-CASTER: now and then, whether any caster asks for its own way: the keyed rows' records (DX-ONEPATH item 4).
        if (--this._casterScanTick <= 0) {
            this._casterScanTick = 30;
            this._casterKindsOn = !!ShadowCaster.sunKind && casterKindsInUse(
                ShadowCaster.active, ShadowCaster.sunKind, ShadowCaster.lampKind, ShadowCaster.orient, ShadowCaster.opacity,
                ShadowCaster.active.length, SpriteRenderer.spritesheetId || null, this._sunFrameTables,
                ShadowCaster.baseRadius || null, ShadowCaster.view || null,
            );
            // N-188: whether any caster casts a frame of its own (setSprite({ frame })).
            this._shadowFramesOn = !!ShadowCaster.textureId && casterFramesInUse(ShadowCaster.active, ShadowCaster.textureId);
        }
        if (count <= 0) return 0;
        // DX-ONEPATH 4b: until Pixi's shadow maps draw keyed caster rows (its keyed header's LIVE, registered at load, before
        // the workers start), a frame waits: no caster rows (the lamps' lights are still gathered), not the full rows. No
        // scene's frame waits (ONE_PATH_REVIEW.md, 4b's premise).
        if (!this._keyedCastersLive()) return 0;
        // E-191 step 2: a pose, a key and the shadow terms a caster, for the casters the kernel finds in the queue
        // (E-192); -1 when a caster has no entity key or the kernel cannot read a column (DX-ONEPATH 4b: the full rows
        // that took those frames are gone; pack keeps last frame's shadows). DX-SHADOW3D (plan §17.2): a
        // DirectionalSprite's row carries the frame the sun sees (its fourth float); E-372: the kernel writes it with the
        // row (DX-ONEPATH decision 1: every row's).
        // E-331: with the stamp kernel, the scan also writes the casters' x, y and bounds where the stamp's grid takes them.
        const sun = this._keyedSunFrames(q);
        const scan = this._stampScan !== null && caps.maxSun <= this._stampScan.maxSun ? this._stampScan : null;
        // DX-ONEPATH item 4: and each caster's own way by key, listed where it moved since Pixi last took them (none
        // while no caster asks for one and Pixi holds every record as the default).
        const ways = this._casterWaysFor(dst);
        const keyedN = packKeyedCastersScanWasm(this._gpuPackWasm, q, count, dst.sun, this._keyedKeyBase, caps.maxSun, sun,
            scan, ways);
        if (keyedN >= 0) {
            this._gpuSunKeyed = true;
            this._gpuSunScanXY = scan !== null;
            // The last scan's number with records (Pixi takes each once; without records this frame, the one it has).
            dst.sunWaysFrame[0] = this._casterWaysFrame;
            if (ways !== null) {
                if (ways.updated > 0) this._gpuSunWays = ways.updated;
                else if (ways.updated < 0) this._casterWaysMissing();
            }
            if (sun !== null && keyedN > 0 && !sun.framed) this._keyedSunUnframed();
            return keyedN;
        }
        return -1;
    }

    /**
     * DX-ONEPATH item 4: a keyed scan that could work out no caster's record (ShadowCaster's columns outside the
     * render-queue memory, which holds them wherever the records' region is): its casters cast their sheet's way, said once.
     */
    _casterWaysMissing() {
        if (this._casterWaysWarned) return;
        this._casterWaysWarned = true;
        console.error('[PRE_RENDER] Keyed shadow casters without their ShadowCaster records (the columns are outside the '
            + 'render-queue memory): kinds, opacity, own frames and bases are not drawn. This is an engine bug, report it.');
    }

    /**
     * DX-ONEPATH 4b: a keyed caster scan that declined (a caster without an entity key, which the emit cannot make: only
     * sprite rows and piece roots cast, keyed by their entity; or a column outside the render-queue memory): said once.
     */
    _keyedScanDeclined() {
        if (this._keyedScanDeclinedWarned) return;
        this._keyedScanDeclinedWarned = true;
        console.error('[PRE_RENDER] The keyed caster scan declined a frame (a caster without an entity key, or a column '
            + 'outside the render-queue memory): its shadows stay as they were. This is an engine bug, report it.');
    }

    /**
     * DX-SHADOW3D: the frame passes' per-call part (prepareSunFrames): the angle between the camera's view (north) and
     * the sun's (along the shadows, on the floor), and each sheet's slots and turn. A directional caster's frame is then
     * its facing turned by that angle, its animation in that direction, the same frame of the cycle, that direction's
     * flip (the keyed caster scan, gpuPack.c); a sheet that casts its solid keeps the camera's frame (its columns are built
     * from it).
     * @returns {boolean} whether the passes can run (the tables, the animation tables and the sun are there)
     */
    _prepareSunFrames() {
        const tables = this._sunFrameTables;
        const proxy = this.proxyToGlobalAnim;
        const starts = this.animationFrameStart;
        const counts = this.animationFrameCount;
        if (tables === null || !DirectionalSprite.active || !proxy || !starts || !counts || !Sun.isInitialized) return false;
        const turn = -Math.PI / 2 - Math.atan2(Sun.shadowDirY / this._floorScaleY, Sun.shadowDirX);
        prepareSunFrames(tables, proxy, starts, counts, this._sunShift, this._sunShiftTurn, turn);
        return true;
    }

    /**
     * DX-SHADOW3D: the keyed stamp rows' frames as their lamps see them. E-370: the same pass drops the rows of each lamp's
     * own entity. E-393: through the kernel (applyLampFramesWasm; DX-ONEPATH decision 1: every row). A call it declines
     * is an engine bug, said once: the rows keep the sprite's own frame.
     * @returns {boolean} whether it ran (else dropOwnKeyedStampsInto drops them)
     */
    _applyLampFrames(dst, stampN) {
        const proxy = this.proxyToGlobalAnim;
        const starts = this.animationFrameStart;
        const counts = this.animationFrameCount;
        if (!proxy || !starts || !counts || !this._stampLights || !dst.stampLightIdx) return false;
        const c = this._lampCols;
        c.active = DirectionalSprite.active;
        c.mode = DirectionalSprite.mode;
        c.dirs = DirectionalSprite.directionIndex;
        c.anims = DirectionalSprite.animation;
        c.sheets = SpriteRenderer.spritesheetId;
        c.orients = ShadowCaster.orient || null;
        c.kinds = ShadowCaster.lampKind || null;
        c.views = ShadowCaster.view || null;
        const frames = this.input.entityFrames;
        c.frames = frames.length > 0 ? frames : null;
        c.aimX = DirectionalSprite.aimX;
        c.aimY = DirectionalSprite.aimY;
        c.facingFrom = DirectionalSprite.facingFrom;
        c.facing = DirectionalSprite.facing;
        const invG = 1 / this._floorScaleY;
        // The lights the stamp went through (_stampAgainstSun's): its rows name no other.
        const lightCount = Math.min(this._stampLightCount | 0, this.maxShadowCastingLights | 0);
        if (applyLampFramesWasm(this._gpuPackWasm, dst.stamp, stampN, dst.stampLightIdx, this._stampLights, lightCount, invG,
            this._sunFrameTables, proxy, starts, counts, c)) {
            return true;
        }
        if (!this._lampFramesDeclinedWarned) {
            this._lampFramesDeclinedWarned = true;
            console.error('[PRE_RENDER] The lamps\' frames\' kernel declined a frame (no sun frames\' region, or a column '
                + 'outside the render-queue memory): directional casters show the lamps their own frame. This is an engine '
                + 'bug, report it.');
        }
        return false;
    }

    /**
     * DX-SHADOW3D (plan §17.2): the sun's frames of keyed caster rows. The kernel writes a row for each queue row it finds
     * casting (type 3 left out, a shadow height above 0), in queue order; a DirectionalSprite's row carries in its fourth
     * float the frame the sun sees (±(textureId + 1), negative mirrored; 0 for the sprite's own), which the keyed shadow
     * programs take instead of the sprite's own. The frame passes' per-call part runs here, before the scan
     * (_prepareSunFrames). E-372: the scan writes the frames itself, from these columns and the tables brought to this
     * turn in its region (syncKeyedSunTables); DX-ONEPATH decision 1: every row's.
     * @returns {object|null} the columns for packKeyedCastersScanWasm, or null when the rows carry no frame this call
     */
    _keyedSunFrames(q) {
        const input = this.input;
        if (this._sunFrameTables === null || !DirectionalSprite.active || (q.count | 0) !== input.collectedRows || !q.shadowH
            || !this._prepareSunFrames()) {
            return null;
        }
        const sun = this._keyedSun;
        sun.types = input.rowTypes;
        sun.entities = input.rowEntities;
        sun.active = DirectionalSprite.active;
        sun.mode = DirectionalSprite.mode;
        sun.dirs = DirectionalSprite.directionIndex;
        sun.anims = DirectionalSprite.animation;
        sun.casts = ShadowCaster.active || null;
        sun.orients = ShadowCaster.orient || null;
        sun.kinds = ShadowCaster.sunKind || null;
        sun.views = ShadowCaster.view || null;
        sun.sheets = SpriteRenderer.spritesheetId;
        const frames = input.entityFrames;
        sun.frames = frames.length > 0 ? frames : null;
        sun.aimX = DirectionalSprite.aimX;
        sun.aimY = DirectionalSprite.aimY;
        sun.facingFrom = DirectionalSprite.facingFrom;
        sun.facing = DirectionalSprite.facing;
        const region = this._gpuPackWasm ? this._gpuPackWasm.keyedSun : null;
        if (region) syncKeyedSunTables(region, this._sunFrameTables);
        return sun;
    }

    /**
     * E-372: a keyed caster scan that wrote no sun frame (no sun frames' region, or a column outside the render-queue
     * memory): DX-ONEPATH decision 1, an engine bug, said once; its rows keep the sprite's own frame.
     */
    _keyedSunUnframed() {
        if (this._keyedSunUnframedWarned) return;
        this._keyedSunUnframedWarned = true;
        console.error('[PRE_RENDER] The keyed caster scan wrote no sun frame (no sun frames\' region, or a column outside '
            + 'the render-queue memory): directional casters show the sun their own frame. This is an engine bug, report it.');
    }

    _ensureStampScratch(sunN) {
        const n = sunN | 0;
        if (n > this._gpuStampTmp.length) {
            this._gpuStampTmp = new Uint32Array(n);
            this._gpuStampDist = new Float32Array(n);
            this._gpuStampOrder = new Uint32Array(n);
        }
        if (n > this._gpuCasterUsed.length) {
            this._gpuCasterUsed = new Uint8Array(n);
        }
        if (n > this._gpuKeepIdx.length) {
            this._gpuKeepIdx = new Uint32Array(n);
        }
        const maxCells = 128 * 128;
        if (this._stampGridCounts.length === 0) {
            this._stampGridCounts = new Int32Array(maxCells);
            this._stampGridStarts = new Int32Array(maxCells + 1);
        }
        if (this._stampGridItems.length < n) {
            this._stampGridItems = new Uint32Array(n);
        }
    }

    _stampAgainstSun(dst, sun, sunN, stampBase, lightBegin, lightStride) {
        // E-29. A SUB-TIMER of SHADOW_Q_MS, not a peer of it. `_stampAgainstSun` is
        // reached from `pack`, inside the window SHADOW_Q_MS measures, so this
        // time is already counted there. It gets its own slot because that window was the
        // only untested-but-large phase on the critical path (E-33) and a caller had no
        // way to tell "choosing the lights" from "stamping against them" - which are
        // different costs with different fixes, and only one of them is a sort.
        const detailStamp = this.input.collectDetailedStats;
        const tStamp = detailStamp ? performance.now() : 0;
        this._collectStampLights();
        if (detailStamp) this.stampLightsTimeThisFrame = performance.now() - tStamp;
        const lights = this._stampLights;
        const capL = Math.min(this._stampLightCount | 0, this.maxShadowCastingLights | 0);
        const caps = this.gpuQueueCaps;
        const stampCap = caps ? (caps.maxStamp | 0) : 0;
        // N-413: zoomed out, each lamp keeps fewer of its nearest casters (5 % of its pool's area in shadow-map texels, 16 at
        // least, maxShadowsPerLight at most): what the screen shows of its shadows. The kernel fades the kept near that cut
        // by the nearest left out, so the set changing as people walk, or as the camera zooms, does not pop (N-212).
        const maxPL = this.maxShadowsPerLight | 0;
        if (maxPL > 0 && capL > 0) {
            const camZoom = this.input.camera[0];
            const zoom = camZoom > 0 ? camZoom : 1;
            const shadowRes = this._shadowResolution;
            const texScale = zoom * shadowRes;
            if (texScale < 0.25) {
                const scaleSq = texScale * texScale;
                for (let i = 0; i < capL; i++) {
                    const L = lights[i];
                    if (!L || !(L.rangeSq > 0)) continue;
                    const budget = Math.max(16, (3.14159 * L.rangeSq * scaleSq * 0.05 + 0.5) | 0);
                    L.maxShadows = budget < maxPL ? budget : maxPL;
                }
            }
        }
        this._ensureStampScratch(sunN);
        if (this._gpuLightVec.length === 0) this._gpuLightVec = new Float32Array(4);

        let spec = this._stampRangeSpec;
        if (!spec) {
            spec = this._stampRangeSpec = {
                sun: null,
                sunN: 0,
                lights: null,
                lightBegin: 0,
                lightEnd: 0,
                lightStride: 1,
                maxPerLight: 0,
                maxPerEntity: 0,
                used: null,
                tmpIdx: null,
                dist: null,
                order: null,
                keepIdx: null,
                gridCounts: null,
                gridStarts: null,
                gridItems: null,
                stamp: null,
                stampCap: 0,
                stampBase: 0,
                stampLightIdx: null,
                lightVec: null,
                scanXY: false,
            };
        }
        // E-191 step 2: keyed sun rows make keyed stamp rows, their light after the caster row's seven floats (the
        // only rows the stamp takes: shadowStampClient.js).
        // E-331: the keyed scan wrote these rows' x, y and bounds for the stamp's grid.
        spec.scanXY = this._gpuSunScanXY;
        spec.sun = sun;
        spec.sunN = sunN;
        spec.lights = lights;
        spec.lightBegin = lightBegin;
        spec.lightEnd = capL;
        spec.lightStride = lightStride;
        spec.maxPerLight = this.maxShadowsPerLight | 0;
        spec.maxPerEntity = this.maxShadowsPerEntity | 0;
        spec.used = this._gpuCasterUsed;
        spec.tmpIdx = this._gpuStampTmp;
        spec.dist = this._gpuStampDist;
        spec.order = this._gpuStampOrder;
        spec.keepIdx = this._gpuKeepIdx;
        spec.gridCounts = this._stampGridCounts;
        spec.gridStarts = this._stampGridStarts;
        spec.gridItems = this._stampGridItems;
        spec.stamp = dst.stamp;
        spec.stampCap = stampCap;
        spec.stampBase = stampBase;
        spec.stampLightIdx = dst.stampLightIdx;
        spec.lightVec = this._gpuLightVec;

        return this._stampRange(spec, sunN, stampBase);
    }

    /** E-114: the stamp in shadowStamp.wasm, its only stamp. Without its regions there are no sun casters. */
    _stampRange(spec, sunN, stampBase) {
        if (this._stampWasm === null) {
            if ((sunN | 0) > 0) throw new Error('shadowStamp: sun casters without the stamp regions of the render-queue memory');
            return stampBase;
        }
        return stampLightRangeWasm(this._stampWasm, spec);
    }

    /**
     * The frame's shadow rows (what `input` holds) into input.dst: the sun's keyed caster rows, the stamp rows, the lights'
     * ids and fades, and the casters' ways; on a frame lighting.updateInterval skips, the last pack's again.
     * @returns {{ sun: number, stamp: number, keyed: boolean, pieces: boolean, stampLights: number, ways: number }} the
     *   counts and flags for the GPU queue's header (one object, written again each call)
     */
    pack() {
        const input = this.input;
        const dst = input.dst;
        const q = input.q;
        this.stampLightsTimeThisFrame = 0;
        const caps = this.gpuQueueCaps;
        const res = this._gpuShadowsResult
            || (this._gpuShadowsResult = { sun: 0, stamp: 0, keyed: false, pieces: false, stampLights: 0, ways: 0 });
        if (!this.shadowsEnabled || !caps || !(caps.maxSun > 0)) {
            res.sun = 0;
            res.stamp = 0;
            res.keyed = false;
            res.pieces = false;
            res.stampLights = 0;
            res.ways = 0;
            return res;
        }
        // DX-LIGHTTICK: with lighting.updateInterval N above 1, the casters' rows are packed on the frames the renderer draws
        // the shadow maps from (a frame number that is a multiple of N: lightTick.js), and on the first frame at a new N; the
        // frames between publish the last pack again (the renderer draws no map from them unless a camera jump or a resize
        // makes it, and then the last pack is at most N - 1 frames old).
        const interval = input.interval;
        const frame = input.frame;
        const skip = interval > 1 && interval === this._shadowPackInterval && this._gpuShadowsFrom !== null
            && frame % interval !== 0 && frame - this._shadowPackFrame < interval;
        this._shadowPackInterval = interval;
        if (skip) {
            this._republishGpuShadows(dst, res);
            return res;
        }
        this._shadowPackFrame = frame;
        const sunN = this._packGpuSun(dst, q);
        // DX-ONEPATH 4b: a keyed scan that declined (no full rows to take its frame): last frame's shadows stand, said once.
        if (sunN < 0) {
            this._keyedScanDeclined();
            this._republishGpuShadows(dst, res);
            return res;
        }
        const roots = input.pieces;
        // OL-5: the shadow lights are gathered with no sun caster too: each one gathered takes a tile of the lamps' map.
        const stamp = this._stampAgainstSun(dst, dst.sun, sunN, 0, 0, 1);
        // DX-SHADOW3D: a lamp's silhouettes in the direction that lamp sees (the rows copied the sun's frames).
        if (stamp > 0 && this._stampLights && dst.stampLightIdx) {
            // A lamp is not shaded by its own entity (a car's headlights by the car); a directional caster shows it the frame
            // it sees. A row names its entity in its key. E-370: the frames' pass drops the own rows as it goes; without it,
            // the drop alone.
            const framed = this._sunFrameTables !== null && !!DirectionalSprite.active && this._applyLampFrames(dst, stamp);
            if (!framed) dropOwnKeyedStampsInto(dst.stamp, stamp, dst.stampLightIdx, this._stampLights);
        }
        res.sun = sunN;
        res.stamp = stamp;
        res.keyed = this._gpuSunKeyed;
        // DX-GPUANIM phase 6 step 7: the rows hold piece roots' codes (GPU_FLAG_PIECE_CASTERS: Pixi expands them).
        res.pieces = roots && this._gpuSunKeyed;
        res.stampLights = this._writeStampLightIds(dst, stamp);
        // DX-ONEPATH item 4: the casters' records this frame's keyed scan listed (in the buffer's sun region, after the rows).
        res.ways = this._gpuSunKeyed ? this._gpuSunWays : 0;
        this._gpuShadowsFrom = dst;
        return res;
    }

    /**
     * DX-SHADOW3D (F7): the entity of each light this frame's stamps went to, in the order a stamp row's stampLightIdx
     * counts them (the stamp kernel's light table): a lamp's tile in the lamps' shadow map is that index. OL-5: with the
     * lamps' map they are named in a frame without a stamp row too (a street of houses with nobody near its lamps: no
     * lamp had a tile, and the houses cast no lamp shadow); Pixi gives them tiles then only for volumes.
     * @returns {number} how many
     */
    _writeStampLightIds(dst, stampN) {
        const ids = dst.stampLightIds;
        if (!ids || ids.length === 0 || !this._stampLights) return 0;
        const n = Math.min(this._stampLightCount | 0, ids.length);
        const lights = this._stampLights;
        for (let i = 0; i < n; i++) ids[i] = lights[i].id;
        // N-212: and each one's fade at the cut, for its map shadow (fadeStampLightsAtCut).
        const fades = dst.stampLightFade;
        if (fades && fades.length >= n) for (let i = 0; i < n; i++) fades[i] = lights[i].fade;
        return n;
    }

    /**
     * A skipped shadow frame (lighting.updateInterval > 1) reports the last
     * pack's counts, but the queue buffer alternates every frame: this one
     * holds rows from an older pack, or none (interval 2 always packs into the
     * same buffer). Copy the last pack's rows in (copyRows: a memmove, no per-frame view).
     */
    _republishGpuShadows(dst, res) {
        const src = this._gpuShadowsFrom;
        if (!src || src === dst) return;
        let bytes = this._gpuQueueBytes;
        if (bytes.buffer !== dst.sun.buffer) bytes = this._gpuQueueBytes = new Uint8Array(dst.sun.buffer);
        const stampN = res.stamp | 0;
        const lightN = res.stampLights | 0;
        copyRows(bytes, dst.sun, src.sun, (res.sun | 0) * GPU_KEYED_CASTER_FLOATS);
        copyRows(bytes, dst.stamp, src.stamp, stampN * GPU_KEYED_STAMP_FLOATS);
        copyRows(bytes, dst.stampLightIdx, src.stampLightIdx, stampN);
        copyRows(bytes, dst.stampLightIds, src.stampLightIds, lightN);
        if (dst.stampLightFade && src.stampLightFade) copyRows(bytes, dst.stampLightFade, src.stampLightFade, lightN);
        // DX-ONEPATH item 4: and the casters' records that pack listed, under its scan's number (Pixi takes a number once).
        if (res.keyed) {
            dst.sunWaysFrame[0] = src.sunWaysFrame[0];
            copyRows(bytes, dst.sunWays, src.sunWays, (res.ways | 0) * GPU_CASTER_WAY_UPDATE_WORDS);
        }
    }
}
