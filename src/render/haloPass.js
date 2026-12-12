/**
 * N-640: the halos drawn after the particles that stand among the entities. A halo (a lamp's _lightHalo, an additive frame
 * of the texture table) is soft: none of its pixels leaves a depth, so a particle behind it, drawn after the entities, went
 * over it (blood in the air behind a lamp lost the lamp's glow). While such a layer shows particles, the entities' draws
 * leave the halos out and one draw after the particles adds them, testing the depth: what stands in front of a halo, a
 * particle's solid pixels among it, still hides it. The halos add, so their order among themselves does not matter.
 *
 * Which instances a draw takes is in its mesh's tint (instancedSprite.vert.glsl, .wgsl): the sprites read only uColor's
 * alpha, so its rgb is free. The engine tints none of the entities' containers.
 *   - With pixel depth, the edge pass draws the halos (the opaque pass keeps no glowing pixel): a twin of its mesh, after
 *     the particles, draws them at the depth they already write (pixelDepth.js GLOW_IN_FRONT).
 *   - Without it, the entities' colour draw does, and the place mark's halo mesh (placeMark.js) draws them at its depth.
 *     While it does, the mark covers every sprite of the view, not only those near the particles (sortedParticles.js): a
 *     sprite in front of a halo far from any particle (a tree's crown before a lamp) must still hide it.
 *   - Where the particles do not sort among the entities (renderer.ySort off: they draw over them, in the entities' root),
 *     a twin of the colour draw adds the halos over the entities' own particles, as nothing has a depth there.
 */
import { Mesh } from '../vendor/pixi.min.js';

/** The tints that pick a draw's instances: every one, all but the halos, the halos alone. */
export const HALO_TINT = Object.freeze({ ALL: 0xffffff, SKIP: 0xff00ff, ONLY: 0x00ff00 });

/** The halos' draw of one entities' batch, after its particles. */
export class HaloPass {
  /**
   * @param {object} batch the entities' InstancedSpriteBatch
   * @param {import('./placeMark.js').PlaceMark|null} mark its place mark, without pixel depth
   * @param {import('../vendor/pixi.min.js').Container} host where the draw goes, after the particles' draws
   * @param {boolean} [sorted=true] whether the particles stand among the entities (false: the colour draw's twin)
   */
  constructor(batch, mark, host, sorted = true) {
    this.batch = batch;
    this.mark = mark;
    this.host = host;
    host.visible = false;
    this.sorted = sorted;
    if (mark !== null) mark.haloMesh.tint = HALO_TINT.ONLY;
    /** With pixel depth: the edge pass's twin, made with the first frame that shows it. */
    this.twin = null;
    /** Whether the halos are drawn after the particles this frame. */
    this.shown = false;
  }

  /** The mesh to put after the particles: the mark's halos, or a twin of _source (null while the batch has none). */
  get mesh() {
    if (this.mark !== null) return this.mark.haloMesh;
    const source = this._source();
    if (source === null) return null;
    if (this.twin === null) {
      this.twin = new Mesh({ geometry: source.geometry, shader: source.shader, state: source.state, label: `${source.label}-halos` });
      this.twin.blendMode = source.blendMode;
      this.twin.cullable = false;
      this.twin.visible = false;
      this.twin.tint = HALO_TINT.ONLY;
    }
    return this.twin;
  }

  /** The draw that would otherwise hold the halos: the edge pass with pixel depth, the colour draw without. */
  _source() {
    return this.mark !== null || !this.sorted ? this.batch.mesh : this.batch.edgeMesh;
  }

  /**
   * Each frame, after the mark: `on` while a sorted layer shows particles and the entities draw.
   * @param {boolean} on
   */
  update(on) {
    const source = this._source();
    const mesh = source !== null ? this.mesh : null;
    const show = on && mesh !== null && source.visible;
    if (show && this.twin !== null) {
      // The batch changes its programs and geometry (setDepthFaces, its ring of geometries): the twin follows.
      if (this.twin.shader !== source.shader) this.twin.shader = source.shader;
      if (this.twin.geometry !== source.geometry) this.twin.geometry = source.geometry;
    }
    if (show && mesh.parent !== this.host) this.host.addChild(mesh);
    if (source !== null) source.tint = show ? HALO_TINT.SKIP : HALO_TINT.ALL;
    if (mesh !== null) mesh.visible = show;
    this.host.visible = show;
    this.shown = show;
  }

  /** The draws back as they were, and the twin let go of (the mark's mesh is the mark's). */
  destroy() {
    const source = this._source();
    if (source !== null && !source.destroyed) source.tint = HALO_TINT.ALL;
    if (this.mark !== null) {
      this.mark.haloMesh.visible = false;
      this.mark.haloMesh.removeFromParent();
    }
    if (this.twin !== null) {
      this.twin.removeFromParent();
      this.twin.destroy();
      this.twin = null;
    }
    this.shown = false;
  }
}
