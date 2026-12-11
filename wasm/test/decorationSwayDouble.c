/* The decoration sway in double, a test module (N-303): the JS's arithmetic operation for operation (wasm/
   decorationSway.c's header, included here with the float32 sways the engine ships). The oracle those are compared
   with: the same arguments, the same column table, cache and trig list (tests/node/decorationSwayF32.test.js,
   tests/node/decorationSwayWasm.test.js). */
#include "../decorationSway.c"

__attribute__((export_name("sway_decorations")))
uint32_t sway_decorations(uint32_t table, uint32_t count, uint32_t k, double deltaTime) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  /* Every pointer is read once: the stores below may alias the table as far as the compiler knows. */
  const uint16_t *snapshot = PTR(const uint16_t, T_SNAPSHOT);
  const uint8_t *active = PTR(const uint8_t, T_ACTIVE);
  const uint16_t *parent16 = PTR(const uint16_t, T_PARENT);
  const uint32_t *parent32 = PTR(const uint32_t, T_PARENT);
  const int wide = t[T_PARENT_WIDE] != 0;
  const uint32_t noParent = t[T_NO_PARENT];
  const uint8_t *onScreen = PTR(const uint8_t, T_ON_SCREEN);
  uint8_t *sway = PTR(uint8_t, T_SWAY);
  const float *amplitude = PTR(const float, T_AMPLITUDE);
  const float *frequency = PTR(const float, T_FREQUENCY);
  float *phase = PTR(float, T_PHASE);
  float *rotC = PTR(float, T_ROT_C);
  float *rotS = PTR(float, T_ROT_S);
  const float *baseRotC = PTR(const float, T_BASE_ROT_C);
  const float *baseRotS = PTR(const float, T_BASE_ROT_S);
  const float *phaseSin = PTR(const float, T_PHASE_SIN);
  const float *phaseCos = PTR(const float, T_PHASE_COS);
  const float *bucketSin = PTR(const float, T_BUCKET_SIN);
  const float *bucketCos = PTR(const float, T_BUCKET_COS);
  uint16_t *bucketOf = PTR(uint16_t, T_BUCKET_OF);
  float *bucketFreq = PTR(float, T_BUCKET_FREQ);
  uint16_t *list = PTR(uint16_t, T_LIST);
  const uint32_t cap = t[T_LIST_CAP];
  uint32_t *trig = PTR(uint32_t, T_TRIG);
  double *trigValue = PTR(double, T_TRIG_VALUE);

  /* bucketFromSwayFrequency's step and last bucket, advanceImpulsePhase's deltaTimeMs * SWAY_ANGLE_PER_MS:
     the same operations on the same values as in each call. */
  const double step = 2.0 / (double)(k - 1);
  const double last = (double)(k - 1);
  const double dtAngle = deltaTime * SWAY_ANGLE_PER_MS;
  uint32_t nTrig = 0;

  for (uint32_t begin = 0; begin < count; begin += cap) {
    const uint32_t end = count - begin > cap ? begin + cap : count;
    const uint32_t n = wide
      ? let_through(snapshot, begin, end, active, parent16, parent32, 1, noParent, onScreen, sway, list)
      : let_through(snapshot, begin, end, active, parent16, parent32, 0, noParent, onScreen, sway, list);
    for (uint32_t e = 0; e < n; e++) {
      const uint32_t i = list[e];
      const uint32_t mode = sway[i];
      double delta = 0.0;
      if (mode == SWAY_LOOP || mode == SWAY_LOOP_SKEW) {
        const float f = frequency[i];
        double sa;
        double ca;
        if (bucketFreq[i] != f) {
          /* A miss: bucketFromSwayFrequency(f, k), whose bucket is an integer in [0, k - 1], -0 or (for a
             NaN f) NaN. bucketSin[NaN] is undefined in the JS, which makes the angle NaN. */
          const double x = ((double)f - 1.0) / step;
          double b = __builtin_ceil(x);
          if (b - 0.5 > x) b -= 1.0;
          if (b < 0.0) b = 0.0;
          if (b > last) b = last;
          const uint32_t bi = b == b ? (uint32_t)b : 0u;
          bucketOf[i] = (uint16_t)bi; /* ToUint16: NaN and -0 store 0, a bucket past 65535 wraps */
          bucketFreq[i] = f;
          if (b == b) {
            sa = bucketSin[bi];
            ca = bucketCos[bi];
          } else {
            sa = b;
            ca = b;
          }
        } else {
          /* A hit. The JS resets bucketFreq to -1 when k changes but keeps bucketOf, so a frequency of -1
             hits a bucket of the old grid, which past the new one is undefined (NaN) in the JS. */
          const uint32_t bi = bucketOf[i];
          if (bi < k) {
            sa = bucketSin[bi];
            ca = bucketCos[bi];
          } else {
            sa = __builtin_nan("");
            ca = sa;
          }
        }
        delta = (sa * (double)phaseCos[i] + ca * (double)phaseSin[i]) * (double)amplitude[i];
        if (mode == SWAY_LOOP_SKEW) {
          rotC[i] = SWAY_SKEW_C;
          rotS[i] = (float)delta;
          continue;
        }
      } else if (mode == SWAY_IMPULSE) {
        /* advanceImpulsePhase, then the JS's test against IMPULSE_DONE (which a phase of -1 also meets). */
        const double next = (double)phase[i] + dtAngle * (double)frequency[i];
        if (next >= JS_PI || next == IMPULSE_DONE) {
          sway[i] = SWAY_OFF;
          phase[i] = 0.0f;
          rotC[i] = baseRotC[i];
          rotS[i] = baseRotS[i];
          continue;
        }
        phase[i] = (float)next;
        if (next != 0.0 && next - next == 0.0) {
          trig[nTrig] = i | TRIG_IMPULSE;
          trigValue[nTrig] = next;
          nTrig++;
          continue;
        }
        /* Math.sin of +-0 is that zero, of NaN or -Infinity NaN. */
        delta = (next == 0.0 ? next : next - next) * (double)amplitude[i];
      }
      if (delta != 0.0) {
        const double ad = delta < 0.0 ? -delta : delta;
        double dc;
        double ds;
        if (ad < SMALL_ANGLE) {
          dc = 1.0;
          ds = delta;
        } else if (ad - ad == 0.0) {
          trig[nTrig] = i;
          trigValue[nTrig] = delta;
          nTrig++;
          continue;
        } else {
          /* Math.cos and Math.sin of NaN or +-Infinity are NaN. */
          dc = delta - delta;
          ds = dc;
        }
        const double bc = baseRotC[i];
        const double bs = baseRotS[i];
        rotC[i] = (float)(bc * dc - bs * ds);
        rotS[i] = (float)(bs * dc + bc * ds);
      } else {
        rotC[i] = baseRotC[i];
        rotS[i] = baseRotS[i];
      }
    }
  }
  return nTrig;
}

/* sway_decorations on a u32 snapshot and list. */
__attribute__((export_name("sway_decorations_u32")))
uint32_t sway_decorations_u32(uint32_t table, uint32_t count, uint32_t k, double deltaTime) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  /* Every pointer is read once: the stores below may alias the table as far as the compiler knows. */
  const uint32_t *snapshot = PTR(const uint32_t, T_SNAPSHOT);
  const uint8_t *active = PTR(const uint8_t, T_ACTIVE);
  const uint16_t *parent16 = PTR(const uint16_t, T_PARENT);
  const uint32_t *parent32 = PTR(const uint32_t, T_PARENT);
  const int wide = t[T_PARENT_WIDE] != 0;
  const uint32_t noParent = t[T_NO_PARENT];
  const uint8_t *onScreen = PTR(const uint8_t, T_ON_SCREEN);
  uint8_t *sway = PTR(uint8_t, T_SWAY);
  const float *amplitude = PTR(const float, T_AMPLITUDE);
  const float *frequency = PTR(const float, T_FREQUENCY);
  float *phase = PTR(float, T_PHASE);
  float *rotC = PTR(float, T_ROT_C);
  float *rotS = PTR(float, T_ROT_S);
  const float *baseRotC = PTR(const float, T_BASE_ROT_C);
  const float *baseRotS = PTR(const float, T_BASE_ROT_S);
  const float *phaseSin = PTR(const float, T_PHASE_SIN);
  const float *phaseCos = PTR(const float, T_PHASE_COS);
  const float *bucketSin = PTR(const float, T_BUCKET_SIN);
  const float *bucketCos = PTR(const float, T_BUCKET_COS);
  uint16_t *bucketOf = PTR(uint16_t, T_BUCKET_OF);
  float *bucketFreq = PTR(float, T_BUCKET_FREQ);
  uint32_t *list = PTR(uint32_t, T_LIST);
  const uint32_t cap = t[T_LIST_CAP];
  uint32_t *trig = PTR(uint32_t, T_TRIG);
  double *trigValue = PTR(double, T_TRIG_VALUE);

  /* bucketFromSwayFrequency's step and last bucket, advanceImpulsePhase's deltaTimeMs * SWAY_ANGLE_PER_MS:
     the same operations on the same values as in each call. */
  const double step = 2.0 / (double)(k - 1);
  const double last = (double)(k - 1);
  const double dtAngle = deltaTime * SWAY_ANGLE_PER_MS;
  uint32_t nTrig = 0;

  for (uint32_t begin = 0; begin < count; begin += cap) {
    const uint32_t end = count - begin > cap ? begin + cap : count;
    const uint32_t n = wide
      ? let_through_u32(snapshot, begin, end, active, parent16, parent32, 1, noParent, onScreen, sway, list)
      : let_through_u32(snapshot, begin, end, active, parent16, parent32, 0, noParent, onScreen, sway, list);
    for (uint32_t e = 0; e < n; e++) {
      const uint32_t i = list[e];
      const uint32_t mode = sway[i];
      double delta = 0.0;
      if (mode == SWAY_LOOP || mode == SWAY_LOOP_SKEW) {
        const float f = frequency[i];
        double sa;
        double ca;
        if (bucketFreq[i] != f) {
          /* A miss: bucketFromSwayFrequency(f, k), whose bucket is an integer in [0, k - 1], -0 or (for a
             NaN f) NaN. bucketSin[NaN] is undefined in the JS, which makes the angle NaN. */
          const double x = ((double)f - 1.0) / step;
          double b = __builtin_ceil(x);
          if (b - 0.5 > x) b -= 1.0;
          if (b < 0.0) b = 0.0;
          if (b > last) b = last;
          const uint32_t bi = b == b ? (uint32_t)b : 0u;
          bucketOf[i] = (uint16_t)bi; /* ToUint16: NaN and -0 store 0, a bucket past 65535 wraps */
          bucketFreq[i] = f;
          if (b == b) {
            sa = bucketSin[bi];
            ca = bucketCos[bi];
          } else {
            sa = b;
            ca = b;
          }
        } else {
          /* A hit. The JS resets bucketFreq to -1 when k changes but keeps bucketOf, so a frequency of -1
             hits a bucket of the old grid, which past the new one is undefined (NaN) in the JS. */
          const uint32_t bi = bucketOf[i];
          if (bi < k) {
            sa = bucketSin[bi];
            ca = bucketCos[bi];
          } else {
            sa = __builtin_nan("");
            ca = sa;
          }
        }
        delta = (sa * (double)phaseCos[i] + ca * (double)phaseSin[i]) * (double)amplitude[i];
        if (mode == SWAY_LOOP_SKEW) {
          rotC[i] = SWAY_SKEW_C;
          rotS[i] = (float)delta;
          continue;
        }
      } else if (mode == SWAY_IMPULSE) {
        /* advanceImpulsePhase, then the JS's test against IMPULSE_DONE (which a phase of -1 also meets). */
        const double next = (double)phase[i] + dtAngle * (double)frequency[i];
        if (next >= JS_PI || next == IMPULSE_DONE) {
          sway[i] = SWAY_OFF;
          phase[i] = 0.0f;
          rotC[i] = baseRotC[i];
          rotS[i] = baseRotS[i];
          continue;
        }
        phase[i] = (float)next;
        if (next != 0.0 && next - next == 0.0) {
          trig[nTrig] = i | TRIG_IMPULSE_U32;
          trigValue[nTrig] = next;
          nTrig++;
          continue;
        }
        /* Math.sin of +-0 is that zero, of NaN or -Infinity NaN. */
        delta = (next == 0.0 ? next : next - next) * (double)amplitude[i];
      }
      if (delta != 0.0) {
        const double ad = delta < 0.0 ? -delta : delta;
        double dc;
        double ds;
        if (ad < SMALL_ANGLE) {
          dc = 1.0;
          ds = delta;
        } else if (ad - ad == 0.0) {
          trig[nTrig] = i;
          trigValue[nTrig] = delta;
          nTrig++;
          continue;
        } else {
          /* Math.cos and Math.sin of NaN or +-Infinity are NaN. */
          dc = delta - delta;
          ds = dc;
        }
        const double bc = baseRotC[i];
        const double bs = baseRotS[i];
        rotC[i] = (float)(bc * dc - bs * ds);
        rotS[i] = (float)(bs * dc + bc * ds);
      } else {
        rotC[i] = baseRotC[i];
        rotS[i] = baseRotS[i];
      }
    }
  }
  return nTrig;
}

/* The unbucketed sway on a u16 snapshot. Returns 0 (no trig list: every decoration is finished here). */
__attribute__((export_name("sway_free")))
uint32_t sway_free(uint32_t table, uint32_t count, double deltaTime, double baseAngle) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  const uint16_t *snapshot = PTR(const uint16_t, T_SNAPSHOT);
  uint16_t *list = PTR(uint16_t, T_LIST);
  SWAY_FREE_COLUMNS
  for (uint32_t begin = 0; begin < count; begin += cap) {
    const uint32_t end = count - begin > cap ? begin + cap : count;
    const uint32_t n = wide
      ? let_through(snapshot, begin, end, active, parent16, parent32, 1, noParent, onScreen, sway, list)
      : let_through(snapshot, begin, end, active, parent16, parent32, 0, noParent, onScreen, sway, list);
    for (uint32_t e = 0; e < n; e++) {
      sway_free_one(list[e], baseAngle, dtAngle, sway, amplitude, frequency, phase, rotC, rotS, baseRotC, baseRotS);
    }
  }
  return 0;
}

/* sway_free on a u32 snapshot and list (past 65 535 decorations, E-129). */
__attribute__((export_name("sway_free_u32")))
uint32_t sway_free_u32(uint32_t table, uint32_t count, double deltaTime, double baseAngle) {
  const uint32_t *t = (const uint32_t *)(uintptr_t)table;
  const uint32_t *snapshot = PTR(const uint32_t, T_SNAPSHOT);
  uint32_t *list = PTR(uint32_t, T_LIST);
  SWAY_FREE_COLUMNS
  for (uint32_t begin = 0; begin < count; begin += cap) {
    const uint32_t end = count - begin > cap ? begin + cap : count;
    const uint32_t n = wide
      ? let_through_u32(snapshot, begin, end, active, parent16, parent32, 1, noParent, onScreen, sway, list)
      : let_through_u32(snapshot, begin, end, active, parent16, parent32, 0, noParent, onScreen, sway, list);
    for (uint32_t e = 0; e < n; e++) {
      sway_free_one(list[e], baseAngle, dtAngle, sway, amplitude, frequency, phase, rotC, rotS, baseRotC, baseRotS);
    }
  }
  return 0;
}
