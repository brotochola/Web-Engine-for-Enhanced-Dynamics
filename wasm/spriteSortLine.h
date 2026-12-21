/* The Y-sort line's arithmetic (pre-render's _storeEntitySortY; src/util/sortIndexByKey.js spriteSortFootY and
   spriteYSortKey), shared by the sprite collect (wasm/preRenderCollect.c, MODE_SORT_Y) and the children's placement
   (wasm/childPlace.c, WS-7), so a row either writes gets the key the other would. In doubles, as the JavaScript. */
#ifndef WEED_SPRITE_SORT_LINE_H
#define WEED_SPRITE_SORT_LINE_H
#include <stdint.h>

/* Math.round: the nearest integer, halves toward +Infinity, -0 for [-0.5, -0]. */
static inline __attribute__((always_inline)) double js_round(double v) {
  double r = __builtin_floor(v);
  if (v - r >= 0.5) r += 1.0;
  if (r == 0.0 && v < 0.0) r = -0.0;
  return r;
}

/* spriteSortFootY for sprite i that is not feet-anchored, its frame w by h px: the lower edge of its picture under the
   rotation it is drawn with (the pose's, rc and rs, unless it does not inherit it: its own facing). */
static inline __attribute__((always_inline)) double sprite_foot_y(const float *anchorX, const float *anchorY,
                                                                  const float *scaleX, const float *scaleY,
                                                                  const uint8_t *inherit, const float *faceC,
                                                                  const float *faceS, uint32_t i, double poseY,
                                                                  double rc, double rs, double w, double h) {
  const double ax = anchorX[i];
  const double ay = anchorY[i];
  const double sy = scaleY[i];
  const double ox = (0.5 - ax) * w * (double)scaleX[i];
  const double oy = sy < 0 ? -ay * h * sy : (1 - ay) * h * sy;
  if (inherit && !inherit[i]) {
    rc = faceC[i];
    rs = faceS[i];
  }
  return poseY + ox * rs + oy * rc;
}

#endif
