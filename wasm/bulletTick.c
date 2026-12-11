/* The bullet tick (E-76 W19): BulletPool.tick (src/core/bulletPool.js) in one call per frame. Each live bullet moves,
   casts its step through the spatial grid against the colliders there (circle, box, polygon, compound polygon, chain),
   and either hits (an impact record, the bullet off, its slot on the returned list for the JS's returnToPool) or stays
   (the active list). A step that starts inside a shape hits it there, at distance 0, unless it is a trigger. Every
   column is a byte offset into one shared memory, from the table: the bullets, Transform, Collider, its fixtures and
   chain points and the grid are in the engine block. A scene without a spatial grid passes one of no cells: its bullets
   only fly.
   Arithmetic as Ray's JS does it (src/core/ray.js, src/core/chainPoints.js): doubles from float32 inputs, each value
   stored as the typed array stores it; tests/reference/bulletTickJs.mjs is the same tick in JS, bit for bit. The shipped
   lean variant also comes in 32-bit forms (close-out group B): _ids32 when entity ids are 32-bit (the grid's ids and the
   owners), _slots32 past 65 535 bullets (the active list), _u32 both. */
#include <stdint.h>

#define INLINE static inline __attribute__((always_inline))

enum {
  B_ACTIVE, B_X, B_Y, B_PREV_X, B_PREV_Y, B_VX, B_VY, B_SPEED, B_ROT_C, B_ROT_S, B_DAMAGE, B_OWNER, B_SHOOTER,
  B_OWNER_LIFE, /* u16: the owner's life (T_LIFE's low 16 bits) at the shot */
  O_ACTIVE,    /* the active list, u16 (u32 with wideSlots): [0] the count, then the bullets that stay */
  O_IMPACTS,   /* f32 × 6 per impact: entity, damage, x, y, owner, shooter type + 256 × the owner's life */
  O_RETURNED,  /* u32: the bullets that hit, in the walk's order, for returnToPool */
  R_RESULTS,   /* i32: [0] the active list's next slot, [1] impacts written, [2] their cap, [3] returned */
  T_ACTIVE, T_X, T_Y, T_ROT_C, T_ROT_S, T_LIFE,
  C_ACTIVE, C_SHAPE, C_LAYER, C_OFF_X, C_OFF_Y, C_RADIUS, C_WIDTH, C_HEIGHT,
  C_POLY_COUNT, C_FIXTURE_COUNT, C_PVX, C_PVY, C_PNX, C_PNY, C_TRIGGER,
  G_GRID,      /* the grid's first cell: [count:u8, pad:3, ids × maxEntitiesPerCell] per cell (u16, u32 with wideIds) */
  G_STAMP,     /* u32 per entity: the ray that last tested it (Ray._rayGenStamp's role) */
  G_GEN,       /* a value: the last ray's number, kept here between calls */
  /* ColliderFixture: a compound polygon's convex pieces, a list per entity from its head (0xffff ends it). */
  F_ACTIVE, F_NEXT, F_VERT_COUNT, F_VX, F_VY, F_NX, F_NY, F_HEAD,
  F_MAX,       /* a value: the pool's size, which bounds a walk whose list another worker is relinking */
  /* ChainPoints: x, y pairs, and each entity's first point, count and whether the last joins the first. */
  P_XY, P_BEGIN, P_COUNT, P_LOOP,
  SLOT_COUNT
};

/* ShapeType (src/box2d/box2dConstantsImpl.js); the client checks these. */
enum { SHAPE_BOX = 0, SHAPE_CIRCLE = 1, SHAPE_POLYGON = 2, SHAPE_CHAIN = 3 };
#define MAX_POLYGON_VERTICES 8

#define PTR(T, c) ((T *)(uintptr_t)t[c])

static const double INF = __builtin_inf();

/* `v || 0` on a number: 0, -0 and NaN become +0. */
INLINE double or0(float v) { return (v == 0.0f || v != v) ? 0.0 : (double)v; }

/* Math.min and Math.max: NaN if either is, and -0 below +0. */
INLINE double js_min(double a, double b) {
  if (a != a || b != b) return __builtin_nan("");
  if (a == b) return __builtin_signbit(a) ? a : b;
  return a < b ? a : b;
}
INLINE double js_max(double a, double b) {
  if (a != a || b != b) return __builtin_nan("");
  if (a == b) return __builtin_signbit(a) ? b : a;
  return a > b ? a : b;
}

typedef struct {
  uint32_t *t;
  const uint8_t *tActive;
  const int32_t *life;
  const float *x, *y, *rotC, *rotS;
  const uint8_t *cActive, *cShape, *cLayer, *cTrigger;
  const float *offX, *offY, *radius, *width, *height;
  const uint8_t *polyCount;
  const uint16_t *fixtureCount;
  const float *pvx, *pvy, *pnx, *pny;
  const uint8_t *grid;
  uint32_t *stamp;
  int32_t rayMask;
  double invCellSize, cellSize;
  int32_t gridCols, gridRows;
  uint32_t cellByteSize;
} world_t;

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

/* The two rare shapes, not inlined: the tick's loop compiles without them. They read their columns from the table, and
   take the ray by value (a pointer to it would put it in memory for the common shapes too). */

/* A compound polygon: the nearest of its fixtures (Ray._polygonRayDistance), or -1. */
static __attribute__((noinline)) double compound_distance(const uint32_t *t, uint32_t e, double x, double y, double dx,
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

/* _shapeRayDistance for one entity: the distance, or -1 for a miss. */
INLINE double shape_distance(const world_t *w, const ray_t *r, uint32_t e, double maxDist, const int hoist) {
  const uint32_t shape = w->cShape[e];
  if (shape == SHAPE_CIRCLE) {
    const double ox = or0(w->offX[e]);
    const double oy = or0(w->offY[e]);
    double circleX = (double)w->x[e] + ox;
    double circleY = (double)w->y[e] + oy;
    if ((ox != 0 || oy != 0) && w->rotC) {
      /* The offset turns with the body (Ray._circleRayDistance). */
      const double c = w->rotC[e];
      const double s = w->rotS[e];
      circleX = (double)w->x[e] + c * ox - s * oy;
      circleY = (double)w->y[e] + s * ox + c * oy;
    }
    const double radius = w->radius[e];
    const double toX = circleX - r->x;
    const double toY = circleY - r->y;
    const double distSq0 = toX * toX + toY * toY;
    const double maxPossible = maxDist + radius;
    if (distSq0 > maxPossible * maxPossible) return -1;
    const double radiusSq = radius * radius;
    const double projection = toX * r->dx + toY * r->dy;
    if (projection < 0) return distSq0 < radiusSq ? 0 : -1;
    const double closestX = r->x + r->dx * projection;
    const double closestY = r->y + r->dy * projection;
    const double distX = circleX - closestX;
    const double distY = circleY - closestY;
    const double distSq = distX * distX + distY * distY;
    if (distSq > radiusSq) return -1;
    const double distance = projection - __builtin_sqrt(radiusSq - distSq);
    if (distance > maxDist) return -1;
    return distance < 0 ? 0 : distance;
  }
  if (shape == SHAPE_BOX) {
    double rx = r->x, ry = r->y, dx = r->dx, dy = r->dy;
    double invDirX = hoist ? r->invX : (dx != 0 ? 1 / dx : INF);
    double invDirY = hoist ? r->invY : (dy != 0 ? 1 / dy : INF);
    const double c = w->rotC ? (double)w->rotC[e] : 1;
    if (c != 1) {
      /* A turned box: the ray turned back about the entity (Ray._boxRayDistance). */
      const double s = w->rotS[e];
      const double x = w->x[e];
      const double y = w->y[e];
      const double relX = rx - x;
      const double relY = ry - y;
      rx = x + c * relX + s * relY;
      ry = y + c * relY - s * relX;
      dx = c * r->dx + s * r->dy;
      dy = c * r->dy - s * r->dx;
      invDirX = dx != 0 ? 1 / dx : INF;
      invDirY = dy != 0 ? 1 / dy : INF;
    }
    const double boxX = (double)w->x[e] + or0(w->offX[e]);
    const double boxY = (double)w->y[e] + or0(w->offY[e]);
    const double halfW = (double)w->width[e] * 0.5;
    const double halfH = (double)w->height[e] * 0.5;
    const double minX = boxX - halfW;
    const double maxX = boxX + halfW;
    const double minY = boxY - halfH;
    const double maxY = boxY + halfH;
    const double t1 = (minX - rx) * invDirX;
    const double t2 = (maxX - rx) * invDirX;
    const double t3 = (minY - ry) * invDirY;
    const double t4 = (maxY - ry) * invDirY;
    const double tmin = js_max(js_min(t1, t2), js_min(t3, t4));
    const double tmax = js_min(js_max(t1, t2), js_max(t3, t4));
    if (tmax < 0 || tmin > tmax) return -1;
    if (tmin < 0) return 0;
    /* NaN (a ray along an edge) is returned, and is no hit. */
    if (tmin > maxDist) return -1;
    return tmin;
  }
  if (shape == SHAPE_POLYGON || shape == SHAPE_CHAIN) {
    const double ox = or0(w->offX[e]);
    const double oy = or0(w->offY[e]);
    const double c = w->rotC ? (double)w->rotC[e] : 1;
    const double s = w->rotS ? (double)w->rotS[e] : 0;
    const double entityX = (double)w->x[e] + c * ox - s * oy;
    const double entityY = (double)w->y[e] + s * ox + c * oy;
    if (shape == SHAPE_CHAIN) {
      return chain_distance(w->t, e, r->x, r->y, r->dx, r->dy, entityX, entityY, c, s, maxDist);
    }
    if (w->fixtureCount && w->fixtureCount[e] > 0 && w->t[F_ACTIVE]) {
      return compound_distance(w->t, e, r->x, r->y, r->dx, r->dy, entityX, entityY, c, s, maxDist);
    }
    return ray_polygon(r, entityX, entityY, c, s, w->pvx, w->pvy, w->pnx, w->pny, w->polyCount[e],
                       e * MAX_POLYGON_VERTICES, maxDist);
  }
  return -1;
}

/* _traverseGrid with _checkCellEntities: the closest hit's entity (-1 for none) and its distance in *dist. */
INLINE int32_t cast(const world_t *w, const ray_t *r, int32_t excludeA, uint32_t excludeLife, double *dist,
                    const int hoist, const int wideIds, const int stamps) {
  uint32_t gen = 0;
  if (stamps) {
    gen = w->t[G_GEN] + 1;
    /* Ray._beginRayGen's wrap: the stamps are cleared by the client before a call that would wrap. */
    if (gen == 0) gen = 1;
    w->t[G_GEN] = gen;
  }
  const double xTo = r->x + r->dx * r->len;
  const double yTo = r->y + r->dy * r->len;
  const double inv = w->invCellSize;
  const double cell = w->cellSize;
  const int32_t cols = w->gridCols;
  const int32_t rows = w->gridRows;
  const double fx = __builtin_floor(r->x * inv);
  const double fy = __builtin_floor(r->y * inv);
  const double ex = __builtin_floor(xTo * inv);
  const double ey = __builtin_floor(yTo * inv);
  const int32_t stepX = r->dx >= 0 ? 1 : -1;
  const int32_t stepY = r->dy >= 0 ? 1 : -1;
  double tMaxX, tMaxY;
  if (r->dx != 0) {
    const double nb = (stepX > 0 ? fx + 1 : fx) * cell;
    tMaxX = __builtin_fabs((nb - r->x) / r->dx);
  } else {
    tMaxX = INF;
  }
  if (r->dy != 0) {
    const double nb = (stepY > 0 ? fy + 1 : fy) * cell;
    tMaxY = __builtin_fabs((nb - r->y) / r->dy);
  } else {
    tMaxY = INF;
  }
  const double tDeltaX = r->dx != 0 ? cell / __builtin_fabs(r->dx) : INF;
  const double tDeltaY = r->dy != 0 ? cell / __builtin_fabs(r->dy) : INF;
  /* The cell coordinates as doubles, as the JS keeps them (they can sit outside the grid, or past 2^31). */
  double cx = fx;
  double cy = fy;
  int32_t closestHit = -1;
  double closestDist = r->len;
  const int32_t maxSteps = cols + rows;
  int32_t steps = 0;
  while (steps++ < maxSteps) {
    if (cx >= 0 && cx < cols && cy >= 0 && cy < rows) {
      const uint32_t cellIndex = (uint32_t)cy * (uint32_t)cols + (uint32_t)cx;
      const uint8_t *c = w->grid + (uintptr_t)cellIndex * w->cellByteSize;
      const uint32_t count = c[0];
      const uint16_t *ids16 = (const uint16_t *)(c + 4);
      const uint32_t *ids32 = (const uint32_t *)(c + 4);
      int32_t cellHit = -1;
      double cellDist = closestDist;
      for (uint32_t k = 0; k < count; k++) {
        const uint32_t e = wideIds ? ids32[k] : (uint32_t)ids16[k];
        /* The stamps only skip a test: a repeated test gives the same distance, which is not closer. */
        if (stamps) {
          if (w->stamp[e] == gen) continue;
          w->stamp[e] = gen;
        }
        /* The shooter, unless it died since: its slot may be another entity's by now. */
        if ((int32_t)e == excludeA && (uint16_t)w->life[e] == excludeLife) continue;
        if (!w->tActive[e]) continue;
        if (!w->cActive[e]) continue;
        if (!((1u << (w->cLayer[e] & 31)) & (uint32_t)w->rayMask)) continue;
        const double shapeMax = cellDist < r->len ? cellDist : r->len;
        const double d = shape_distance(w, r, e, shapeMax, hoist);
        /* Not a trigger that holds the start: a zone the bullet flies in. */
        if (d >= 0 && d < cellDist && !(d == 0 && w->cTrigger[e])) {
          cellDist = d;
          cellHit = (int32_t)e;
        }
      }
      if (cellHit != -1) {
        closestHit = cellHit;
        closestDist = cellDist;
      }
    }
    if (closestDist <= (tMaxX < tMaxY ? tMaxX : tMaxY)) break;
    if (cx == ex && cy == ey) break;
    if (tMaxX < tMaxY) {
      cx += stepX;
      tMaxX += tDeltaX;
    } else {
      cy += stepY;
      tMaxY += tDeltaY;
    }
  }
  *dist = closestDist;
  return closestHit;
}

/* The pool's first `count` bullets. dt is dtRatio / 60 as the JS computes it. hoist: the box test's reciprocals once per
   ray; stamps: skip an entity a ray already tested (Ray._rayGenStamp). Every variant writes the same bytes. */
INLINE void tick(uint32_t table, uint32_t count, double dt, double invCellSize, double cellSize, int32_t gridCols,
                 int32_t gridRows, uint32_t cellByteSize, int32_t rayMask, const int hoist, const int stamps,
                 const int wideIds, const int wideSlots) {
  uint32_t *t = (uint32_t *)(uintptr_t)table;
  uint8_t *active = PTR(uint8_t, B_ACTIVE);
  float *x = PTR(float, B_X);
  float *y = PTR(float, B_Y);
  float *prevX = PTR(float, B_PREV_X);
  float *prevY = PTR(float, B_PREV_Y);
  const float *vx = PTR(const float, B_VX);
  const float *vy = PTR(const float, B_VY);
  const float *speed = PTR(const float, B_SPEED);
  const float *rotC = PTR(const float, B_ROT_C);
  const float *rotS = PTR(const float, B_ROT_S);
  const float *damage = PTR(const float, B_DAMAGE);
  const uint16_t *owner16 = PTR(const uint16_t, B_OWNER);
  const uint32_t *owner32 = PTR(const uint32_t, B_OWNER);
  /* Read where the 16-bit tick always read it, so that tick compiles as it did. */
#define OWNER(i) (wideIds ? owner32[i] : (uint32_t)owner16[i])
  const uint8_t *shooter = PTR(const uint8_t, B_SHOOTER);
  const uint16_t *ownerLife = PTR(const uint16_t, B_OWNER_LIFE);
  uint16_t *activeOut16 = PTR(uint16_t, O_ACTIVE);
  uint32_t *activeOut32 = PTR(uint32_t, O_ACTIVE);
  float *impacts = PTR(float, O_IMPACTS);
  uint32_t *returned = PTR(uint32_t, O_RETURNED);
  int32_t *res = PTR(int32_t, R_RESULTS);
  world_t w;
  w.t = t;
  w.tActive = PTR(const uint8_t, T_ACTIVE);
  w.life = PTR(const int32_t, T_LIFE);
  w.x = PTR(const float, T_X);
  w.y = PTR(const float, T_Y);
  w.rotC = PTR(const float, T_ROT_C);
  w.rotS = PTR(const float, T_ROT_S);
  w.cActive = PTR(const uint8_t, C_ACTIVE);
  w.cShape = PTR(const uint8_t, C_SHAPE);
  w.cLayer = PTR(const uint8_t, C_LAYER);
  w.cTrigger = PTR(const uint8_t, C_TRIGGER);
  w.offX = PTR(const float, C_OFF_X);
  w.offY = PTR(const float, C_OFF_Y);
  w.radius = PTR(const float, C_RADIUS);
  w.width = PTR(const float, C_WIDTH);
  w.height = PTR(const float, C_HEIGHT);
  w.polyCount = PTR(const uint8_t, C_POLY_COUNT);
  w.fixtureCount = PTR(const uint16_t, C_FIXTURE_COUNT);
  w.pvx = PTR(const float, C_PVX);
  w.pvy = PTR(const float, C_PVY);
  w.pnx = PTR(const float, C_PNX);
  w.pny = PTR(const float, C_PNY);
  w.grid = PTR(const uint8_t, G_GRID);
  w.stamp = PTR(uint32_t, G_STAMP);
  w.rayMask = rayMask;
  w.invCellSize = invCellSize;
  w.cellSize = cellSize;
  w.gridCols = gridCols;
  w.gridRows = gridRows;
  w.cellByteSize = cellByteSize;
  int32_t activeWrite = res[0];
  int32_t impactWrite = res[1];
  const int32_t impactCap = res[2];
  int32_t back = res[3];
  for (uint32_t i = 0; i < count; i++) {
    if (!active[i]) continue;
    const double px = x[i];
    const double py = y[i];
    const double dx = (double)vx[i] * dt;
    const double dy = (double)vy[i] * dt;
    const double len = (double)speed[i] * dt;
    int32_t hit = -1;
    double distance = INF;
    if (len > 1e-6) {
      const double rdx = rotC[i];
      const double rdy = rotS[i];
      ray_t r = { px, py, rdx, rdy, len, 0, 0 };
      if (hoist) {
        r.invX = rdx != 0 ? 1 / rdx : INF;
        r.invY = rdy != 0 ? 1 / rdy : INF;
      }
      hit = cast(&w, &r, (int32_t)OWNER(i), ownerLife[i], &distance, hoist, wideIds, stamps);
    }
    prevX[i] = (float)px;
    prevY[i] = (float)py;
    x[i] = (float)(px + dx);
    y[i] = (float)(py + dy);
    if (hit >= 0) {
      const double tt = js_min(distance / len, 1);
      if (impactWrite < impactCap) {
        float *o = impacts + impactWrite * 6;
        o[0] = (float)hit;
        o[1] = damage[i];
        o[2] = (float)(px + dx * tt);
        o[3] = (float)(py + dy * tt);
        o[4] = (float)OWNER(i);
        o[5] = (float)(shooter[i] + ((uint32_t)ownerLife[i] << 8));
        impactWrite++;
      }
      active[i] = 0;
      returned[back++] = i;
      continue;
    }
    if (wideSlots) activeOut32[activeWrite++] = i;
    else activeOut16[activeWrite++] = (uint16_t)i;
  }
  res[0] = activeWrite;
  res[1] = impactWrite;
  res[3] = back;
}

#define BULLET_TICK(name, hoist, stamps, wideIds, wideSlots)                                                       \
  __attribute__((export_name(#name))) void name(uint32_t table, uint32_t count, double dt, double invCellSize,     \
                                                double cellSize, int32_t gridCols, int32_t gridRows,               \
                                                uint32_t cellByteSize, int32_t rayMask) {                          \
    tick(table, count, dt, invCellSize, cellSize, gridCols, gridRows, cellByteSize, rayMask, hoist, stamps,        \
         wideIds, wideSlots);                                                                                      \
  }

/* The shipped tick (hoisted, no stamps) and its 32-bit forms. The variants it beat (stamps, no hoist) are a test
   module, wasm/test/bulletTickVariants.c (N-303 CR-11). */
BULLET_TICK(bullet_tick_lean, 1, 0, 0, 0)
BULLET_TICK(bullet_tick_lean_ids32, 1, 0, 1, 0)
BULLET_TICK(bullet_tick_lean_slots32, 1, 0, 0, 1)
BULLET_TICK(bullet_tick_lean_u32, 1, 0, 1, 1)
