/**
 * DX-LIGHTTICK: lighting.updateInterval on the renderer's side, for one renderer worker. With N = 1 (the default) every
 * frame draws the shadow maps and computes the light, as before the knob, and nothing here runs past begin()'s first test.
 * With N above 1 the work is cut in two halves on two frames, so a frame carries about half of it:
 *
 * - The maps' frame (a frame number that is a multiple of N, the frame whose casters' rows the lighting worker packed,
 *   two queue frames before it free running): the sun's and the lamps' shadow maps drawn, the lamps' tiles planned for
 *   them (lampMap.readTiles).
 * - The light's frame (the next one): the lights' data packed and uploaded, the G-buffer, the light pass and the particle
 *   and LiquidFun lights into the light's target. It reads the maps the frame before drew: the lamps' map is the world's
 *   (each tile around its lamp, as planned with it), the sun's is the screen's, so its rect follows the camera's move
 *   since it was drawn (shadowMaps.sunMapFollowCamera; the map is drawn with LIGHT_FOLLOW_MAX_PX more margin for it).
 * - Every other frame (and the maps' frame) computes no light: the composites show the light's target as it was computed,
 *   moved with the camera (followCamera): a copy kept of it, drawn back with each texel taken from the copy's texel under
 *   the same world point (the camera's move and zoom since: lightShift.js), the edge's texel where that leaves the target.
 *   A camera that holds still costs nothing.
 *
 * Computed at once, maps and light, whatever N is: the first frame, a frame after a pause (resuming), a frame at a new N,
 * a turn of the camera (the copy does not turn), a camera move or a zoom that moves the screen's far corner past
 * LIGHT_FOLLOW_MAX_PX since either half was done (a jump; a camera that eases its zoom a little each frame, as Predator's
 * fits its squad, follows), the frame after a resize or a remade light pass (the targets are new), and the first frame shown
 * after the lighting or the casted-shadows layer was hidden. A light added, removed or moving does not force it: it shows at the
 * next light frame, at most N - 1 frames late (forcing on a change of the lights in view would compute every frame while
 * the camera pans past lamps, when the saving matters most).
 *
 * A frame the renderer falls behind on (a frame number skipped) still gets each half within N frames: a half is done when
 * its turn comes or when N frames passed since it was last done.
 *
 * LW-7: the renderer plans the halves before it takes the queue (plan), for the frame after the last one drawn, from
 * the camera it drew with last, and draws the maps there (takeMapsEarly) when their rows are no newer than the frame after
 * the last queue frame drawn: it does not know yet which frame it draws, but it is that one or a newer one, and rows newer
 * than the frame drawn are never drawn with its older sprites. The rest of the frame's work is begin's: maps drawn early stand unless the camera moved past LIGHT_FOLLOW_MAX_PX
 * from that one or the canvas changed; then, or when they were not drawn early, the maps are drawn after the sprites
 * (drawMapsLate; RENDERER_STATS.MAPS_LATE counts those frames).
 */

import { LIGHT_FOLLOW_MAX_PX, LightingControl } from '../../core/lightingControl.js';
import { Container, Geometry, GlProgram, GpuProgram, Mesh, RenderTexture, Shader, State, Texture, UniformGroup } from '../../vendor/pixi.min.js';
import { LIGHT_SHIFT_FRAG, LIGHT_SHIFT_QUAD, LIGHT_SHIFT_VERT, lightShiftGpuProgram, lightShiftOf } from '../lightShift.js';

export class PixiLightTick {
  /** @param {object} worker the PixiRenderer that owns this (its camera, lighting, render options and frame) */
  constructor(worker) {
    this.worker = worker;
    // lighting.updateInterval at the last frame begun (LightingControl's word): drawMaps and drawLight stay true while 1.
    this.interval = 1;
    // This frame's halves (begin): the shadow maps drawn, the light computed.
    this.drawMaps = true;
    this.drawLight = true;
    // The next frame computes both whatever its number (forceNext).
    this.forced = true;
    /**
     * LW-6, LW-7: the frames since the scene started whose maps were drawn after the sprites, not in the renderer's early
     * part (RENDERER_STATS.MAPS_LATE): a camera jump or a resize since it, rows newer than the frame after the last one drawn or no pack
     * newer than the last maps' (pixiWorker.js _lightBeforeQueue), a frame whose maps the plan did not foresee (a jump at
     * an interval above 1), and every frame in lockstep. A frame with no slot after the queue whose rows are no newer than
     * the frame it draws counts too: its maps stand (the order rule) and the next frame draws them.
     */
    this.mapsLate = 0;
    // LW-7: the halves plan() foresees for the frame after the last one drawn: the maps, the light.
    this.planMaps = true;
    this.planLight = true;
    // LW-7: the maps were drawn in this frame's early part (takeMapsEarly), around earlyCamera ([x, y, zoom, turn]: the
    // camera last drawn) on a canvas of earlyCanvas ([width, height]).
    this.mapsEarly = false;
    this.earlyCamera = new Float64Array(4).fill(NaN);
    this.earlyCanvas = new Float64Array(2);
    // LW-7 (begin): the camera moved past LIGHT_FOLLOW_MAX_PX, or turned, since the early camera, or the canvas changed
    // since; and this frame's maps are drawn after the sprites (not drawn early, or drawn early around a camera it left).
    this.earlyLeft = false;
    this.drawMapsLate = false;
    // LW-7: of those, maps the early part drew this frame, drawn again (from the copy kept of the light slot).
    this.drawMapsAgain = false;
    // The frame numbers (the render queue's) the maps were last drawn on and the light last computed on.
    this.mapsFrame = 0;
    this.lightFrame = 0;
    // The camera [x, y, zoom, turn] when the maps were drawn and when the light was computed (NaN: not yet).
    this.mapsCamera = new Float64Array(4).fill(NaN);
    this.lightCamera = new Float64Array(4).fill(NaN);
    // The copy's terms the light's target holds now ([shift x, shift y, zoom ratio]: 0, 0, 1 as computed), and the ones
    // this frame wants (lightShiftOf).
    this.shift = Float64Array.of(0, 0, 1);
    this.wantShift = Float64Array.of(0, 0, 1);
    // The light's target as computed, copied on the first frame that moves it (keptValid until the next computation).
    this.keptRT = null;
    this.keptValid = false;
    // The two copies: the target into the kept copy (no shift), the kept copy back into the target (shifted). Each a mesh
    // in a host (a mesh drawn as the render's root takes the root's blend), with its uniforms (uShift).
    this.keepHost = null;
    this.keepMesh = null;
    this.restoreHost = null;
    this.restoreMesh = null;
    this.restoreUniforms = null;
  }

  /** The next frame computes the maps and the light, whatever lighting.updateInterval and its number are. */
  forceNext() {
    this.forced = true;
  }

  /**
   * LW-7: the renderer's early part, before it takes the queue: the halves it foresees (planMaps, planLight) for queue
   * frame `frame`, the one after the last drawn (the queue that arrives may be another, or none), from the camera it drew
   * with last.
   * @param {number} frame
   * @param {boolean} resuming
   */
  plan(frame, resuming) {
    const n = LightingControl.frameInterval;
    this.mapsEarly = false;
    this._writeCamera(this.earlyCamera);
    this.earlyCanvas[0] = this.worker.canvasWidth;
    this.earlyCanvas[1] = this.worker.canvasHeight;
    if (this._computesBoth(n, frame, resuming)) {
      this.planMaps = true;
      this.planLight = true;
      return;
    }
    const mapsAge = frame - this.mapsFrame;
    const lightAge = frame - this.lightFrame;
    this.planMaps = frame % n === 0 || mapsAge >= n || mapsAge < 0;
    this.planLight = frame % n === 1 || lightAge >= n || lightAge < 0;
  }

  /**
   * LW-7, the order rule: whether the early part draws the planned maps from rows made from queue frame `rowsFrame` (0:
   * none yet) when `drawn` is the last queue frame drawn. The frame this one draws is not known yet, but it is the one
   * after `drawn` or newer (LW-8): the lighting worker packs only a published queue frame, so rows from `drawn` + 1 say
   * that frame is out, and the renderer's next frame takes it or a newer one (consumeNextRenderQueue, which draws no frame
   * again once a newer one is out). Rows newer than that may be newer than the frame drawn: they wait for the queue, and the
   * maps are drawn after the sprites. Maps drawn here are the maps' half done around the early camera.
   * @returns {boolean}
   */
  takeMapsEarly(rowsFrame, drawn) {
    this.mapsEarly = this.planMaps && rowsFrame <= drawn + 1;
    if (this.mapsEarly) this.mapsCamera.set(this.earlyCamera);
    return this.mapsEarly;
  }

  /**
   * This frame's halves, before its lights: drawMaps and drawLight, and whether the maps are drawn after the sprites
   * (drawMapsLate: LW-7, those the early part did not draw, or drew around a camera this frame's left).
   * @param {number} frame the render queue's frame this frame draws (lastReadFrame; 0 or less: none read yet)
   * @param {boolean} resuming the first frame after a pause
   */
  begin(frame, resuming) {
    const n = LightingControl.frameInterval;
    // LW-7: the maps the early part drew (takeMapsEarly), taken once; they stand unless the camera left theirs.
    const drawnEarly = this.mapsEarly;
    this.mapsEarly = false;
    this.earlyLeft = this._earlyLeft();
    const early = drawnEarly && !this.earlyLeft;
    // 1: both every frame (they stay true while the interval is 1).
    if (n === 1 && this.interval === 1) {
      this._mapsDrawn(frame, drawnEarly, early);
      return;
    }
    const both = this._computesBoth(n, frame, resuming);
    this.interval = n;
    if (both) {
      // No target, no copy to show between computations: a frame without a light target draws the light on the stage.
      this.forced = false;
      // LW-6: the lighting worker packs the shadows and sweeps the walls at its next step whatever the schedule (this
      // frame's maps take the rows it made last).
      LightingControl.requestLightPack();
      this.drawMaps = true;
      this.drawLight = true;
      this._mapsDrawn(frame, drawnEarly, early);
      this._lightComputed(frame);
      if (n === 1) this._releaseKept();
      return;
    }
    const mapsAge = frame - this.mapsFrame;
    const lightAge = frame - this.lightFrame;
    // LW-7: maps the early part drew are this frame's maps whatever its number (the queue that came may not be the one
    // the plan foresaw).
    this.drawMaps = drawnEarly || frame % n === 0 || mapsAge >= n || mapsAge < 0;
    this.drawLight = frame % n === 1 || lightAge >= n || lightAge < 0;
    if (this.drawMaps) {
      this._mapsDrawn(frame, drawnEarly, early);
    } else {
      this.drawMapsLate = false;
      this.drawMapsAgain = false;
    }
    if (this.drawLight) this._lightComputed(frame);
  }

  /** Whether `n` (lighting.updateInterval now) computes both halves at `frame` whatever its number. */
  _computesBoth(n, frame, resuming) {
    return n === 1 || n !== this.interval || resuming || this.forced || frame <= 0 || this.worker.lighting.lightingRT === null
      || this._cameraJumped();
  }

  /**
   * LW-7: whether the maps the early part drew no longer stand: the canvas changed, or the camera moved or zoomed past
   * LIGHT_FOLLOW_MAX_PX, or turned, since the camera they were drawn around.
   */
  _earlyLeft() {
    const w = this.worker;
    if (this.earlyCanvas[0] !== w.canvasWidth || this.earlyCanvas[1] !== w.canvasHeight) return true;
    return this._cameraLeft(this.earlyCamera);
  }

  /**
   * The maps' half on `frame`: drawn early and standing (around the early camera, takeMapsEarly), or after the sprites
   * (drawn again when the early part drew them: drawMapsAgain), counted.
   */
  _mapsDrawn(frame, drawnEarly, early) {
    this.mapsFrame = frame;
    this.drawMapsLate = !early;
    this.drawMapsAgain = drawnEarly && !early;
    if (early) return;
    this._writeCamera(this.mapsCamera);
    if (this.worker.lightingEnabled) this.mapsLate++;
  }

  /** The light computed this frame: its camera, its target as computed (no shift, no kept copy of it yet). */
  _lightComputed(frame) {
    this.lightFrame = frame;
    this._writeCamera(this.lightCamera);
    this.shift[0] = 0;
    this.shift[1] = 0;
    this.shift[2] = 1;
    this.keptValid = false;
  }

  _writeCamera(out) {
    const w = this.worker;
    out[0] = w._renderCameraX;
    out[1] = w._renderCameraY;
    out[2] = w._renderZoom;
    out[3] = w._renderCameraRot || 0;
  }

  /** Whether the camera turned, or moved or zoomed past LIGHT_FOLLOW_MAX_PX, since the maps or the light were done. */
  _cameraJumped() {
    return this._cameraLeft(this.mapsCamera) || this._cameraLeft(this.lightCamera);
  }

  _cameraLeft(seen) {
    const w = this.worker;
    const zoom = w._renderZoom;
    if (seen[3] !== (w._renderCameraRot || 0)) return true;
    // NaN (never seen) is under no limit.
    const side = w.canvasWidth > w.canvasHeight ? w.canvasWidth : w.canvasHeight;
    if (!(Math.abs(seen[2] / zoom - 1) * side <= LIGHT_FOLLOW_MAX_PX)) return true;
    const dx = (w._renderCameraX - seen[0]) * zoom;
    const dy = (w._renderCameraY - seen[1]) * zoom;
    return !(dx * dx + dy * dy <= LIGHT_FOLLOW_MAX_PX * LIGHT_FOLLOW_MAX_PX);
  }

  /**
   * A frame that computes no light: the light's target moved with the camera since it was computed, from the copy kept of
   * it. Nothing to draw while the copy it holds is the one the camera wants (with the zoom held: the same whole texels).
   */
  followCamera() {
    const w = this.worker;
    const rt = w.lighting.lightingRT;
    if (rt === null) return;
    const want = lightShiftOf(
      this.lightCamera, w._renderCameraX, w._renderCameraY, w._renderZoom, w.canvasWidth * 0.5, w.canvasHeight * 0.5,
      rt.source.pixelWidth / w.canvasWidth, this.wantShift,
    );
    const held = this.shift;
    if (want[2] === held[2] && (want[2] === 1
      ? Math.floor(want[0] + 0.5) === Math.floor(held[0] + 0.5) && Math.floor(want[1] + 0.5) === Math.floor(held[1] + 0.5)
      : want[0] === held[0] && want[1] === held[1])) return;
    if (!this.keptValid) {
      const kept = this._keptFor(rt);
      this._copy(this.keepHost, this.keepMesh, rt.source, kept);
      this.keptValid = true;
    }
    const u = this.restoreUniforms.uniforms.uShift;
    u[0] = want[0];
    u[1] = want[1];
    u[2] = want[2];
    this.restoreUniforms.update();
    this._copy(this.restoreHost, this.restoreMesh, this.keptRT.source, rt);
    held[0] = want[0];
    held[1] = want[1];
    held[2] = want[2];
  }

  /** One copy pass: the mesh reading `source`, drawn over the whole of `target`. */
  _copy(host, mesh, source, target) {
    const res = mesh.shader.resources;
    if (res.uSource !== source) res.uSource = source;
    const opts = this.worker._rtRenderOpts;
    opts.transform = null;
    opts.container = host;
    opts.target = target;
    opts.clear = true;
    opts.clearColor = this.worker._clearTransparent;
    this.worker._submitRender(opts);
    this.worker._gpuPassesThisFrame++;
  }

  /** The kept copy at the light target's size (made again when that changed), and the copies' meshes (made once). */
  _keptFor(rt) {
    if (this.keepMesh === null) {
      const keep = this._makeCopy('weed-light-keep');
      this.keepHost = keep.host;
      this.keepMesh = keep.mesh;
      const restore = this._makeCopy('weed-light-restore');
      this.restoreHost = restore.host;
      this.restoreMesh = restore.mesh;
      this.restoreUniforms = restore.uniforms;
    }
    const kept = this.keptRT;
    if (kept !== null && kept.source.pixelWidth === rt.source.pixelWidth && kept.source.pixelHeight === rt.source.pixelHeight) return kept;
    this._releaseKept();
    this.keptRT = RenderTexture.create({ width: rt.width, height: rt.height, resolution: rt.source.resolution, scaleMode: 'nearest' });
    return this.keptRT;
  }

  /** A copy's mesh (lightShift.js's program, no blending, no depth) in its host, and its uniforms. */
  _makeCopy(label) {
    // [shift x, shift y, zoom ratio, unused]: the kept copy is taken as it is (ratio 1, no shift).
    const uniforms = new UniformGroup({ uShift: { value: Float32Array.of(0, 0, 1, 0), type: 'vec4<f32>' } });
    const resources = { uSource: Texture.EMPTY.source, lightShift: uniforms };
    const shader = this.worker._useWebGpu
      ? new Shader({ gpuProgram: lightShiftGpuProgram(GpuProgram), resources })
      : new Shader({ glProgram: GlProgram.from({ vertex: LIGHT_SHIFT_VERT, fragment: LIGHT_SHIFT_FRAG, name: 'weed-light-shift' }), resources });
    const geometry = new Geometry({ attributes: { aPosition: LIGHT_SHIFT_QUAD.slice() }, indexBuffer: [0, 1, 2, 0, 2, 3] });
    const state = new State();
    state.blendMode = 'none';
    state.depthTest = false;
    state.depthMask = false;
    state.culling = false;
    const mesh = new Mesh({ geometry, shader, state, label });
    mesh.blendMode = 'none';
    const host = new Container();
    host.addChild(mesh);
    return { host, mesh, uniforms };
  }

  /** The kept copy let go (unbound first: a bind group over a destroyed texture warns). */
  _releaseKept() {
    this.keptValid = false;
    if (this.keptRT === null) return;
    if (this.restoreMesh !== null) this.restoreMesh.shader.resources.uSource = Texture.EMPTY.source;
    this.keptRT.destroy(true);
    this.keptRT = null;
  }

  /**
   * Before the light's target is destroyed (a resize, a remade light pass): the copies let go of it and of the kept copy,
   * and the next frame computes the light into the new target.
   */
  unbind() {
    if (this.keepMesh !== null) this.keepMesh.shader.resources.uSource = Texture.EMPTY.source;
    this._releaseKept();
    this.forced = true;
  }
}
