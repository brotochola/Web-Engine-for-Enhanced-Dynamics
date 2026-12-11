// What one emit changes of its preset: emitPreset's arguments and ParticleEmitter's with* overrides, left here for the next
// emit on this thread, which reads them and clears them. They go through typed arrays because a double passed to a call
// TurboFan does not inline is boxed (E-85).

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
export const ARG_VZ = 6; // the overrides, from here on
export const ARG_FLIP_X = 7;
export const ARG_FLIP_Y = 8;
export const ARG_SCALE_FACTOR = 9;
export const ARG_ALPHA_FACTOR = 10;
export const ARG_SPEED_FACTOR = 11;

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
