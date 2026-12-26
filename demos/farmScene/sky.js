// sky.js: the time. It turns the clock, brings the rain, and at dawn does what a night does: the sprinklers run, the heap is
// ready, and you are rested. Asleep, the clock only goes faster until then, and everything grows as it does.

import { Beast, raid } from './beasts.js';
import { Clock, DAWN, DAY, HOUR, daysNow, hourNow, today, turnClock, yearsIn } from './clock.js';
import { ASLEEP, DAWN_CAME, ENERGY_MOST, Farm, LATE, PLAYING, tell } from './farm.js';
import { WATER_RULES } from './rules.js';
import { HOUR_SECONDS } from './params.js';
import { PLOTS, PLOT_SIDE, Soil } from './soil.js';
import { Weather, chance, rainAt, weatherOf } from './weather.js';

const { GameObject } = WEED;

/** Real seconds that a night takes. */
const NIGHT = 4.2;
/** Hours one can be up, from dawn: till two in the morning, and then one falls asleep where one stands. It is late from midnight. */
const UP_MOST = 20;
const LATE_FROM = 18;

export class Sky extends GameObject {
  static components = [];

  onSpawned() {
    this.next = Math.floor(daysNow() - DAWN / 24 + 1e-6);
    this.nextFlash = 0;
    this.warned = false;
    this.asked = Clock.year[0];
  }

  tick(dtRatio) {
    const seconds = Math.min(dtRatio, 6) / 60;
    const phase = Farm.phase[0];
    if (phase === PLAYING) Clock.runs[0] = Farm.held[0] === 1 ? 0 : 1;
    else if (phase !== ASLEEP) Clock.runs[0] = 0;
    if (Clock.runs[0] === 0) return;
    let years = yearsIn(seconds);
    const dawn = (this.next + 1 + DAWN / 24) * DAY;
    if (phase === ASLEEP) years = Math.min(years, dawn - Clock.year[0]);
    turnClock(years);
    this.weather(seconds);
    if (Clock.year[0] >= dawn - 1e-9) this.wake(phase === ASLEEP);
    else if (phase === PLAYING) this.watch();
    const hours = (Clock.year[0] - this.asked) / HOUR;
    if (hours < 0.25) return;
    this.asked = Clock.year[0];
    if (phase === PLAYING) raid(hours);
  }

  /** It is late, and later. */
  watch() {
    const up = (Clock.year[0] - (this.next + DAWN / 24) * DAY) / HOUR;
    if (up > LATE_FROM && !this.warned) {
      this.warned = true;
      tell(LATE, 0);
    }
    if (up < UP_MOST) return;
    Farm.late[0] = 1;
    sleep();
  }

  weather(seconds) {
    Weather.falls[0] = rainAt(today(), hourNow());
    Weather.flash[0] = Math.max(0, Weather.flash[0] - seconds * 3.5);
    if (Weather.falls[0] < 0.3 || !weatherOf(today()).storm || Farm.phase[0] !== PLAYING) return;
    this.nextFlash -= seconds;
    if (this.nextFlash > 0) return;
    this.nextFlash = 5 + chance(Math.floor(Clock.year[0] / HOUR), 9) * 14;
    Weather.flash[0] = 1;
  }

  wake(slept) {
    this.next++;
    this.warned = false;
    for (let plot = 0; plot < PLOTS; plot++) if (Soil.placed[plot] === 1) sprinkle(plot);
    // What was in the heap is compost now.
    Farm.ready[0] += Math.floor((Farm.heap[0] * 2) / 5);
    Farm.heap[0] = 0;
    Beast.dawn();
    if (!slept) return;
    Farm.energy[0] = Farm.late[0] === 1 ? ENERGY_MOST * 0.6 : ENERGY_MOST;
    Farm.phase[0] = PLAYING;
    Clock.runs[0] = 1;
    tell(DAWN_CAME, Farm.late[0]);
    Farm.late[0] = 0;
  }
}

/** Off to bed, until dawn. */
export function sleep() {
  const hour = hourNow();
  const left = hour < DAWN ? DAWN - hour : 24 - hour + DAWN;
  Farm.phase[0] = ASLEEP;
  Clock.runs[0] = Math.max(1, (left * HOUR_SECONDS) / NIGHT);
}

/** A sprinkler waters the plots round it. */
export function sprinkle(plot) {
  for (let r = -1; r <= 1; r++) {
    for (let c = -1; c <= 1; c++) {
      const at = plot + r * PLOT_SIDE + c;
      if (at >= 0 && at < PLOTS) Soil.damp[at] = Math.max(Soil.damp[at], WATER_RULES.can);
    }
  }
}
