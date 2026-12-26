// rivers.js: the fresh water. The rain that falls on the land runs down it: every place gives what it gets, and what came to it,
// to the lowest of those round it, and where enough comes together there is a stream, and farther down a river. What fills a
// hollow before it goes on is a lake. All of it on a coarse grid, the same for a land and for its sketch (land.js).

/** The heights and the sea, as land.js has them. */
const SEA = 96;
/** The coarse grid has this many points a side, at the most. */
const MOST = 1024;
/** Cells of land that have to give their water for a stream to be seen, on a middling rain; and how wide it is there, plots. */
const STREAM = 800;
const WIDE = 0.72;
/** A river this wide has a middle nobody walks across, plots, but at its fords. */
const DEEP = 2.3;
/** How deep a hollow has to be to hold a lake, in heights. */
const LAKE = 0.9;
/** How far from the water the land is the better for it, points of the grid. */
const REACHES = 6;

/** What a plot is of the fresh water. */
export const [DRY, SHALLOW, OPEN] = [0, 1, 2];
/** While they are being made: of a lake. */
const POOL = 3;

/** A heap of points by their height, lowest first: { push, pop, size }. */
function heapOf(height, most) {
  const heap = new Int32Array(most + 1);
  let n = 0;
  return {
    size: () => n,
    push(p) {
      let k = ++n;
      for (; k > 1 && height[heap[k >> 1]] > height[p]; k >>= 1) heap[k] = heap[k >> 1];
      heap[k] = p;
    },
    pop() {
      const top = heap[1];
      const last = heap[n--];
      let k = 1;
      for (let child; (child = k * 2) <= n; k = child) {
        if (child < n && height[heap[child + 1]] < height[heap[child]]) child++;
        if (height[heap[child]] >= height[last]) break;
        heap[k] = heap[child];
      }
      heap[k] = last;
      return top;
    },
  };
}

/**
 * The fresh water of a land of `side` cells. `heightAt(c, r)` and `rainAt(c, r)` read it at a cell; `much`, 1 as usual, is how much
 * of it there is; `random` moves the bends. Returns { water, damp, side, step }: what each plot is (DRY, SHALLOW, OPEN), and on a
 * grid of `side` points `step` cells apart, 0 to 1, how near the water is.
 */
export function riversOf(side, heightAt, rainAt, much, random) {
  const step = Math.max(4, side / MOST);
  const n = Math.floor(side / step);
  const plots = side / 2;
  const water = new Uint8Array(plots * plots);
  const damp = new Float32Array(n * n);
  if (much <= 0) return { water, damp, side: n, step };
  const height = new Float32Array(n * n);
  for (let r = 0, p = 0; r < n; r++) for (let c = 0; c < n; c++, p++) height[p] = heightAt(c * step, r * step) + random() * 0.05;

  // From the sea up, always the lowest first: whoever lets each one be reached is where its water goes. A hollow fills up to the
  // brim it was reached over.
  const full = height.slice();
  const down = new Int32Array(n * n).fill(-1);
  const order = new Int32Array(n * n);
  const seen = new Uint8Array(n * n);
  const heap = heapOf(full, n * n);
  for (let p = 0; p < n * n; p++) {
    const [c, r] = [p % n, (p / n) | 0];
    if (height[p] >= SEA && c > 0 && r > 0 && c < n - 1 && r < n - 1) continue;
    seen[p] = 1;
    heap.push(p);
  }
  let count = 0;
  while (heap.size() > 0) {
    const p = heap.pop();
    order[count++] = p;
    const c = p % n;
    const r = (p / n) | 0;
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        const q = p + dr * n + dc;
        if (c + dc < 0 || c + dc >= n || r + dr < 0 || r + dr >= n || seen[q] === 1) continue;
        seen[q] = 1;
        down[q] = p;
        full[q] = Math.max(height[q], full[p] + 0.002);
        heap.push(q);
      }
    }
  }
  // And from the tops down, each gives what it has.
  const flow = new Float32Array(n * n);
  const cells = step * step * much;
  for (let k = count - 1; k >= 0; k--) {
    const p = order[k];
    if (height[p] >= SEA) flow[p] += cells * 2 * rainAt((p % n) * step, ((p / n) | 0) * step) ** 1.5;
    if (down[p] >= 0) flow[down[p]] += flow[p];
  }

  // What goes through each hollow, all of it: what leaves it.
  const through = new Float32Array(n * n);
  for (let k = 0; k < count; k++) {
    const p = order[k];
    if (height[p] < SEA || full[p] - height[p] <= LAKE) continue;
    through[p] = down[p] >= 0 && through[down[p]] > 0 ? through[down[p]] : flow[p];
  }

  const at = (c, r, what) => {
    if (c < 0 || r < 0 || c >= plots || r >= plots) return;
    const plot = r * plots + c;
    if (water[plot] < what) water[plot] = what;
  };
  /** A round patch of water, `wide` plots across. */
  const patch = (x, y, wide, middle) => {
    const reach = Math.max(0.5, wide / 2);
    for (let r = Math.floor(y - reach); r <= y + reach; r++) {
      for (let c = Math.floor(x - reach); c <= x + reach; c++) {
        const d = Math.sqrt((c + 0.5 - x) ** 2 + (r + 0.5 - y) ** 2);
        if (d <= reach) at(c, r, middle === POOL || (middle === OPEN && d <= reach - 0.8) ? middle : SHALLOW);
      }
    }
  };
  // Where each point's water is, a little off its middle, so that it bends.
  const bend = new Float32Array(n * n * 2);
  for (let k = 0; k < bend.length; k++) bend[k] = (random() - 0.5) * 0.8;
  const where = (p) => [((p % n) + 0.5 + bend[p * 2]) * (step / 2), (((p / n) | 0) + 0.5 + bend[p * 2 + 1]) * (step / 2)];
  const near = [];
  const fords = [];
  const ford = (p) => ((Math.imul(p + 1, 0x9e3779b1) >>> 20) & 15) < 2;
  for (let p = 0; p < n * n; p++) {
    if (height[p] < SEA) continue;
    if (through[p] > STREAM * 0.8) {
      const [x, y] = where(p);
      patch(x, y, (step / 2) * 1.7, POOL);
      damp[p] = 1;
      near.push(p);
    }
    const to = down[p];
    if (flow[p] < STREAM || to < 0 || (through[p] > 0 && through[to] > 0)) continue;
    const wide = Math.min(7, WIDE * Math.sqrt(flow[p] / STREAM));
    const [x0, y0] = where(p);
    const [x1, y1] = where(to);
    const steps = Math.ceil(Math.sqrt((x1 - x0) ** 2 + (y1 - y0) ** 2) * 2);
    const middle = wide > DEEP && !ford(p) ? OPEN : SHALLOW;
    if (wide > DEEP && ford(p)) fords.push([(x0 + x1) / 2, (y0 + y1) / 2, wide]);
    for (let k = 0; k <= steps; k++) patch(x0 + ((x1 - x0) * k) / steps, y0 + ((y1 - y0) * k) / steps, wide, middle);
    if (damp[p] === 0) near.push(p);
    damp[p] = 1;
  }
  // A ford goes from bank to bank, whatever is deep above and below it.
  for (const [x, y, wide] of fords) {
    const reach = wide / 2 + 0.6;
    for (let r = Math.max(0, Math.floor(y - reach)); r <= Math.min(plots - 1, y + reach); r++) {
      for (let c = Math.max(0, Math.floor(x - reach)); c <= Math.min(plots - 1, x + reach); c++) {
        if (water[r * plots + c] === OPEN && Math.sqrt((c + 0.5 - x) ** 2 + (r + 0.5 - y) ** 2) <= reach) water[r * plots + c] = SHALLOW;
      }
    }
  }
  // A plot or two of land in the middle of the water is under it too.
  for (let pass = 0; pass < 2; pass++) {
    const drowned = [];
    for (let r = 1; r < plots - 1; r++) {
      for (let c = 1; c < plots - 1; c++) {
        const p = r * plots + c;
        if (water[p] !== DRY) continue;
        const sides = (water[p - 1] ? 1 : 0) + (water[p + 1] ? 1 : 0) + (water[p - plots] ? 1 : 0) + (water[p + plots] ? 1 : 0);
        if (sides > 2) drowned.push(p);
      }
    }
    for (const p of drowned) water[p] = [p - 1, p + 1, p - plots, p + plots].some((q) => water[q] === POOL) ? POOL : SHALLOW;
  }
  // Nobody walks across a lake, but by its edge.
  const wet = (p) => water[p] !== DRY;
  const edge = [];
  for (let p = 0; p < water.length; p++) {
    if (water[p] !== POOL) continue;
    const c = p % plots;
    if (c === 0 || c === plots - 1 || p < plots || p >= water.length - plots) edge.push(p);
    else if (![-plots - 1, -plots, -plots + 1, -1, 1, plots - 1, plots, plots + 1].every((d) => wet(p + d))) edge.push(p);
    else water[p] = OPEN;
  }
  for (const p of edge) water[p] = SHALLOW;
  // The land by the water is green, less and less with the way to it.
  for (let d = 1, edge = near; d < REACHES && edge.length > 0; d++) {
    const next = [];
    for (const p of edge) {
      for (const q of [p - 1, p + 1, p - n, p + n]) {
        if (q < 0 || q >= n * n || damp[q] > 0) continue;
        damp[q] = 1 - d / REACHES;
        next.push(q);
      }
    }
    edge = next;
  }
  return { water, damp, side: n, step };
}
