// A rectangle of a shared picture goes up on WebGPU at its own place. uploadSharedImage gave writeTexture the
// rectangle's x and y in the copy's size, where WebGPU ignores them, so every rectangle went up at (0, 0): lpcBlast on
// WebGPU drew each explosion's scorch at the world's top left. The stand-in queue below copies as WebGPU does
// (destination origin, layout offset and bytesPerRow, size width and height) into a picture in memory.
import test from 'node:test';
import assert from 'node:assert/strict';

import { uploadSharedImage } from '../../src/render/sharedTextureUpload.js';

function gpuStandIn(width, height, bpp) {
  const texture = { pixels: new Uint8Array(width * height * bpp) };
  const device = {
    queue: {
      writeTexture(dest, data, layout, size) {
        assert.equal(dest.texture, texture, 'the picture written is the one given');
        const ox = (dest.origin && dest.origin.x) || 0;
        const oy = (dest.origin && dest.origin.y) || 0;
        const offset = layout.offset || 0;
        for (let row = 0; row < size.height; row++) {
          const src = offset + row * layout.bytesPerRow;
          const dst = ((oy + row) * width + ox) * bpp;
          texture.pixels.set(data.subarray(src, src + size.width * bpp), dst);
        }
      },
    },
  };
  return { texture, device };
}

function picture(width, height, bpp) {
  const bytes = new Uint8Array(new SharedArrayBuffer(width * height * bpp));
  for (let i = 0; i < bytes.length; i++) bytes[i] = 1 + (i * 7) % 251;
  return bytes;
}

function expectRect(pixels, bytes, width, height, bpp, rect) {
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inside = x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h;
      for (let c = 0; c < bpp; c++) {
        const at = (y * width + x) * bpp + c;
        assert.equal(pixels[at], inside ? bytes[at] : 0, `texel ${x},${y} channel ${c} ${inside ? 'copied' : 'untouched'}`);
      }
    }
  }
}

test('a rectangle away from the corner goes up at its own place (rows packed to 256 bytes)', () => {
  for (const [format, bpp] of [['r8unorm', 1], ['rgba8unorm', 4]]) {
    const width = 40;
    const height = 24;
    const bytes = picture(width, height, bpp);
    const rect = { x: 13, y: 9, w: 11, h: 7 };
    const { texture, device } = gpuStandIn(width, height, bpp);
    uploadSharedImage({ useWebGpu: true, device, gpuTexture: texture, bytes, width, height, format, rect });
    expectRect(texture.pixels, bytes, width, height, bpp, rect);
  }
});

test('whole rows below the top go up at their own rows (rows already 256 bytes, no packing)', () => {
  const width = 256;
  const height = 12;
  const bytes = picture(width, height, 1);
  const rect = { x: 0, y: 5, w: width, h: 4 };
  const { texture, device } = gpuStandIn(width, height, 1);
  uploadSharedImage({ useWebGpu: true, device, gpuTexture: texture, bytes, width, height, format: 'r8unorm', rect });
  expectRect(texture.pixels, bytes, width, height, 1, rect);
});
