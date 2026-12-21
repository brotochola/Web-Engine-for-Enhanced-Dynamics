/* WS-9: wasm/bakeLoops.c with its inside loops in scalar code beside the shipped ones, for the kernel's A/B
   (tests/bench/bakeLoopsMicrobench.mjs --mode kernel). The scalar loops are the JavaScript's, a pixel at a time. */
#include "../bakeLoops.c"

__attribute__((export_name("bake_fix_outline_scalar")))
uint32_t bake_fix_outline_scalar(uint32_t heightByte, uint32_t srcByte, uint32_t opaqueByte, int32_t w, int32_t h,
                                 double step) {
  float *height = AT(float, heightByte);
  float *src = AT(float, srcByte);
  const uint8_t *opaque = AT(const uint8_t, opaqueByte);
  if (w <= 0 || h <= 0) return 0;
  __builtin_memcpy(src, height, (uint32_t)w * (uint32_t)h * 4u);
  uint32_t raised = outline_border(height, src, opaque, w, h, step);
  if (w < 3 || h < 3) return raised;
  for (int32_t y = 1; y < h - 1; y++) {
    for (int32_t p = y * w + 1, end = y * w + w - 1; p < end; p++) {
      if (opaque[p]) raised += outline_inside(height, src, opaque, w, p, step);
    }
  }
  return raised;
}

__attribute__((export_name("bake_normals_from_height_scalar")))
void bake_normals_from_height_scalar(uint32_t heightByte, uint32_t opaqueByte, uint32_t outByte, int32_t w, int32_t h,
                                     double strength) {
  const float *height = AT(const float, heightByte);
  const uint8_t *opaque = AT(const uint8_t, opaqueByte);
  float *out = AT(float, outByte);
  if (w <= 0 || h <= 0) return;
  for (int32_t x = 0; x < w; x++) normal_at(height, opaque, w, h, x, 0, strength, out);
  if (h > 1) for (int32_t x = 0; x < w; x++) normal_at(height, opaque, w, h, x, h - 1, strength, out);
  for (int32_t y = 1; y < h - 1; y++) {
    normal_at(height, opaque, w, h, 0, y, strength, out);
    if (w > 1) normal_at(height, opaque, w, h, w - 1, y, strength, out);
  }
  if (w < 3 || h < 3) return;
  for (int32_t y = 1; y < h - 1; y++) {
    for (int32_t p = y * w + 1, end = y * w + w - 1; p < end; p++) normal_inside(height, opaque, w, p, strength, out);
  }
}
