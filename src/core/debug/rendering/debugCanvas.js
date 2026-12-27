// DebugCanvas.js — Manages the full-screen canvas overlay for all debug rendering

import { DEBUG_FLAGS } from '../debugFlags.js';
import { NavDebugRenderer } from './navDebugRenderer.js';
import { PhysicsDebugRenderer } from './physicsDebugRenderer.js';
import { MeshDebugRenderer } from './meshDebugRenderer.js';
import { World3dDebugRenderer } from './world3dDebugRenderer.js';
import { bindBox2dHotFields, isBox2dHotFieldsBound } from '../../../box2d/box2dHotFields.js';
import { createRenderQueueCameraViews, readDrawnQueueCamera } from '../../../render/renderQueueLayout.js';
import { newestWallRows, wallRowsLayout } from '../../../render/visibility/lampWallRow.js';
import { cameraFloorScaleY } from '../../../util/cameraView.js';
import { Mouse } from '../../mouse.js';
import { POSE_SLOTS, poseSlotOf } from '../../../util/poseSlots.js';
import { Transform, LINK_LIVES_ENDED } from '../../../components/transform.js';
import { bindCapture, captureSlotOf, CAPTURE_SLOTS, CAPTURE_SYNC, livesEndedSince } from '../../../util/logicCapture.js';

/** With no frame published for this long (a scene that publishes none, or a slow frame), the overlay draws anyway. */
const WAKE_FALLBACK_MS = 34;

/**
 * Owns the <canvas> overlay that sits above the game viewport.
 * Delegates to sub-renderers for navigation and physics debug drawing.
 */
export class DebugCanvas {
  constructor(debugUI) {
    this.debugUI = debugUI;
    this._canvas = null;
    this._ctx = null;
    // The drawing loop (startLoop): on while a visualization is; one wake pending at a time, so a stop and a start
    // before it comes keep one chain.
    this._looping = false;
    this._wakePending = false;
    this._wakeBound = () => this._wake();
    this._resizeHandler = null;

    // Scratch camera — mutated each frame; matches pixi renderQueueCamera when ready
    this._cam = { x: 0, y: 0, zoom: 1, rotation: 0 };
    this._rqSync = null;
    this._rqA = null;
    this._rqB = null;
    // The render-queue frame this draw took (readDrawnQueueCamera: the one Pixi draws), and its pose generation.
    this._queueFrame = 0;
    this._queuePoseReady = 0;
    this._poseBuffers = [null, null, null, null, null, null];
    this._poseX = null;
    this._poseY = null;
    this._poseRotC = null;
    this._poseRotS = null;
    this._colliderPose = { x: null, y: null, rotC: null, rotS: null };
    // N-718: the logic frames' capture (logicCapture.js) and the logic frame the drawn queue slot was built from: the
    // overlay draws entities without a body where that frame has them, as Pixi shows them, not where logic's newest frame
    // has them (a frame or two later: a selected entity's box shook on the screen around its sprite).
    this._capture = null;
    this._queueCaptureFrame = 0;
    // The drawn frame's entities without those gone since (as pre-render's dropGoneEntities, on a copy: the slot is not ours).
    this._drawnActive = new Uint8Array(0);

    this.nav = new NavDebugRenderer();
    this.physics = new PhysicsDebugRenderer();
    this.meshes = new MeshDebugRenderer();
    this.world3d = new World3dDebugRenderer();

    // The walls' rows (lighting.walls: a row a lamp, pre-render's, lampWallRow.js), for the lights' polygons.
    this._vpBuf = [null, null];
    this._vpRowFloats = 0;
    this._vpSerialAt = 0;
    this._vpFloorScaleY = 1;
    this._visPolyScratch = { buf: null, lightCount: 0, rowFloats: 0, floorScaleY: 1 };

    this._fpsHist = new Float32Array(120);
    this._fpsHistI = 0;
    this._fpsHistN = 0;
    this._hudMx = 0x7fffffff;
    this._hudMy = 0x7fffffff;
    this._hudCx = 0;
    this._hudCy = 0;
    this._hudCz = 0;
    this._hudLine1 = '';
    this._hudLine2 = '';
  }

  // ------- canvas management -------

  _ensure() {
    if (this._canvas) return;

    const canvas = document.createElement('canvas');
    canvas.id = 'debug-visualization-canvas';
    canvas.style.cssText = `
      position: fixed;
      top: 0; left: 0;
      width: 100%; height: 100%;
      pointer-events: none;
      z-index: 9998;
    `;
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    document.body.appendChild(canvas);

    // desynchronized: a frame drawn goes to the screen without waiting for the page's next frame. The loop draws a frame
    // as pre-render publishes it (startLoop), and the page's next frame would show it a vsync after Pixi shows its own.
    this._canvas = canvas;
    this._ctx = canvas.getContext('2d', { desynchronized: true });

    this._resizeHandler = () => {
      if (this._canvas) {
        this._canvas.width = window.innerWidth;
        this._canvas.height = window.innerHeight;
      }
    };
    window.addEventListener('resize', this._resizeHandler);
  }

  // ------- lifecycle -------

  attach(scene) {
    this.nav.attach(scene);
    this.physics.attach(scene);
    this._bindRenderQueueCamera(scene);
    this._bindDisplayPose(scene);
    this._bindCapture(scene);
    this._bindVisPoly(scene);
  }

  detach() {
    this.stopLoop();
    this.clear();
    this.world3d.release();
    this._rqSync = null;
    this._rqA = null;
    this._rqB = null;
    this._queueFrame = 0;
    this._queuePoseReady = 0;
    this._capture = null;
    this._queueCaptureFrame = 0;
    this._poseBuffers.fill(null);
    this._poseX = null;
    this._poseY = null;
    this._poseRotC = null;
    this._poseRotS = null;
    this._colliderPose.x = null;
    this._colliderPose.y = null;
    this._colliderPose.rotC = null;
    this._colliderPose.rotS = null;
    this._vpBuf[0] = null;
    this._vpBuf[1] = null;
  }

  /** Cache SAB views once (no per-frame alloc). */
  _bindRenderQueueCamera(scene) {
    const buffers = scene?.buffers;
    if (!buffers?.renderQueueSync || !buffers.renderQueueCameraA || !buffers.renderQueueCameraB) {
      this._rqSync = null;
      this._rqA = null;
      this._rqB = null;
      return;
    }
    this._rqSync = new Int32Array(buffers.renderQueueSync);
    this._rqA = createRenderQueueCameraViews(buffers.renderQueueCameraA);
    this._rqB = createRenderQueueCameraViews(buffers.renderQueueCameraB);
  }

  /** Same 4-channel pose SAB as AbstractWorker._bindPosePublish. */
  _bindDisplayPose(scene) {
    const buffers = scene?.buffers;
    const n = scene?.poseCapacity | 0;
    if (!buffers?.poseSync || !buffers.poseData || buffers.poseData.length !== POSE_SLOTS || !(n > 0)) {
      this._poseBuffers.fill(null);
      return;
    }
    // The ring's slots (src/util/poseSlots.js); each one's byte: a region of Box2D's block (Phase 4), else 0.
    for (let i = 0; i < POSE_SLOTS; i++) {
      const sab = buffers.poseData[i];
      const at = buffers.poseDataByte[i] | 0;
      this._poseBuffers[i] = {
        x: new Float32Array(sab, at, n),
        y: new Float32Array(sab, at + n * 4, n),
        rotC: new Float32Array(sab, at + n * 8, n),
        rotS: new Float32Array(sab, at + n * 12, n),
      };
    }
  }

  /**
   * Pin pose views to the generation stamped on the render-queue camera.
   * Read-only: do not consume poseSync (pre_render owns that).
   */
  _pinDisplayPose(poseReady) {
    this._poseX = null;
    this._poseY = null;
    this._poseRotC = null;
    this._poseRotS = null;
    const pose = this._colliderPose;
    pose.x = null;
    pose.y = null;
    pose.rotC = null;
    pose.rotS = null;
    if (!this._poseBuffers[0] || !(poseReady > 0)) return;
    const buf = this._poseBuffers[poseSlotOf(poseReady)];
    this._poseX = buf.x;
    this._poseY = buf.y;
    this._poseRotC = buf.rotC;
    this._poseRotS = buf.rotS;
    pose.x = buf.x;
    pose.y = buf.y;
    pose.rotC = buf.rotC;
    pose.rotS = buf.rotS;
  }

  /** N-718: the capture's views on the render-queue memory (as pre-render binds them), or null: none in this scene. */
  _bindCapture(scene) {
    const memory = scene?.renderQueueMemory;
    const collect = memory?.layout?.collect;
    this._capture = collect
      ? bindCapture(memory.buffer, collect.logicPoseHeaderByte | 0, collect.logicPoseBytes, collect.entities | 0)
      : null;
  }

  /**
   * N-718: the capture slot of the logic frame the drawn queue slot was built from, or null: the live columns (no
   * capture, the live columns drawn in that frame, or logic past it by a whole ring: its slot is rewritten). The overlay
   * holds nothing (pre-render's hold is its own frame's): logic rewrites the slot a vsync after Pixi's draw of it, so an
   * overlay drawn that late is a frame off, as the pose slots it pins.
   */
  _drawnCaptureSlot() {
    const capture = this._capture;
    const f = this._queueCaptureFrame;
    if (capture === null || !(f > 0)) return null;
    const age = (Atomics.load(capture.sync, CAPTURE_SYNC.READY) - f) | 0;
    if (age < 0 || age >= CAPTURE_SLOTS) return null;
    const slot = capture.slots[captureSlotOf(f)];
    if (slot.x.length !== Transform.x.length) return null;
    return slot;
  }

  /** N-718: the slot's entities, without those whose life ended since logic captured it (dropGoneEntities: Pixi draws none). */
  _drawnActiveOf(slot) {
    const capture = this._capture;
    if (!livesEndedSince(capture, this._queueCaptureFrame, Atomics.load(Transform.links, LINK_LIVES_ENDED))) {
      return slot.active;
    }
    const n = slot.active.length;
    if (this._drawnActive.length !== n) this._drawnActive = new Uint8Array(n);
    const out = this._drawnActive;
    const active = slot.active;
    const life = slot.life;
    const liveActive = Transform.active;
    const liveLife = Transform.life;
    for (let i = 0; i < n; i++) {
      out[i] = active[i] !== 0 && liveActive[i] !== 0 && (life[i] | 1) === (liveLife[i] | 1) ? 1 : 0;
    }
    return out;
  }

  _bindVisPoly(scene) {
    // The lamps' pools and cones are drawn on the floor with or without wall rows: the floor's scale is the camera's.
    this._vpFloorScaleY = cameraFloorScaleY(scene?.config);
    const buffers = scene?.buffers;
    const a = buffers?.wallRowsDataA;
    const b = buffers?.wallRowsDataB;
    if (!a || !b) {
      this._vpBuf[0] = null;
      this._vpBuf[1] = null;
      return;
    }
    const maxVerts = scene.maxPolygonVertices || scene.config?.lighting?.maxPolygonVertices || 128;
    const rows = wallRowsLayout(scene.config?.lighting?.maxLights || 128, maxVerts);
    this._vpRowFloats = rows.rowFloats;
    this._vpSerialAt = rows.serialAt;
    const views = (sab) => ({
      header: new Int32Array(sab, 0, rows.headerInts),
      f32: new Float32Array(sab, rows.rowsByte, rows.lights * rows.rowFloats),
    });
    this._vpBuf[0] = views(a);
    this._vpBuf[1] = views(b);
  }

  /**
   * Latch camera to the render-queue frame Pixi draws (readDrawnQueueCamera).
   * Read-only: do not store consumedFrame (pixi owns that).
   */
  _latchRenderCamera(scene) {
    const cam = this._cam;
    this._queueFrame = 0;
    this._queuePoseReady = 0;
    this._queueCaptureFrame = 0;
    if (this._rqSync && this._rqA && this._rqB) {
      const frame = readDrawnQueueCamera(this._rqSync, this._rqA, this._rqB, cam);
      if (frame > 0) {
        const views = ((frame - 1) & 1) === 0 ? this._rqA : this._rqB;
        this._queueFrame = frame;
        this._queuePoseReady = views.poseReady[0];
        this._queueCaptureFrame = views.captureFrame ? views.captureFrame[0] : 0;
        return cam;
      }
    }
    const sc = scene?.camera;
    cam.zoom = sc?.zoom || 1;
    cam.x = sc?.x || 0;
    cam.y = sc?.y || 0;
    cam.rotation = sc?.rotation || 0;
    return cam;
  }

  /**
   * Rotate already-projected screen points around the canvas center.
   * Angle 0 leaves the context alone. Same pivot as the world camera.
   */
  _beginWorldCamera(ctx, canvas, camera) {
    const rot = camera.rotation || 0;
    if (!rot) return false;
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    const halfW = canvas.width * 0.5;
    const halfH = canvas.height * 0.5;
    ctx.setTransform(
      c, s, -s, c,
      halfW - c * halfW + s * halfH,
      halfH - s * halfW - c * halfH,
    );
    return true;
  }

  // ------- drawing loop -------

  /**
   * Draws each frame as pre-render publishes it (renderQueueSync[0], which pre-render notifies to every waiter): the camera
   * and poses of the very frame the renderer waits for and draws. A requestAnimationFrame ran at the vsync's start,
   * before that frame was published, so the lines trailed a moving camera by a frame. Without a queue bound yet, it
   * draws each animation frame.
   */
  startLoop() {
    this._looping = true;
    if (!this._wakePending) this._armWake();
  }

  stopLoop() {
    this._looping = false;
  }

  _armWake() {
    this._wakePending = true;
    const sync = this._rqSync;
    if (sync === null) {
      requestAnimationFrame(this._wakeBound);
      return;
    }
    const wait = Atomics.waitAsync(sync, 0, Atomics.load(sync, 0), WAKE_FALLBACK_MS);
    // Published between the load and the wait: wake in a microtask, not by recursion.
    if (wait.async) wait.value.then(this._wakeBound);
    else queueMicrotask(this._wakeBound);
  }

  _wake() {
    this._wakePending = false;
    if (!this._looping) return;
    if (!this.hasActiveVisualization()) {
      this._looping = false;
      return;
    }
    this.render();
    this._armWake();
  }

  /** Restart loop if needed after a flag toggle */
  syncLoop() {
    if (this.hasActiveVisualization()) {
      this.startLoop();
    } else {
      this.stopLoop();
      this.clear();
    }
  }

  // ------- queries -------

  hasActiveVisualization() {
    if (this.nav.hasActiveVisualization()) return true;

    const flags = this.debugUI.debugFlags;
    if (!flags) return false;

    return (
      flags.isEnabled(DEBUG_FLAGS.SHOW_COLLIDERS) ||
      flags.isEnabled(DEBUG_FLAGS.SHOW_MESHES) ||
      flags.isEnabled(DEBUG_FLAGS.SHOW_WORLD_3D) ||
      flags.isEnabled(DEBUG_FLAGS.SHOW_VELOCITY) ||
      flags.isEnabled(DEBUG_FLAGS.SHOW_ACCELERATION) ||
      flags.isEnabled(DEBUG_FLAGS.SHOW_ENTITY_INDICES) ||
      flags.isEnabled(DEBUG_FLAGS.SHOW_NEIGHBORS) ||
      flags.isEnabled(DEBUG_FLAGS.SHOW_SPATIAL_GRID) ||
      flags.isEnabled(DEBUG_FLAGS.SHOW_DEBUG_DRAWS) ||
      flags.isEnabled(DEBUG_FLAGS.SHOW_SLEEPING_ENTITIES) ||
      flags.isEnabled(DEBUG_FLAGS.SHOW_SLEEPING_CELLS) ||
      flags.isEnabled(DEBUG_FLAGS.SHOW_SELECTED_ENTITY) ||
      flags.isEnabled(DEBUG_FLAGS.SHOW_JOINTS) ||
      flags.isEnabled(DEBUG_FLAGS.SHOW_ENTITY_ORIGINS) ||
      flags.isEnabled(DEBUG_FLAGS.SHOW_ENTITY_INFO) ||
      flags.isEnabled(DEBUG_FLAGS.SHOW_LIGHTS) ||
      flags.isEnabled(DEBUG_FLAGS.SHOW_FPS_GRAPH) ||
      !!this.debugUI.tools?.selectedPoolKind
    );
  }

  // ------- rendering -------

  clear() {
    if (this._ctx && this._canvas) {
      this._ctx.setTransform(1, 0, 0, 1, 0, 0);
      this._ctx.clearRect(0, 0, this._canvas.width, this._canvas.height);
    }
  }

  render() {
    if (!this.hasActiveVisualization()) {
      this.clear();
      return;
    }
    this._ensure();

    const ctx = this._ctx;
    const canvas = this._canvas;
    const scene = this.debugUI.scene;
    const flags = this.debugUI.debugFlags;
    this._ensureBox2dHotFields(scene);
    if (!this._rqSync && scene) this._bindRenderQueueCamera(scene);
    if (!this._poseBuffers[0] && scene) this._bindDisplayPose(scene);
    if (this._capture === null && scene) this._bindCapture(scene);
    const camera = this._latchRenderCamera(scene);
    const slot = this._drawnCaptureSlot();
    if (slot === null) {
      this._drawFrame(ctx, canvas, scene, flags, camera);
      return;
    }
    // N-718: Transform's columns on the drawn frame's copy while the overlay draws (as pre-render's _latchCapture), then
    // the live ones back.
    const liveX = Transform.x;
    const liveY = Transform.y;
    const liveRotC = Transform.rotC;
    const liveRotS = Transform.rotS;
    const liveZ = Transform.z;
    const liveActive = Transform.active;
    const active = this._drawnActiveOf(slot);
    Transform.x = slot.x;
    Transform.y = slot.y;
    Transform.rotC = slot.rotC;
    Transform.rotS = slot.rotS;
    Transform.z = slot.z;
    Transform.active = active;
    try {
      this._drawFrame(ctx, canvas, scene, flags, camera);
    } finally {
      Transform.x = liveX;
      Transform.y = liveY;
      Transform.rotC = liveRotC;
      Transform.rotS = liveRotS;
      Transform.z = liveZ;
      Transform.active = liveActive;
    }
  }

  /** The overlay's draws, on the camera of the frame Pixi draws. */
  _drawFrame(ctx, canvas, scene, flags, camera) {
    const zoom = camera.zoom;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const rolled = this._beginWorldCamera(ctx, canvas, camera);
    this._pinDisplayPose(this._queuePoseReady);
    const pose = this._colliderPose;

    if (flags?.isEnabled(DEBUG_FLAGS.SHOW_SPATIAL_GRID))
      this.physics.drawSpatialGrid(ctx, canvas, camera, zoom);

    if (flags?.isEnabled(DEBUG_FLAGS.SHOW_SLEEPING_CELLS))
      this.physics.drawSleepingCells(ctx, canvas, camera, zoom);

    if (this.nav.showWalkabilityGrid)
      this.nav.drawWalkabilityGrid(ctx, canvas, camera, zoom);

    if (this.nav.selectedFlowfieldSlot >= 0)
      this.nav.drawFlowfield(ctx, canvas, camera, zoom, this.nav.selectedFlowfieldSlot);

    if (this.nav.selectedStaticFlowfield !== null)
      this.nav.drawStaticFlowfield(ctx, canvas, camera, zoom, this.nav.selectedStaticFlowfield);

    if (this.nav.selectedPathSlot >= 0)
      this.nav.drawPath(ctx, canvas, camera, zoom, this.nav.selectedPathSlot);

    if (flags?.isEnabled(DEBUG_FLAGS.SHOW_COLLIDERS))
      this.physics.drawColliders(ctx, canvas, camera, zoom, pose, flags);

    if (flags?.isEnabled(DEBUG_FLAGS.SHOW_MESHES))
      this.meshes.draw(ctx, canvas, camera, zoom, pose, flags);

    if (flags?.isEnabled(DEBUG_FLAGS.SHOW_WORLD_3D))
      this.world3d.draw(ctx, canvas, camera, zoom, pose, flags, scene);

    if (flags?.isEnabled(DEBUG_FLAGS.SHOW_ENTITY_ORIGINS))
      this.physics.drawEntityOrigins(ctx, canvas, camera, zoom, flags, pose);

    if (flags?.isEnabled(DEBUG_FLAGS.SHOW_VELOCITY))
      this.physics.drawVelocityVectors(ctx, canvas, camera, zoom, flags, pose);

    if (flags?.isEnabled(DEBUG_FLAGS.SHOW_ACCELERATION))
      this.physics.drawAccelerationVectors(ctx, canvas, camera, zoom, flags, pose);

    if (flags?.isEnabled(DEBUG_FLAGS.SHOW_NEIGHBORS))
      this.physics.drawNeighborConnections(ctx, canvas, camera, zoom);

    if (flags?.isEnabled(DEBUG_FLAGS.SHOW_DEBUG_DRAWS))
      this.physics.drawDebugPrimitives(ctx, canvas, camera, zoom);

    if (flags?.isEnabled(DEBUG_FLAGS.SHOW_ENTITY_INDICES))
      this.physics.drawEntityIndices(ctx, canvas, camera, zoom, flags, pose);

    if (flags?.isEnabled(DEBUG_FLAGS.SHOW_SLEEPING_ENTITIES))
      this.physics.drawSleepingEntities(ctx, canvas, camera, zoom, pose);

    if (flags?.isEnabled(DEBUG_FLAGS.SHOW_JOINTS))
      this.physics.drawJoints(ctx, canvas, camera, zoom, flags);

    if (flags?.isEnabled(DEBUG_FLAGS.SHOW_LIGHTS))
      this.physics.drawLights(ctx, canvas, camera, zoom, flags, pose, this._visPolyFrame());

    if (flags?.isEnabled(DEBUG_FLAGS.SHOW_ENTITY_INFO))
      this.physics.drawEntityInfo(ctx, canvas, camera, zoom, pose);

    const tools = this.debugUI.tools;
    if (tools?.selectedPoolKind)
      this.physics.drawPoolSelection(ctx, canvas, camera, zoom, tools.selectedPoolKind, tools.selectedPoolIndex);

    if (flags?.isEnabled(DEBUG_FLAGS.SHOW_SELECTED_ENTITY))
      this.physics.drawSelectedEntity(ctx, canvas, camera, zoom, flags, pose);

    if (rolled) ctx.setTransform(1, 0, 0, 1, 0, 0);
    this._drawHud(ctx, canvas, camera, zoom);
    if (flags?.isEnabled(DEBUG_FLAGS.SHOW_FPS_GRAPH))
      this._drawFpsGraph(ctx, canvas, scene);
  }

  _visPolyFrame() {
    const scratch = this._visPolyScratch;
    scratch.buf = null;
    scratch.lightCount = 0;
    scratch.rowFloats = this._vpRowFloats;
    scratch.floorScaleY = this._vpFloorScaleY;
    // The walls' newest rows (E-658: a sweep runs on the frames whose light reads it, so they can be a frame or more older
    // than the frame the camera was latched from, as the light pass's are).
    if (!this._vpBuf[0] || !this._vpBuf[1] || !(this._queueFrame > 0)) return scratch;
    const buf = this._vpBuf[newestWallRows(this._vpBuf[0].header, this._vpBuf[1].header, this._vpSerialAt)];
    scratch.buf = buf;
    scratch.lightCount = buf.header[0] | 0;
    return scratch;
  }

  _drawHud(ctx, canvas, camera, zoom) {
    const mx = Mouse.isPresent ? (Mouse.x * 10) | 0 : 0x7fffffff;
    const my = Mouse.isPresent ? (Mouse.y * 10) | 0 : 0x7fffffff;
    const cx = (camera.x * 10) | 0;
    const cy = (camera.y * 10) | 0;
    const cz = (zoom * 100) | 0;
    if (mx !== this._hudMx || my !== this._hudMy || cx !== this._hudCx || cy !== this._hudCy || cz !== this._hudCz) {
      this._hudMx = mx;
      this._hudMy = my;
      this._hudCx = cx;
      this._hudCy = cy;
      this._hudCz = cz;
      if (Mouse.isPresent) {
        this._hudLine1 = 'mouse ' + (mx / 10).toFixed(1) + ', ' + (my / 10).toFixed(1);
      } else {
        this._hudLine1 = 'mouse --';
      }
      this._hudLine2 = 'cam ' + (cx / 10).toFixed(1) + ', ' + (cy / 10).toFixed(1) + '  z' + (cz / 100).toFixed(2);
    }
    ctx.font = '11px monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
    ctx.fillRect(8, canvas.height - 36, 220, 28);
    ctx.fillStyle = 'rgba(220, 220, 220, 0.9)';
    ctx.fillText(this._hudLine1, 12, canvas.height - 32);
    ctx.fillText(this._hudLine2, 12, canvas.height - 18);
  }

  _drawFpsGraph(ctx, canvas, scene) {
    const fps = scene?.mainFPS || 0;
    const hist = this._fpsHist;
    hist[this._fpsHistI] = fps;
    this._fpsHistI = (this._fpsHistI + 1) % hist.length;
    if (this._fpsHistN < hist.length) this._fpsHistN++;

    const w = 120;
    const h = 36;
    const x0 = canvas.width - w - 12;
    const y0 = 40;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
    ctx.fillRect(x0, y0, w, h);
    ctx.strokeStyle = 'rgba(74, 222, 128, 0.9)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    const n = this._fpsHistN;
    const start = (this._fpsHistI - n + hist.length) % hist.length;
    for (let i = 0; i < n; i++) {
      const v = hist[(start + i) % hist.length];
      const x = x0 + (i / (hist.length - 1)) * w;
      const y = y0 + h - Math.max(0, Math.min(1, v / 60)) * (h - 4) - 2;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  /** Re-bind HEAP views if WASM memory growth detached TypedArrays. */
  _ensureBox2dHotFields(scene) {
    const hot = scene?.box2dHotFields;
    if (!hot?.sab || !hot.channelOffsets) return;
    if (isBox2dHotFieldsBound(hot)) return;
    bindBox2dHotFields(hot);
  }

  // ------- cleanup -------

  destroy() {
    this.stopLoop();
    if (this._resizeHandler) {
      window.removeEventListener('resize', this._resizeHandler);
    }
    if (this._canvas?.parentNode) {
      this._canvas.parentNode.removeChild(this._canvas);
    }
    this._canvas = null;
    this._ctx = null;
    this._rqSync = null;
    this._rqA = null;
    this._rqB = null;
    this._poseBuffers.fill(null);
  }
}
