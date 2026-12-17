/* A ray against a collider's rare shapes, as Ray's JS tests them (src/core/ray.js, src/core/chainPoints.js): a polygon, a
   compound polygon (ColliderFixture) and a chain (ChainPoints). The bullet tick (bulletTick.c) and Ray's casts
   (rayCast.c) include it. Its includer names, before the include, the column table's slots of the two pools:
   F_ACTIVE, F_NEXT, F_VERT_COUNT, F_VX, F_VY, F_NX, F_NY, F_HEAD and F_MAX (a value: the pool's size, which bounds a walk
   whose list another worker is relinking), and P_XY, P_BEGIN, P_COUNT, P_LOOP. Doubles from float32 inputs, as the JS. */
#include <stdint.h>

#define INLINE static inline __attribute__((always_inline))

/* ShapeType (src/box2d/box2dConstantsImpl.js); the client checks these. */
enum { SHAPE_BOX = 0, SHAPE_CIRCLE = 1, SHAPE_POLYGON = 2, SHAPE_CHAIN = 3 };
#define MAX_POLYGON_VERTICES 8

#define PTR(T, c) ((T *)(uintptr_t)t[c])

static const double INF = __builtin_inf();

/* `v || 0` on a number: 0, -0 and NaN become +0. */
INLINE double or0(float v) { return (v == 0.0f || v != v) ? 0.0 : (double)v; }

/* The ray's state as RAY holds it: origin, unit direction, length; with the hoisted variants, the box test's
   reciprocals of the direction (the same value each candidate computes). */
typedef struct { double x, y, dx, dy, len, invX, invY; } ray_t;

/* rayPolygonIntersect (src/util/utils.js) on an entity's own vertices. */
INLINE double ray_polygon(const ray_t *r, double polyX, double polyY, double cs, double sn, const float *vx,
                          const float *vy, const float *nx, const float *ny, uint32_t count, uint32_t base,
                          double maxDist) {
  if (count < 3) return -1;
  const double dx = r->x - polyX;
  const double dy = r->y - polyY;
  const double ox = cs * dx + sn * dy;
  const double oy = -sn * dx + cs * dy;
  const double rdx = cs * r->dx + sn * r->dy;
  const double rdy = -sn * r->dx + cs * r->dy;
  double tEnter = 0;
  double tExit = maxDist;
  for (uint32_t i = 0; i < count; i++) {
    const double px = vx[base + i];
    const double py = vy[base + i];
    const double nnx = nx[base + i];
    const double nny = ny[base + i];
    const double denom = rdx * nnx + rdy * nny;
    const double numer = (ox - px) * nnx + (oy - py) * nny;
    if (denom > 1e-12) {
      const double tt = -numer / denom;
      if (tt < tExit) tExit = tt;
    } else if (denom < -1e-12) {
      const double tt = -numer / denom;
      if (tt > tEnter) tEnter = tt;
    } else if (numer > 0) {
      return -1;
    }
    if (tEnter > tExit) return -1;
  }
  if (tEnter < 0) return -1;
  return tEnter <= tExit ? tEnter : -1;
}

/* The two rare shapes, not inlined: their callers' loops compile without them. They read their columns from the table, and
   take the ray by value (a pointer to it would put it in memory for the common shapes too). */

/* A compound polygon: the nearest of its fixtures, or -1: the bullets' (rayCast.c has its own, with the skin and the
   start inside, N-679: unused there). */
static __attribute__((noinline, unused)) double compound_distance(const uint32_t *t, uint32_t e, double x, double y, double dx,
                                                          double dy, double polyX, double polyY, double c, double s,
                                                          double maxDist) {
  const uint8_t *active = PTR(const uint8_t, F_ACTIVE);
  const uint16_t *next = PTR(const uint16_t, F_NEXT);
  const uint8_t *vertCount = PTR(const uint8_t, F_VERT_COUNT);
  const float *vx = PTR(const float, F_VX);
  const float *vy = PTR(const float, F_VY);
  const float *nx = PTR(const float, F_NX);
  const float *ny = PTR(const float, F_NY);
  const uint32_t max = t[F_MAX];
  const ray_t r = { x, y, dx, dy, maxDist, 0, 0 };
  double best = -1;
  uint32_t fi = PTR(const uint16_t, F_HEAD)[e];
  for (uint32_t guard = 0; fi != 0xffff && guard < max; guard++) {
    if (active[fi]) {
      const double d = ray_polygon(&r, polyX, polyY, c, s, vx, vy, nx, ny, vertCount[fi], fi * MAX_POLYGON_VERTICES,
                                   maxDist);
      if (d >= 0 && (best < 0 || d < best)) best = d;
    }
    fi = next[fi];
  }
  return best;
}

/* A chain (ChainPoints.rayDistance): its nearest edge met from that edge's outer side, or -1. An open chain's first
   and last points are ghosts: it needs 4, a loop 3. (polyX, polyY) and (c, s): the collider's place and turn. */
static __attribute__((noinline)) double chain_distance(const uint32_t *t, uint32_t e, double x, double y, double dx,
                                                       double dy, double polyX, double polyY, double c, double s,
                                                       double maxDist) {
  if (!t[P_XY]) return -1;
  const int32_t count = PTR(const uint16_t, P_COUNT)[e];
  const int32_t begin = PTR(const int32_t, P_BEGIN)[e];
  const int32_t loop = PTR(const uint8_t, P_LOOP)[e];
  if (begin < 0 || (loop ? count < 3 : count < 4)) return -1;
  const double relX = x - polyX;
  const double relY = y - polyY;
  const double lx = c * relX + s * relY;
  const double ly = -s * relX + c * relY;
  const double ldx = c * dx + s * dy;
  const double ldy = -s * dx + c * dy;
  const float *xy = PTR(const float, P_XY) + (uintptr_t)begin * 2;
  const int32_t start = loop ? 0 : 1;
  const int32_t edges = loop ? count : count - 3;
  double best = -1;
  for (int32_t k = 0; k < edges; k++) {
    const int32_t i0 = start + k;
    const int32_t i1 = i0 + 1 < count ? i0 + 1 : 0;
    const double ax = xy[i0 * 2];
    const double ay = xy[i0 * 2 + 1];
    const double ex = (double)xy[i1 * 2] - ax;
    const double ey = (double)xy[i1 * 2 + 1] - ay;
    const double ox = lx - ax;
    const double oy = ly - ay;
    const double side = ox * ey - oy * ex;
    if (side <= 0) continue;
    const double denom = ex * ldy - ey * ldx;
    if (denom == 0) continue;
    const double at = side / denom;
    const double u = (ox * ldy - oy * ldx) / denom;
    if (at < 0 || at > maxDist || u < 0 || u > 1) continue;
    if (best < 0 || at < best) best = at;
  }
  return best;
}
