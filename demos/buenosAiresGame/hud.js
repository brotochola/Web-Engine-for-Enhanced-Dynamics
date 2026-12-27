// The game's HUD, on the main thread, over the canvas: the stars, the player's health (and its car's, at the wheel), the
// money and the kills, up on the left; down on the right the weapon in hand (its picture, the LPC characters' own:
// demos/img/armas), its bullets left and the allies up; "Te mataron" in the middle while the player lies dead. It reads the
// game's state where the logic workers write it (busqueda.js's PartidaState, the player's JugadorState or its car's
// ConduccionState and DanoState) and touches the page only when something it shows changed.

import { SEE_THROUGH_NAMES } from './transparencia.js';
import { AutoState } from '../buenosAiresScene/town.js';
import { ALLY_MODE, AMMO, MAX_STARS, PartidaState, partida } from './busqueda.js';
import { JugadorState, ConduccionState } from './jugador.js';
import { DanoState } from './vidaAuto.js';
import { healthOf } from './vida.js';
import { FISTS, WEAPONS } from './armas.js';
import { alliesUp } from './aliados.js';
import { MISSION, MISSION_NAMES, MisionState, NOTICE, misiones } from './misiones.js';

const { Time, Transform } = WEED;

/** What a notice says (misiones.js's NOTICE), with its amount ($). */
const NOTICES = {
  [NOTICE.WON]: (n) => `¡Misión cumplida! +$${n}`,
  [NOTICE.LOST]: () => 'Misión fallida',
  [NOTICE.TALLER]: (n) => `Taller: auto arreglado y pintado (−$${n})`,
  [NOTICE.TALLER_CLEAN]: (n) => `Taller: auto pintado, la policía te perdió (−$${n})`,
  [NOTICE.TALLER_POOR]: (n) => `Taller: te falta plata (cuesta $${n})`,
  [NOTICE.STARTED]: (n) => `Misión: paga $${n}`,
};

/** The weapons' pictures, by WEAPONS index (the guns' side pieces, cut from characters.lpc), FISTS last. */
const GRENADE_SVG = '<svg viewBox="0 0 16 16" width="44" height="44"><rect x="6" y="1" width="5" height="3" fill="#555"/><rect x="10" y="2" width="4" height="2" fill="#888"/><ellipse cx="8" cy="10" rx="5.5" ry="5.5" fill="#4b5a2a"/><path d="M3 9h10M3 12h10M8 5v10" stroke="#2f3a18" stroke-width="1"/></svg>';
const MOLOTOV_SVG = '<svg viewBox="0 0 16 16" width="44" height="44"><path d="M7 0c2 1 2 3 1 4c-2-1-2-2-1-4z" fill="#ffb020"/><rect x="6.5" y="3" width="3" height="3" fill="#e8e0c8"/><path d="M6 6h4l2 3v7H4V9z" fill="#3c6b2e"/><rect x="4" y="10" width="8" height="3" fill="#c9b27a"/></svg>';
const FIST_SVG = '<svg viewBox="0 0 16 16" width="44" height="44"><rect x="3" y="5" width="10" height="8" rx="2" fill="#e2b48c"/><path d="M5 5v3M8 5v3M11 5v3" stroke="#a87650" stroke-width="1"/><rect x="2" y="8" width="4" height="4" rx="1.5" fill="#d9a77d"/><rect x="5" y="13" width="7" height="3" fill="#c33"/></svg>';
const FLAMER_SVG = '<svg viewBox="0 0 32 16" width="72" height="36"><rect x="2" y="3" width="7" height="10" rx="2" fill="#b23a2a"/><rect x="9" y="6" width="16" height="4" fill="#5c5c5c"/><rect x="12" y="10" width="3" height="4" fill="#3a3a3a"/><rect x="25" y="5" width="3" height="6" fill="#777"/><path d="M28 8c2-2 4-1 4 0c0 1-2 2-4 0z" fill="#ffa020"/></svg>';
function weaponPicture(w) {
  if (w >= FISTS) return FIST_SVG;
  const weapon = WEAPONS[w];
  if (weapon.flame) return FLAMER_SVG;
  if (weapon.thrown === 'granada') return GRENADE_SVG;
  if (weapon.thrown) return MOLOTOV_SVG;
  return `<img src="/demos/img/armas/${weapon.anim}.png" style="height:${weapon.anim === 'pistol' ? 36 : 33}px;image-rendering:pixelated">`;
}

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
  shown = { stars: NaN, health: NaN, car: NaN, weapon: '', picture: NaN, kills: NaN, dead: NaN, money: NaN, allies: '', notice: '', mission: '', wave: '' };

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
    for (let k = 0; k < MAX_STARS; k++) {
      const star = document.createElement('span');
      star.textContent = '★';
      star.style.color = STAR_OFF;
      this.starsRow.appendChild(star);
      this.stars.push(star);
    }
    box.appendChild(this.starsRow);
    // The police's next wave (policia.js groups): its countdown while wanted.
    this.wave = document.createElement('div');
    Object.assign(this.wave.style, { fontSize: '13px', color: '#9ec3ff', minHeight: '16px' });
    box.appendChild(this.wave);
    this.health = bar(box, 'Vida', '#e23b3b');
    this.car = bar(box, 'Auto', '#f08c24');
    this.car.row.style.display = 'none';
    this.kills = document.createElement('div');
    this.money = document.createElement('div');
    Object.assign(this.money.style, { color: '#7ee07e', fontWeight: 'bold', fontSize: '16px' });
    for (const line of [this.money, this.kills]) {
      line.style.marginTop = '6px';
      box.appendChild(line);
    }
    document.body.appendChild(box);
    this.box = box;

    // The weapon in hand, down on the right: its picture and key, its bullets left, the allies up and their mode.
    const arms = document.createElement('div');
    Object.assign(arms.style, {
      position: 'fixed', right: '12px', bottom: '48px', padding: '8px 14px 10px', font: '13px system-ui, sans-serif',
      color: '#fff', background: 'rgba(0,0,0,0.55)', borderRadius: '8px', pointerEvents: 'none', zIndex: 10,
      userSelect: 'none', minWidth: '170px', textAlign: 'right',
    });
    const top = document.createElement('div');
    Object.assign(top.style, { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '12px', minHeight: '46px' });
    this.weaponPicture = document.createElement('div');
    Object.assign(this.weaponPicture.style, { display: 'flex', alignItems: 'center' });
    this.ammo = document.createElement('div');
    Object.assign(this.ammo.style, { font: 'bold 30px system-ui, sans-serif', minWidth: '44px' });
    top.append(this.weaponPicture, this.ammo);
    this.weapon = document.createElement('div');
    Object.assign(this.weapon.style, { opacity: '0.85' });
    this.allies = document.createElement('div');
    Object.assign(this.allies.style, { marginTop: '6px', fontWeight: 'bold', fontSize: '15px', color: '#ff7a6a' });
    arms.append(top, this.weapon, this.allies);
    document.body.appendChild(arms);
    this.arms = arms;

    const dead = document.createElement('div');
    dead.textContent = 'Te mataron';
    Object.assign(dead.style, {
      position: 'fixed', left: '50%', top: '42%', transform: 'translate(-50%, -50%)', display: 'none',
      font: 'bold 54px system-ui, sans-serif', color: '#e23b3b', textShadow: '0 3px 0 #000, 0 0 18px rgba(0,0,0,0.8)',
      pointerEvents: 'none', zIndex: 10, letterSpacing: '2px',
    });
    document.body.appendChild(dead);
    this.dead = dead;

    // The mission, up in the middle: what to do, the time left, and the way and distance to it.
    const mission = document.createElement('div');
    Object.assign(mission.style, {
      position: 'fixed', left: '50%', top: '44px', transform: 'translateX(-50%)', padding: '6px 14px 8px',
      font: '14px system-ui, sans-serif', color: '#fff', background: 'rgba(0,0,0,0.55)', borderRadius: '6px',
      pointerEvents: 'none', zIndex: 10, textAlign: 'center', display: 'none', minWidth: '260px',
    });
    this.missionTitle = document.createElement('div');
    Object.assign(this.missionTitle.style, { fontWeight: 'bold', color: '#ffe14a' });
    this.missionText = document.createElement('div');
    this.missionWay = document.createElement('div');
    Object.assign(this.missionWay.style, { marginTop: '3px', opacity: '0.9' });
    mission.append(this.missionTitle, this.missionText, this.missionWay);
    document.body.appendChild(mission);
    this.mission = mission;

    const notice = document.createElement('div');
    Object.assign(notice.style, {
      position: 'fixed', left: '50%', top: '30%', transform: 'translateX(-50%)', display: 'none',
      font: 'bold 26px system-ui, sans-serif', color: '#ffe14a', textShadow: '0 2px 0 #000, 0 0 12px rgba(0,0,0,0.8)',
      pointerEvents: 'none', zIndex: 10,
    });
    document.body.appendChild(notice);
    this.notice = notice;
  }

  /** The mission's box and the notices. */
  updateMission() {
    const m = misiones();
    const p = partida();
    if (m < 0 || p < 0) return;
    const now = Time.simNowMs;
    const notice = now < MisionState.noticeMs[m] ? MisionState.notice[m] : NOTICE.NONE;
    const noticeText = notice !== NOTICE.NONE ? NOTICES[notice](MisionState.noticeAmount[m]) : '';
    if (noticeText !== this.shown.notice) {
      this.shown.notice = noticeText;
      this.notice.textContent = noticeText;
      this.notice.style.display = noticeText ? 'block' : 'none';
      this.notice.style.color = notice === NOTICE.LOST || notice === NOTICE.TALLER_POOR ? '#ff6a6a' : '#ffe14a';
    }
    const player = PartidaState.player[p];
    const kind = MisionState.kind[m];
    let title = '';
    let text = '';
    let x = NaN;
    let y = NaN;
    if (kind === MISSION.NONE) {
      x = MisionState.offerX[m];
      y = MisionState.offerY[m];
      if (Number.isFinite(x)) {
        title = 'Misión';
        text = 'Andá a la luz amarilla para empezar';
      }
    } else {
      title = MISSION_NAMES[kind];
      const target = MisionState.target[m];
      x = MisionState.goalX[m];
      y = MisionState.goalY[m];
      if (kind === MISSION.LLEVAR) text = 'Llevá el paquete a la luz amarilla';
      else if (kind === MISSION.ESCAPAR) text = 'Perdé a la policía';
      else if (kind === MISSION.AJUSTE) text = 'Matá al marcado (rojo): tiene guardaespaldas';
      else if (target === player) text = 'Llevalo al taller (luz naranja), sin romperlo';
      else text = 'Subite al auto marcado (rojo) con E';
      if (!Number.isFinite(x) && target >= 0 && Transform.active[target] === 1) {
        x = Transform.x[target];
        y = Transform.y[target];
      }
      const left = Math.max(0, Math.ceil((MisionState.endsAtMs[m] - now) / 1000));
      text += ` · ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
    }
    let way = '';
    if (Number.isFinite(x) && player >= 0 && Transform.active[player] === 1) {
      const dx = x - Transform.x[player];
      const dy = y - Transform.y[player];
      const arrows = ['→', '↘', '↓', '↙', '←', '↖', '↑', '↗'];
      const arrow = arrows[(Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) + 8) % 8];
      way = `${arrow} ${Math.round(Math.sqrt(dx * dx + dy * dy) / 13.5)} m`;
    }
    const key = `${title}|${text}|${way}`;
    if (key === this.shown.mission) return;
    this.shown.mission = key;
    this.mission.style.display = title ? 'block' : 'none';
    this.missionTitle.textContent = title;
    this.missionText.textContent = text;
    this.missionWay.textContent = way;
  }

  /** Reads the game's state and shows what changed. */
  update() {
    const p = partida();
    if (p < 0) return;
    const shown = this.shown;
    const waveS = PartidaState.nextWaveS[p];
    const wave = waveS < 0 ? '' : waveS === 0 ? 'Llega la policía' : `Próxima oleada: ${Math.ceil(waveS)} s`;
    if (wave !== shown.wave) {
      shown.wave = wave;
      this.wave.textContent = wave;
    }
    const stars = PartidaState.stars[p];
    if (stars !== shown.stars) {
      shown.stars = stars;
      for (let k = 0; k < MAX_STARS; k++) this.stars[k].style.color = k < stars ? STAR_ON : STAR_OFF;
    }
    const health = Math.round(healthOf(PartidaState.health, p) * 100);
    if (health !== shown.health) {
      shown.health = health;
      this.health.fill.style.width = `${health}%`;
    }
    const dead = health <= 0 && PartidaState.shop[p] !== 1 ? 1 : 0;
    if (dead !== shown.dead) {
      shown.dead = dead;
      this.dead.style.display = dead ? 'block' : 'none';
    }
    const player = PartidaState.player[p];
    const alive = player >= 0 && Transform.active[player] === 1;
    const inCar = alive && AutoState.car[player] === 1;
    const car = inCar ? Math.round(healthOf(DanoState.health, player) * 100) : -1;
    if (car !== shown.car) {
      if ((car < 0) !== (shown.car < 0) || Number.isNaN(shown.car)) this.car.row.style.display = car < 0 ? 'none' : 'flex';
      shown.car = car;
      if (car >= 0) this.car.fill.style.width = `${car}%`;
    }
    if (alive) {
      const weapon = inCar ? ConduccionState.weapon[player] : JugadorState.weapon[player];
      const ammo = weapon < WEAPONS.length ? PartidaState[AMMO[weapon]][p] : 0;
      // Out of bullets it punches: the fists' picture.
      const picture = weapon < FISTS && ammo > 0 ? weapon : FISTS;
      if (picture !== shown.picture) {
        shown.picture = picture;
        this.weaponPicture.innerHTML = weaponPicture(picture);
      }
      const name = weapon >= FISTS ? '0 · piñas' : `${weapon + 1} · ${WEAPONS[weapon].name}${ammo > 0 ? '' : WEAPONS[weapon].thrown ? ' · no te quedan' : ' · sin balas: piñas'}`;
      const text = `${name}|${weapon < FISTS ? ammo : ''}`;
      if (text !== shown.weapon) {
        shown.weapon = text;
        this.weapon.textContent = name;
        this.ammo.textContent = weapon < FISTS ? String(ammo) : '';
        this.ammo.style.color = weapon < FISTS && ammo === 0 ? '#ff6a6a' : '#fff';
      }
    }
    const up = alliesUp();
    const allies = `Aliados: ${up}${up > 0 ? ` · ${PartidaState.allyMode[p] === ALLY_MODE.CERCA ? 'cerca (Z)' : 'libres (X)'}` : ''}`;
    if (allies !== shown.allies) {
      shown.allies = allies;
      this.allies.textContent = allies;
    }
    const kills = `Muertos: ${PartidaState.kills[p]} · casas transparentes (T): ${SEE_THROUGH_NAMES[PartidaState.seeThrough[p]] ?? ''}`;
    if (kills !== shown.kills) {
      shown.kills = kills;
      this.kills.textContent = kills;
    }
    const money = PartidaState.money[p];
    if (money !== shown.money) {
      shown.money = money;
      this.money.textContent = `$ ${money.toLocaleString('es-AR')}`;
    }
    this.updateMission();
  }

  remove() {
    this.box.remove();
    this.arms.remove();
    this.dead.remove();
    this.mission.remove();
    this.notice.remove();
  }
}
