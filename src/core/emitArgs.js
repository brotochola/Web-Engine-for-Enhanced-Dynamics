// What one emit changes of its preset: emitPreset's arguments, then the overrides of a with* chain (ParticleEmitter.withVz
// and the rest), left here for the emit, which reads them and clears them. They go through typed arrays because a double
// passed to a call TurboFan does not inline is boxed (E-85).

import { GPU_FRAME_MS } from '../util/gpuParticleLayout.js';

/** px/s times it is px a frame of the recipe's: withVz's vz is converted once, when its chain's emit takes it. */
const PER_FRAME = GPU_FRAME_MS / 1000;

/** A Float64Array on a SharedArrayBuffer where there is one: TurboFan gives its elements an immediate address (E-473). */
export function scratch64(length) {
  return new Float64Array(new (typeof SharedArrayBuffer === 'function' ? SharedArrayBuffer : ArrayBuffer)(length * 8));
}

/** NaN is "not given" (the preset's value stands); the factors are 1 when not given. */
export const EMIT_ARGS = scratch64(12);
export const ARG_X = 0;
export const ARG_Y = 1;
export const ARG_Z = 2;
export const ARG_COUNT = 3;
export const ARG_DIR_X = 4;
export const ARG_DIR_Y = 5;
export const ARG_VZ = 6; // the overrides, from here on: only a chain's emit has any (takeChain); vz in px a frame
export const ARG_FLIP_X = 7;
export const ARG_FLIP_Y = 8;
export const ARG_SCALE_FACTOR = 9;
export const ARG_ALPHA_FACTOR = 10;
export const ARG_SPEED_FACTOR = 11;

/**
 * A with* chain's overrides, as its calls give them, until its emit takes them (takeChain). A with* on ParticleEmitter
 * starts a chain: it clears them first (CHAIN_CLEAR), so a chain whose emit a branch skipped leaves nothing to the next
 * one; an emit that is not a chain's never reads them.
 */
export const CHAIN_ARGS = scratch64(6);
export const CHAIN_VZ = 0; // px/s, as withVz takes it
export const CHAIN_FLIP_X = 1;
export const CHAIN_FLIP_Y = 2;
export const CHAIN_SCALE_FACTOR = 3;
export const CHAIN_ALPHA_FACTOR = 4;
export const CHAIN_SPEED_FACTOR = 5;
/** CHAIN_ARGS with nothing given. */
export const CHAIN_CLEAR = new Float64Array([NaN, NaN, NaN, 1, 1, 1]);

export function clearEmitArgs() {
  const a = EMIT_ARGS;
  a[ARG_X] = NaN;
  a[ARG_Y] = NaN;
  a[ARG_Z] = NaN;
  a[ARG_DIR_X] = NaN;
  a[ARG_DIR_Y] = NaN;
  a[ARG_COUNT] = NaN;
  a[ARG_VZ] = NaN;
  a[ARG_FLIP_X] = NaN;
  a[ARG_FLIP_Y] = NaN;
  a[ARG_SCALE_FACTOR] = 1;
  a[ARG_ALPHA_FACTOR] = 1;
  a[ARG_SPEED_FACTOR] = 1;
}
clearEmitArgs();
CHAIN_ARGS.set(CHAIN_CLEAR);

/** A chain's emit: its overrides become this emit's, and the chain is spent. */
export function takeChain() {
  const a = EMIT_ARGS;
  const c = CHAIN_ARGS;
  a[ARG_VZ] = c[CHAIN_VZ] * PER_FRAME;
  a[ARG_FLIP_X] = c[CHAIN_FLIP_X];
  a[ARG_FLIP_Y] = c[CHAIN_FLIP_Y];
  a[ARG_SCALE_FACTOR] = c[CHAIN_SCALE_FACTOR];
  a[ARG_ALPHA_FACTOR] = c[CHAIN_ALPHA_FACTOR];
  a[ARG_SPEED_FACTOR] = c[CHAIN_SPEED_FACTOR];
  c.set(CHAIN_CLEAR);
}
