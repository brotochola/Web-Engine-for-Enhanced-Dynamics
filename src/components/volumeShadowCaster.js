// VolumeShadowCaster — internal: what a ShadowCaster's setBox, addLevel and setHull make (DX-VOLUME, DX-CASTER: plan §5.5).
// A box, levels or a hull of points, in the entity's frame: it moves and turns with the entity. No second entity, no layer in
// the config, no mesh code. No class lists it: Scene pools its one column when config.lighting.maxVolumes is above 0 (the
// entities that hold a volume at once), with the layer and the volumes' share of the mesh arena, and the ShadowCaster drives
// it. Through the ShadowCaster the volume replaces the sprite's silhouette, and a later setter that casts something else
// clears it.
//
// A volume is the entity's MeshGeometry slot, with the height of each vertex where a mesh has its U, on the `volumeShadows`
// layer: sunProjected, so the GPU moves each vertex by the sun. Only the roof and the sides are drawn. A ray from a point in
// shadow up to the sun leaves the volume through one of them, so a floor face would add nothing.
//
// The entity's MeshRenderer row draws it. A class that lists MeshRenderer has that row anyway; for one that does not, the row is
// on (MeshRenderer.active) while the entity is live and holds a volume, and its other columns keep their defaults but the
// entity's alpha and visibility (GameObject writes those to it).
//
// x and y are on the floor, height in screen px. A floor seen at an angle is drawn floorScaleY as tall as it is wide: the
// shader applies it, after the turn, so a turning car rewrites no vertex (meshUvFill.vert.glsl).
//
// E-533: no instance. Its setters are statics that take the entity's index and whether its class lists MeshRenderer
// (ownMesh, as joinLayer and leaveLayer take it): ShadowCaster's statics call them, and its instances through those.

import { Component } from '../core/component.js';
import { Layer } from '../core/layer.js';
import { MeshGeometry } from '../core/meshGeometry.js';
import { convexHull3D, MAX_HULL_POINTS } from '../render/convexHull3D.js';
import { triangulateSimplePolygon } from '../render/meshTriangulate.js';
import { VOLUME_LAYER } from '../util/configDefaults.js';
import { resolveGroundScaleY } from '../util/lightRadius.js';
import { MeshRenderer, markMeshPaint } from './meshRenderer.js';
import { Transform } from './transform.js';
import { onSceneReset } from '../util/sceneReset.js';

const HEIGHT_ON_THE_FLOOR = 1e-3;

let _warnedFull = false;
/** The shape warnings given, by text: each mistake once, so a second kind still says what it is. */
const _warnedShapes = new Set();

export function resetVolumeShadowCasterWarns() {
  _warnedFull = false;
  _warnedShapes.clear();
}

function warnFull() {
  if (_warnedFull) return;
  _warnedFull = true;
  console.warn(
    'WeedJS: shadowCaster: the mesh arena has no room for this volume; raise lighting.maxVolumes (the entities that hold a ' +
      'volume at once) or lighting.maxVolumeVerts (the vertices kept for each, 16 by default)',
  );
}

function warnShape(what) {
  if (_warnedShapes.has(what)) return;
  _warnedShapes.add(what);
  console.warn(`WeedJS: shadowCaster: ${what}`);
}

/** Whether entity `i` holds a volume: its floor scale is above 0 (0 with none, and on every slot in a scene without volumes). */
export function holdsVolume(i) {
  const scale = VolumeShadowCaster.floorScaleY;
  return scale != null && scale[i] > 0;
}

const _base = new Float32Array(8);
const _top = new Float32Array(8);
let _ringA = new Float32Array(64);
let _ringB = new Float32Array(64);
let _cap = new Uint32Array(64);

/**
 * Flat x,y or {x,y}[] into `into`, grown if it must. Returns the array that holds them; its corner count is ringCount, -1 when
 * a corner is not finite.
 */
let ringCount = 0;
function readRing(points, into) {
  ringCount = 0;
  if (!points || points.length == null) return into;
  const objects = points[0] != null && typeof points[0] === 'object';
  const n = objects ? points.length | 0 : (points.length | 0) >> 1;
  if (!objects && (points.length & 1)) return into;
  const out = into.length >= n * 2 ? into : new Float32Array(n * 2);
  for (let p = 0; p < n; p++) {
    const x = objects ? +points[p].x : +points[p * 2];
    const y = objects ? +points[p].y : +points[p * 2 + 1];
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      ringCount = -1;
      return out;
    }
    out[p * 2] = x;
    out[p * 2 + 1] = y;
  }
  ringCount = n;
  return out;
}

/** Writes the mesh and joins the layer. `xy`, `heights` and `indices` are scratch this file owns or MeshGeometry's. */
function publish(i, ownMesh, scale, xy, heights, indices, vertN, indexN) {
  if (!MeshGeometry.replace(i, xy, indices, heights, vertN, indexN)) {
    // A refused mesh leaves the slot empty, and an empty slot on the layer would fill its collider.
    VolumeShadowCaster.leaveLayer(i, ownMesh);
    warnFull();
    return false;
  }
  VolumeShadowCaster.joinLayer(i, ownMesh, scale);
  return true;
}

/** The scale a setter gives entity i's volume: `floorScaleY` when it says, else the volume's, else config.camera.floorScaleY. */
function scaleFor(i, floorScaleY) {
  if (floorScaleY !== undefined) return resolveGroundScaleY(floorScaleY);
  const held = VolumeShadowCaster.floorScaleY[i];
  return held > 0 ? held : VolumeShadowCaster.defaultFloorScaleY;
}

/** How far apart, against the base's size, two corners must be to be two. */
const SAME_CORNER = 1e-6;

/**
 * Whether `top` closes on a point or on a line: a pyramid, a gabled roof. All its corners on one line, within `near`. Its
 * signed area would not do: a top that crosses itself evenly has none either, and that one is refused.
 */
function topIsFlat(top, n, near) {
  const x0 = top[0];
  const y0 = top[1];
  let far = 0;
  let fx = 0;
  let fy = 0;
  for (let p = 1; p < n; p++) {
    const dx = top[p * 2] - x0;
    const dy = top[p * 2 + 1] - y0;
    const d = dx * dx + dy * dy;
    if (d > far) {
      far = d;
      fx = dx;
      fy = dy;
    }
  }
  if (far <= near * near) return true;
  const length = Math.sqrt(far);
  for (let p = 1; p < n; p++) {
    const off = (fx * (top[p * 2 + 1] - y0) - fy * (top[p * 2] - x0)) / length;
    if (off > near || off < -near) return false;
  }
  return true;
}

/** A box's corners on the unit square, around its outline. */
const BOX_CORNERS = [-1, -1, 1, -1, 1, 1, -1, 1];

/**
 * setBox's and addBox's corners into _base and _top, or false, warned (`method` names the call): finite sizes and offsets,
 * a width, a depth and a height above 0, a topScale of 0 or more.
 */
function boxCorners(method, width, depth, height, offsetX, offsetY, topScale) {
  if (![width, depth, height, offsetX, offsetY, topScale].every(Number.isFinite)) {
    warnShape(`${method} needs finite sizes, offsets and topScale`);
    return false;
  }
  if (!(topScale >= 0)) {
    warnShape(`${method} needs a topScale of 0 or more: 0 is a pyramid`);
    return false;
  }
  const hw = width * 0.5;
  const hd = depth * 0.5;
  if (!(hw > 0) || !(hd > 0) || !(height > 0)) {
    warnShape(
      method === 'addBox'
        ? 'addBox needs a width and a depth above 0, and its top above its bottom'
        : 'setBox needs a width, a depth and a height above 0',
    );
    return false;
  }
  for (let c = 0; c < 4; c++) {
    _base[c * 2] = offsetX + BOX_CORNERS[c * 2] * hw;
    _base[c * 2 + 1] = offsetY + BOX_CORNERS[c * 2 + 1] * hd;
    _top[c * 2] = offsetX + BOX_CORNERS[c * 2] * hw * topScale;
    _top[c * 2 + 1] = offsetY + BOX_CORNERS[c * 2 + 1] * hd * topScale;
  }
  return true;
}

/**
 * One level: `base` at height `bottom`, `top` at height `height`, the roof and a quad up each side, after the volume the entity
 * holds when `keep`. A top that closes on a point or a line has no roof, and a side whose two top corners meet is one
 * triangle: no row draws nothing.
 */
function writeLevel(i, ownMesh, scale, base, top, n, bottom, height, keep) {
  let minX = base[0];
  let maxX = base[0];
  let minY = base[1];
  let maxY = base[1];
  for (let p = 1; p < n; p++) {
    minX = Math.min(minX, base[p * 2]);
    maxX = Math.max(maxX, base[p * 2]);
    minY = Math.min(minY, base[p * 2 + 1]);
    maxY = Math.max(maxY, base[p * 2 + 1]);
  }
  const near = SAME_CORNER * Math.max(maxX - minX, maxY - minY);
  const flat = topIsFlat(top, n, near);
  let capN = 0;
  if (!flat) {
    if (_cap.length < (n - 2) * 3) _cap = new Uint32Array((n - 2) * 3);
    capN = triangulateSimplePolygon(top, n, _cap, MeshGeometry.vertLimit);
    if (capN < 0) {
      warnShape('a level needs a simple outline');
      return false;
    }
  }
  // Only a volume is kept: a mesh of the entity's own MeshRenderer is replaced.
  const at = keep && holdsVolume(i) ? MeshGeometry.vertOffset[i] | 0 : -1;
  const hadV = at >= 0 ? MeshGeometry.vertCount[i] | 0 : 0;
  const ixAt = at >= 0 ? MeshGeometry.indexOffset[i] | 0 : -1;
  const hadI = ixAt >= 0 ? MeshGeometry.indexCount[i] | 0 : 0;
  const vertN = hadV + n * 2;
  const indexN = hadI + capN + n * 6;
  const xy = MeshGeometry.scratchXY(vertN * 2);
  const uv = MeshGeometry.scratchUV(vertN * 2);
  const idx = MeshGeometry.scratchIdx(indexN);
  for (let v = 0; v < hadV; v++) {
    xy[v * 2] = MeshGeometry.vertexX[at + v];
    xy[v * 2 + 1] = MeshGeometry.vertexY[at + v];
    uv[v * 2] = MeshGeometry.uvU[at + v];
    uv[v * 2 + 1] = 0;
  }
  for (let t = 0; t < hadI; t++) idx[t] = MeshGeometry.indices[ixAt + t];
  // The old spans go first: asked for a bigger one, the arena would leave each level's a hole no later volume fits.
  if (at >= 0) MeshGeometry.clearEntity(i);
  const floorRing = hadV;
  const roofRing = hadV + n;
  for (let p = 0; p < n; p++) {
    xy[(floorRing + p) * 2] = base[p * 2];
    xy[(floorRing + p) * 2 + 1] = base[p * 2 + 1];
    uv[(floorRing + p) * 2] = bottom;
    uv[(floorRing + p) * 2 + 1] = 0;
    xy[(roofRing + p) * 2] = top[p * 2];
    xy[(roofRing + p) * 2 + 1] = top[p * 2 + 1];
    uv[(roofRing + p) * 2] = height;
    uv[(roofRing + p) * 2 + 1] = 0;
  }
  let w = hadI;
  for (let t = 0; t < capN; t++) idx[w++] = roofRing + _cap[t];
  for (let p = 0; p < n; p++) {
    const q = p + 1 < n ? p + 1 : 0;
    idx[w++] = floorRing + p;
    idx[w++] = floorRing + q;
    idx[w++] = roofRing + q;
    const dx = top[q * 2] - top[p * 2];
    const dy = top[q * 2 + 1] - top[p * 2 + 1];
    if (dx * dx + dy * dy <= near * near) continue;
    idx[w++] = floorRing + p;
    idx[w++] = roofRing + q;
    idx[w++] = roofRing + p;
  }
  if (publish(i, ownMesh, scale, xy, uv, idx, vertN, w)) return true;
  // The arena refused the bigger volume (publish warned): the one the entity had is still at the start of the scratch, and
  // its spans were just freed, so it goes back, on the layer. A car that cannot add its cabin keeps its body's shadow.
  if (hadV >= 3 && MeshGeometry.replace(i, xy, hadI > 0 ? idx : null, uv, hadV, hadI)) {
    VolumeShadowCaster.joinLayer(i, ownMesh, scale);
  }
  return false;
}

export class VolumeShadowCaster extends Component {
  static ARRAY_SCHEMA = {
    floorScaleY: Float32Array, // above 0 while the entity holds a volume: that volume's floor scale; 0 without one
  };

  /** config.camera.floorScaleY, validated, on each thread: a new volume's floorScaleY. */
  static defaultFloorScaleY = 1;

  static initializeArrays(buffer, count, byteOffset = 0) {
    super.initializeArrays(buffer, count, byteOffset);
    MeshRenderer.volumeColumn = this.floorScaleY;
  }

  static clearArrays() {
    super.clearArrays();
    MeshRenderer.volumeColumn = null;
  }

  /** @returns {number} the layer's bit in a layer mask, or 0 (a scene without volumes has no such layer) */
  static layerBit() {
    const layer = Layer.get(VOLUME_LAYER);
    return layer ? Layer.bit(layer.id) : 0;
  }

  /**
   * On the layer with its floor scale, which marks the entity as holding a volume. Without a MeshRenderer of its own the
   * entity's row comes on with it, once the entity is live (the spawn turns it on after onSpawned).
   */
  static joinLayer(i, ownMesh, scale) {
    let changed = false;
    if (VolumeShadowCaster.floorScaleY[i] !== Math.fround(scale)) {
      VolumeShadowCaster.floorScaleY[i] = scale;
      changed = true;
    }
    if (!ownMesh) MeshRenderer.active[i] = Transform.active != null && Transform.active[i] === 1 ? 1 : 0;
    const bit = VolumeShadowCaster.layerBit();
    if ((MeshRenderer.layerMask[i] & bit) !== bit) {
      MeshRenderer.layerMask[i] |= bit;
      changed = true;
    }
    if (changed) markMeshPaint(i);
  }

  /** Off the layer, holding no volume: a MeshRenderer with no mesh there would fill its collider, in black. */
  static leaveLayer(i, ownMesh) {
    VolumeShadowCaster.floorScaleY[i] = 0;
    if (!ownMesh) MeshRenderer.active[i] = 0;
    const bit = VolumeShadowCaster.layerBit();
    if (!(MeshRenderer.layerMask[i] & bit)) return;
    MeshRenderer.layerMask[i] &= ~bit;
    markMeshPaint(i);
  }

  /**
   * A spawned slot of a ShadowCaster's class: no volume (the despawn freed its mesh). Without a MeshRenderer of its own, the
   * row the volume drew with goes back to its defaults (with one, MeshRenderer's own reset follows).
   */
  static resetRow(i, ownMesh) {
    if (VolumeShadowCaster.floorScaleY == null) return;
    VolumeShadowCaster.floorScaleY[i] = 0;
    if (ownMesh) return;
    MeshRenderer.active[i] = 0;
    MeshRenderer.alpha[i] = 1;
    MeshRenderer.renderVisible[i] = 1;
    if (MeshRenderer.layerMask[i] !== 0) {
      MeshRenderer.layerMask[i] = 0;
      markMeshPaint(i);
    }
  }

  /**
   * A box: entity i's volume, replacing the one it had.
   * @param {number} i the entity
   * @param {boolean} ownMesh its class lists MeshRenderer: its row is its own, on whatever the volume does
   * @param {number} width along x, the way the entity looks
   * @param {number} depth across it, on the floor
   * @param {number} height screen px
   * @param {{ offsetX?: number, offsetY?: number, topScale?: number, floorScaleY?: number }} [options] the box's centre on
   *   the entity's frame; how much smaller the roof is, about that centre
   */
  static setBox(i, ownMesh, width, depth, height, { offsetX = 0, offsetY = 0, topScale = 1, floorScaleY } = {}) {
    if (!boxCorners('setBox', width, depth, height, offsetX, offsetY, topScale)) return;
    writeLevel(i, ownMesh, scaleFor(i, floorScaleY), _base, _top, 4, 0, height, false);
  }

  /**
   * DX-ADDBOX: a box added to entity i's volume, from `bottom` up to `top`: a tower on a house, a chimney, a second wing.
   * setBox's box, kept with what the volume has (as addLevel keeps it); one the arena has no room for warns and leaves the
   * volume as it was.
   * @param {number} i the entity
   * @param {boolean} ownMesh its class lists MeshRenderer
   * @param {number} width along x
   * @param {number} depth across it, on the floor
   * @param {number} bottom height of its floor, screen px
   * @param {number} top height of its roof
   * @param {{ offsetX?: number, offsetY?: number, topScale?: number, floorScaleY?: number }} [options] as setBox's
   */
  static addBox(i, ownMesh, width, depth, bottom, top, { offsetX = 0, offsetY = 0, topScale = 1, floorScaleY } = {}) {
    if (!Number.isFinite(bottom)) {
      warnShape('addBox needs finite sizes, offsets and topScale');
      return;
    }
    if (!boxCorners('addBox', width, depth, top - bottom, offsetX, offsetY, topScale)) return;
    writeLevel(i, ownMesh, scaleFor(i, floorScaleY), _base, _top, 4, bottom, top, true);
  }

  /**
   * One more level on top of what entity i's volume has: a body, a cabin on it, a tank on a roof. Its outline need not be
   * convex. One the arena has no room for warns and leaves the volume as it was.
   * @param {number} i the entity
   * @param {boolean} ownMesh its class lists MeshRenderer
   * @param {ArrayLike<number>|Array<{x:number,y:number}>} outline on the entity's frame
   * @param {number} bottom height of the outline, screen px
   * @param {number} top height of the level's top
   * @param {ArrayLike<number>|Array<{x:number,y:number}>} [topOutline] the top, as many corners; left out, the same outline
   * @param {{ floorScaleY?: number }} [options]
   */
  static addLevel(i, ownMesh, outline, bottom, top, topOutline = outline, { floorScaleY } = {}) {
    _ringA = readRing(outline, _ringA);
    const n = ringCount;
    _ringB = readRing(topOutline, _ringB);
    if (n < 0 || ringCount < 0 || !Number.isFinite(bottom) || !Number.isFinite(top)) {
      warnShape('a level needs finite corners and heights');
      return;
    }
    if (n < 3 || ringCount !== n) {
      warnShape('a level needs at least 3 corners, as many on its top');
      return;
    }
    if (!(top > bottom)) {
      warnShape('a level needs its top above its bottom');
      return;
    }
    writeLevel(i, ownMesh, scaleFor(i, floorScaleY), _ringA, _ringB, n, bottom, top, true);
  }

  /**
   * The convex volume around points: a house from an editor. It runs once, when called. Replaces the volume entity i had.
   * @param {number} i the entity
   * @param {boolean} ownMesh its class lists MeshRenderer
   * @param {ArrayLike<number>|Array<{x:number,y:number,z:number}>} points flat x, y, z (z: height, screen px) or objects
   * @param {{ floorScaleY?: number }} [options]
   */
  static setHull(i, ownMesh, points, { floorScaleY } = {}) {
    const objects = points?.[0] != null && typeof points[0] === 'object';
    const n = objects ? points.length | 0 : (points?.length | 0) / 3 | 0;
    if (n > MAX_HULL_POINTS) {
      warnShape(`setHull takes at most ${MAX_HULL_POINTS} points`);
      return;
    }
    const x = new Float64Array(n);
    const y = new Float64Array(n);
    const z = new Float64Array(n);
    for (let p = 0; p < n; p++) {
      x[p] = objects ? +points[p].x : +points[p * 3];
      y[p] = objects ? +points[p].y : +points[p * 3 + 1];
      const h = objects ? +points[p].z : +points[p * 3 + 2];
      if (!Number.isFinite(x[p]) || !Number.isFinite(y[p]) || !Number.isFinite(h)) {
        warnShape('setHull needs finite points');
        return;
      }
      z[p] = h > 0 ? h : 0;
    }
    const triangles = convexHull3D(x, y, z, n);
    if (triangles === null) {
      warnShape('setHull needs points that enclose a volume');
      return;
    }
    const scale = scaleFor(i, floorScaleY);
    const used = new Int32Array(n).fill(-1);
    const idx = MeshGeometry.scratchIdx(triangles.length);
    let vertN = 0;
    let indexN = 0;
    for (let t = 0; t < triangles.length; t += 3) {
      const a = triangles[t];
      const b = triangles[t + 1];
      const c = triangles[t + 2];
      if (z[a] < HEIGHT_ON_THE_FLOOR && z[b] < HEIGHT_ON_THE_FLOOR && z[c] < HEIGHT_ON_THE_FLOOR) continue;
      for (let k = 0; k < 3; k++) {
        const p = triangles[t + k];
        if (used[p] < 0) used[p] = vertN++;
        idx[indexN++] = used[p];
      }
    }
    if (indexN < 3) {
      warnShape('setHull needs points that enclose a volume');
      return;
    }
    const xy = MeshGeometry.scratchXY(vertN * 2);
    const uv = MeshGeometry.scratchUV(vertN * 2);
    for (let p = 0; p < n; p++) {
      const v = used[p];
      if (v < 0) continue;
      xy[v * 2] = x[p];
      xy[v * 2 + 1] = y[p];
      uv[v * 2] = z[p];
      uv[v * 2 + 1] = 0;
    }
    publish(i, ownMesh, scale, xy, uv, idx, vertN, indexN);
  }

  /**
   * No volume: entity i casts nothing from one until it is given one again.
   * @param {number} i the entity
   * @param {boolean} ownMesh its class lists MeshRenderer
   */
  static clear(i, ownMesh) {
    if (holdsVolume(i)) MeshGeometry.clearEntity(i);
    VolumeShadowCaster.leaveLayer(i, ownMesh);
  }
}

// N-75: its views of the scene's memories go with the scene; N-666: so does its floor scale (the next scene's camera
// sets its own), and its mistakes warn again.
onSceneReset(() => {
  VolumeShadowCaster.clearArrays();
  VolumeShadowCaster.defaultFloorScaleY = 1;
  resetVolumeShadowCasterWarns();
});
