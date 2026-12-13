// spatialOwnership.js - which grid rows each spatial worker owns, the edges moved by what each worker's frames cost (E-586).
//
// With several spatial workers each one rebuilds the cells of its rows and searches the lists of the entities whose home
// row is one of them. A search reaches R cells past its own row, so with small blocks of rows in turn (blocks of 2
// against a radius of 2 to 3 cells, E-295) about 60 % of the rows a worker searches are another's, and both workers pull
// the same cells and poses through their caches. Here each worker owns one contiguous range of rows, so the searches
// overlap only at the ranges' edges.
//
// A range of fixed edges is uneven where the entities gather (E-295: rowsPerBlock 20 in Boids, 11 % between the two
// workers). So the edges move: every OWN_PERIOD frames worker 0 reads each worker's work (the ms its frames took) and
// each row's load (its cells' counts, squared, plus the row: what its rebuild and its searches cost), scales the loads
// of each worker's rows by what that worker's frames actually cost for them, and places the edges where those costs
// split evenly (rebalanceOwnership). Counts alone missed where the lists are rebuilt
// (E-586's first try, R-2182: Predator from the save, one worker 13-26 % more lists); the measured time sees everything.
//
// The edges move by a hand-over no row is ever owned twice in: worker 0 proposes a new map (seq + 1) when every worker
// holds the last one; each worker, at the start of its frame, gives up the rows it loses at once and says so
// (released[w] = seq), and takes a row it gains only once that row's old owner has given it up. A row between two owners
// keeps its cells and its lists as they were for that frame or two. When every worker holds its rows (acquired[w] = seq)
// the proposal is the committed map, and the next one may come.
//
// Layout (one SharedArrayBuffer, made by the scene, read and written by the spatial workers):
//   Int32 words 0 .. 63: [0] seq, [1 + w] released by worker w, [1 + MAX + w] acquired by worker w
//   bytes 256 ..: per worker, a cache line of its own: Float64 [0] its frames' work in ms, summed, [1] its frames
//   then the committed map (one byte a row), the proposal (one byte a row)
//   then, on a line of its own: each row's load (Int32, written by the row's owner after each full rebuild)

export const OWN_MAX_WORKERS = 16;
export const OWN_SEQ = 0;
export const OWN_RELEASED = 1;
export const OWN_ACQUIRED = 1 + OWN_MAX_WORKERS;
const HEADER_BYTES = 256;
const LINE = 64;
/** Float64 elements of a worker's line in the time region. */
export const OWN_TIME_STRIDE = LINE / 8;

const alignLine = (n) => (n + LINE - 1) & ~(LINE - 1);

/** Byte offsets of the regions for `rows` grid rows. */
export function spatialOwnershipLayout(rows) {
  const h = rows | 0;
  const timeByte = HEADER_BYTES;
  const committedByte = timeByte + OWN_MAX_WORKERS * LINE;
  const proposalByte = committedByte + h;
  const loadByte = alignLine(proposalByte + h);
  return { timeByte, committedByte, proposalByte, loadByte, bytes: alignLine(loadByte + h * 4) };
}

/**
 * The map that gives each of `workers` workers one contiguous range of rows, its edges on multiples of `block` rows,
 * so each range holds about an equal share of `cost` (one value a row; null: an equal share of the rows). Worker 0
 * takes the first range, and each worker at least one block while there are blocks enough. Writes `out` (a byte a
 * row) and returns the largest share over the mean (1 = even).
 * @param {ArrayLike<number> | null} cost
 * @param {number} rows
 * @param {number} workers
 * @param {number} block
 * @param {Uint8Array} out
 */
export function contiguousOwnership(cost, rows, workers, block, out) {
  const h = rows | 0;
  const w = Math.max(1, workers | 0);
  const b = Math.max(1, block | 0);
  const blocks = Math.ceil(h / b);
  let total = 0;
  if (cost !== null) for (let r = 0; r < h; r++) total += cost[r] > 0 ? cost[r] : 0;
  const byRows = !(total > 0);
  if (byRows) total = h;
  let owner = 0;
  let acc = 0;
  let share = 0;
  let worst = 0;
  for (let k = 0; k < blocks; k++) {
    const r0 = k * b;
    const r1 = r0 + b < h ? r0 + b : h;
    let blockCost = 0;
    for (let r = r0; r < r1; r++) blockCost += byRows ? 1 : cost[r] > 0 ? cost[r] : 0;
    // The next worker starts here once this one holds its share (the edge on the block nearest it), or when the blocks
    // left are only enough to give each worker after it one.
    const left = blocks - k;
    const after = w - 1 - owner;
    if (owner < w - 1 && k > 0 && (left <= after || acc + blockCost / 2 > ((owner + 1) * total) / w)) {
      if (share > worst) worst = share;
      owner++;
      share = 0;
    }
    for (let r = r0; r < r1; r++) out[r] = owner;
    acc += blockCost;
    share += blockCost;
  }
  if (share > worst) worst = share;
  return (worst * w) / total;
}

/**
 * Worker 0's weighing (E-586): from each worker's work over the last period (`ms[w]`, its mean ms a frame) and each
 * row's `load`, the map whose edges split the work evenly. A worker's rows cost what its frames took, shared among them
 * by their loads (a row: its load plus one, so empty rows still weigh their cells' clear and copy). Part of a frame's
 * work does not follow the rows (each worker reads every entity to bin its own), so a row handed over costs its new
 * owner less than its old one's share said: the edges approach the even split from the side they started on, in a
 * weighing or a few, and never overshoot it. Writes `out` and returns true when it differs from
 * `committed`, the work's largest share is over `imbalance` times the mean, and the new map is expected to take
 * `minGain` or more off it; else false (out then holds nothing useful).
 * @param {ArrayLike<number>} load each row's load
 * @param {Uint8Array} committed each row's owner
 * @param {ArrayLike<number>} ms each worker's mean work a frame
 * @param {number} rows
 * @param {number} workers
 * @param {number} block edge granularity in rows
 * @param {number} imbalance
 * @param {number} minGain
 * @param {Float64Array} cost scratch, rows long
 * @param {Uint8Array} out
 */
export function rebalanceOwnership(load, committed, ms, rows, workers, block, imbalance, minGain, cost, out) {
  const h = rows | 0;
  const w = workers | 0;
  let total = 0;
  let worst = 0;
  for (let k = 0; k < w; k++) {
    const t = ms[k];
    if (!(t > 0)) return false;
    total += t;
    if (t > worst) worst = t;
  }
  const now = (worst * w) / total;
  if (now <= imbalance) return false;
  // Each worker's rows' loads, then the factor that turns them into its ms.
  const shares = new Float64Array(w);
  for (let r = 0; r < h; r++) {
    const o = committed[r];
    if (o < w) shares[o] += (load[r] > 0 ? load[r] : 0) + 1;
  }
  for (let r = 0; r < h; r++) {
    const o = committed[r];
    cost[r] = o < w && shares[o] > 0 ? (((load[r] > 0 ? load[r] : 0) + 1) * ms[o]) / shares[o] : 0;
  }
  contiguousOwnership(cost, h, w, block, out);
  let changed = false;
  for (let r = 0; r < h; r++) {
    if (out[r] !== committed[r]) {
      changed = true;
      break;
    }
  }
  if (!changed) return false;
  // The work each range is expected to take under the new map: its rows' costs.
  const next = new Float64Array(w);
  let sum = 0;
  for (let r = 0; r < h; r++) {
    next[out[r]] += cost[r];
    sum += cost[r];
  }
  let after = 0;
  for (let k = 0; k < w; k++) if (next[k] > after) after = next[k];
  after = sum > 0 ? (after * w) / sum : now;
  return after <= now - minGain;
}

/**
 * The scene's ownership buffer for `workers` spatial workers over `rows` rows, both maps the equal split by rows (no
 * load yet), or null for one worker (it owns every row).
 */
export function createSpatialOwnership(rows, workers, block) {
  const w = workers | 0;
  if (w < 2 || w > OWN_MAX_WORKERS || !((rows | 0) > 0)) return null;
  const layout = spatialOwnershipLayout(rows);
  const sab = new SharedArrayBuffer(layout.bytes);
  const committed = new Uint8Array(sab, layout.committedByte, rows);
  contiguousOwnership(null, rows, w, block, committed);
  new Uint8Array(sab, layout.proposalByte, rows).set(committed);
  return sab;
}
