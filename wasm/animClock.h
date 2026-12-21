/* The animation clock, as src/util/animationClock.js counts it (the emit's frames, preRenderEmit.c; the logic worker's
   scans, animScan.c). Its includer defines INLINE. */
#include <stdint.h>

/* DX-GPUANIM (docs/internal/GPU_ANIMATION_PLAN.md): every sprite animation's frame comes from a clock, as
   src/util/animationClock.js counts it, float for float. A sprite plays from its anchor: SpriteRenderer.animationStart
   (the sim ms its animation started, 30 bits; its frozen frames when the rate is 0) and animationRate (frames a ms, an
   f16 as the GPU record will hold it). Its frame is the frames run since the start, wrapped when it loops, held on its
   last when it plays once. Nothing advances per frame, and the emit only reads the anchor: the logic side's setters keep
   it (a new animation restarts it, a rate change of 1/64 or more re-anchors it where it is). Keeping the anchor here
   instead cost the emit 9 to 14 % on Predator's mix, even on frames whose anchors all stood. */
#define CLOCK_MASK 0x3fffffffu
#define CLOCK_UNITS_MAX 1073741824.0f
/* A start up to this many ms ahead of the frame's clock has run nothing (animationClock.js CLOCK_AHEAD_MS). */
#define CLOCK_AHEAD_MS 0x10000u

/* The frames an anchor has run at `now`; its frozen frames at rate 0 (or a rate written by hand that is no positive
   number) (animationClock.js clockUnits). */
INLINE uint32_t clock_units(uint32_t now, uint32_t start, float rate) {
  if (!(rate > 0.0f)) return start;
  const uint32_t ran = (now - start) & CLOCK_MASK;
  const float u = (float)(ran > CLOCK_MASK - CLOCK_AHEAD_MS ? 0u : ran) * rate;
  return u < CLOCK_UNITS_MAX ? (uint32_t)u : (uint32_t)CLOCK_UNITS_MAX;
}
