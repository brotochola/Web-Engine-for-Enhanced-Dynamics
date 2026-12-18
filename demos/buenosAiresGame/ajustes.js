// ajustes.js: the game's numbers, tuned while it runs (facu, 2026-12-18: "un panel de debug para ajustar los magic
// numbers"). Each tunable is a column of AjustesState, a Component of the station (Comisaria, policia.js): one row, in
// shared memory, so the panel (main thread, key P) writes it and every logic worker reads it at once through TUNE.
//
//   TUNE.officerSpeed           the value now (its default until the station is up)
//   tuneByStar('patrols', 3)    a value of a per-star row (patrols1 .. patrols6)
//
// The panel keeps what you set in the browser (localStorage) and can copy it all as JSON, to send back and make defaults.

import { partida } from './busqueda.js';

const { Component } = WEED;

/** Stars a per-star row has (1 .. STAR_ROWS); busqueda.js's MAX_STARS. */
const STAR_ROWS = 6;

function row(prefix, group, label, values, min, max, step) {
  return values.map((value, k) => ({ key: `${prefix}${k + 1}`, group, label: `${label}, ${k + 1}★`, value, min, max, step }));
}

/**
 * Every tunable: its key, its group and label on the panel, its default and its slider's range. A default here is the
 * game's value; the code reads TUNE.<key>.
 */
export const TUNING = Object.freeze([
  // The player.
  { key: 'playerWalk', group: 'Jugador', label: 'Velocidad caminando (px/s)', value: 55, min: 20, max: 150, step: 1 },
  { key: 'playerRun', group: 'Jugador', label: 'Correr: veces la de caminar', value: 4.4, min: 1, max: 8, step: 0.1 },
  { key: 'playerBulletHurts', group: 'Jugador', label: 'Daño de una bala al jugador (de 1)', value: 0.06, min: 0, max: 0.5, step: 0.01 },
  { key: 'playerPunch', group: 'Jugador', label: 'Daño de su piña (de 1)', value: 0.36, min: 0, max: 1, step: 0.01 },
  { key: 'carTopSpeed', group: 'Jugador', label: 'Auto: velocidad máxima (px/s)', value: 260, min: 80, max: 800, step: 5 },
  { key: 'carDriveForce', group: 'Jugador', label: 'Auto: aceleración', value: 520, min: 100, max: 2000, step: 10 },
  // The people.
  { key: 'onScreen', group: 'Gente', label: 'Gente en pantalla', value: 200, min: 0, max: 600, step: 10 },
  { key: 'walkPace', group: 'Gente', label: 'Ritmo caminando (veces el del barrio)', value: 1.5, min: 0.5, max: 4, step: 0.1 },
  { key: 'runPace', group: 'Gente', label: 'Ritmo corriendo (veces el del barrio)', value: 2, min: 0.5, max: 5, step: 0.1 },
  { key: 'cowardice', group: 'Gente', label: 'Cobardía (más alto: menos valientes)', value: 1.7, min: 0.3, max: 5, step: 0.1 },
  { key: 'fightRage', group: 'Gente', label: 'Bronca para venir a pegarte (más bajo: más vienen)', value: 0.45, min: 0.05, max: 1, step: 0.01 },
  { key: 'runFear', group: 'Gente', label: 'Miedo para salir corriendo', value: 0.5, min: 0.05, max: 1, step: 0.01 },
  { key: 'civilPunch', group: 'Gente', label: 'Daño de su piña al jugador (de 1)', value: 0.035, min: 0, max: 0.3, step: 0.005 },
  { key: 'civilPunchMs', group: 'Gente', label: 'Una piña cada (ms)', value: 750, min: 150, max: 3000, step: 50 },
  // The allies.
  { key: 'allyRun', group: 'Aliados', label: 'Velocidad corriendo (px/s)', value: 150, min: 40, max: 400, step: 5 },
  { key: 'allyWalk', group: 'Aliados', label: 'Velocidad caminando (px/s)', value: 55, min: 20, max: 200, step: 1 },
  { key: 'allyCrowdM', group: 'Aliados', label: 'Se alejan si están a menos de (m)', value: 2, min: 0.5, max: 10, step: 0.5 },
  { key: 'allyCallM', group: 'Aliados', label: 'Vuelven si están a más de (m)', value: 20, min: 5, max: 80, step: 1 },
  { key: 'allyAimError', group: 'Aliados', label: 'Error de puntería (rad)', value: 0.07, min: 0, max: 0.5, step: 0.01 },
  { key: 'allyBulletHurts', group: 'Aliados', label: 'Daño de una bala a un aliado (de 1)', value: 0.26, min: 0, max: 1, step: 0.01 },
  // The police.
  ...row('patrols', 'Policía: oleadas', 'Patrulleros por oleada', [1, 2, 4, 6, 8, 10], 0, 20, 1),
  ...row('crew', 'Policía: oleadas', 'Policías por patrullero', [2, 3, 4, 5, 5, 5], 1, 6, 1),
  ...row('waveS', 'Policía: oleadas', 'Segundos entre oleadas', [25, 22, 20, 18, 16, 14], 3, 90, 1),
  { key: 'firstWaveS', group: 'Policía: oleadas', label: 'Primera oleada a los (s)', value: 5, min: 0, max: 60, step: 1 },
  { key: 'mostOfficers', group: 'Policía: oleadas', label: 'Máximo de policías a la vez', value: 60, min: 2, max: 90, step: 1 },
  { key: 'officerSpeed', group: 'Policía', label: 'Velocidad corriendo (px/s)', value: 170, min: 40, max: 400, step: 5 },
  { key: 'riotShare', group: 'Policía', label: 'Parte antidisturbios (desde 4★)', value: 0.6, min: 0, max: 1, step: 0.05 },
  { key: 'unseenS', group: 'Policía', label: 'Sin verte, pierden una estrella a los (s)', value: 9, min: 1, max: 60, step: 1 },
  { key: 'patrolStopPx', group: 'Policía', label: 'El patrullero frena a (px) de vos', value: 240, min: 60, max: 600, step: 10 },
  // Cars.
  { key: 'carToughness', group: 'Autos', label: 'Resistencia (veces)', value: 1.5, min: 0.2, max: 10, step: 0.1 },
  { key: 'trafficPace', group: 'Autos', label: 'Ritmo del tránsito', value: 0.7, min: 0.1, max: 2, step: 0.05 },
  // What covers the player (transparencia.js).
  { key: 'holePx', group: 'Transparencia', label: 'Radio del círculo (px)', value: 95, min: 20, max: 300, step: 5 },
  { key: 'holeAlpha', group: 'Transparencia', label: 'Pared dentro del círculo (alpha)', value: 0.15, min: 0, max: 1, step: 0.05 },
  { key: 'wallAlpha', group: 'Transparencia', label: 'Pared en modo alpha', value: 0.3, min: 0, max: 1, step: 0.05 },
  { key: 'treeAlpha', group: 'Transparencia', label: 'Árbol que te tapa (alpha)', value: 0.35, min: 0, max: 1, step: 0.05 },
]);

const DEFAULTS = {};
const SCHEMA = {};
for (const entry of TUNING) {
  DEFAULTS[entry.key] = entry.value;
  SCHEMA[entry.key] = Float32Array;
}

/** The tunables now: one row, the station's. */
export class AjustesState extends Component {
  static ARRAY_SCHEMA = SCHEMA;
}

/** TUNE.<key>: the value now, its default before the station is up. */
export const TUNE = {};
for (const entry of TUNING) {
  const key = entry.key;
  const fallback = entry.value;
  Object.defineProperty(TUNE, key, {
    enumerable: true,
    get() {
      // Before the engine has made the columns (a test, a module's first lines), the default.
      const column = AjustesState[key];
      if (!column) return fallback;
      const p = partida();
      return p >= 0 ? column[p] : fallback;
    },
  });
}

/** A per-star row's value for `stars` (clamped to 1 .. STAR_ROWS; 0 with no stars). */
export function tuneByStar(prefix, stars) {
  if (stars <= 0) return 0;
  return TUNE[`${prefix}${Math.min(stars, STAR_ROWS)}`];
}

/** The station's row at its defaults (Comisaria.onSpawned). */
export function resetTuning(p) {
  for (const entry of TUNING) AjustesState[entry.key][p] = DEFAULTS[entry.key];
}

export function tuningDefault(key) {
  return DEFAULTS[key];
}
