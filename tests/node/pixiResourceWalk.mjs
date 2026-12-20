// Resource lifetime checks over real objects (spriteBatchRelease.test.js, layerBatchRelease.test.js): the Pixi objects a
// batch's fields reach, and whether each was destroyed.
import assert from 'node:assert/strict';

import {
  BindGroup, Buffer, Container, Geometry, GlProgram, GpuProgram, Shader, State, TextureSource, UniformGroup,
} from '../../src/vendor/pixi.min.js';

/**
 * The Pixi objects `root`'s fields reach (buffers, texture sources, geometries, shaders, containers), not through
 * `stops` (what the batch was given) nor another instance of `Owner` (an owner's batch).
 * @param {object} root
 * @param {Iterable<object>} stops
 * @param {Function|null} [Owner]
 */
export function pixiObjects(root, stops, Owner = null) {
  const found = new Set();
  const seen = new Set(stops);
  const stack = [root];
  while (stack.length > 0) {
    const o = stack.pop();
    if (o === null || typeof o !== 'object' || seen.has(o)) continue;
    seen.add(o);
    if (ArrayBuffer.isView(o) || o instanceof ArrayBuffer || o instanceof SharedArrayBuffer || o instanceof WebAssembly.Memory) continue;
    if (o !== root && Owner !== null && o instanceof Owner) continue;
    if (o instanceof Buffer || o instanceof TextureSource) {
      found.add(o);
    } else if (o instanceof Geometry) {
      found.add(o);
      stack.push(...o.buffers);
    } else if (o instanceof Shader) {
      found.add(o);
      stack.push(...Object.values(o.resources ?? {}));
    } else if (o instanceof Container) {
      found.add(o);
      stack.push(...o.children);
      if (o.geometry) stack.push(o.geometry);
      if (o.shader) stack.push(o.shader);
    } else if (!('_events' in o) && !NOT_A_PART.some((C) => o instanceof C)) {
      if (o instanceof Map || o instanceof Set) stack.push(...o.values());
      else stack.push(...Object.values(o));
    }
  }
  return found;
}

/**
 * Pixi's objects that hold no GPU resource of a batch's: states, uniform groups, programs, bind groups and every event
 * emitter not handled above (a style, a texture; walking their listeners would reach other batches' resources).
 */
const NOT_A_PART = [State, UniformGroup, GlProgram, GpuProgram, BindGroup];

/** Whether `o` (one of pixiObjects') was destroyed. */
export function destroyed(o) {
  if (o instanceof Geometry) return o.buffers === null;
  if (o instanceof Shader) return o._destroyed === true;
  return o.destroyed === true;
}

function name(o) {
  return `${o.constructor.name} ${o.label ?? o.descriptor?.label ?? ''}`.trim();
}

export function assertAllDestroyed(set, what) {
  const left = [...set].filter((o) => !destroyed(o)).map(name);
  assert.deepEqual(left, [], `${what}: every GPU resource it made let go of`);
}

export function assertNoneDestroyed(set, what) {
  const gone = [...set].filter(destroyed).map(name);
  assert.deepEqual(gone, [], `${what}: kept`);
}
