// pickups.js: what the dead leave: experience (gems), money now and then, and a first aid kit or a magnet more rarely.
// They lie where they fell until the hero comes near; then they fly to the hero.

import { Run, heroIndex, minutes, playing } from './run.js';

const { Component, GameObject, SoundManager, SpriteRenderer, Time, Transform, rng } = WEED;

export const PICKUPS = 5000;
const GEM = 0;
const MONEY = 1;
const MEDKIT = 2;
const MAGNET = 3;
const PICTURES = [['gem', 0.75], ['money', 0.5], ['medkit', 0.9], ['magnet', 0.85]];
/** The gems' colours, by what they are worth. */
const WORTH = [[2, 0x5ab4ff], [6, 0x58f07a], [25, 0xffd04a], [100, 0xff7a3c], [Infinity, 0xff4a8a]];
const PICKUP_PX = 46;
const TOUCH_PX = 9;
export const HEAL = 30;

export class PickupState extends Component {
  static ARRAY_SCHEMA = { kind: Uint8Array, pulled: Uint8Array, value: Float32Array, speed: Float32Array };
}

export class Pickup extends GameObject {
  static components = [SpriteRenderer, PickupState];

  onSpawned({ kind = GEM, value = 1 } = {}) {
    const i = this.index;
    const [picture, scale] = PICTURES[kind];
    SpriteRenderer.setSprite(i, picture);
    SpriteRenderer.setAnchor(i, 0.5, 0.95);
    const big = kind === GEM ? scale * Math.min(1.7, 0.85 + Math.sqrt(value) * 0.11) : scale;
    SpriteRenderer.setScale(i, big, big);
    SpriteRenderer.setTint(i, kind === GEM ? WORTH.find(([most]) => value <= most)[1] : 0xffffff);
    SpriteRenderer.setUnshaded(i, true);
    PickupState.kind[i] = kind;
    PickupState.value[i] = value;
    PickupState.pulled[i] = 0;
    PickupState.speed[i] = 0;
  }

  static tickAll(list, count, dtRatio) {
    const hero = heroIndex();
    if (hero < 0 || !playing()) return;
    const hx = Transform.x[hero];
    const hy = Transform.y[hero];
    const reach = PICKUP_PX * Run.pickup[0];
    const reach2 = reach * reach;
    const all = Run.pullUntilMs[0] > Time.simNowMs;
    const s = dtRatio / 60;
    const { kind, pulled, speed, value } = PickupState;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      const dx = hx - Transform.x[i];
      const dy = hy - 8 - Transform.y[i];
      const d2 = dx * dx + dy * dy;
      if (pulled[i] === 0) {
        if (d2 > reach2 && !(all && kind[i] === GEM)) continue;
        pulled[i] = 1;
        speed[i] = -90; // back a little first, as if it jumped
      }
      const d = Math.sqrt(d2);
      const v = (speed[i] += 900 * s);
      if (d < TOUCH_PX || (v > 0 && d < v * s)) {
        take(kind[i], value[i]);
        Pickup.despawn(i);
        continue;
      }
      Transform.setPosition(i, Transform.x[i] + (dx / d) * v * s, Transform.y[i] + (dy / d) * v * s);
    }
  }
}

function take(kind, value) {
  if (kind === GEM) Run.gained.add(Math.round(value));
  else if (kind === MONEY) Run.money.add(Math.round(value));
  else if (kind === MEDKIT) Run.healed.add(HEAL);
  else Run.pullUntilMs[0] = Time.simNowMs + 1500;
  if (kind !== GEM) SoundManager.play('pickup');
}

/** What a dead cop leaves at (x, y). With hardly a gem free, its experience goes into the next one's. */
export function drop(x, y, xp) {
  const loose = Run.loose.load() > 0 ? Run.loose.exchange(0) : 0;
  if (Pickup.activeCount > PICKUPS - 100 || !Pickup.spawn({ x: x + (rng() - 0.5) * 8, y: y + (rng() - 0.5) * 6, kind: GEM, value: xp + loose })) Run.loose.add(xp + loose);
  if (Pickup.activeCount > PICKUPS - 50) return;
  // The more there are to kill, the fewer carry something.
  const roll = rng() * (1 + 0.35 * minutes());
  if (roll < 0.04) Pickup.spawn({ x: x + 9, y, kind: MONEY, value: 5 + Math.floor(rng() * 16) });
  else if (roll < 0.0425) Pickup.spawn({ x: x + 9, y, kind: MEDKIT });
  else if (roll < 0.0432) Pickup.spawn({ x: x + 9, y, kind: MAGNET });
}
