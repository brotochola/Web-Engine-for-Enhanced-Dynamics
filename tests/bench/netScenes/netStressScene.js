// The network at its limits (docs/internal/MULTIPLAYER_PLAN.md): ?units= dots that nothing but the network costs anything
// for: a sprite, no collider, no neighbours, one static tickAll. ?mix= what they do: `still`; `straight`, each on its line;
// `march`, straight, with one in fifty turning each second; `battle`, half standing and the rest with a new heading or a stop
// about four times in ten sends, which asks for the share of units a battle of Red Harvest does; `every`, a new heading more
// often than there are sends. ?zoom= the camera's, large by default: what is drawn is not what is measured. ?out= the
// tolerance of what it does not see (config.network.offScreenTolerance).
// Both pages make the same units (the seed is the scene's) until the host tells of spawns.

const { Scene, GameObject, SpriteRenderer, Component, Transform, params, rng } = WEED;

const number = (name, fallback) => Number(params.get(name) ?? fallback);
const UNITS = number('units', 20000);
const MIX = params.get('mix') || 'battle';
/** 90 px a unit each way, as an army spreads. */
const SIDE = Math.round(Math.max(2000, Math.min(60000, Math.sqrt(UNITS) * 90)));
const SPEED = 90;
/** The chance a unit thinks again in a ms: battle's, so that about a quarter are off by a pixel at each send. */
const TURN = { still: 0, straight: 0, march: 0.02 / 1000, battle: 1 / 330, every: 1 / 80 }[MIX];

export class DotMotion extends Component {
  static ARRAY_SCHEMA = { vx: Float32Array, vy: Float32Array };
}

function think(i) {
  const heading = rng() * 2 * Math.PI;
  const speed = MIX === 'still' || (MIX === 'battle' && rng() < 0.5) ? 0 : SPEED;
  DotMotion.vx[i] = (Math.cos(heading) * speed) / 1000;
  DotMotion.vy[i] = (Math.sin(heading) * speed) / 1000;
}

export class Dot extends GameObject {
  static components = [SpriteRenderer, DotMotion];
  static networkSync = true;

  static onSpawned(i) {
    SpriteRenderer.setSprite(i, '_whiteCircle');
    think(i);
  }

  static tickAll(list, count, dtRatio) {
    const ms = dtRatio * 16.67;
    const { x, y } = Transform;
    const { vx, vy } = DotMotion;
    const turn = TURN * ms;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      if (turn > 0 && rng() < turn) think(i);
      const nx = x[i] + vx[i] * ms;
      const ny = y[i] + vy[i] * ms;
      if (nx < 0 || nx > SIDE) vx[i] = nx < 0 ? Math.abs(vx[i]) : -Math.abs(vx[i]);
      if (ny < 0 || ny > SIDE) vy[i] = ny < 0 ? Math.abs(vy[i]) : -Math.abs(vy[i]);
      if (vx[i] !== 0 || vy[i] !== 0) Transform.setPosition(i, nx, ny);
    }
  }
}

export class NetStressScene extends Scene {
  static config = {
    worldWidth: SIDE,
    worldHeight: SIDE,
    physics: { enabled: false },
    spatial: { numberOfSpatialWorkers: 0 },
    lighting: { enabled: false },
    // The page runs from source, where a debug build's checks are on; a game's build has none.
    debug: { checks: number('checks', 0) === 1 },
    logic: { numberOfLogicWorkers: 1 },
    network: { maxKbps: number('kbps', 3000), tolerance: number('tolerance', 1), offScreenTolerance: number('out', 8), sendsPerSecond: number('sends', 10) },
  };

  static entities = [[Dot, UNITS]];

  create() {
    for (let i = 0; i < UNITS; i++) Dot.spawn({ x: rng() * SIDE, y: rng() * SIDE });
    WEED.Camera.setZoom?.(number('zoom', 2));
  }
}
