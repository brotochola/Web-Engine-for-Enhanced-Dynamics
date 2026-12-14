// The recipe's units in the API's (F10). An emit's config is in px/s, px/s², radians and rad/s; the recipe a test reads
// back counts in frames of GPU_FRAME_MS and turns in degrees no more. A test that means a speed of 2 px a frame, a gravity
// of 0.15 px a frame², an angle of 45 degrees or a spin of 0.36 degrees a ms writes `2 * PX_S`, `0.15 * PX_S2`, `45 * DEG`,
// `0.36 * DEG_MS`, and its rows are those it wrote in those units (to the doubles' last bit, then the halves').
import { GPU_FRAME_MS } from '../../src/util/gpuParticleLayout.js';

/** A px a frame, in px/s. */
export const PX_S = 1000 / GPU_FRAME_MS;
/** A px a frame², in px/s². */
export const PX_S2 = PX_S * PX_S;
/** A degree, in radians. */
export const DEG = Math.PI / 180;
/** A degree a ms, in rad/s. */
export const DEG_MS = DEG * 1000;
