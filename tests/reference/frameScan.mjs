// The atlas's frame scans in JavaScript, as buildBigAtlas ran them until the kernel took their place (E-605,
// wasm/atlasFrameScan.c): the reference tests/node/atlasFrameScan.test.js checks scanFrames against, and the bench's other
// side. A baked atlas from before H-EDGE is still read with frameBase.js's three; the engine does not use the trim.

import { frameAlphaKinds, frameSolidRect, frameSolidTexels } from '../../src/render/frameBase.js';
import { hashTexels, insideRegion, texelWords } from '../../src/core/atlas/atlasDedup.js';

/** The visible part of a frame (alpha above the threshold) in an image's pixels, from the frame's corner, or null. */
export function getTrimBoundsInPixels(pixels, fx, fy, width, height, alphaThreshold = 0) {
  const data = pixels.data;
  const iw = pixels.width;
  const ox = fx - pixels.x;
  const oy = fy - pixels.y;
  const x0 = Math.max(0, -ox);
  const y0 = Math.max(0, -oy);
  const x1 = Math.min(width, iw - ox);
  const y1 = Math.min(height, pixels.height - oy);
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = y0; y < y1; y++) {
    const row = ((oy + y) * iw + ox) * 4 + 3;
    for (let x = x0; x < x1; x++) {
      if (data[row + x * 4] > alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0 || maxY < 0) return null;
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/** scanFrames (src/core/atlas/frameScan.js) for frames on whole pixels and a threshold of 0 or more. */
export function scanFramesReference(pixels, frames, threshold) {
  const words = texelWords(pixels);
  return frames.map((f) => {
    const trim = getTrimBoundsInPixels(pixels, f.x, f.y, f.w, f.h, threshold);
    const cut = trim !== null && (trim.width < f.w || trim.height < f.h);
    const part = cut ? [f.x + trim.x, f.y + trim.y, trim.width, trim.height] : [f.x, f.y, f.w, f.h];
    const [x, y, w, h] = part;
    return {
      trim,
      kinds: frameAlphaKinds(pixels, ...part),
      solidTexels: frameSolidTexels(pixels, ...part),
      solidRect: frameSolidRect(pixels, ...part) ?? undefined,
      hash: w > 0 && h > 0 && insideRegion(pixels, ...part) ? hashTexels(words, pixels.width, x - pixels.x, y - pixels.y, w, h) : 0,
    };
  });
}
