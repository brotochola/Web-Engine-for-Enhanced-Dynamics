import WEED from '/src/index.js';

const { GameObject, SoundManager } = WEED;

const ONESHOTS = ['golpe', 'pistola_disparo', 'explosion_corta', 'bala_golpea_metal'];
const BUSES = ['sfx', 'hits', 'voice'];

/**
 * AU-2: a sound's bus and volume are declared once, so the storm declares each recording on each bus (play i is
 * STORM_SOUNDS[(i & 3) * 3 + i % 3]: the recording, volume and bus it played before).
 */
export const STORM_SOUNDS = [];
export const STORM_AUDIOS = {
  explosion_larga: { src: '/demos/audios/explosion_larga.mp3', channel: 'loops', volume: 0.8, loop: true },
};
for (let r = 0; r < 4; r++) {
  for (let b = 0; b < 3; b++) {
    const name = `${ONESHOTS[r]}_${BUSES[b]}`;
    STORM_SOUNDS.push(name);
    STORM_AUDIOS[name] = {
      src: `/demos/audios/${ONESHOTS[r]}.mp3`,
      channel: BUSES[b],
      volume: 0.35 + r * 0.15,
      pitch: [0.9, 1.15],
    };
  }
}

/**
 * One of the storm's logic objects. The first starts ACTIVE_LOOPS looping voices; each calls play() its share of
 * PLAYS_PER_TICK times every tick, so the slot table stays hot. N-161: each is counted in logic's MARK_ACTIVE, the
 * scene's load key (the drivers, one for each PLAYS_PER_DRIVER plays a tick).
 */
export class AudioStormDriver extends GameObject {
  static components = [];
  static reportMarkActive = true;

  onSpawned({ playsPerTick = 800, activeLoops = 128 } = {}) {
    this.x = 200;
    this.y = 200;
    this._playsPerTick = playsPerTick | 0;
    this._activeLoops = activeLoops | 0;
    this._loopsStarted = false;
  }

  tick() {
    if (!this._loopsStarted) {
      this._loopsStarted = true;
      const loops = this._activeLoops;
      for (let i = 0; i < loops; i++) {
        SoundManager.play('explosion_larga');
      }
    }
    const plays = this._playsPerTick;
    for (let i = 0; i < plays; i++) {
      SoundManager.play(STORM_SOUNDS[(i & 3) * 3 + (i % 3)]);
    }
  }
}
