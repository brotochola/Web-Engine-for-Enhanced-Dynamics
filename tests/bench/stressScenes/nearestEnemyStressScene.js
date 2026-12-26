// nearestEnemyStressScene.js: two crowds that look for the nearest enemy in reach, and five ways to find it.
//
//   ?aim=reach       the spatial workers search the enemy's type for each soldier (nearest.reach, E-724), whose list is only
//                    who it touches
//   ?aim=neighbours  each soldier's visualRange is its reach, and the spatial workers name the nearest enemy
//                    (static neighborAggregates.nearest, ofType) from its neighbour list
//   ?aim=query       each soldier's list is only who it touches; its tick asks Grid.overlapCircle for the enemies in reach
//   ?aim=rings       the same, but it reads the grid's cells itself, ring by ring, and stops at the first that has one
//   ?aim=scouts      few scouts look (visualRange = reach, nearest of the enemy), one per SCOUT_CELL px, and the
//                    soldiers of a cell take one of the enemies theirs names
//   ?aim=none        nobody looks: what the scene costs by itself
//   ?units=20000 &reach=180 &every=20 (frames between two looks of a soldier) &neighbors=28 &interval=2
//
// Every pick is checked against the truth (all pairs) for a few soldiers a second: `stressSceneState()` says the share
// of the soldiers with an enemy in reach that found one, and how much farther than the nearest it was.

const { Camera, Collider, Component, GameObject, Grid, NeighborAggregates, Scene, SharedResource, SpriteRenderer, Transform, rng } = WEED;

const query = new URLSearchParams(typeof location !== 'undefined' ? (globalThis.WEED?.params?.toString?.() ?? location.search) : '');
const number = (name, fallback) => {
  const n = Number(query.get(name) ?? NaN);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
const AIM = query.get('aim') ?? 'query';
const UNITS = Math.floor(number('units', 20000) / 2) * 2;
const REACH = number('reach', 180);
const EVERY = Math.floor(number('every', 20));
const NEIGHBORS = Math.floor(number('neighbors', 28));
const INTERVAL = Math.floor(number('interval', 2));
const SCOUT_CELL = number('scoutCell', 64);
const SCOUT_COUNT = number('scoutCount', 16);
const TOUCH = 13;
const WORLD_W = 6400;
const WORLD_H = 4800;
const APART = 12;
const LAYERS = [2, 3];
const COLUMNS = Math.ceil(WORLD_W / SCOUT_CELL);
const ROWS = Math.ceil(WORLD_H / SCOUT_CELL);

export const stressSceneConfig = { requested: { aim: AIM, units: UNITS, reach: REACH } };

export class Aim extends SharedResource {
  static schema = {
    looked: { type: Int32Array, atomic: true },
    hadOne: { type: Int32Array, atomic: true },
    found: { type: Int32Array, atomic: true },
    /** Tenths of a px farther than the nearest, summed. */
    farther: { type: Int32Array, atomic: true },
    scoutOf: { type: Int32Array, length: 2 * COLUMNS * ROWS },
  };
}

class SoldierState extends Component {
  static ARRAY_SCHEMA = { side: Uint8Array, wait: Uint8Array, target: Int32Array, homeX: Float32Array, homeY: Float32Array };
}

const _found = new Int32Array(8192);

class Soldier extends GameObject {
  static components = [Collider, SpriteRenderer, SoldierState];

  onSpawned({ side = 0 } = {}) {
    const i = this.index;
    this.setSprite('_whiteCircle');
    SoldierState.side[i] = side;
    SoldierState.wait[i] = i % EVERY;
    SoldierState.target[i] = -1;
    SoldierState.homeX[i] = this.x;
    SoldierState.homeY[i] = this.y;
    SpriteRenderer.setTint(i, side === 0 ? 0x3060ff : 0xff3030);
    Collider.setRadius(i, 4.8);
    Collider.visualRange[i] = AIM === 'neighbours' ? REACH : TOUCH;
    Collider.setCollisionLayer(i, LAYERS[side]);
  }

  static tickAll(list, count) {
    const { side, wait, target, homeX, homeY } = SoldierState;
    const { x: X, y: Y } = Transform;
    const { separationX, separationY, nearestCount } = NeighborAggregates;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      // It sways round its place, and gives way, so the lists are never still.
      const px = separationX[i] * 12;
      const py = separationY[i] * 12;
      Transform.setPosition(i, X[i] + (homeX[i] - X[i]) * 0.05 + (rng() - 0.5) + px, Y[i] + (homeY[i] - Y[i]) * 0.05 + (rng() - 0.5) + py);
      if (wait[i]-- !== 0) continue;
      wait[i] = EVERY - 1;
      let best = -1;
      if (AIM === 'neighbours' || AIM === 'reach') {
        if (nearestCount[i] > 0) best = NeighborAggregates.nearestIndex[NeighborAggregates.nearestOffset(i)];
      } else if (AIM === 'query') best = byQuery(i, 1 - side[i]);
      else if (AIM === 'rings') best = byRings(i, 1 - side[i]);
      else if (AIM === 'scouts') best = byScout(i, side[i]);
      target[i] = best;
      if (AIM !== 'none' && rng() < 0.002) check(i, best);
    }
  }
}
class Blue extends Soldier {
  static get neighborAggregates() {
    return aggregates(Blue, Red);
  }
}
class Red extends Soldier {
  static get neighborAggregates() {
    return aggregates(Red, Blue);
  }
}
/** Kept apart from its own side alone: a scout that stands among them pushes nobody. */
function aggregates(own, enemy) {
  const separation = { radius: TOUCH, floor: 3, falloff: 'linear', ofType: own };
  if (AIM === 'neighbours') return { separation, nearest: { ofType: enemy, count: 1 } };
  if (AIM === 'reach') return { separation, nearest: { ofType: enemy, count: 1, reach: REACH } };
  return { separation };
}

function byQuery(i, enemy) {
  const count = Math.min(_found.length, Grid.overlapCircle(Transform.x[i], Transform.y[i], REACH, _found, 1 << LAYERS[enemy]));
  let best = -1;
  let bestD2 = Infinity;
  for (let k = 0; k < count; k++) {
    const j = _found[k];
    const dx = Transform.x[j] - Transform.x[i];
    const dy = Transform.y[j] - Transform.y[i];
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = j;
    }
  }
  return best;
}

/** The cells at each distance, nearest rings first: [dc, dr, ...] and where each ring ends. */
const RING_CELLS = [];
const RING_ENDS = [];
{
  const rings = Math.ceil(REACH / 32);
  for (let r = 0; r <= rings; r++) {
    for (let dr = -r; dr <= r; dr++) for (let dc = -r; dc <= r; dc++) if (Math.max(Math.abs(dr), Math.abs(dc)) === r) RING_CELLS.push(dc, dr);
    RING_ENDS.push(RING_CELLS.length);
  }
}
const CELLS = Int8Array.from(RING_CELLS);

function byRings(i, enemy) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  const { invCellSize, gridWidth, gridHeight, cellSize } = Grid;
  const c = (x * invCellSize) | 0;
  const r = (y * invCellSize) | 0;
  const layer = LAYERS[enemy];
  const layers = Collider.collisionLayer;
  let best = -1;
  let bestD2 = REACH * REACH;
  let at = 0;
  for (let ring = 0; ring < RING_ENDS.length; ring++) {
    // Whoever is in this ring is at least this far.
    const least = (ring - 1) * cellSize;
    if (least > 0 && least * least > bestD2) break;
    for (const end = RING_ENDS[ring]; at < end; at += 2) {
      const cc = c + CELLS[at];
      const rr = r + CELLS[at + 1];
      if (cc < 0 || rr < 0 || cc >= gridWidth || rr >= gridHeight) continue;
      const cell = rr * gridWidth + cc;
      const n = Grid.getCellCount(cell);
      if (n === 0) continue;
      const base = Grid.getCellBase(cell);
      for (let k = 0; k < n; k++) {
        const j = Grid._gridEntities[base + k];
        if (layers[j] !== layer) continue;
        const dx = Transform.x[j] - x;
        const dy = Transform.y[j] - y;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD2) {
          bestD2 = d2;
          best = j;
        }
      }
    }
  }
  return best;
}

/** A scout stands in each cell of SCOUT_CELL px with soldiers of its side; its neighbour list is the reach round it. */
class Scout extends GameObject {
  static components = [Collider];
  static isStatic = true;

  onSpawned({ side = 0 } = {}) {
    const i = this.index;
    Collider.setRadius(i, 1);
    // From a cell's corner the reach goes this far past it.
    Collider.visualRange[i] = REACH + SCOUT_CELL * 0.71;
    Collider.setCollisionLayer(i, 6);
    Aim.scoutOf[side * COLUMNS * ROWS + Math.floor(this.y / SCOUT_CELL) * COLUMNS + Math.floor(this.x / SCOUT_CELL)] = i;
  }
}
class BlueScout extends Scout {
  static get neighborAggregates() {
    return { nearest: { ofType: Red, count: SCOUT_COUNT } };
  }
}
class RedScout extends Scout {
  static get neighborAggregates() {
    return { nearest: { ofType: Blue, count: SCOUT_COUNT } };
  }
}
function byScout(i, side) {
  const s = Aim.scoutOf[side * COLUMNS * ROWS + Math.floor(Transform.y[i] / SCOUT_CELL) * COLUMNS + Math.floor(Transform.x[i] / SCOUT_CELL)];
  if (s < 0) return -1;
  const n = NeighborAggregates.nearestCount[s];
  let best = -1;
  let bestD2 = REACH * REACH;
  for (let k = 0; k < n; k++) {
    const j = NeighborAggregates.nearestIndex[NeighborAggregates.nearestOffset(s) + k];
    const dx = Transform.x[j] - Transform.x[i];
    const dy = Transform.y[j] - Transform.y[i];
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = j;
    }
  }
  return best;
}

/** All of the other side, one by one. */
function check(i, pick) {
  const enemies = SoldierState.side[i] === 0 ? Red.getAllActive() : Blue.getAllActive();
  let bestD2 = REACH * REACH;
  let best = -1;
  for (const j of enemies) {
    const dx = Transform.x[j] - Transform.x[i];
    const dy = Transform.y[j] - Transform.y[i];
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = j;
    }
  }
  Aim.looked.add(1);
  if (best < 0) return;
  Aim.hadOne.add(1);
  if (pick < 0) return;
  Aim.found.add(1);
  const dx = Transform.x[pick] - Transform.x[i];
  const dy = Transform.y[pick] - Transform.y[i];
  Aim.farther.add(Math.round((Math.sqrt(dx * dx + dy * dy) - Math.sqrt(bestD2)) * 10));
}

/** What the page says of it so far. */
export function stressSceneState() {
  const hadOne = Aim.hadOne.load();
  const found = Aim.found.load();
  return { looked: Aim.looked.load(), hadOne, foundShare: found / Math.max(1, hadOne), fartherPx: Aim.farther.load() / 10 / Math.max(1, found) };
}

const SCOUTS = AIM === 'scouts' ? 4000 : 0;

export class NearestEnemyStressScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    seed: 7,
    physics: { enabled: false },
    spatial: { cellSize: 32, maxNeighbors: NEIGHBORS, maxEntitiesPerCell: 64, neighborTickInterval: INTERVAL, numberOfSpatialWorkers: 1 },
    logic: { numberOfLogicWorkers: 2 },
    particle: { maxParticlesPerThread: 0, decals: false },
    renderer: { backend: 'webgl' },
    lighting: { enabled: false },
  };

  static sharedResources = [[Aim, Aim.schema]];

  static entities = [
    [Blue, UNITS / 2],
    [Red, UNITS / 2],
    ...(SCOUTS ? [[BlueScout, SCOUTS], [RedScout, SCOUTS]] : []),
  ];

  _said = 0;

  update() {
    if (performance.now() - this._said < 2000) return;
    this._said = performance.now();
    console.log(`[bench] nearestEnemy ${JSON.stringify(stressSceneState())}`);
  }

  create() {
    Camera.setZoom(0.3);
    Camera.centerOn(WORLD_W / 2, WORLD_H / 2);
    Aim.scoutOf.fill(-1);
    // Two blocks face to face, 100 px between them: about 1 300 px of front.
    const rows = Math.min(200, Math.ceil(Math.sqrt(UNITS / 2) * 1.6));
    const cells = [new Set(), new Set()];
    for (let n = 0; n < UNITS / 2; n++) {
      const column = Math.floor(n / rows);
      const y = WORLD_H / 2 + ((n % rows) - rows / 2) * APART;
      for (const side of [0, 1]) {
        const x = WORLD_W / 2 + (side === 0 ? -1 : 1) * (50 + column * APART);
        (side === 0 ? Blue : Red).spawn({ x, y, side });
        cells[side].add(Math.floor(y / SCOUT_CELL) * COLUMNS + Math.floor(x / SCOUT_CELL));
      }
    }
    if (!SCOUTS) return;
    for (const side of [0, 1]) {
      for (const cell of cells[side]) {
        (side === 0 ? BlueScout : RedScout).spawn({ x: ((cell % COLUMNS) + 0.5) * SCOUT_CELL, y: (Math.floor(cell / COLUMNS) + 0.5) * SCOUT_CELL, side });
      }
    }
  }
}
