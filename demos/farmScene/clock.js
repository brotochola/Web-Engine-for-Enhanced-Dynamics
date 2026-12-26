// clock.js: the one clock there is. The day, the seasons, the weather and everything that grows go by it. A year is forty days,
// four seasons of ten; how long each plant takes is in its card (crops.js), in days of this clock. Asleep, it only runs faster.

import { HOUR_SECONDS } from './params.js';

const { SharedResource } = WEED;

export const SEASONS = ['Spring', 'Summer', 'Autumn', 'Winter'];
export const SEASON_DAYS = 10;
export const YEAR_DAYS = SEASONS.length * SEASON_DAYS;
/** A day and an hour, in years. */
export const DAY = 1 / YEAR_DAYS;
export const HOUR = DAY / 24;
/** Who works gets up at this hour. */
export const DAWN = 6;

export class Clock extends SharedResource {
  static schema = {
    year: { type: Float64Array, length: 1 }, // since midnight of the first day of spring
    runs: { type: Float32Array, length: 1 }, // how fast: 0, it is stopped; 1; and more, asleep
    seasons: { type: Float32Array, length: 1 }, // 0 to 1: how much winter and summer are apart
    mutation: { type: Float32Array, length: 1 }, // 0 to 1
    warmer: { type: Float32Array, length: 1 }, // than the place's own, now
  };
}

/** Of a warmth of 0 to 1, how much the hottest and the coldest day are from the mean, with the seasons at their most. */
const SWING = 0.34;
/** The mean warmth of the year is a few days into the spring: what is sown on the first one can grow. */
const TURNS = 0.08;

/** The years that go by in some real seconds. */
export const yearsIn = (seconds) => (seconds * Clock.runs[0] * HOUR) / HOUR_SECONDS;

export const warmerAt = (year) => SWING * Clock.seasons[0] * Math.sin((year - TURNS) * 2 * Math.PI);

/** Turns the year on by so many years. */
export function turnClock(years) {
  Clock.year[0] += years;
  Clock.warmer[0] = warmerAt(Clock.year[0]);
}

/** Days since the start, with their fraction. */
export const daysNow = () => Clock.year[0] * YEAR_DAYS;
/** The day it is, from 0; that of the season, from 1; the season; and the year, from 1. */
export const today = () => Math.floor(daysNow() + 1e-6);
export const dayOfSeason = (day = today()) => (day % SEASON_DAYS) + 1;
export const seasonOf = (day = today()) => Math.floor(day / SEASON_DAYS) % SEASONS.length;
export const yearOf = (day = today()) => Math.floor(day / YEAR_DAYS) + 1;
/** 0 to 24. */
export const hourNow = () => (daysNow() - today()) * 24;
