// E-724: the nearest of a type within `nearest.reach` (static neighborAggregates), searched on its own and not picked out
// of the entity's neighbour list. The list has to hold everybody in reach, of every type, to find one: in a crowd that is
// hundreds of ids an entity. Here only the wanted type is sorted into squares, and each entity looks in its own square and
// then in the ring of squares round it, ring after ring, until no farther one can hold a nearer one. So it is exact, and
// costs the few squares it opens.
//
// A spatial worker runs it for the entities it owns, after its poses (spatialWorker.js, _searchNearest). The poses and the
// schedule are the lists': entityPosData, and one frame in every neighborTickInterval.

/** Squares at most, however large the world is: their counts are cleared every frame. */
const MOST_SQUARES = 65536;
/** Squares to the reach: more open fewer candidates, and take longer to walk. 2 to 5 cost the same within a tenth. */
const RINGS = 3;

/** One wanted type, sorted into squares. */
class Squares {
  /**
   * @param {{ lo: number, span: number, reach: number }} wanted the type's slots, and the longest reach that looks for it
   * @param {number} worldWidth
   * @param {number} worldHeight
   */
  constructor({ lo, span, reach }, worldWidth, worldHeight) {
    this.lo = lo;
    this.span = span;
    this.size = Math.max(reach / RINGS, Math.sqrt((worldWidth * worldHeight) / MOST_SQUARES), 1);
    this.columns = Math.floor(worldWidth / this.size) + 1;
    this.rows = Math.floor(worldHeight / this.size) + 1;
    /** Rings that can hold somebody within the longest reach. */
    this.rings = Math.ceil(reach / this.size);
    const squares = this.columns * this.rows;
    /** Square q holds the entries [start[q], start[q + 1]) of ids, x and y. */
    this.start = new Int32Array(squares + 1);
    this.next = new Int32Array(squares);
    /** 1 where somebody of the type is within the rings: elsewhere nobody has to look. */
    this.near = new Uint8Array(squares);
    this.occupied = new Uint8Array(squares);
    this.found = new Int32Array(span);
    this.square = new Int32Array(span);
    this.ids = new Int32Array(span);
    this.x = new Float32Array(span);
    this.y = new Float32Array(span);
    this.count = 0;
  }

  /** Sorts the type's living entities by where they are. */
  fill(active, colliderActive, poses) {
    const { lo, span, columns, rows, start, next, near, occupied, found, square, ids, x, y, rings } = this;
    const inverse = 1 / this.size;
    const squares = columns * rows;
    start.fill(0);
    let count = 0;
    for (let e = lo; e < lo + span; e++) {
      found[count] = e;
      count += active[e] !== 0 && colliderActive[e] !== 0 ? 1 : 0;
    }
    this.count = count;
    for (let k = 0; k < count; k++) {
      const at = found[k] * 4;
      let c = (poses[at] * inverse) | 0;
      let r = (poses[at + 1] * inverse) | 0;
      // Out of the world: in the square of its edge, whose far side has no end (search's bounds hold there too).
      c = c < 0 ? 0 : c >= columns ? columns - 1 : c;
      r = r < 0 ? 0 : r >= rows ? rows - 1 : r;
      const q = r * columns + c;
      square[k] = q;
      start[q + 1]++;
    }
    for (let q = 0; q < squares; q++) {
      next[q] = start[q];
      start[q + 1] += start[q];
    }
    for (let k = 0; k < count; k++) {
      const e = found[k];
      const at = next[square[k]]++;
      ids[at] = e;
      x[at] = poses[e * 4];
      y[at] = poses[e * 4 + 1];
    }
    // The squares within the rings of one that has somebody: along the rows, then down the columns.
    near.fill(0);
    occupied.fill(0);
    for (let r = 0; r < rows; r++) {
      const row = r * columns;
      if (start[row] === start[row + columns]) continue;
      for (let c = 0; c < columns; c++) {
        if (start[row + c] === start[row + c + 1]) continue;
        occupied.fill(1, row + Math.max(0, c - rings), row + Math.min(columns, c + rings + 1));
      }
      for (let to = Math.max(0, r - rings); to <= Math.min(rows - 1, r + rings); to++) {
        const into = to * columns;
        for (let c = 0; c < columns; c++) near[into + c] |= occupied[row + c];
      }
    }
  }
}

/** Who asks for one type with one count and one reach, and their entities due this frame. */
class Askers {
  constructor(squares, count, reach, most) {
    this.squares = squares;
    this.count = count;
    this.reach = reach;
    this.list = new Int32Array(most);
    this.due = 0;
  }
}

/** The searches of a scene's types, in one spatial worker. */
export class NearestSearch {
  /**
   * @param {object} spec the scene's aggregates (resolveNeighborAggregates): the classes with a nearReach search here
   * @param {number} entityCount
   * @param {number} worldWidth
   * @param {number} worldHeight
   */
  constructor(spec, entityCount, worldWidth, worldHeight) {
    /** Per class byte (aggClass): its place in `askers`, or 255. */
    this.askersOf = new Uint8Array(256).fill(255);
    this.askers = [];
    this.squares = [];
    const wanted = new Map();
    for (const c of spec.classes) {
      if (!(c.nearReach > 0)) continue;
      const span = Math.min(c.nearSpan, entityCount - c.nearLo);
      const key = `${c.nearLo}:${span}`;
      const one = wanted.get(key) ?? { lo: c.nearLo, span, reach: 0, squares: null };
      one.reach = Math.max(one.reach, c.nearReach);
      wanted.set(key, one);
    }
    for (const one of wanted.values()) this.squares.push(one.squares = new Squares(one, worldWidth, worldHeight));
    spec.classes.forEach((c, k) => {
      if (!(c.nearReach > 0)) return;
      const { squares } = wanted.get(`${c.nearLo}:${Math.min(c.nearSpan, entityCount - c.nearLo)}`);
      this.askersOf[k + 1] = this.askers.length;
      this.askers.push(new Askers(squares, c.nearK, c.nearReach, c.endIndex - c.startIndex));
    });
    /** Per entity, the generation it was last searched in: whoever is new does not wait for its frame. */
    this.lifeOf = new Int32Array(entityCount).fill(-1);
    this.frame = 0;
  }

  /** Whether the type of class byte `c` searches here: its nearest row is not its list's. */
  has(c) {
    return this.askersOf[c] !== 255;
  }

  /**
   * One frame: who of the worker's entities is due, the types they look for into squares, and their rows.
   * @param {{ owned: ArrayLike<number>, ownedCount: number, classOf: Uint8Array, active: Uint8Array, colliderActive: Uint8Array,
   *   life: ArrayLike<number>, poses: Float32Array, interval: number }} world
   * @param {{ nearestIndex: Int32Array, nearestDistanceSq: Float32Array, nearestCount: Uint16Array, nearestSlots: number }} out
   */
  run(world, out) {
    this._gather(world);
    for (const squares of this.squares) {
      if (this.askers.some((a) => a.squares === squares && a.due > 0)) squares.fill(world.active, world.colliderActive, world.poses);
    }
    for (const askers of this.askers) if (askers.due > 0) search(askers, world.poses, out);
  }

  _gather({ owned, ownedCount, classOf, active, life, interval }) {
    const { askers, askersOf, lifeOf } = this;
    for (const a of askers) a.due = 0;
    const phase = this.frame % interval;
    this.frame++;
    for (let k = 0; k < ownedCount; k++) {
      const e = owned[k];
      const at = askersOf[classOf[e]];
      if (at === 255 || active[e] === 0) continue;
      const lives = life[e];
      if (e % interval !== phase && lifeOf[e] === lives) continue;
      lifeOf[e] = lives;
      const a = askers[at];
      a.list[a.due++] = e;
    }
  }
}

/** The `count` nearest within the reach of each due entity, nearest first, into its row. */
function search(askers, poses, out) {
  const { squares, count, list, due } = askers;
  const { size, columns, rows, start, near, ids, x, y } = squares;
  const { nearestIndex, nearestDistanceSq, nearestCount, nearestSlots } = out;
  const inverse = 1 / size;
  const reachSq = askers.reach * askers.reach;
  const rings = Math.ceil(askers.reach / size);
  for (let k = 0; k < due; k++) {
    const e = list[k];
    const myX = +poses[e * 4];
    const myY = +poses[e * 4 + 1];
    let c = (myX * inverse) | 0;
    let r = (myY * inverse) | 0;
    c = c < 0 ? 0 : c >= columns ? columns - 1 : c;
    r = r < 0 ? 0 : r >= rows ? rows - 1 : r;
    if (near[r * columns + c] === 0) {
      nearestCount[e] = 0;
      continue;
    }
    const base = e * nearestSlots;
    const last = base + count - 1;
    // Nobody at `limit` or farther can enter the row: the reach until it is full, then its last.
    let limit = reachSq;
    let n = 0;
    // To the nearest side of its own square: a square of ring q is at least that and q - 1 squares away.
    const side = Math.min(myX - c * size, (c + 1) * size - myX, myY - r * size, (r + 1) * size - myY);
    for (let ring = 0; ring <= rings; ring++) {
      const off = (ring - 1) * size + side;
      if (ring > 0 && off > 0 && off * off >= limit) break;
      const top = r - ring;
      const bottom = r + ring;
      for (let row = top < 0 ? 0 : top; row <= bottom && row < rows; row++) {
        const dRow = row < r ? myY - (row + 1) * size : row > r ? row * size - myY : 0;
        const dRowSq = dRow * dRow;
        if (dRowSq >= limit) continue;
        // The whole of the ring's first and last rows, and the two ends of the others.
        const step = row === top || row === bottom ? 1 : 2 * ring;
        for (let column = c - ring; column <= c + ring; column += step) {
          if (column < 0 || column >= columns) continue;
          const q = row * columns + column;
          const to = start[q + 1];
          let at = start[q];
          if (at === to) continue;
          const dColumn = column < c ? myX - (column + 1) * size : column > c ? column * size - myX : 0;
          if (dColumn * dColumn + dRowSq >= limit) continue;
          for (; at < to; at++) {
            const dx = x[at] - myX;
            const dy = y[at] - myY;
            const dSq = Math.fround(dx * dx + dy * dy);
            // Not `>=`: a place that is no number is nowhere near.
            if (!(dSq < limit)) continue;
            const id = ids[at];
            if (id === e) continue;
            let slot = n < count ? base + n++ : last;
            while (slot > base && dSq < nearestDistanceSq[slot - 1]) {
              nearestDistanceSq[slot] = nearestDistanceSq[slot - 1];
              nearestIndex[slot] = nearestIndex[slot - 1];
              slot--;
            }
            nearestDistanceSq[slot] = dSq;
            nearestIndex[slot] = id;
            if (n === count) limit = nearestDistanceSq[last];
          }
        }
      }
    }
    nearestCount[e] = n;
  }
}
