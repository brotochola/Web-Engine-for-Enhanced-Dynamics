
const { GameObject, RigidBody, Collider, Box2d, Grid } = WEED;

/** How the probe asks (`?via=`): Box2D's sync call, its async call, or the spatial grid's (DX-GRIDQUERY). */
const VIA_BOX2D = 0;
const VIA_ASYNC = 1;
const VIA_GRID = 2;
const REPORT_EVERY = 300;

export class QueryAabbChurnProbe extends GameObject {
  static components = [RigidBody, Collider];

  onSpawned({ x = 0, y = 0, queries = 1, via = 'box2d' } = {}) {
    this.x = x;
    this.y = y;
    this._queries = queries | 0 || 1;
    this._via = via === 'grid' ? VIA_GRID : via === 'async' ? VIA_ASYNC : VIA_BOX2D;
    this.rigidBody.static = true;
    this.collider.radius = 1;
    this.rigidBody.syncMassFromCollider();
    this._out = new Int32Array(256);
    this._hits = 0;
    this._pending = 0;
    this._answered = 0;
    this._ticks = 0;
    this._onAnswer = (count) => {
      this._hits = count;
      this._pending--;
      this._answered++;
    };
  }

  tick() {
    try {
      const t = this.scene?.mainFrameNumber || 0;
      // The box breathes with the frame; each further query a tick (?queries) is a little larger, so none repeats.
      if (this._via === VIA_GRID) {
        for (let q = 0; q < this._queries; q++) {
          const half = 180 + ((t + q) % 40) + q;
          this._hits = Grid.queryAABB(this.x - half, this.y - half, this.x + half, this.y + half, this._out);
        }
      } else if (this._via === VIA_ASYNC) {
        // A tick's queries go out together once the last tick's are all answered: the answers a frame are what physics
        // gives (reported every REPORT_EVERY ticks as a [bench] line).
        if (this._pending === 0) {
          for (let q = 0; q < this._queries; q++) {
            const half = 180 + ((t + q) % 40) + q;
            this._pending++;
            Box2d.queryAABBAsync(this.x - half, this.y - half, this.x + half, this.y + half, this._out)
              .then(this._onAnswer);
          }
        }
        if (++this._ticks % REPORT_EVERY === 0) {
          console.log(`[bench] queryAabb async: ${(this._answered / REPORT_EVERY).toFixed(1)} answers a tick`);
          this._answered = 0;
        }
      } else {
        for (let q = 0; q < this._queries; q++) {
          const half = 180 + ((t + q) % 40) + q;
          this._hits = Box2d.queryAABB(this.x - half, this.y - half, this.x + half, this.y + half, this._out);
        }
      }
    } catch (err) {
      if (!String(err && err.message).includes('not bound')) {
        console.error('[QueryAabbChurnProbe]', err);
      }
    }
  }
}
