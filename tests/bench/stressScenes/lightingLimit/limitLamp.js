const { GameObject, Collider, LightEmitter, enums } = WEED;
const { ShapeType } = enums;

/**
 * A lamp on a post that casts sprites' shadows and is stopped by walls, both. It sways (`spec.sway` px), as in the wind, so
 * its walls are swept every frame: a lamp that stands still among still walls keeps its row.
 */
export class LimitLamp extends GameObject {
  static components = [Collider, LightEmitter];

  onSpawned(spec = {}) {
    // The collider is how a lamp finds the walls near it (its neighbours); it touches nothing.
    this.collider.shapeType = ShapeType.Circle;
    this.collider.radius = 2;
    this.lightEmitter.radius = spec.reach ?? 350;
    this.lightEmitter.color = 0xffd08a;
    this.lightEmitter.brightness = 4;
    this.lightEmitter.elevation = 70;
    this.lightEmitter.castShadows = 1;
    this._homeX = spec.x ?? 0;
    this._homeY = spec.y ?? 0;
    this._sway = spec.sway ?? 0;
    this._turn = spec.phase ?? 0;
    this.x = this._homeX;
    this.y = this._homeY;
  }

  tick(dtRatio, deltaTime) {
    if (this._sway === 0) return;
    this._turn += deltaTime / 1000;
    this.x = this._homeX + Math.cos(this._turn * 0.7) * this._sway;
    this.y = this._homeY + Math.sin(this._turn * 0.9) * this._sway * 0.5;
  }
}
