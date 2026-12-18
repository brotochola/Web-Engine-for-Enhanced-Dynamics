// Weapons on the floor (facu, 2026-12-17): whoever dies with a gun drops it (an officer, an armed civilian, an ally),
// with a pack of its bullets, and the player on foot picks it up by walking over it: the weapon is theirs this life and
// the bullets are added to theirs. Predator's drop pictures. They go after LIFETIME_MS, the last FADE_MS fading.
//
// Nothing here imports the game's people (civil.js imports this module): what the player picked up is left in
// PartidaState.picked, and the player's tick takes it in hand if it has nothing better (jugador.js).

import { AMMO, PartidaState, partida, playerIndex } from './busqueda.js';
import { WEAPONS } from './armas.js';

const { Component, GameObject, SpriteRenderer, Time, Transform, rng } = WEED;

/** Each weapon's picture (Predator's drops: demos/img/drops), its scale and tint. */
const LOOKS = [
  { texture: 'gun_pistol', scale: 0.4, tint: 0xffffff },
  { texture: 'gun_ak47', scale: 0.3, tint: 0xffffff },
  { texture: 'gun_ak47', scale: 0.3, tint: 0x9aa0a8 },
  { texture: 'gun_shotgun', scale: 0.36, tint: 0xffffff },
  { texture: 'gun_ak47', scale: 0.38, tint: 0x6b7a3a },
];
/** The pictures, for the scene's textures. */
export const GUN_TEXTURES = {
  gun_pistol: '/demos/img/drops/pistol.png',
  gun_ak47: '/demos/img/drops/ak47.png',
  gun_shotgun: '/demos/img/drops/shotgun.png',
};
/** The player picks one up this near (px). */
const PICK_PX = 14;
/** It stays this long (ms), the last FADE_MS fading. */
const LIFETIME_MS = 45000;
const FADE_MS = 4000;

/** A dropped weapon: which (WEAPONS), its bullets, when it goes (Time.simNowMs). */
export class ArmaTiradaState extends Component {
  static ARRAY_SCHEMA = {
    weapon: Uint8Array,
    ammo: Uint32Array,
    goneAtMs: Float32Array,
  };
}

export class ArmaTirada extends GameObject {
  static components = [SpriteRenderer, ArmaTiradaState];
  static tickInterval = 4;

  onSpawned({ weapon = 0, ammo = 0 } = {}) {
    const i = this.index;
    const look = LOOKS[weapon] ?? LOOKS[0];
    SpriteRenderer.setSprite(i, look.texture);
    SpriteRenderer.setScale(i, look.scale, look.scale);
    SpriteRenderer.setTint(i, look.tint);
    Transform.setRotation(i, (rng() - 0.5) * 2.4);
    this.alpha = 1;
    ArmaTiradaState.weapon[i] = weapon;
    ArmaTiradaState.ammo[i] = ammo;
    ArmaTiradaState.goneAtMs[i] = Time.simNowMs + LIFETIME_MS;
  }

  tick() {
    const i = this.index;
    const left = ArmaTiradaState.goneAtMs[i] - Time.simNowMs;
    if (left <= 0) {
      this.despawn();
      return;
    }
    if (left < FADE_MS) this.alpha = left / FADE_MS;
    const player = playerIndex();
    const p = partida();
    // On foot only: a car drives over it.
    if (player < 0 || p < 0 || PartidaState.health[p] <= 0 || !GameObject.is(player, playerClass)) return;
    const dx = Transform.x[player] - this.x;
    const dy = Transform.y[player] - this.y;
    if (dx * dx + dy * dy > PICK_PX * PICK_PX) return;
    const w = ArmaTiradaState.weapon[i];
    PartidaState.owned[p] |= 1 << w;
    PartidaState[AMMO[w]][p] += ArmaTiradaState.ammo[i];
    PartidaState.picked[p] = w + 1;
    this.despawn();
  }
}

/** The player on foot's class (jugador.js tells it, so this module imports no player). */
let playerClass = null;
export function setPlayerClass(C) {
  playerClass = C;
}

/** Weapon w drops at (x, y) with a pack of its bullets (none for the fists, a grenade or a bottle). */
export function dropWeapon(x, y, w) {
  if (!(w < LOOKS.length)) return;
  ArmaTirada.spawn({ x: x + (rng() - 0.5) * 10, y: y + (rng() - 0.5) * 5, weapon: w, ammo: WEAPONS[w].pack });
}
