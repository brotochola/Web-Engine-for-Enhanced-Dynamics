// route.js: the roads the police come by, and which way to walk at every spot of the field. No engine here: every thread
// works the same tables out when it loads, and demos/tests/towerDefenseScene.test.js runs it.
//
// A cop needs no path of its own. The field is cut in cells; each cell knows the way the road goes there, how far it still
// is to the barn, and how far off the middle of the road it lies.

export const WORLD_W = 3000;
export const WORLD_H = 2120;
/** Half the road's width, px. */
export const ROAD_HALF = 118;
/** The barn, and its door, where the road ends. */
export const BARN = Object.freeze({ x: 2560, y: 1470, doorX: 2560, doorY: 1552 });
/** With this much of the road left (px) a cop is in. */
export const BARN_REACH = 34;

/** The roads' corners. The first is the long way round; the second joins its last stretch, and opens later. */
export const ROADS = Object.freeze([
  [[-90, 430], [2420, 430], [2420, 1020], [560, 1020], [560, 1660], [2560, 1660], [2560, 1552]],
  [[-90, 1660], [560, 1660]],
]);
const CORNER = 170; // the corners' radius, px
const STEP = 16;

/** The points of a road, STEP px apart or less, its corners rounded: { x, y, ux, uy, left } with `left` px to its end. */
function trace(corners) {
  const line = [];
  const add = (x, y) => line.push({ x, y, ux: 0, uy: 0, left: 0 });
  const straight = (x0, y0, x1, y1) => {
    const n = Math.max(1, Math.ceil(Math.sqrt((x1 - x0) ** 2 + (y1 - y0) ** 2) / STEP));
    for (let k = 0; k < n; k++) add(x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n);
  };
  let [px, py] = corners[0];
  for (let c = 1; c < corners.length - 1; c++) {
    const [x, y] = corners[c];
    const [nx, ny] = corners[c + 1];
    const inL = Math.sqrt((x - corners[c - 1][0]) ** 2 + (y - corners[c - 1][1]) ** 2);
    const outL = Math.sqrt((nx - x) ** 2 + (ny - y) ** 2);
    const r = Math.min(CORNER, inL / 2, outL * (c === corners.length - 2 ? 0.95 : 0.5));
    const ax = x - ((x - corners[c - 1][0]) / inL) * r;
    const ay = y - ((y - corners[c - 1][1]) / inL) * r;
    const bx = x + ((nx - x) / outL) * r;
    const by = y + ((ny - y) / outL) * r;
    straight(px, py, ax, ay);
    // A quadratic curve through the corner.
    const n = Math.max(2, Math.ceil((r * 1.6) / STEP));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      add((1 - t) ** 2 * ax + 2 * t * (1 - t) * x + t * t * bx, (1 - t) ** 2 * ay + 2 * t * (1 - t) * y + t * t * by);
    }
    [px, py] = [bx, by];
  }
  const [ex, ey] = corners[corners.length - 1];
  straight(px, py, ex, ey);
  add(ex, ey);
  for (let k = line.length - 2; k >= 0; k--) {
    const dx = line[k + 1].x - line[k].x;
    const dy = line[k + 1].y - line[k].y;
    const d = Math.sqrt(dx * dx + dy * dy) || 1;
    line[k].ux = dx / d;
    line[k].uy = dy / d;
    line[k].left = line[k + 1].left + d;
  }
  line[line.length - 1].ux = line[line.length - 2].ux;
  line[line.length - 1].uy = line[line.length - 2].uy;
  return line;
}

export const LINES = ROADS.map(trace);
// The second road ends where the first goes on: what is left there is left here too.
{
  const [main, side] = LINES;
  const end = side[side.length - 1];
  let near = main[0];
  for (const p of main) if ((p.x - end.x) ** 2 + (p.y - end.y) ** 2 < (near.x - end.x) ** 2 + (near.y - end.y) ** 2) near = p;
  for (const p of side) p.left += near.left;
}
/** How long each road is, px. */
export const LENGTHS = LINES.map((line) => line[0].left);

// ---- the tables ----

export const CELL = 16;
export const COLUMNS = Math.ceil(WORLD_W / CELL);
export const ROWS = Math.ceil(WORLD_H / CELL);
/** By cell: the way to walk (a unit vector), px left to the barn, and px off the middle of the nearest road. */
export const WAY_X = new Float32Array(COLUMNS * ROWS);
export const WAY_Y = new Float32Array(COLUMNS * ROWS);
export const LEFT = new Float32Array(COLUMNS * ROWS);
export const OFF = new Float32Array(COLUMNS * ROWS);
/** Off the road a cop walks back to it; past this share of its half width it is already leaning in. */
const LEAN_FROM = 0.8;

{
  const points = LINES.flat();
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLUMNS; c++) {
      const x = (c + 0.5) * CELL;
      const y = (r + 0.5) * CELL;
      let best = points[0];
      let bestD2 = Infinity;
      for (const p of points) {
        const d2 = (p.x - x) ** 2 + (p.y - y) ** 2;
        if (d2 < bestD2) {
          bestD2 = d2;
          best = p;
        }
      }
      const off = Math.sqrt(bestD2);
      const lean = Math.min(1.6, Math.max(0, off / ROAD_HALF - LEAN_FROM) * 3);
      const wx = best.ux + (off > 1 ? ((best.x - x) / off) * lean : 0);
      const wy = best.uy + (off > 1 ? ((best.y - y) / off) * lean : 0);
      const d = Math.sqrt(wx * wx + wy * wy) || 1;
      const cell = r * COLUMNS + c;
      WAY_X[cell] = wx / d;
      WAY_Y[cell] = wy / d;
      LEFT[cell] = best.left + (best.x - x) * best.ux + (best.y - y) * best.uy;
      OFF[cell] = off;
    }
  }
}

/** The cell (x, y) is in; a spot out of the field belongs to the cell at its edge. */
export function cellAt(x, y) {
  const c = Math.min(COLUMNS - 1, Math.max(0, Math.floor(x / CELL)));
  const r = Math.min(ROWS - 1, Math.max(0, Math.floor(y / CELL)));
  return r * COLUMNS + c;
}

/** Px from (x, y) to the middle of the nearest road. */
export const offRoad = (x, y) => OFF[cellAt(x, y)];
