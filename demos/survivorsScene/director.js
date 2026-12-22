// director.js: runs the crowd: the clock, and how many cops there are and where they come from (waves.js has the numbers).

import { Cop } from './cops.js';
import { MAX_COPS } from './params.js';
import { ringSpot } from './ring.js';
import { Run, minutes, playing } from './run.js';
import { EVENT, EVENT_EVERY_S, KIND, copsPerSecond, copsWanted, eventSize, pickKind } from './waves.js';

const { GameObject, NavGrid, Sun, Transform, rng } = WEED;

const MOST_A_FRAME = 60;
const _spot = { x: 0, y: 0 };

export class Director extends GameObject {
  static components = [];
  static forceProcessOnLogicWorker = 0;

  due = 0;
  eventIn = EVENT_EVERY_S;
  events = 0;

  tick(dtRatio, deltaTimeMs) {
    if (!playing()) return;
    const ms = Math.min(deltaTimeMs || 16.67, 100);
    Run.timeMs[0] += ms;
    const minute = minutes();
    const wanted = copsWanted(minute, MAX_COPS, Sun.nightFactor);
    const up = Cop.activeCount;
    if (up < wanted) {
      this.due = Math.min(this.due + (copsPerSecond(wanted) * ms) / 1000, wanted - up, MOST_A_FRAME);
      while (this.due >= 1 && this.squad(minute, up)) { /* one squad after another */ }
    }
    this.eventIn -= ms / 1000;
    if (this.eventIn <= 0) {
      this.eventIn = EVENT_EVERY_S;
      this.special(this.events++ % 2 === 0 ? EVENT.RING : EVENT.CHARGE, minute);
    }
  }

  /** A few that come in together. False when there was no room for them. */
  squad(minute, up) {
    // A bigger crowd stands deeper round the picture.
    if (!ringSpot(_spot, 60 + up * 0.05)) return false;
    const size = Math.min(Math.floor(this.due), 1 + Math.floor(rng() * (2 + minute)));
    const { x, y } = _spot;
    for (let k = 0; k < size; k++) {
      const away = 7 * Math.sqrt(k);
      const angle = k * 2.4; // a sunflower's seeds: packed, none on another
      if (!Cop.spawn({ x: x + Math.cos(angle) * away * 1.5, y: y + Math.sin(angle) * away * 1.2, kind: pickKind(minute, rng()) })) return false;
    }
    this.due -= size;
    return true;
  }

  /** Besides the crowd: a ring that closes round the hero, or a charge of fast ones from one side. */
  special(event, minute) {
    const size = eventSize(minute, MAX_COPS);
    const side = rng() * Math.PI * 2;
    for (let k = 0; k < size; k++) {
      const angle = event === EVENT.RING ? (k / size) * Math.PI * 2 : side;
      if (!ringSpot(_spot, event === EVENT.RING ? 0 : 160, angle)) continue;
      if (!Cop.spawn({ x: _spot.x, y: _spot.y, kind: event === EVENT.CHARGE ? KIND.FAST : pickKind(minute, rng()) })) return;
    }
  }
}

/** The big things of the farm on the navigation grid, once they stand (their bodies are made on the first frames). */
export function blockSolids(solids) {
  const standing = solids.filter((i) => i >= 0 && Transform.active[i] === 1);
  if (standing.length > 0) NavGrid.updateNavGrid(standing);
  return standing.length;
}
