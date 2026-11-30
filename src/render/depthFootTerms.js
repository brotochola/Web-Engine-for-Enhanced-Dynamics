/**
 * N-450: the depth foot code's terms (pixelDepth.js depthFootCode), which pre-render's emit writes in the V tile offset of
 * each decoration row that is no face (its U 0, untiled: wasm/preRenderEmit.c depth_foot_code), where the camera may draw
 * pixel depth: how far below its drawn y (world px) the painter sorts it, DEPTH_FOOT_BIAS + that · DEPTH_FOOT_UNITS rounded
 * half up, within 24 bits (the GPU reads the offset as code / 65536, exact in a float32). 0: none, the foot is the drawn
 * y. The depth programs (pixelDepth.js DEPTH_FOOT_GLSL, DEPTH_FOOT_WGSL) and N-482's face map (faceMap.js: a decoration
 * stands on that foot) add it to the instance's y. A module of their own, so faceMap.js reads them without importing
 * pixelDepth.js (which imports faceMap.js).
 */
export const DEPTH_FOOT_UNITS = 256;
export const DEPTH_FOOT_BIAS = 8388608;
export const DEPTH_FOOT_MAX = 16777215;
