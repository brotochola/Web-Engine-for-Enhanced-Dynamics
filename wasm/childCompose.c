/* Logic's walk of the entity trees (N-711: src/core/childLinks.js walk and walkMixed, its JavaScript twins): each
   body-less child where its parent is, each child's height, in the child list's depth order, so a parent is written
   before its children read it. The arithmetic is the JavaScript's, in doubles, each result stored as a float; a child's
   localRotation's cos and sin are musl's (fdlibmSincos.h), kept per entry until it changes, as the JavaScript keeps
   Math.cos's (tests/node/childComposeWasm.test.js holds the two walks to the same poses).
   Two cases go back to the caller, which is the only one that writes the orphan ring (with Atomics) and the only one
   with the large reduction of an angle: the walk stops at the entry and returns it, and the caller calls it again from
   there. Rare (a parent despawned, a localRotation past 2^20 * pi/2 rad), and nothing after the loop (E-668).
   Every column is a byte offset into the engine block, from the table (src/core/childComposeClient.js). */
#include <stdint.h>

#include "fdlibmSincos.h"

/* The column table: CHILD_COMPOSE_SLOTS in src/wasm/kernelTables.js, each slot's meaning written there. */
#include "gen/childComposeTable.h"

#define PTR(T, c) ((T *)(uintptr_t)t[c])

/* Math.PI and 2 * Math.PI, as the JavaScript's. */
#define PI 3.141592653589793
#define TWO_PI 6.283185307179586

/* The walk over list[from..n): n when it reached the end, else the entry the caller takes over at. ID_T: the parent
   column's width; MIXED: entries with a body (their kind) are in the list, and only a body-less one is posed. */
#define WALK(NAME, ID_T, MIXED)                                                                                      \
  __attribute__((export_name(#NAME))) int32_t NAME(const uint32_t *t, int32_t from, int32_t n) {                       \
    const int32_t *list = PTR(const int32_t, LIST);                                                                  \
    const uint8_t *kind = PTR(const uint8_t, KIND);                                                                  \
    const uint8_t *queued = PTR(const uint8_t, QUEUED);                                                              \
    float *turn = PTR(float, TURN);                                                                                  \
    double *cosT = PTR(double, COS);                                                                                 \
    double *sinT = PTR(double, SIN);                                                                                 \
    const ID_T *parent = PTR(const ID_T, PARENT);                                                                    \
    const uint8_t *active = PTR(const uint8_t, ACTIVE);                                                              \
    const int32_t *life = PTR(const int32_t, LIFE);                                                                  \
    const int32_t *parentLife = PTR(const int32_t, PARENT_LIFE);                                                     \
    float *x = PTR(float, X);                                                                                        \
    float *y = PTR(float, Y);                                                                                        \
    float *rotation = PTR(float, ROTATION);                                                                          \
    float *rotC = PTR(float, ROT_C);                                                                                 \
    float *rotS = PTR(float, ROT_S);                                                                                 \
    const float *localX = PTR(const float, LOCAL_X);                                                                 \
    const float *localY = PTR(const float, LOCAL_Y);                                                                 \
    const float *localRot = PTR(const float, LOCAL_ROT);                                                             \
    float *z = PTR(float, Z);                                                                                        \
    const float *localZ = PTR(const float, LOCAL_Z);                                                                 \
    const ID_T none = (ID_T)t[NONE];                                                                                 \
    (void)kind;                                                                                                      \
    for (int32_t k = from; k < n; k++) {                                                                             \
      const uint32_t c = (uint32_t)list[k];                                                                          \
      /* A child spawning (0) or despawning (2) is left alone, as is one already queued. */                          \
      if (active[c] != 1 || queued[c] != 0) continue;                                                                \
      const ID_T p = parent[c];                                                                                      \
      /* Unlinked since the list was built: the next frame rebuilds it. */                                           \
      if (p == none) continue;                                                                                       \
      /* Its parent despawned, or is an orphan queued in this walk: the caller queues it. */                         \
      if (life[p] != parentLife[c] || queued[p] != 0) return k;                                                      \
      /* Not active in the same life: still spawning, or its despawn is under way. */                                \
      if (active[p] != 1) continue;                                                                                  \
      z[c] = (float)((double)z[p] + (double)localZ[c]);                                                              \
      if (MIXED && kind[k] != 0) continue;                                                                           \
      const float lr = localRot[c];                                                                                  \
      if (lr != turn[k]) {                                                                                           \
        double s, co;                                                                                                \
        if (!weed_sincos((double)lr, &s, &co)) return k;                                                             \
        turn[k] = lr;                                                                                                \
        cosT[k] = co;                                                                                                \
        sinT[k] = s;                                                                                                 \
      }                                                                                                              \
      const double pc = rotC[p];                                                                                     \
      const double ps = rotS[p];                                                                                     \
      const double lx = localX[c];                                                                                   \
      const double ly = localY[c];                                                                                   \
      x[c] = (float)((double)x[p] + pc * lx - ps * ly);                                                              \
      y[c] = (float)((double)y[p] + ps * lx + pc * ly);                                                              \
      const double lc = cosT[k];                                                                                     \
      const double ls = sinT[k];                                                                                     \
      rotC[c] = (float)(pc * lc - ps * ls);                                                                          \
      rotS[c] = (float)(ps * lc + pc * ls);                                                                          \
      double r = (double)rotation[p] + (double)lr;                                                                   \
      if (r > PI) r -= TWO_PI;                                                                                       \
      else if (r <= -PI) r += TWO_PI;                                                                                \
      rotation[c] = (float)r;                                                                                        \
    }                                                                                                                \
    return n;                                                                                                        \
  }

WALK(compose_children, uint16_t, 0)
WALK(compose_children_mixed, uint16_t, 1)
WALK(compose_children_u32, uint32_t, 0)
WALK(compose_children_mixed_u32, uint32_t, 1)
