import { RELIEF_STRENGTH, maskTwinTexels, opaqueMask } from '../../src/render/spriteMaps.js';

/**
 * A frame's twin texels from its colour (maskTwinTexels takes its opaque pixels): its colour, its maps (either may be null), and the twin texels for its rectangle.
 * @param {{ color: Uint8ClampedArray, height: Uint8ClampedArray|null, normal: Uint8ClampedArray|null,
 *   relief?: Uint8ClampedArray|null, w: number, h: number, maxHeight?: number, strength?: number, reliefStrength?: number,
 *   heightScale?: number }} frame
 * @returns {Uint8ClampedArray|null} null when the frame has no map
 */
export function frameTwinTexels({
  color, height, normal, relief = null, w, h, maxHeight = 0, strength = 1, reliefStrength = RELIEF_STRENGTH, heightScale = 1,
}) {
  if (height === null && normal === null && relief === null) return null;
  return maskTwinTexels({ opaque: opaqueMask(color, w, h), height, normal, relief, w, h, maxHeight, strength, reliefStrength, heightScale });
}
