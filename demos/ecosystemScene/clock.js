// clock.js: the year. Everything that lives counts its time in years, and how long one lasts is a control. Moving and biting are
// in seconds; in a short year the animals make haste, so that they get as much done in each.

const { GameObject, SharedResource } = WEED;

export class Clock extends SharedResource {
  static schema = {
    yearSeconds: { type: Float32Array, length: 1 },
    seasons: { type: Float32Array, length: 1 }, // 0 to 1: how much winter and summer are apart
    mutation: { type: Float32Array, length: 1 }, // 0 to 1
    year: { type: Float64Array, length: 1 }, // since the start, which is in spring
    warmer: { type: Float32Array, length: 1 }, // than the place's own, now
  };
}

/** Of a warmth of 0 to 1, how much the hottest and the coldest day are from the mean, with the seasons at their most. */
const SWING = 0.34;

/** The years that go by in some seconds. */
export const yearsIn = (seconds) => seconds / Math.max(1, Clock.yearSeconds[0]);

/** How much faster than with a year of a minute the animals move and bite. In a year of under 20 s they think too seldom to keep up. */
export const haste = () => Math.min(6, Math.max(0.6, 60 / Math.max(1, Clock.yearSeconds[0])));

/** Turns the year. One of them. */
export class Sky extends GameObject {
  static components = [];

  tick(dtRatio) {
    Clock.year[0] += yearsIn(dtRatio / 60);
    Clock.warmer[0] = SWING * Clock.seasons[0] * Math.sin(Clock.year[0] * 2 * Math.PI);
  }
}

export const SEASONS = ['Spring', 'Summer', 'Autumn', 'Winter'];
/** 0 to 3, of SEASONS. The sun is highest a quarter of the year after the start, and summer goes on from before that. */
export const seasonNow = () => Math.floor(((Clock.year[0] + 0.125) % 1) * 4);
