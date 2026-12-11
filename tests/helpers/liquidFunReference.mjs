/**
 * What LiquidFun's particle grid has to answer, worked out the plain way (E-608): the particles of a box of cells, row by
 * row, cell by cell, the last made of each cell first. That order is the solver's: contacts are solved in it, so another
 * order is another simulation.
 */
const f = Math.fround;

/** The grid of `diameter` cells over the particles [first, last): cell(ix, iy) gives its ids, the last made first. */
export function particleCells(x, y, diameter, first = 0, last = x.length) {
  const inv = f(1 / diameter);
  const at = (v) => Math.floor(f(v * inv));
  const rows = new Map();
  for (let i = first; i < last; i++) {
    const iy = at(y[i]);
    if (!rows.has(iy)) rows.set(iy, new Map());
    const row = rows.get(iy);
    const ix = at(x[i]);
    if (!row.has(ix)) row.set(ix, []);
    row.get(ix).unshift(i);
  }
  return { at, cell: (ix, iy) => rows.get(iy)?.get(ix) ?? [] };
}

/** Every pair nearer than `reach` with `rings` rings of cells looked at, as [a, b, dx, dy, squared distance]. */
export function nearPairs(x, y, diameter, reach, rings, first = 0, last = x.length) {
  const cells = particleCells(x, y, diameter, first, last);
  const reachSqr = f(reach * reach);
  const least = f(1e-9);
  const out = [];
  for (let i = first; i < last; i++) {
    const ix = cells.at(x[i]);
    const iy = cells.at(y[i]);
    for (let dy = -rings; dy <= rings; dy++) {
      for (let dx = -rings; dx <= rings; dx++) {
        for (const j of cells.cell(ix + dx, iy + dy)) {
          if (j <= i) continue;
          const ddx = f(x[j] - x[i]);
          const ddy = f(y[j] - y[i]);
          const d = f(f(ddx * ddx) + f(ddy * ddy));
          if (d < reachSqr && d > least) out.push([i, j, ddx, ddy, d]);
        }
      }
    }
  }
  return out;
}

/** The particles in the cells that a box touches, in the grid's order. */
export function boxParticles(x, y, diameter, lowX, lowY, highX, highY) {
  const { at } = particleCells(x, y, diameter, 0, 0);
  const cells = Array.from(x, (_, i) => ({ i, ix: at(x[i]), iy: at(y[i]) }));
  return cells
    .filter(({ ix, iy }) => ix >= at(f(lowX)) && ix <= at(f(highX)) && iy >= at(f(lowY)) && iy <= at(f(highY)))
    .sort((p, q) => p.iy - q.iy || p.ix - q.ix || q.i - p.i)
    .map(({ i }) => i);
}

/** The step's particle contacts as the module lays them out: 4 words each (a and b 16 bits, normal x, y, weight). */
export function contactWords(x, y, diameter) {
  const pairs = nearPairs(x, y, diameter, diameter, 1);
  const words = new Int32Array(pairs.length * 4);
  const floats = new Float32Array(words.buffer);
  const invDiameter = f(1 / diameter);
  pairs.forEach(([a, b, dx, dy, d], k) => {
    const rough = f(1 / f(Math.sqrt(d)));
    const inv = f(f(f(f(rough * rough) * f(d * -0.5)) + 1.5) * rough);
    words[k * 4] = a | (b << 16);
    floats[k * 4 + 1] = f(dx * inv);
    floats[k * 4 + 2] = f(dy * inv);
    floats[k * 4 + 3] = f(1 - f(f(d * invDiameter) * inv));
  });
  return words;
}

/** Where `words` lies in `heap` (an Int32Array over the module's memory), or -1. */
export function findWords(heap, words) {
  for (let at = heap.indexOf(words[0]); at >= 0; at = heap.indexOf(words[0], at + 1)) {
    let k = 1;
    while (k < words.length && heap[at + k] === words[k]) k++;
    if (k === words.length) return at;
  }
  return -1;
}
