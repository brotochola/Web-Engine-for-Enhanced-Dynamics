// decorationZoom.js - How far the camera's zoom fades the decorations. Pre-render draws them with this alpha, and at 0 it
// draws none, so the particle worker does not sway them (E-645): one rule for both.

/**
 * @param {number} zoom the drawn camera's
 * @param {number} fadeStart preRender.startFadingDecorationsAtZoom: from here up they are whole
 * @param {number} hide preRender.hideDecorationsAtZoom: from here down there is none
 * @returns {number} 0 to 1
 */
export function decorationZoomAlpha(zoom, fadeStart, hide) {
  if (zoom >= fadeStart) return 1;
  if (zoom <= hide) return 0;
  return (zoom - hide) / (fadeStart - hide);
}
