// The walls' rows (LW-2, LIGHTING_WORKER_PLAN.md): each casting lamp's walls gathered in visibilityGather.wasm, swept in
// visibilitySweep.wasm (with the compound solids' raster in solidSegments.wasm), and the lamp's row for the light pass
// (lampWallRow.js) written into the one of the two row buffers that does not hold the newest rows, numbered, on the
// frames lighting.updateInterval asks for (E-658). It was pre-render's code; LW-6 moved it to the lighting worker
// (lightingWorker.js _sweepWalls), which runs it last in its step.
//
// Its inputs are explicit: what a scene binds once (bind: the light and vertex caps, the row buffers, the entity count,
// the engine memory and the gather's layout, camera.floorScaleY, the pose source), and what each run gives (run: the
// lights to sweep, the frame number, lighting.updateInterval, whether it is forced). The components' columns are their
// classes' statics, as everywhere. Its output is the row buffers (each header's count, lamps, signature and serial; the
// rows; LW-6: the lamps it looked at) and, for tests and tools, `_wallRowsWrite`, the buffer the last sweep wrote.

import { Transform as TransformImport } from '../../components/transform.js';
import { Collider as ColliderImport } from '../../components/collider.js';
import { ColliderFixture } from '../../core/colliderFixture.js';
import { LightEmitter as LightEmitterImport } from '../../components/lightEmitter.js';
import { LightOccluder as LightOccluderImport } from '../../components/lightOccluder.js';
import { Grid as GridImport } from '../../core/grid.js';
import { gbufIdLow } from '../gbufWord.js';
import { WALL_ROW_ARGS, WALL_VERT0, wallEdgeCode, wallRowsLayout, writeSeenLamps, writeWallRow } from './lampWallRow.js';
import { WALL_SIG, WALL_SIG_F64, bindWallSignature, wallInputsSignature } from './wallRowCache.js';
import {
    bindPolarBins,
    clearPolarBins,
    ensureCompoundSolid,
    POLAR_BINS,
    polarBinsActive,
    skipPolarBins,
    warnSweepOverflow,
} from './angularSweep.js';
import {
    GATHER_EVENT_F64,
    GATHER_EVENT_I32,
    GATHER_EV_SOLID,
    bindVisibilityGather,
    writeGatherColumns,
} from './visibilityGatherClient.js';
import {
    bindVisibilitySweep,
    SWEEP_OWNER_SEEN,
    SWEEP_R_EVENT_OVERFLOW,
    SWEEP_R_SEEN_VALID,
} from './visibilitySweepClient.js';
import {
    SOLID_ARGS,
    bindSolidSegments,
    collectSolidRefused,
    collectSolidWasm,
    unbindSolidSegments,
} from './solidSegmentsClient.js';
import { VISIBILITY_MAX_OCCLUDERS, createVisibilityMemory, visibilityMemoryOpts } from '../../util/visibilityMemory.js';
import { MAX_POLYGON_VERTICES } from '../../util/configDefaults.js';

// Hot code reads these as module consts, not imports (preRenderWorker.js says why).
const Transform = TransformImport;
const Collider = ColliderImport;
const LightEmitter = LightEmitterImport;
const LightOccluder = LightOccluderImport;
const Grid = GridImport;

// Placeholders for the views until bind gives the real ones.
const EMPTY_F32 = new Float32Array(0);
const EMPTY_F64 = new Float64Array(0);
const EMPTY_U8 = new Uint8Array(0);
const EMPTY_U32 = new Uint32Array(0);
const EMPTY_I32 = new Int32Array(0);

/**
 * Where the walls' sweep reads the drawn poses (LW-6: the lighting worker's WallPoseLatch, wallPoseLatch.js; pre-render's
 * fields were one). writeGatherColumns (visibilityGatherClient.js) puts the pose columns in the
 * gather's table; _displayPose gives a lamp's drawn pose. Every field either of them reads:
 * @typedef {object} WallPoseSource
 * @property {Float32Array} _poseX physics' published pose (empty without physics): x by entity
 * @property {Float32Array} _poseY y by entity
 * @property {Float32Array} _poseRotC the rotation's cosine by entity
 * @property {Float32Array} _poseRotS its sine by entity
 * @property {Float32Array} _prevPoseX the publish before it (empty until the second): x by entity
 * @property {Float32Array} _prevPoseY y by entity
 * @property {Float32Array} _prevPoseRotC the rotation's cosine by entity
 * @property {Float32Array} _prevPoseRotS its sine by entity
 * @property {Uint8Array} _rbActive the bodies physics publishes (RigidBody.active), empty without physics
 * @property {boolean} interpolatePhysicsPose whether the drawn pose is interpolated between the two publishes
 * @property {number} _poseAlpha this frame's progress from the publish before to the last (0..1)
 * @property {Uint8Array} _childMark DX-PARENT: 1 where an entity is a child drawn where its parent is
 * @property {Float64Array} _childPose DX-PARENT: those children's [x, y, rotC, rotS] by entity
 * @property {(idx: number, out: Float64Array) => void} _displayPose the drawn [x, y, rotC, rotS] of entity idx, into out
 * @property {() => boolean} _posesTorn LW-6: whether the published poses the sweep read may have been rewritten since they
 *   were latched (the sweep's rows are then not published)
 */

/** LW-6: what run() did: swept nothing (not due, or no sweep bound), published its rows, or threw them away (torn poses). */
export const WALLS_SKIPPED = 0;
export const WALLS_PUBLISHED = 1;
export const WALLS_TORN = -1;

/**
 * The walls' sweep (see the top of this file). The lighting worker makes one; its init binds it when the scene has walls
 * (bind), and unbinds it first on every init and at the scene's end (unbind); its step calls run().
 */
export class WallRowsPass {
    constructor() {
        // ---- What bind gives.
        /** lighting.maxLights (the rows a buffer holds) and lighting.maxPolygonVertices. */
        this._vpMaxLights = 0;
        this._vpMaxVerts = 0;
        /** The occluders a lamp's gather keeps (VISIBILITY_MAX_OCCLUDERS). */
        this._vpMaxOccluders = 0;
        /** camera.floorScaleY as cameraFloorScaleY gives it (load-time config). */
        this._floorScaleY = NaN;
        /** @type {WallPoseSource|null} Where the drawn poses are read. */
        this._poses = null;
        // The gather's scratch on the visibility memory (visibilityMemory.js views): each occluder's kind, circle and
        // vertices, and the polygon the sweep leaves (its vertices).
        this._vpOccKind = EMPTY_U8;
        this._vpCircleX = EMPTY_F32;
        this._vpCircleY = EMPTY_F32;
        this._vpCircleR = EMPTY_F32;
        this._vpVertStart = EMPTY_I32;
        this._vpVertCount = EMPTY_U8;
        this._vpVertsX = EMPTY_F32;
        this._vpVertsY = EMPTY_F32;
        this._vpOutX = EMPTY_F32;
        this._vpOutY = EMPTY_F32;
        // OL-4: the walls' rows for the light pass (lampWallRow.js): the pair of buffers, the one being written, a row's
        // floats, and a light's scratch (what each vertex's ray hit, each vertex's code, each packed occluder's code).
        this._wallRowBuffers = [null, null];
        this._wallRowsWrite = null;
        // E-658: where a buffer's header holds the number of the sweep that wrote it, the last sweep's number, and the
        // frame and lighting.updateInterval it ran at (the sweep runs on the frames whose light reads its rows).
        this._wallSerialAt = 0;
        this._wallSweepSerial = 0;
        this._wallSweepFrame = 0;
        this._wallSweepInterval = 1;
        this._wallRowFloats = 0;
        this._wallRowVerts = 0;
        this._wallCodes = EMPTY_F32;
        this._wallOccCode = EMPTY_I32;
        this._vpOutOcc = EMPTY_I32;
        // OL-9 (the wall cache, always on; tests switch _wallCacheOn off): a lamp's row kept while what goes into its sweep is the same. The visibility
        // memory as words and the polar bins' owners (the signature reads them), each lamp's place and reach the frame
        // before (a lamp that moved needs no signature), and how many rows this frame kept.
        this._wallCacheOn = false;
        // OL-11: the row the sweep's kernel writes, as views of rising length on the visibility memory: the shortest
        // that holds a row is copied into the frame's buffer.
        this._wallRowCopies = [];
        this._wallRowKernelOn = false;
        // OL-12: where the occluders' codes are in the gather's memory (0: the gather's kernel is not asked for them).
        this._wallOccCodeByte = 0;
        this._vpWords = EMPTY_U32;
        this._vpPolarOwner = EMPTY_I32;
        this._wallLampX = EMPTY_F64;
        this._wallLampY = EMPTY_F64;
        this._wallLampR = EMPTY_F64;
        // OL-10: where a rows' header holds the frame's signature, and the count that signs a frame with a row of no
        // signature (never two alike).
        this._wallSignatureAt = 0;
        this._wallFrameNonce = 0;
        // W2a: the per-light sweep in visibilitySweep.wasm (bindVisibilitySweep's binding), on the visibility
        // memory the lighting worker makes for it; null before an init with walls (lighting.walls).
        this._visSweep = null;
        this._visMemory = null;
        // run said the sweep is missing.
        this._visRefusedWarned = false;
        // W1: the swept light loop's compound raster, solidSegments.wasm (collectSolidWasm); without a fixture pool
        // no compound solid comes, and collectSolidRefused says so if one does.
        this._visCollectSolid = collectSolidRefused;
        // W2b: the light's neighbour gather in visibilityGather.wasm (bindVisibilityGather's binding), with the
        // visibility memory placed in the engine block; null when the scene lays out no gather (CR-38: then no wall
        // stops a lamp; there is no JS gather).
        this._visGather = null;
        // One-shot warnings: the rows ran out, a lamp's gather hit its occluder cap, a gather column outside the memory.
        this._warnedVisibilityPolygonLightCap = false;
        this._warnedVisibilityPolygonOccluderCap = false;
        this._warnedVisibilityGatherColumns = false;
        // A lamp's drawn pose: [x, y, rotC, rotS], a typed array so its doubles are not boxed (E-66).
        this._displayPoseOut = Float64Array.of(0, 0, 1, 0);
    }

    _warnOnce(flagName, message) {
        if (this[flagName]) return;
        this[flagName] = true;
        console.warn(message);
    }

    /**
     * The release, first on every init (a scene with walls binds after it): the last scene's visibility memory and
     * kernels go, and the polar bins are angularSweep.js' own until the next binds them.
     */
    unbind() {
        this._poses = null;
        this._visSweep = null;
        this._visMemory = null;
        this._visCollectSolid = collectSolidRefused;
        this._visGather = null;
        this._wallRowBuffers[0] = null;
        this._wallRowBuffers[1] = null;
        this._wallRowsWrite = null;
        unbindSolidSegments();
        bindPolarBins(null, null);
    }

    /**
     * A scene with walls (lighting.walls): the visibility memory, the kernels on it, the row buffers and the cache.
     * @param {{ maxLights: number, maxVerts: number, rowsA: SharedArrayBuffer, rowsB: SharedArrayBuffer,
     *   entities: number, memory: WebAssembly.Memory|null, visibility: object|null, floorScaleY: number,
     *   poses: WallPoseSource }} spec lighting.maxLights and maxPolygonVertices, the init data's two row buffers, the
     *   scene's entity count, the engine memory and the gather's layout in it (renderQueueLayout.collect.visibility;
     *   null: none), camera.floorScaleY, where the drawn poses are read
     */
    async bind(spec) {
        this._floorScaleY = spec.floorScaleY;
        this._poses = spec.poses;
        this._vpMaxLights = spec.maxLights;
        this._vpMaxVerts = spec.maxVerts;
        const maxVerts = this._vpMaxVerts;
        const maxLts = this._vpMaxLights;
        // Scratch arrays for collecting nearby occluders (circle + convex)
        const maxOccluders = VISIBILITY_MAX_OCCLUDERS;
        // Max verts: 4 per box, MAX_POLYGON_VERTICES per poly, rare all-poly worst case
        const poolVerts = maxOccluders * MAX_POLYGON_VERTICES;
        // W2a: the scratch below, the polar bins and the seen stamps are views on a visibility memory, where
        // visibilitySweep.wasm reads them (a memory that cannot be made, or a kernel that does not load, is an
        // init error).
        const vm = await this._bindVisibilitySweep(maxVerts, spec);
        this._vpOccKind = vm.kind;
        this._vpCircleX = vm.cx;
        this._vpCircleY = vm.cy;
        this._vpCircleR = vm.cr;
        this._vpVertStart = vm.vertStart;
        this._vpVertCount = vm.vertCount;
        this._vpVertsX = vm.vertsX;
        this._vpVertsY = vm.vertsY;
        this._vpMaxOccluders = maxOccluders;

        // Output scratch for polygon vertices
        this._vpOutX = vm.outX;
        this._vpOutY = vm.outY;
        // OL-4: what each vertex's ray hit, and the rows the light pass reads.
        this._vpOutOcc = vm.outOcc;
        const rowSabs = [spec.rowsA, spec.rowsB];
        const rows = wallRowsLayout(maxLts, maxVerts);
        // OL-9: beside each buffer, what its rows hold: the signature of the row a lamp wrote there last (0 and 0:
        // none), the row's place (-1: overwritten since), and each place's lamp.
        const lampSlots = vm.ownerSeen.length;
        for (let b = 0; b < 2; b++) {
            this._wallRowBuffers[b] = {
                header: new Int32Array(rowSabs[b], 0, rows.headerInts),
                f32: new Float32Array(rowSabs[b], rows.rowsByte, rows.lights * rows.rowFloats),
                // LW-6: the lamps the sweep that wrote this buffer looked at.
                seen: new Int32Array(rowSabs[b], rows.seenByte, rows.seenInts),
                sigLo: new Uint32Array(lampSlots),
                sigHi: new Uint32Array(lampSlots),
                place: new Int32Array(lampSlots).fill(-1),
                lampAt: new Int32Array(rows.lights).fill(-1),
            };
        }
        this._wallCacheOn = true;
        this._wallSignatureAt = rows.signatureAt;
        this._wallSerialAt = rows.serialAt;
        this._wallSweepSerial = 0;
        this._wallSweepFrame = 0;
        this._wallSweepInterval = 1;
        this._vpWords = bindWallSignature(vm);
        this._vpPolarOwner = vm.polarOwner;
        this._wallLampX = new Float64Array(lampSlots).fill(NaN);
        this._wallLampY = new Float64Array(lampSlots).fill(NaN);
        this._wallLampR = new Float64Array(lampSlots).fill(NaN);
        this._wallRowsWrite = this._wallRowBuffers[0];
        this._wallRowFloats = rows.rowFloats;
        this._wallRowVerts = rows.rowVerts;
        this._wallCodes = new Float32Array(rows.rowVerts);
        // OL-11: the occluders' codes where the kernel reads them, and its row as views of 16, 32, 64 ... vertices
        // up to a row's own width (a copy takes the shortest that holds the row, never past a row's floats).
        this._wallOccCode = vm.occCode;
        this._wallOccCodeByte = vm.occCode.byteOffset;
        this._wallRowKernelOn = true; // tests switch it off to compare with the JS row writer
        this._wallRowCopies = [];
        for (let verts = 16; verts < rows.rowVerts; verts *= 2) {
            this._wallRowCopies.push(new Float32Array(vm.rowOut.buffer, vm.rowOut.byteOffset, 4 * (WALL_VERT0 + verts + 1)));
        }
        this._wallRowCopies.push(new Float32Array(vm.rowOut.buffer, vm.rowOut.byteOffset, rows.rowFloats));
    }

    /**
     * W2a. Make the visibility memory (src/util/visibilityMemory.js: the light's gather and polygon, the polar
     * bins, the seen stamps, the sweep's scratch) and bind visibilitySweep.wasm on it. Returns the views the
     * scratch binds to; a memory that cannot be made or a kernel that does not load is an error.
     * W1: with a fixture pool the memory also holds the compound solids' outlines, and solidSegments.wasm rasters
     * them into its bins.
     * W2b: when the scene laid the gather's regions in the engine block with these options, the memory is placed
     * there and visibilityGather.wasm is bound on it. Otherwise (no LightOccluder, no spatial worker) it is a memory
     * of its own and no wall stops a lamp: CR-38 removed the JS gather. A placement the scene laid out but that
     * fails is said once.
     */
    async _bindVisibilitySweep(maxVerts, spec) {
        const opts = visibilityMemoryOpts({
            maxVerts,
            entities: spec.entities,
            fixtures: ColliderFixture.maxCount | 0,
        });
        const v = spec.visibility;
        const memory = spec.memory;
        const sameOpts = (a, b) => a.maxOccluders === b.maxOccluders && a.poolVerts === b.poolVerts
            && a.maxVerts === b.maxVerts && a.entities === b.entities && a.fixtures === b.fixtures;
        let place = v && memory && sameOpts(v.opts, opts) ? { memory, baseByte: v.byte } : null;
        let vm = createVisibilityMemory(opts, place);
        if (!vm && place) {
            place = null;
            vm = createVisibilityMemory(opts, null);
            console.warn('[LIGHTING] walls: the visibility memory could not be placed in the engine memory, so no wall casts a shadow. This is an engine bug: please report it.');
        } else if (v && !place) {
            console.warn('[LIGHTING] walls: the scene laid out the visibility gather for other options than the lighting worker\'s, so no wall casts a shadow. This is an engine bug: please report it.');
        }
        if (!vm) {
            throw new Error('[LIGHTING] the visibility memory could not be made (a shared WebAssembly.Memory was refused): '
                + 'lighting.walls needs it');
        }
        // SST-2: the sweep, the solids' raster and the gather bound side by side (none needs another's); their errors
        // name the kernel (N-303 CR-21).
        const [sweep, solid, gather] = await Promise.all([
            bindVisibilitySweep(vm, { maxVerts }),
            vm.layout.solidBytes > 0 ? bindSolidSegments(vm) : null,
            place ? bindVisibilityGather(memory, v, vm) : null,
        ]);
        this._visSweep = sweep;
        this._visMemory = vm.memory;
        bindPolarBins(vm.views.polarDist, vm.views.polarOwner);
        if (solid) this._visCollectSolid = collectSolidWasm;
        if (place) this._visGather = gather;
        return vm.views;
    }

    /**
     * E-658 (DX-LIGHTTICK): whether run() sweeps for `frame` and `interval` (changes nothing). The rows are read on the
     * renderer's light frames only (lightTick.js: a frame number one past a multiple of lighting.updateInterval N), so
     * above 1 the other frames sweep nothing; the first frame at a new N sweeps, and so does one N frames after the last
     * sweep (a scheduled frame missed) and a forced one (LW-6: the renderer's request, a sweep thrown away before).
     * @param {number} frame the frame number the schedule reads (the lighting worker's: the queue frame plus the frames
     *   until Pixi draws it)
     * @param {number} interval lighting.updateInterval (LightingControl.frameInterval)
     * @param {boolean} force
     */
    due(frame, interval, force) {
        return force || !(interval > 1 && interval === this._wallSweepInterval && this._wallSweepSerial !== 0
            && frame % interval !== 1 && frame - this._wallSweepFrame < interval);
    }

    /**
     * One step's sweep, on the frames lighting.updateInterval asks for (due).
     * @param {Uint32Array|null} lights the lights to sweep: [count, entity...] (the lighting worker's list)
     * @param {number} frame the frame number the schedule reads (due)
     * @param {number} interval lighting.updateInterval (LightingControl.frameInterval)
     * @param {boolean} [force] sweep whatever the schedule says
     * @returns {number} WALLS_SKIPPED, WALLS_PUBLISHED, or WALLS_TORN (swept, and the poses it read were rewritten
     *   meanwhile: its rows are not published, the newest stay)
     */
    run(lights, frame, interval, force = false) {
        // W2a: the sweep runs only in visibilitySweep.wasm (close-out group B), which init binds whenever the scene has
        // walls. The JS sweep it replaced is tests/reference/visibilitySweepJs.mjs.
        if (this._visSweep === null) {
            if (!this._visRefusedWarned) {
                this._visRefusedWarned = true;
                console.error('[LIGHTING] lighting.walls has no visibility sweep bound: the lamps get no row, and no wall stops them');
            }
            return WALLS_SKIPPED;
        }
        // E-658: a light frame the renderer forces in between (a camera jump, a resize) reads the last rows, as the shadow
        // maps' rows are; LW-6: and asks for a sweep at the worker's next step (force).
        const skip = !this.due(frame, interval, force);
        this._wallSweepInterval = interval;
        if (skip) return WALLS_SKIPPED;
        // Into the buffer that does not hold the newest rows; its number goes in last, so the reader takes it whole
        // (newestWallRows).
        const serial = (this._wallSweepSerial + 1) | 0;
        const rows = this._wallRowBuffers[(serial - 1) & 1];
        if (rows === null) return WALLS_SKIPPED;
        this._wallSweepFrame = frame;
        this._wallRowsWrite = rows;
        writeSeenLamps(rows.seen, lights);
        this._buildVisibilityPolygonsSwept(lights);
        // LW-6: the poses it read were rewritten meanwhile (physics published twice during the sweep): the buffer keeps the
        // rows unpublished, and the next sweep writes it again.
        if (this._poses._posesTorn()) return WALLS_TORN;
        Atomics.store(rows.header, this._wallSerialAt, serial);
        this._wallSweepSerial = serial;
        return WALLS_PUBLISHED;
    }

    /**
     * W2a, OL-4. The light loop: each casting lamp's walls gathered in visibilityGather.wasm (CR-38: the only gather;
     * its JS twin is tests/reference/visibilityGatherJs.mjs) into the scratch on the visibility memory, one call a lamp for
     * the sweep and the polar clip in visibilitySweep.wasm, and the lamp's row for the light pass from the polygon it
     * left.
     */
    _buildVisibilityPolygonsSwept(lights) {
        // The rows this frame publishes; none until the loop writes them.
        const rowsBuf = this._wallRowsWrite;
        if (rowsBuf === null) return;
        // OL-10: the frame's signature, for Pixi: its lamps in order and the signature each row was written from. Two
        // frames that sign alike hold the same rows, and Pixi sends the second nowhere. A row written without a
        // signature (its lamp moved, or the cache is off in a test) leaves the frame unsigned: a count, second word 0.
        const signatureAt = this._wallSignatureAt;
        let frameLo = 0x243f6a88;
        let frameHi = 0x13198a2e;
        let frameSigned = true;
        rowsBuf.header[0] = 0;
        // Until the loop's end says otherwise (the early returns below publish no row): unsigned.
        this._wallFrameNonce = (this._wallFrameNonce + 1) | 0;
        rowsBuf.header[signatureAt] = this._wallFrameNonce;
        rowsBuf.header[signatureAt + 1] = 0;
        const outOcc = this._vpOutOcc;
        const wallCodes = this._wallCodes;
        const wallOccCode = this._wallOccCode;
        const wallCacheOn = this._wallCacheOn;
        const rowCopies = this._wallRowCopies;
        const rowKernelOn = this._wallRowKernelOn;
        const vpWords = this._vpWords;
        const polarOwner = this._vpPolarOwner;
        const lampX = this._wallLampX;
        const lampY = this._wallLampY;
        const lampR = this._wallLampR;
        const rowFloats = this._wallRowFloats;
        const rowCap = this._wallRowVerts;
        let rowsWritten = 0;

        // Optional SoA may be absent when scene never registered LightEmitter / LightOccluder
        if (!LightEmitter.active || !LightOccluder.active || !Collider.active) return;

        const occluderBlock = LightOccluder.block;
        const colOffX = Collider.offsetX;
        const colOffY = Collider.offsetY;
        const fixtureHead = ColliderFixture.head;
        const fixtureNext = ColliderFixture.next;
        const fixtureActiveArr = ColliderFixture.active;
        const fixtureVertCount = ColliderFixture.vertCount;
        const fixtureVertX = ColliderFixture.vertexX;
        const fixtureVertY = ColliderFixture.vertexY;
        const fixturePoolMax = ColliderFixture.maxCount | 0;
        const fixtureRevision = ColliderFixture.revision;
        const lightEnabled = LightEmitter.active;
        const lightRadius = LightEmitter.radius;
        const lightCasts = LightEmitter.castShadows;

        const maxVerts = this._vpMaxVerts;
        const maxLts = this._vpMaxLights;
        const vertStart = this._vpVertStart;
        const vertCountArr = this._vpVertCount;
        const maxOccluders = this._vpMaxOccluders;
        const outX = this._vpOutX;
        const outY = this._vpOutY;
        const pose = this._displayPoseOut;
        const poses = this._poses;
        const lightOffsetX = LightEmitter.offsetX;
        const lightOffsetY = LightEmitter.offsetY;
        const lightRotC = Transform.rotC;
        const lightRotS = Transform.rotS;
        // DX-SPOT: a cone light gathers only what can shadow its wedge (the light pass cuts the cone itself). DX-CONE3D: the
        // wedge on the floor the cone stands in.
        const lightConeCos = LightEmitter.floorCos;
        const lightDirC = LightEmitter.dirC;
        const lightDirS = LightEmitter.dirS;
        const groundY = this._floorScaleY;
        const groundInvY = 1 / groundY;
        const sweepK = this._visSweep;
        const sweepLight = sweepK.sweep;
        const sweepTable = sweepK.table;
        const sweepTableByte = sweepK.tableByte;
        const sweepResults = sweepK.results;
        // N-158: the sweep's and the row's doubles go to the kernel through this block, not as arguments (E-85).
        const sweepArgs = sweepK.args;
        // W1: solidSegments.wasm (collectSolidWasm), bound at init; the doubles go through SOLID_ARGS.
        const collectSolid = this._visCollectSolid;

        const visibleLights = lights;
        if (!visibleLights) return;

        const lightCount = visibleLights[0];
        if (lightCount === 0) return;

        // W2b: each light's neighbour walk in visibilityGather.wasm when every column it reads is in the memory
        // this frame (the published pose generations move); the compound solids come back as events, in neighbour
        // order, and the kernel writes each packed occluder's code itself (OL-12).
        const gk = this._visGather;
        // CR-38: the kernel's gather is the only one (the JS gather went). A scene that lays out no gather has
        // no wall to stop a lamp (no LightOccluder: the return above; no spatial worker: no neighbour rows), so it
        // publishes no row. A column outside the engine memory is an engine bug, said once: no wall stops a lamp then.
        if (gk === null) return;
        if (!writeGatherColumns(gk, poses, Grid, Transform, Collider, LightOccluder, ColliderFixture, false, this._wallOccCodeByte)) {
            this._warnOnce(
                '_warnedVisibilityGatherColumns',
                '[LIGHTING] walls: a column the visibility gather reads is not in the engine memory, so no wall casts a shadow. This is an engine bug: please report it.'
            );
            return;
        }
        const gatherRes = gk.results;
        const evI32 = gk.eventsI32;
        const evF64 = gk.eventsF64;
        // N-158: each light's doubles go to the kernel through this block, not as arguments (E-85).
        const gatherArgs = gk.args;

        // The sweep marks no seen owner (the old fan pass's self-lit fills read them).
        sweepTable[SWEEP_OWNER_SEEN] = 0;
        let li = 0;
        for (; li < lightCount && rowsWritten < maxLts; li++) {
            const lightIdx = visibleLights[1 + li];
            if (!lightEnabled[lightIdx]) continue;

            const influenceRadius = lightRadius[lightIdx];
            if (!(influenceRadius > 0)) continue;
            // A lamp that casts no shadow (LightEmitter.castShadows 0) gathers nothing and has no row: nothing stops it.
            if (lightCasts[lightIdx] === 0) continue;

            // Same display pose as sprites (post-step publish), not live Transform
            poses._displayPose(lightIdx, pose);
            const ox = lightOffsetX[lightIdx];
            const oy = lightOffsetY[lightIdx];
            const lx = pose[0] + ox * lightRotC[lightIdx] - oy * lightRotS[lightIdx];
            const ly = pose[1] + ox * lightRotS[lightIdx] + oy * lightRotC[lightIdx];
            SOLID_ARGS[6] = lx;
            SOLID_ARGS[7] = ly;
            SOLID_ARGS[8] = influenceRadius * influenceRadius;
            // DX-SPOT: a cone light's wedge in world space, as Pixi's cone shader sees it: the floor direction (the
            // entity's facing turned by the light's own) turned by minus and plus the half aperture, then y times
            // groundScaleY. e1 starts it and e2 ends it counter-clockwise, the sweep's increasing atan2.
            const coneCos = lightConeCos[lightIdx];
            const cone = coneCos > -1;
            let e1x = 1;
            let e1y = 0;
            let e2x = 1;
            let e2y = 0;
            if (cone) {
                const dc = lightDirC[lightIdx];
                const ds = lightDirS[lightIdx];
                const rc = lightRotC[lightIdx];
                const rs = lightRotS[lightIdx];
                const wx = rc * dc - rs * ds;
                const wy = (rs * dc + rc * ds) * groundInvY;
                const len = Math.sqrt(wx * wx + wy * wy);
                const fx = len > 0 ? wx / len : 1;
                const fy = len > 0 ? wy / len : 0;
                const c2 = 1 - coneCos * coneCos;
                const sinH = c2 > 0 ? Math.sqrt(c2) : 0;
                e1x = fx * coneCos + fy * sinH;
                e1y = (fy * coneCos - fx * sinH) * groundY;
                e2x = fx * coneCos - fy * sinH;
                e2y = (fy * coneCos + fx * sinH) * groundY;
                const l1 = Math.sqrt(e1x * e1x + e1y * e1y);
                const l2 = Math.sqrt(e2x * e2x + e2y * e2y);
                e1x /= l1;
                e1y /= l1;
                e2x /= l2;
                e2y /= l2;
            }

            // The bins are cleared before the light's first solid rasters; a light with none leaves them.
            skipPolarBins();
            let binsCleared = false;
            gatherArgs[0] = lx;
            gatherArgs[1] = ly;
            gatherArgs[2] = influenceRadius;
            gatherArgs[3] = poses._poseAlpha;
            if (cone) {
                gatherArgs[4] = e1x;
                gatherArgs[5] = e1y;
                gatherArgs[6] = e2x;
                gatherArgs[7] = e2y;
            }
            const occCount = cone
                ? gk.gatherCone(gk.tableByte, lightIdx, coneCos < 0 ? 1 : 0)
                : gk.gather(gk.tableByte, lightIdx);
            const occluderLimitHit = gatherRes[3] !== 0;
            const events = gatherRes[2];
            for (let e = 0; e < events; e++) {
                // A compound solid, the only event the kernel sends: it names the packed occluders itself.
                const ei = e * GATHER_EVENT_I32;
                if (evI32[ei] !== GATHER_EV_SOLID) continue;
                const ef = e * GATHER_EVENT_F64;
                const nIdx = evI32[ei + 1];
                if (!binsCleared) {
                    clearPolarBins(influenceRadius);
                    binsCleared = true;
                }
                const solid = ensureCompoundSolid(
                    nIdx,
                    fixtureRevision ? fixtureRevision[0] : 0,
                    fixtureHead, fixtureNext, fixtureActiveArr,
                    fixtureVertCount, fixtureVertX, fixtureVertY,
                    fixtureHead[nIdx], fixturePoolMax
                );
                SOLID_ARGS[0] = evF64[ef + 2];
                SOLID_ARGS[1] = evF64[ef + 3];
                SOLID_ARGS[2] = evF64[ef + 4];
                SOLID_ARGS[3] = evF64[ef + 5];
                SOLID_ARGS[4] = colOffX[nIdx] || 0;
                SOLID_ARGS[5] = colOffY[nIdx] || 0;
                collectSolid(solid, nIdx);
            }

            if (occluderLimitHit && !this._warnedVisibilityPolygonOccluderCap) {
                this._warnOnce(
                    '_warnedVisibilityPolygonOccluderCap',
                    `[LIGHTING] visibility polygon occluder cap reached (${maxOccluders} per light). Reduce occluder density or raise the internal cap.`
                );
            }

            // W2a: the sweep, and with compound solids in the bins the polar clip, in one call on the memory the gather
            // above packed (the _vp* scratch are its views).
            const polarActive = polarBinsActive();
            // OL-9: this lamp's signature, once taken (0 and 0: not taken, and a row written under it is never kept).
            let rowSigLo = 0;
            let rowSigHi = 0;
            // OL-4: a lamp with nothing in reach gets no row (nothing stops it), and with no row to write, no sweep.
            if (!(occCount > 0 || polarActive)) continue;
            if (wallCacheOn) {
                if (lampX[lightIdx] === lx && lampY[lightIdx] === ly && lampR[lightIdx] === influenceRadius) {
                    // OL-9: a lamp that stands where it stood. If the row it left in this buffer was written from the
                    // same inputs, and no row written since took its place, it is this frame's row: no sweep.
                    WALL_SIG_F64[0] = lx;
                    WALL_SIG_F64[1] = ly;
                    WALL_SIG_F64[2] = influenceRadius;
                    WALL_SIG_F64[3] = groundInvY;
                    wallInputsSignature(vpWords, vertCountArr, vertStart, occCount, wallOccCode, polarActive, polarOwner,
                        occluderBlock || null, POLAR_BINS);
                    rowSigLo = WALL_SIG[0];
                    rowSigHi = WALL_SIG[1];
                    const at = rowsBuf.place[lightIdx];
                    if (at >= rowsWritten && rowsBuf.sigLo[lightIdx] === rowSigLo && rowsBuf.sigHi[lightIdx] === rowSigHi) {
                        if (at > rowsWritten) {
                            // The rows before it are fewer this frame: it moves down, its own floats alone.
                            const from = at * rowFloats;
                            rowsBuf.f32.copyWithin(rowsWritten * rowFloats, from, from + 4 * (WALL_VERT0 + rowsBuf.f32[from] + 1));
                        }
                        const was = rowsBuf.lampAt[rowsWritten];
                        if (was !== lightIdx && was >= 0 && rowsBuf.place[was] === rowsWritten) rowsBuf.place[was] = -1;
                        rowsBuf.lampAt[rowsWritten] = lightIdx;
                        rowsBuf.place[lightIdx] = rowsWritten;
                        rowsBuf.header[1 + rowsWritten] = lightIdx;
                        frameLo = Math.imul(frameLo ^ lightIdx, 0x9e3779b1);
                        frameLo = Math.imul(frameLo ^ (frameLo >>> 15) ^ rowSigLo, 0x9e3779b1);
                        frameHi = Math.imul(((frameHi << 5) | (frameHi >>> 27)) ^ rowSigHi ^ lightIdx, 0x85ebca77);
                        rowsWritten++;
                        continue;
                    }
                } else {
                    lampX[lightIdx] = lx;
                    lampY[lightIdx] = ly;
                    lampR[lightIdx] = influenceRadius;
                }
            }
            sweepArgs[0] = lx;
            sweepArgs[1] = ly;
            sweepArgs[2] = influenceRadius;
            const vertCount = sweepLight(sweepTableByte, occCount, polarActive);
            // A light the sweep gave up on (its event or active cap): the JS sweep's warning, once.
            if (sweepResults[SWEEP_R_SEEN_VALID] === 0) {
                warnSweepOverflow(sweepResults[SWEEP_R_EVENT_OVERFLOW] !== 0, occCount);
            }
            // OL-4: the lamp's row for the light pass, from the polygon as the sweep left it (a cone's whole turn: the
            // light pass cuts the cone itself). A lamp with nothing in reach gets no row: nothing stops it.
            if (rowKernelOn && vertCount >= 3 && !polarActive && vertCount <= rowCap) {
                // OL-11: the kernel writes the row from the polygon it just left (no compound solid in reach: its
                // vertices name occluders of the list, whose codes are in the memory), and the row's floats go to
                // the frame's buffer in one copy.
                sweepArgs[3] = groundInvY;
                const used = sweepK.row(sweepTableByte, vertCount);
                let c = 0;
                while (rowCopies[c].length < used) c++;
                rowsBuf.f32.set(rowCopies[c], rowsWritten * rowFloats);
                const was = rowsBuf.lampAt[rowsWritten];
                if (was !== lightIdx && was >= 0 && rowsBuf.place[was] === rowsWritten) rowsBuf.place[was] = -1;
                rowsBuf.lampAt[rowsWritten] = lightIdx;
                rowsBuf.place[lightIdx] = rowsWritten;
                rowsBuf.sigLo[lightIdx] = rowSigLo;
                rowsBuf.sigHi[lightIdx] = rowSigHi;
                rowsBuf.header[1 + rowsWritten] = lightIdx;
                if (rowSigHi === 0) {
                    frameSigned = false;
                } else {
                    frameLo = Math.imul(frameLo ^ lightIdx, 0x9e3779b1);
                    frameLo = Math.imul(frameLo ^ (frameLo >>> 15) ^ rowSigLo, 0x9e3779b1);
                    frameHi = Math.imul(((frameHi << 5) | (frameHi >>> 27)) ^ rowSigHi ^ lightIdx, 0x85ebca77);
                }
                rowsWritten++;
            } else if (vertCount >= 3) {
                // A compound solid in reach (a vertex may name its entity, which the kernel cannot look up), or more
                // vertices than a row holds: the row written here.
                let rowVerts = vertCount < maxVerts ? vertCount : maxVerts;
                if (rowVerts > rowCap) {
                    // More vertices than a row holds (WALL_ROW_MAX_VERTS): one in every few, in place (the sweep's
                    // scratch is this light's alone). The shadows' edges are then chords of the polygon's.
                    const every = Math.ceil(rowVerts / rowCap);
                    let kept = 0;
                    for (let v = 0; v < rowVerts; v += every) {
                        outX[kept] = outX[v];
                        outY[kept] = outY[v];
                        outOcc[kept] = outOcc[v];
                        kept++;
                    }
                    rowVerts = kept;
                }
                for (let v = 0; v < rowVerts; v++) {
                    const hit = outOcc[v];
                    let code = 0;
                    if (hit >= 0) {
                        // A packed occluder, by its place in the list.
                        code = wallOccCode[hit];
                    } else if (hit !== -1) {
                        // A compound solid's boundary names its entity.
                        const wall = -2 - hit;
                        code = wallEdgeCode(gbufIdLow(wall), occluderBlock[wall]);
                    }
                    wallCodes[v] = code;
                }
                WALL_ROW_ARGS[0] = lx;
                WALL_ROW_ARGS[1] = ly;
                WALL_ROW_ARGS[2] = groundInvY;
                writeWallRow(rowsBuf.f32, rowsWritten * rowFloats, outX, outY, wallCodes, rowVerts);
                // OL-9: the row's place and what it was written from; the lamp whose row stood here has none now.
                const was = rowsBuf.lampAt[rowsWritten];
                if (was !== lightIdx && was >= 0 && rowsBuf.place[was] === rowsWritten) rowsBuf.place[was] = -1;
                rowsBuf.lampAt[rowsWritten] = lightIdx;
                rowsBuf.place[lightIdx] = rowsWritten;
                rowsBuf.sigLo[lightIdx] = rowSigLo;
                rowsBuf.sigHi[lightIdx] = rowSigHi;
                rowsBuf.header[1 + rowsWritten] = lightIdx;
                if (rowSigHi === 0) {
                    frameSigned = false;
                } else {
                    frameLo = Math.imul(frameLo ^ lightIdx, 0x9e3779b1);
                    frameLo = Math.imul(frameLo ^ (frameLo >>> 15) ^ rowSigLo, 0x9e3779b1);
                    frameHi = Math.imul(((frameHi << 5) | (frameHi >>> 27)) ^ rowSigHi ^ lightIdx, 0x85ebca77);
                }
                rowsWritten++;
            }
        }

        rowsBuf.header[0] = rowsWritten;
        if (li < lightCount && !this._warnedVisibilityPolygonLightCap) {
            // The rows ran out with lamps left: those get none, and no wall stops them this frame.
            this._warnOnce(
                '_warnedVisibilityPolygonLightCap',
                `[LIGHTING] walls: every row is taken (${maxLts}, lighting.maxLights) and lamps are left without one: no wall stops them. Raise lighting.maxLights or have fewer lamps with walls in view.`
            );
        }
        if (frameSigned) {
            rowsBuf.header[signatureAt] = frameLo ^ rowsWritten;
            rowsBuf.header[signatureAt + 1] = frameHi | 1;
        }
    }
}
