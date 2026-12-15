// The game's HUD, on the main thread, over the canvas: the stars, the player's health (and its car's, at the wheel), the
// money, the weapon in hand and the kills, up on the left; "Te mataron" in the middle while the player lies dead. It reads the
// game's state where the logic workers write it (busqueda.js's PartidaState, the player's JugadorState or its car's
// ConduccionState and DanoState) and touches the page only when something it shows changed.

import { AutoState } from '../buenosAiresScene/town.js';
import { PartidaState, partida } from './busqueda.js';
import { JugadorState, ConduccionState } from './jugador.js';
import { DanoState } from './vidaAuto.js';
import { WEAPONS } from './armas.js';

const { Transform } = WEED;

const STAR_ON = '#ffd23f';
const STAR_OFF = 'rgba(255,255,255,0.22)';

/** A bar: its label, its track and its fill (a share of the track). */
function bar(parent, label, color) {
  const row = document.createElement('div');
  Object.assign(row.style, { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '6px' });
  const name = document.createElement('span');
  name.textContent = label;
  Object.assign(name.style, { width: '34px', opacity: '0.85' });
  const track = document.createElement('div');
  Object.assign(track.style, {
    width: '150px', height: '10px', background: 'rgba(255,255,255,0.15)', borderRadius: '5px', overflow: 'hidden',
  });
  const fill = document.createElement('div');
  Object.assign(fill.style, { width: '100%', height: '100%', background: color, transition: 'width 120ms linear' });
  track.appendChild(fill);
  row.append(name, track);
  parent.appendChild(row);
  return { row, fill };
}

export class Hud {
  /** What it shows now, so it writes the page only on a change (NaN: nothing shown yet). */
  shown = { stars: NaN, health: NaN, car: NaN, weapon: NaN, kills: NaN, dead: NaN, money: NaN };

  constructor() {
    const box = document.createElement('div');
    Object.assign(box.style, {
      position: 'fixed', left: '12px', top: '44px', padding: '8px 12px 10px', font: '13px system-ui, sans-serif',
      color: '#fff', background: 'rgba(0,0,0,0.55)', borderRadius: '6px', pointerEvents: 'none', zIndex: 10,
      userSelect: 'none', minWidth: '200px',
    });
    this.starsRow = document.createElement('div');
    Object.assign(this.starsRow.style, { fontSize: '22px', letterSpacing: '2px', lineHeight: '24px' });
    this.stars = [];
    for (let k = 0; k < 5; k++) {
      const star = document.createElement('span');
      star.textContent = '★';
      star.style.color = STAR_OFF;
      this.starsRow.appendChild(star);
      this.stars.push(star);
    }
    box.appendChild(this.starsRow);
    this.health = bar(box, 'Vida', '#e23b3b');
    this.car = bar(box, 'Auto', '#f08c24');
    this.car.row.style.display = 'none';
    this.weapon = document.createElement('div');
    this.kills = document.createElement('div');
    this.money = document.createElement('div');
    Object.assign(this.money.style, { color: '#7ee07e', fontWeight: 'bold', fontSize: '16px' });
    for (const line of [this.money, this.weapon, this.kills]) {
      line.style.marginTop = '6px';
      box.appendChild(line);
    }
    document.body.appendChild(box);
    this.box = box;

    const dead = document.createElement('div');
    dead.textContent = 'Te mataron';
    Object.assign(dead.style, {
      position: 'fixed', left: '50%', top: '42%', transform: 'translate(-50%, -50%)', display: 'none',
      font: 'bold 54px system-ui, sans-serif', color: '#e23b3b', textShadow: '0 3px 0 #000, 0 0 18px rgba(0,0,0,0.8)',
      pointerEvents: 'none', zIndex: 10, letterSpacing: '2px',
    });
    document.body.appendChild(dead);
    this.dead = dead;
  }

  /** Reads the game's state and shows what changed. */
  update() {
    const p = partida();
    if (p < 0) return;
    const shown = this.shown;
    const stars = PartidaState.stars[p];
    if (stars !== shown.stars) {
      shown.stars = stars;
      for (let k = 0; k < 5; k++) this.stars[k].style.color = k < stars ? STAR_ON : STAR_OFF;
    }
    const health = Math.round(PartidaState.health[p] * 100);
    if (health !== shown.health) {
      shown.health = health;
      this.health.fill.style.width = `${health}%`;
    }
    const dead = health <= 0 ? 1 : 0;
    if (dead !== shown.dead) {
      shown.dead = dead;
      this.dead.style.display = dead ? 'block' : 'none';
    }
    const player = PartidaState.player[p];
    const alive = player >= 0 && Transform.active[player] === 1;
    const inCar = alive && AutoState.car[player] === 1;
    const car = inCar ? Math.round(Math.max(0, DanoState.health[player]) * 100) : -1;
    if (car !== shown.car) {
      if ((car < 0) !== (shown.car < 0) || Number.isNaN(shown.car)) this.car.row.style.display = car < 0 ? 'none' : 'flex';
      shown.car = car;
      if (car >= 0) this.car.fill.style.width = `${car}%`;
    }
    if (alive) {
      const weapon = inCar ? ConduccionState.weapon[player] : JugadorState.weapon[player];
      if (weapon !== shown.weapon && weapon < WEAPONS.length) {
        shown.weapon = weapon;
        this.weapon.textContent = `${weapon + 1} · ${WEAPONS[weapon].name}`;
      }
    }
    const kills = PartidaState.kills[p];
    if (kills !== shown.kills) {
      shown.kills = kills;
      this.kills.textContent = `Muertos: ${kills}`;
    }
    const money = PartidaState.money[p];
    if (money !== shown.money) {
      shown.money = money;
      this.money.textContent = `$ ${money.toLocaleString('es-AR')}`;
    }
  }

  remove() {
    this.box.remove();
    this.dead.remove();
  }
}
