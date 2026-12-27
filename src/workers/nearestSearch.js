// E-724: the nearest of a type (`nearest` in static neighborAggregates) for an entity whose neighbour list was cut at
// spatial.maxNeighbors. The publish picks the nearest out of the list, and a list that is full of friends holds no enemy: in a
// crowd 7 soldiers in 10 with an enemy in their visualRange were told there was none. For those entities alone, the wanted type
// is sorted into squares, and each looks in its own square and then in the ring of squares round it, ring after ring, until no
// farther one can hold a nearer one or its range ends. So the answer is the one a list without a cap would give.
//
// A spatial worker runs it for the lists it rebuilt this frame (spatialWorker.js: _takeCutNearest before the publish, which then
// leaves the nearest row of those entities alone, and _searchCutNearest after it). A scene whose lists fit never gets here.

/** Squares at most, however large the world is: their counts are cleared at each search. */
const MOST_SQUARES = 65536;
/** Squares to the range: more open fewer candidates, and take longer to walk. 2 to 5 cost the same within a tenth. */
const RINGS = 3;
/** askersOf's "this class asks for no nearest". */
const NONE = 255;
/** Over a float32's rounding: whoever is within a range is within its square times this. */
const ROUNDING = 1 + 1e-6;

const EMPTY_I32 = new Int32Array(0);
const EMPTY_U8 = new Uint8Array(0);
const EMPTY_F32 = new Float32Array(0);

/** One wanted type, sorted into squares. */
class Squares {
  /**
   * @param {number} lo the type's first slot
   * @param {number} span its slots
   * @param {number} worldWidth
   * @param {number} worldHeight
   */
  constructor(lo, span, worldWidth, worldHeight) {
    this.lo = lo;
    this.span = span;
    this.worldWidth = worldWidth;
    this.worldHeight = worldHeight;
    this.smallest = Math.max(1, Math.sqrt((worldWidth * worldHeight) / MOST_SQUARES)) + 0.5;
    /** This search's squares: their side (px), and how many. */
    this.size = this.smallest;
    this.columns = 0;
    this.rows = 0;
    /** The largest half extent of the type: a range reaches an entity's edge, as the neighbour list's does. */
    this.mostHalf = 0.5;
    /** Square q holds the entries [start[q], start[q + 1]) of ids, x, y and half. */
    this.start = EMPTY_I32;
    this.next = EMPTY_I32;
    /** 1 where somebody of the type is within the longest range: elsewhere nobody has to look. */
    this.near = EMPTY_U8;
    this.inRow = EMPTY_U8;
    this.lastRow = EMPTY_I32;
    this.found = EMPTY_I32;
    this.square = EMPTY_I32;
    this.ids = EMPTY_I32;
    this.x = EMPTY_F32;
    this.y = EMPTY_F32;
    this.half = EMPTY_F32;
    /** Per slot of the type, the generation whose pose the last search saw (-1: none). */
    this.lifeOf = EMPTY_I32;
  }

  /** The arrays, at the first search: a scene whose lists are never cut keeps none. */
  _allocate() {
    const columns = Math.floor(this.worldWidth / this.smallest) + 1;
    const squares = columns * (Math.floor(this.worldHeight / this.smallest) + 1);
    this.start = new Int32Array(squares + 1);
    this.next = new Int32Array(squares);
    this.near = new Uint8Array(squares);
    this.inRow = new Uint8Array(squares);
    this.lastRow = new Int32Array(columns);
    this.found = new Int32Array(this.span);
    this.square = new Int32Array(this.span);
    this.ids = new Int32Array(this.span);
    this.x = new Float32Array(this.span);
    this.y = new Float32Array(this.span);
    this.half = new Float32Array(this.span);
    this.lifeOf = new Int32Array(this.span).fill(-1);
  }

  /**
   * Sorts the type's living entities by where they are, in squares that suit the ranges that will look.
   * @param {object} world NearestSearch.run's
   * @param {number} meanRange of those who look (px)
   * @param {number} mostRange
   */
  fill(world, meanRange, mostRange) {
    if (this.start.length === 0) this._allocate();
    this.size = Math.max(meanRange / RINGS, this.smallest);
    this.columns = Math.floor(this.worldWidth / this.size) + 1;
    this.rows = Math.floor(this.worldHeight / this.size) + 1;
    const count = this._findLiving(world);
    this._sort(world.poses, count);
    this._markNear(Math.ceil((mostRange + this.mostHalf) / this.size));
  }

  /** The type's entities that a grid cell would hold, into `found`; each one's pose its own. @returns {number} how many */
  _findLiving({ active, colliderActive, spriteActive, life, refreshPose }) {
    const { lo, span, found, lifeOf } = this;
    let count = 0;
    for (let e = lo; e < lo + span; e++) {
      found[count] = e;
      count += active[e] !== 0 && (colliderActive[e] !== 0 || spriteActive[e] !== 0) ? 1 : 0;
    }
    // An entity spawned in a dead one's slot is alive at once, and has its pose only when its spatial worker has binned it, a
    // frame or more later: until then it would be found where the dead one lay.
    for (let k = 0; k < count; k++) {
      const e = found[k];
      if (lifeOf[e - lo] === life[e]) continue;
      lifeOf[e - lo] = life[e];
      refreshPose(e);
    }
    return count;
  }

  /** `found` into the squares. */
  _sort(poses, count) {
    const { columns, rows, start, next, found, square, ids, x, y, half } = this;
    const inverse = 1 / this.size;
    const squares = columns * rows;
    start.fill(0, 0, squares + 1);
    let mostHalf = 0.5;
    for (let k = 0; k < count; k++) {
      const at = found[k] * 4;
      // Out of the world: in the square of its edge, whose far side has no end (search's bounds hold there too).
      let c = (poses[at] * inverse) | 0;
      let r = (poses[at + 1] * inverse) | 0;
      c = c < 0 ? 0 : c >= columns ? columns - 1 : c;
      r = r < 0 ? 0 : r >= rows ? rows - 1 : r;
      const q = r * columns + c;
      square[k] = q;
      start[q + 1]++;
      if (poses[at + 2] > mostHalf) mostHalf = poses[at + 2];
    }
    this.mostHalf = mostHalf;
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
      half[at] = poses[e * 4 + 2];
    }
  }

  /** near: the squares with somebody `rings` or fewer away. Along the rows both ways, then along the columns. */
  _markNear(rings) {
    const { columns, rows, start, near, inRow, lastRow } = this;
    for (let r = 0; r < rows; r++) {
      const row = r * columns;
      let last = -1 - rings;
      for (let c = 0; c < columns; c++) {
        if (start[row + c] !== start[row + c + 1]) last = c;
        inRow[row + c] = c - last <= rings ? 1 : 0;
      }
      last = columns + rings;
      for (let c = columns - 1; c >= 0; c--) {
        if (start[row + c] !== start[row + c + 1]) last = c;
        if (last - c <= rings) inRow[row + c] = 1;
      }
    }
    lastRow.fill(-1 - rings);
    for (let r = 0; r < rows; r++) {
      const row = r * columns;
      for (let c = 0; c < columns; c++) {
        if (inRow[row + c] !== 0) lastRow[c] = r;
        near[row + c] = r - lastRow[c] <= rings ? 1 : 0;
      }
    }
    lastRow.fill(rows + rings);
    for (let r = rows - 1; r >= 0; r--) {
      const row = r * columns;
      for (let c = 0; c < columns; c++) {
        if (inRow[row + c] !== 0) lastRow[c] = r;
        if (lastRow[c] - r <= rings) near[row + c] = 1;
      }
    }
  }
}

/** One class that asks for the nearest of a type, and its entities whose list was cut this frame. */
class Askers {
  constructor(squares, count, config, cutConfig, most) {
    this.squares = squares;
    /** nearest.count. */
    this.count = count;
    /** Its class byte, and the one under which the publish leaves the nearest row alone. */
    this.config = config;
    this.cutConfig = cutConfig;
    this.list = new Int32Array(most);
    this.due = 0;
  }
}

/** The searches of a scene's types, in one spatial worker. */
export class NearestSearch {
  /**
   * @param {{ classes: object[] }} spec the scene's aggregates (resolveNeighborAggregates)
   * @param {number} entityCount
   * @param {number} worldWidth
   * @param {number} worldHeight
   */
  constructor(spec, entityCount, worldWidth, worldHeight) {
    /** Per class byte: its place in `askers`, or NONE. */
    this.askersOf = new Uint8Array(256).fill(NONE);
    this.askers = [];
    this.squares = [];
    spec.classes.forEach((c, k) => {
      if (c.cutConfig === 0) return;
      const span = Math.min(c.nearSpan, entityCount - c.nearLo);
      let squares = this.squares.find((s) => s.lo === c.nearLo && s.span === span);
      if (squares === undefined) {
        squares = new Squares(c.nearLo, span, worldWidth, worldHeight);
        this.squares.push(squares);
      }
      this.askersOf[k + 1] = this.askers.length;
      this.askers.push(new Askers(squares, c.nearK, k + 1, c.cutConfig, c.endIndex - c.startIndex));
    });
  }

  /**
   * Before the publish: of the lists rebuilt this frame, the cut ones whose class asks for a nearest. Their class byte becomes the
   * one without it, so nobody reads the publish's "none" while the search has not come; run() gives it back.
   * @param {ArrayLike<number>} rebuilt entity ids
   * @param {number} count
   * @param {Uint8Array} cutOf per entity, 1 where its list was cut
   * @param {Uint8Array} classOf per entity, its class byte
   * @returns {number} how many
   */
  take(rebuilt, count, cutOf, classOf) {
    const { askers, askersOf } = this;
    let taken = 0;
    for (let k = 0; k < count; k++) {
      const e = rebuilt[k];
      if (cutOf[e] === 0) continue;
      const at = askersOf[classOf[e]];
      if (at === NONE) continue;
      const a = askers[at];
      classOf[e] = a.cutConfig;
      a.list[a.due++] = e;
      taken++;
    }
    return taken;
  }

  /**
   * After the publish: the nearest rows of those taken.
   * @param {{ classOf: Uint8Array, active: Uint8Array, colliderActive: Uint8Array, spriteActive: Uint8Array,
   *   life: ArrayLike<number>, poses: Float32Array, range: Float32Array, refreshPose: (e: number) => void }} world
   * @param {{ nearestIndex: Int32Array, nearestDistanceSq: Float32Array, nearestCount: Uint16Array, nearestSlots: number }} out
   */
  run(world, out) {
    const { askers, squares } = this;
    for (let s = 0; s < squares.length; s++) {
      let due = 0;
      let sum = 0.5;
      let most = 0.5;
      for (let k = 0; k < askers.length; k++) {
        const a = askers[k];
        if (a.squares !== squares[s]) continue;
        due += a.due;
        for (let i = 0; i < a.due; i++) {
          const r = world.range[a.list[i]];
          sum += r;
          if (r > most) most = r;
        }
      }
      if (due > 0) squares[s].fill(world, sum / due, most);
    }
    for (let k = 0; k < askers.length; k++) {
      const a = askers[k];
      if (a.due === 0) continue;
      search(a, world.poses, world.range, out);
      for (let i = 0; i < a.due; i++) world.classOf[a.list[i]] = a.config;
      a.due = 0;
    }
  }
}

/** The `count` nearest within the range of each entity in the list, nearest first, into its row. */
function search(askers, poses, range, out) {
  const { squares, count, list, due } = askers;
  const { size, columns, rows, start, near, ids, x, y, half } = squares;
  const { nearestIndex, nearestDistanceSq, nearestCount, nearestSlots } = out;
  const inverse = 1 / size;
  const mostHalf = +squares.mostHalf;
  for (let k = 0; k < due; k++) {
    const e = list[k];
    const myX = +poses[e * 4];
    const myY = +poses[e * 4 + 1];
    const myRange = +range[e];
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
    const reach = myRange + mostHalf;
    const rings = Math.ceil(reach * inverse);
    // Nobody at `limit` or farther can enter the row: the range until it is full, then its last.
    let limit = reach * reach * ROUNDING;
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
            const d2 = dx * dx + dy * dy;
            const dSq = Math.fround(d2);
            // Not `>=`: a place that is no number is nowhere near.
            if (!(dSq < limit)) continue;
            // The neighbour list's own test: the range reaches its edge.
            const effective = myRange + half[at];
            if (!(d2 < effective * effective)) continue;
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
