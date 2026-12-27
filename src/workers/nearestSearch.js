// E-724: the nearest of a type (`nearest` in static neighborAggregates) for an entity whose neighbour list was cut at
// spatial.maxNeighbors, or whose type has `list: false` (its lists end where its separation does). The publish picks the nearest
// out of the list, and a list that is full of friends holds no enemy: in a crowd 7 soldiers in 10 with an enemy in their
// visualRange were told there was none. For those entities alone the grid's cells are walked, ring after ring, until no farther
// one can hold a nearer one or the range ends (wasm/spatialNearest.c). So the answer is the one a list without a cap would give.
//
// Most of an army has no enemy in reach, and should cost nothing. So first each wanted type marks the cells it is in: with none in
// reach nobody looks. And in a crowd many look at the same cells: the first copies who is wanted there, the rest read the copy.
//
// A spatial worker runs it for the lists it rebuilt this frame (spatialWorker.js: _takeNearest before the publish, which then
// leaves the nearest row of those entities alone, and _searchNearest after it). A scene whose lists fit never gets here.

/** askersOf's "this class asks for no nearest". */
const NONE = 255;

/** One wanted type, and the map of where it is. */
class Wanted {
  constructor(lo, span, seenByte) {
    /** Its first slot, and how many. */
    this.lo = lo;
    this.span = span;
    /** Its map: a byte a cell, the number of the last search that saw one of the type there. */
    this.seenByte = seenByte;
    /** This search's, 1 to 127 (0: none yet). */
    this.stamp = 0;
    /** Its longest half extent (px): a range reaches an entity's edge, as the neighbour list's does. */
    this.half = 0;
  }
}

/** One class that asks for the nearest of a type, and its entities to search for this frame. */
class Askers {
  constructor(wanted, count, config, cutConfig, always, most) {
    this.wanted = wanted;
    /** nearest.count. */
    this.count = count;
    /** Its class byte, and the one under which the publish leaves the nearest row alone. */
    this.config = config;
    this.cutConfig = cutConfig;
    /** Its lists end before its visualRange (`list: false`): each one rebuilt is searched for, cut or not. */
    this.always = always;
    this.list = new Int32Array(most);
    this.due = 0;
  }
}

/** The searches of a scene's types, in one spatial worker. */
export class NearestSearch {
  /**
   * @param {{ classes: object[], nearestSlots: number }} spec the scene's aggregates (gridMetadata.aggregates)
   * @param {number} entityCount
   * @param {object} kernel bindSpatialNearest's
   * @param {{ cellSize: number, gridWidth: number, gridHeight: number }} grid
   */
  constructor(spec, entityCount, kernel, { cellSize, gridWidth, gridHeight }) {
    this.kernel = kernel;
    this.gridWidth = gridWidth;
    this.gridHeight = gridHeight;
    this.cellSize = cellSize;
    this.invCellSize = 1 / cellSize;
    this.slots = spec.nearestSlots;
    /** Per entity, the generation whose pose was seen (at first, none that is), and the same two by two. */
    this.lifeOf = new Uint16Array(entityCount + (entityCount & 1)).fill(0xffff);
    this.livesOf = new Int32Array(this.lifeOf.buffer);
    /** Per class byte: its place in `askers`, or NONE. */
    this.askersOf = new Uint8Array(256).fill(NONE);
    this.askers = [];
    this.wanted = [];
    /** Whether a class is searched for with every list. */
    this.always = false;
    spec.classes.forEach((c, k) => {
      if (c.nearK === 0) return;
      const always = c.listReach !== Infinity;
      this.always ||= always;
      const span = Math.min(c.nearSpan, entityCount - c.nearLo);
      let wanted = this.wanted.find((w) => w.lo === c.nearLo && w.span === span);
      if (wanted === undefined) {
        wanted = new Wanted(c.nearLo, span, kernel.seenByte + this.wanted.length * kernel.seenStride);
        this.wanted.push(wanted);
      }
      this.askersOf[k + 1] = this.askers.length;
      this.askers.push(new Askers(wanted, c.nearK, k + 1, always ? k + 1 : c.cutConfig, always, c.endIndex - c.startIndex));
    });
  }

  /**
   * Before the publish: of the lists rebuilt this frame, the cut ones whose class asks for a nearest, and all of a class that gave
   * its lists up. The class byte of those cut becomes the one without a nearest, so nobody reads the publish's "none" while the
   * search has not come; run() gives it back.
   * @param {ArrayLike<number>} rebuilt entity ids
   * @param {number} count
   * @param {Uint8Array} cutOf per entity, 1 where its list was cut
   * @param {Uint8Array} classOf per entity, its class byte
   * @returns {number} how many
   */
  take(rebuilt, count, cutOf, classOf) {
    const { askers, askersOf, always } = this;
    let taken = 0;
    for (let k = 0; k < count; k++) {
      const e = rebuilt[k];
      if (cutOf[e] === 0 && !always) continue;
      const at = askersOf[classOf[e]];
      if (at === NONE) continue;
      const a = askers[at];
      if (cutOf[e] === 0 && !a.always) continue;
      classOf[e] = a.cutConfig;
      a.list[a.due++] = e;
      taken++;
    }
    return taken;
  }

  /**
   * After the publish: the nearest rows of those taken.
   * @param {{ classOf: Uint8Array, active: Uint8Array, life: ArrayLike<number>, range: Float32Array,
   *   visualRange: Float32Array, refreshPose: (e: number) => void }} world `range` is the kernel's: how far each list was
   *   gathered. Of those whose list ended early it becomes their visualRange here; the next frame's search writes it again.
   */
  run(world) {
    const { askers, wanted, kernel } = this;
    const { classOf, range, visualRange } = world;
    const batch = kernel.list;
    for (let w = 0; w < wanted.length; w++) {
      const type = wanted[w];
      let seen = false;
      let copied = 0;
      for (let k = 0; k < askers.length; k++) {
        const { due, list, always, config } = askers[k];
        if (due === 0 || askers[k].wanted !== type) continue;
        if (!seen) this._see(type, world);
        seen = true;
        for (let i = 0; i < due; i++) {
          const e = list[i];
          batch[i] = e;
          classOf[e] = config;
          if (always) range[e] = visualRange[e];
        }
        copied = this._search(askers[k], copied);
        askers[k].due = 0;
      }
    }
  }

  /** Marks where the type is. */
  _see(type, world) {
    const { lo, span } = type;
    const { life } = world;
    const { livesOf } = this;
    // An entity spawned in a dead one's slot is alive at once, and has its pose only when its spatial worker has binned it, a
    // frame or more later: until then it would be taken for where the dead one lay.
    const lives = new Int32Array(life.buffer, life.byteOffset, life.length >> 1);
    const last = (lo + span) >> 1;
    for (let two = lo >> 1; two < last; two++) if (livesOf[two] !== lives[two]) this._refresh(two * 2, two * 2 + 2, world);
    if ((lo + span) & 1) this._refresh(lo + span - 1, lo + span, world);
    const { kernel, invCellSize, gridWidth, gridHeight } = this;
    type.stamp = (type.stamp % 127) + 1;
    type.half = kernel.mark(lo, lo + span, kernel.posByte, invCellSize, gridWidth, gridHeight, type.seenByte, type.stamp);
  }

  /** The poses of those alive whose generation was not seen, in [first, end). */
  _refresh(first, end, { active, life, refreshPose }) {
    const { lifeOf } = this;
    for (let e = first; e < end; e++) {
      if (lifeOf[e] === life[e] || active[e] === 0) continue;
      lifeOf[e] = life[e];
      refreshPose(e);
    }
  }

  /** @returns {number} how much is copied of the type's cells by now */
  _search({ wanted, count, due }, copied) {
    const { kernel, gridWidth, gridHeight, cellSize, invCellSize, slots } = this;
    return kernel.search(
      due, kernel.listByte, kernel.posByte, kernel.rangeByte, kernel.gridByte, kernel.cellByteSize, kernel.cellIdStride, kernel.cellHeaderIds,
      gridWidth, gridHeight, cellSize, invCellSize, wanted.lo, wanted.span, wanted.half, wanted.seenByte, wanted.stamp,
      count, slots, kernel.indexByte, kernel.distanceByte, kernel.countByte, kernel.copyByte, kernel.fourByte, kernel.mostFours, copied,
    );
  }
}
