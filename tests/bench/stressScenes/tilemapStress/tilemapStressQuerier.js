
const { GameObject, TileMap } = WEED;

const QUERIES_PER_TICK = 16500;
const MAP_PX = 64 * 32;

export class TilemapStressQuerier extends GameObject {
  static components = [];

  onSpawned({ x = 0, y = 0, salt = 0 } = {}) {
    this.x = x;
    this.y = y;
    this._salt = salt | 0;
    this._i = 0;
    this._acc = 0;
  }

  tick() {
    const map = TileMap.get('benchMap');
    if (!map) return;
    let acc = this._acc;
    const salt = this._salt;
    for (let k = 0; k < QUERIES_PER_TICK; k++) {
      const n = this._i++;
      const wx = (n * 13 + salt) % MAP_PX;
      const wy = (n * 7 + salt * 3) % MAP_PX;
      acc += map.getTileId(wx, wy, 'ground');
    }
    this._acc = acc;
  }
}

/**
 * The same queries over a map of any size (tilemapStressScene's `?mapTiles=`): the places wrap at the map's own width
 * and height, read from it, where TilemapStressQuerier wraps at a constant (the 64-tile file's 2 048 px). A copy of the
 * loop, not a shared one, so the default scene's code stays what it was; every `mapTiles` run takes this one.
 */
export class TilemapStressQuerierAnyMap extends GameObject {
  static components = [];

  onSpawned({ x = 0, y = 0, salt = 0 } = {}) {
    this.x = x;
    this.y = y;
    this._salt = salt | 0;
    this._i = 0;
    this._acc = 0;
  }

  tick() {
    const map = TileMap.get('benchMap');
    if (!map) return;
    const mapW = map.widthPx | 0;
    const mapH = map.heightPx | 0;
    let acc = this._acc;
    const salt = this._salt;
    for (let k = 0; k < QUERIES_PER_TICK; k++) {
      const n = this._i++;
      const wx = (n * 13 + salt) % mapW;
      const wy = (n * 7 + salt * 3) % mapH;
      acc += map.getTileId(wx, wy, 'ground');
    }
    this._acc = acc;
  }
}
