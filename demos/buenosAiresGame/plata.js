// Money on the floor (Predator's money drop, its picture): the dead leave some (a civilian now and then, an officer
// always), and the player picks it up by walking or driving over it. It goes in PartidaState.money (the HUD shows it),
// and the bills fade after LIFETIME_MS.

import { AutoState } from '../buenosAiresScene/town.js';
import { addMoney, playerIndex } from './busqueda.js';

const { Component, GameObject, SpriteRenderer, Time, Transform, rng } = WEED;

/** What a civilian leaves (one in CIVILIAN_SHARE), and an officer, in $. */
const CIVILIAN_SHARE = 0.6;
const CIVILIAN_MONEY = { min: 5, max: 60 };
const OFFICER_MONEY = { min: 40, max: 120 };
/** The player picks it up this near (px; in a car its half length more). */
const PICK_PX = 14;
const PICK_IN_CAR_PX = 30;
/** The bills stay this long (ms), the last FADE_MS fading. */
const LIFETIME_MS = 60000;
const FADE_MS = 4000;

/** A drop's amount ($) and when it goes (Time.simNowMs). */
export class PlataState extends Component {
  static ARRAY_SCHEMA = {
    amount: Float32Array,
    goneAtMs: Float32Array,
  };
}

export class Plata extends GameObject {
  static components = [SpriteRenderer, PlataState];
  static tickInterval = 4;

  onSpawned({ amount = 10 } = {}) {
    const i = this.index;
    SpriteRenderer.setSprite(i, 'money');
    SpriteRenderer.setScale(i, 0.6, 0.6);
    Transform.setRotation(i, (rng() - 0.5) * 1.2);
    SpriteRenderer.setTint(i, 0xffffff);
    PlataState.amount[i] = amount;
    PlataState.goneAtMs[i] = Time.simNowMs + LIFETIME_MS;
  }

  tick() {
    const i = this.index;
    const left = PlataState.goneAtMs[i] - Time.simNowMs;
    if (left <= 0) {
      this.despawn();
      return;
    }
    if (left < FADE_MS) this.alpha = left / FADE_MS;
    const player = playerIndex();
    if (player < 0) return;
    const dx = Transform.x[player] - this.x;
    const dy = Transform.y[player] - this.y;
    const reach = AutoState.car[player] === 1 ? PICK_IN_CAR_PX : PICK_PX;
    if (dx * dx + dy * dy > reach * reach) return;
    // An ally may take the same bills at once, on another logic worker: the one whose despawn ends them is paid.
    const amount = PlataState.amount[i];
    if (Plata.despawn(i)) addMoney(amount);
  }
}

/** The dead person at (x, y) leaves money, now and then for a civilian, always for an officer. */
export function dropMoney(x, y, officer) {
  if (!officer && rng() > CIVILIAN_SHARE) return;
  const range = officer ? OFFICER_MONEY : CIVILIAN_MONEY;
  const amount = Math.round(range.min + rng() * (range.max - range.min));
  Plata.spawn({ x: x + (rng() - 0.5) * 8, y: y + (rng() - 0.5) * 4, amount });
}
