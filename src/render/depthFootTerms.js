/**
 * N-450: the depth foot code's terms, which pre-render's emit writes in the V tile offset of each decoration row
 * that is no face (its U 0, untiled: wasm/preRenderEmit.c depth_foot_code), where the camera may draw
 * pixel depth: how far below its drawn y (world px) the painter sorts it, DEPTH_FOOT_BIAS + that · DEPTH_FOOT_UNITS rounded
 * half up, within 24 bits (the GPU reads the offset as code / 65536, exact in a float32, and the code as it is: N-698,
 * every foot at or below its y is 2^23 and up, where + 0.5 would round an odd code one up). 0: none, the foot is the drawn
 * y. The depth programs (pixelDepth.js DEPTH_FOOT_GLSL, DEPTH_FOOT_WGSL) and N-482's face map (faceMap.js: a decoration
 * stands on that foot) add it to the instance's y. A module of their own, so faceMap.js reads them without importing
 * pixelDepth.js (which imports faceMap.js).
 */
export const DEPTH_FOOT_UNITS = 256;
export const DEPTH_FOOT_BIAS = 8388608;

/**
 * Pixel depth's painter step: the tie between sprites on one floor place (pixelDepth.js DEPTH_FORMULA), an instance's
 * low bits, so a later instance draws in front. The steps and the expressions the depth programs write for it live here,
 * so spriteIndexed.js (which pixelDepth.js imports) finds them in a piece program and gives a piece root's layers their
 * root's step (N-656).
 */
export const PIXEL_DEPTH_PAINTER_STEPS = 128;
export const PAINTER_STEP_GLSL = `float(gl_InstanceID & ${PIXEL_DEPTH_PAINTER_STEPS - 1})`;
export const PAINTER_STEP_WGSL = `f32(weedInstance & ${PIXEL_DEPTH_PAINTER_STEPS - 1}u)`;
