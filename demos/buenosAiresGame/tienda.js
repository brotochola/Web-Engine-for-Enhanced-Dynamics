// The shop (facu, 2026-12-17: a roguelite): after dying the player keeps only the money, and here, on the main thread,
// spends it on weapons, bullets and allies for the next life. It opens when the player's death sets PartidaState.shop
// (jugador.js) and closes with "Volver a la calle", which lets the player out again with what was bought (the squad
// comes out with them: aliados.js's spawnSquad). What it sells and its prices are armas.js's (WEAPONS, ALLY_PRICE).
//
// It writes the game's state where the logic workers read it (busqueda.js's PartidaState, shared memory): the money,
// the weapons owned and their bullets, the squad hired by weapon and the bullets each of them carries.

import { ALLY_PRICE, ALLY_WEAPONS, MAX_ALLIES, WEAPONS } from './armas.js';
import { AMMO, PartidaState, SQUAD, SQUAD_AMMO, partida } from './busqueda.js';

/** What `k` packs of weapon w's bullets cost. */
export function packPrice(w, k = 1) {
  return WEAPONS[w].pack * WEAPONS[w].bullet$ * k;
}

/** An ally with weapon w (its first pack of bullets in the price, both at half), or bare-handed (w out of ALLY_WEAPONS). */
export function allyPrice(w) {
  return w < ALLY_WEAPONS ? ALLY_PRICE + Math.round((WEAPONS[w].price + packPrice(w)) / 2) : ALLY_PRICE;
}

/** Allies hired so far (still in the shop). */
export function squadSize(p) {
  let n = PartidaState.squadFists[p];
  for (const column of SQUAD) n += PartidaState[column][p];
  return n;
}

/** Pays `cost` from the money: false (and nothing paid) when it is short. */
function pay(p, cost) {
  if (PartidaState.money[p] < cost) return false;
  // An ally may be picking some up on a worker.
  Atomics.sub(PartidaState.money, p, cost);
  return true;
}

// ---- the sales, each one of them (main thread or a test) ----

/** Weapon w (a gun: with its first pack of bullets). */
export function buyWeapon(p, w) {
  const weapon = WEAPONS[w];
  if (weapon.thrown || (PartidaState.owned[p] & (1 << w)) !== 0) return false;
  if (!pay(p, weapon.price)) return false;
  PartidaState.owned[p] |= 1 << w;
  PartidaState[AMMO[w]][p] += weapon.pack;
  return true;
}

/** A pack of weapon w's bullets (a grenade or a bottle: one, and the weapon with it). */
export function buyAmmo(p, w) {
  const weapon = WEAPONS[w];
  if (!weapon.thrown && (PartidaState.owned[p] & (1 << w)) === 0) return false;
  if (!pay(p, packPrice(w))) return false;
  PartidaState.owned[p] |= 1 << w;
  PartidaState[AMMO[w]][p] += weapon.pack;
  return true;
}

/** `n` allies with weapon w (bare-handed when w is out of ALLY_WEAPONS); those with a gun carry what the others carry. */
export function buyAllies(p, w, n = 1) {
  const room = MAX_ALLIES - squadSize(p);
  const count = Math.min(n, room);
  if (count <= 0 || !pay(p, allyPrice(w) * count)) return false;
  if (w >= ALLY_WEAPONS) {
    PartidaState.squadFists[p] += count;
    return true;
  }
  const had = PartidaState[SQUAD[w]][p];
  PartidaState[SQUAD[w]][p] = had + count;
  // Each comes with a pack; those hired before keep what they had (the newcomers get at least as much).
  if (had === 0 || PartidaState[SQUAD_AMMO[w]][p] < WEAPONS[w].pack) PartidaState[SQUAD_AMMO[w]][p] = Math.max(PartidaState[SQUAD_AMMO[w]][p], WEAPONS[w].pack);
  return true;
}

/** A pack of bullets more for each ally with weapon w. */
export function buyAllyAmmo(p, w) {
  const count = PartidaState[SQUAD[w]][p];
  if (count === 0 || !pay(p, packPrice(w, count))) return false;
  PartidaState[SQUAD_AMMO[w]][p] += WEAPONS[w].pack;
  return true;
}

const $ = (n) => `$${Math.round(n).toLocaleString('es-AR')}`;

/** A button: its text, what it does, and whether it can now. */
function button(text, onClick) {
  const b = document.createElement('button');
  b.textContent = text;
  Object.assign(b.style, {
    font: '13px system-ui, sans-serif', padding: '4px 10px', borderRadius: '5px', border: '1px solid #6b8f5a',
    background: '#2d4a24', color: '#fff', cursor: 'pointer', marginLeft: '6px', whiteSpace: 'nowrap',
  });
  b.addEventListener('click', (event) => {
    event.stopPropagation();
    onClick();
  });
  return b;
}

function setEnabled(b, on) {
  b.disabled = !on;
  b.style.opacity = on ? '1' : '0.35';
  b.style.cursor = on ? 'pointer' : 'default';
}

/** The shop's page: hidden until the player dies, refreshed after each sale. */
export class Tienda {
  open = false;
  /** Each row's refresh: (p) => void. */
  rows = [];

  constructor() {
    const veil = document.createElement('div');
    Object.assign(veil.style, {
      position: 'fixed', inset: '0', background: 'rgba(0,0,0,0.6)', zIndex: 30, display: 'none',
      alignItems: 'center', justifyContent: 'center', font: '14px system-ui, sans-serif', color: '#fff',
    });
    // Clicks and keys stay in the shop.
    for (const kind of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'wheel']) veil.addEventListener(kind, (event) => event.stopPropagation());
    const panel = document.createElement('div');
    Object.assign(panel.style, {
      background: '#15170f', border: '1px solid #4b5a33', borderRadius: '10px', padding: '18px 22px', width: '720px',
      maxHeight: '86vh', overflowY: 'auto', boxShadow: '0 10px 40px rgba(0,0,0,0.7)',
    });
    veil.appendChild(panel);
    const head = document.createElement('div');
    Object.assign(head.style, { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' });
    const title = document.createElement('div');
    title.textContent = 'Te mataron. Tienda';
    Object.assign(title.style, { font: 'bold 24px system-ui, sans-serif', color: '#ffe14a' });
    this.money = document.createElement('div');
    Object.assign(this.money.style, { font: 'bold 22px system-ui, sans-serif', color: '#7ee07e' });
    head.append(title, this.money);
    const note = document.createElement('div');
    note.textContent = 'Perdiste todo menos la plata. Comprá para la próxima vida.';
    Object.assign(note.style, { opacity: '0.75', margin: '4px 0 12px' });
    panel.append(head, note);

    panel.appendChild(this.section('Armas y balas'));
    for (let w = 0; w < WEAPONS.length; w++) panel.appendChild(this.weaponRow(w));
    panel.appendChild(this.section('Aliados'));
    this.squad = document.createElement('div');
    Object.assign(this.squad.style, { opacity: '0.85', marginBottom: '6px' });
    panel.appendChild(this.squad);
    panel.appendChild(this.allyRow(ALLY_WEAPONS));
    for (let w = 0; w < ALLY_WEAPONS; w++) panel.appendChild(this.allyRow(w));
    const keys = document.createElement('div');
    keys.textContent = 'En la calle: Z se quedan cerca sin atacar · X libres (juntan plata, matan policías, matan gente)';
    Object.assign(keys.style, { opacity: '0.7', marginTop: '10px', fontSize: '12px' });
    panel.appendChild(keys);
    const go = button('Volver a la calle', () => this.close());
    Object.assign(go.style, { display: 'block', margin: '16px auto 0', font: 'bold 18px system-ui, sans-serif', padding: '10px 28px', background: '#8a2a1e', borderColor: '#d0553f' });
    panel.appendChild(go);
    document.body.appendChild(veil);
    this.veil = veil;
  }

  section(text) {
    const s = document.createElement('div');
    s.textContent = text;
    Object.assign(s.style, { font: 'bold 16px system-ui, sans-serif', margin: '12px 0 6px', borderBottom: '1px solid #3a4428', paddingBottom: '3px' });
    return s;
  }

  line() {
    const row = document.createElement('div');
    Object.assign(row.style, { display: 'flex', alignItems: 'center', padding: '4px 0', borderBottom: '1px solid rgba(255,255,255,0.06)' });
    const name = document.createElement('div');
    Object.assign(name.style, { width: '150px', fontWeight: 'bold' });
    const has = document.createElement('div');
    Object.assign(has.style, { flex: '1', opacity: '0.85' });
    row.append(name, has);
    return { row, name, has };
  }

  /** A weapon: whether it is owned and its bullets; buy it, buy a pack. */
  weaponRow(w) {
    const weapon = WEAPONS[w];
    const { row, name, has } = this.line();
    name.textContent = `${w + 1} · ${weapon.name}`;
    const buy = weapon.thrown ? null : button(`Comprar ${$(weapon.price)}`, () => this.sale(buyWeapon, w));
    const pack = button(`+${weapon.pack} ${weapon.thrown ? '' : weapon.flame ? 'de carga ' : 'balas '}${$(packPrice(w))}`, () => this.sale(buyAmmo, w));
    if (buy) row.appendChild(buy);
    row.appendChild(pack);
    this.rows.push((p) => {
      const owned = (PartidaState.owned[p] & (1 << w)) !== 0;
      const ammo = PartidaState[AMMO[w]][p];
      has.textContent = weapon.thrown ? `tenés ${ammo}` : owned ? `la tenés · ${ammo} balas` : 'no la tenés';
      const money = PartidaState.money[p];
      if (buy) {
        buy.style.display = owned ? 'none' : '';
        setEnabled(buy, money >= weapon.price);
      }
      pack.style.display = weapon.thrown || owned ? '' : 'none';
      setEnabled(pack, money >= packPrice(w));
    });
    return row;
  }

  /** The allies with weapon w (bare-handed past ALLY_WEAPONS): how many, their bullets; hire one or ten, arm them more. */
  allyRow(w) {
    const armed = w < ALLY_WEAPONS;
    const { row, name, has } = this.line();
    name.textContent = armed ? `Con ${WEAPONS[w].name}` : 'A piñas';
    const one = button(`+1 ${$(allyPrice(w))}`, () => this.sale(buyAllies, w, 1));
    const ten = button(`+10 ${$(allyPrice(w) * 10)}`, () => this.sale(buyAllies, w, 10));
    const ammo = armed ? button('', () => this.sale(buyAllyAmmo, w)) : null;
    row.append(one, ten);
    if (ammo) row.appendChild(ammo);
    this.rows.push((p) => {
      const count = armed ? PartidaState[SQUAD[w]][p] : PartidaState.squadFists[p];
      const money = PartidaState.money[p];
      const room = MAX_ALLIES - squadSize(p);
      has.textContent = armed ? `${count} · ${PartidaState[SQUAD_AMMO[w]][p]} balas c/u` : `${count}`;
      setEnabled(one, room >= 1 && money >= allyPrice(w));
      setEnabled(ten, room >= 10 && money >= allyPrice(w) * 10);
      if (ammo) {
        ammo.textContent = `+${WEAPONS[w].pack} balas c/u ${$(packPrice(w, Math.max(1, count)))}`;
        ammo.style.display = count > 0 ? '' : 'none';
        setEnabled(ammo, money >= packPrice(w, count));
      }
    });
    return row;
  }

  sale(sell, ...args) {
    const p = partida();
    if (p < 0) return;
    sell(p, ...args);
    this.refresh();
  }

  refresh() {
    const p = partida();
    if (p < 0) return;
    this.money.textContent = $(PartidaState.money[p]);
    const kept = PartidaState.survivors[p];
    const survived = kept > 0 ? `Sobrevivieron ${kept} ${kept === 1 ? 'aliado' : 'aliados'} de la vida anterior y siguen con vos. ` : '';
    this.squad.textContent = `${survived}En tu banda: ${squadSize(p)} de ${MAX_ALLIES}. Cada uno nuevo trae su arma y un cargador; sin balas, pegan piñas.`;
    for (const refresh of this.rows) refresh(p);
  }

  /** Shows it while the game's state asks for it (the HUD's pace, the scene's update). */
  update() {
    const p = partida();
    const wanted = p >= 0 && PartidaState.shop[p] === 1;
    if (wanted === this.open) return;
    this.open = wanted;
    this.veil.style.display = wanted ? 'flex' : 'none';
    if (wanted) this.refresh();
  }

  close() {
    const p = partida();
    if (p >= 0) PartidaState.shop[p] = 0;
    this.open = false;
    this.veil.style.display = 'none';
  }

  remove() {
    this.veil.remove();
  }
}
