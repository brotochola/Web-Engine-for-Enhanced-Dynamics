// panelAjustes.js: the tuning panel (key P), on the main thread. One slider and box per tunable of ajustes.js, by group;
// each change goes straight to AjustesState (shared memory), so the game uses it at once. What you set is kept in this
// browser (localStorage) and comes back next time; "Copiar JSON" copies every value that differs from the default.

import { AjustesState, TUNING, tuningDefault } from './ajustes.js';
import { partida } from './busqueda.js';

const STORE = 'buenosAiresGame.ajustes';

function saved() {
  try {
    return JSON.parse(localStorage.getItem(STORE) || '{}') || {};
  } catch {
    return {};
  }
}

function digits(step) {
  const text = String(step);
  const dot = text.indexOf('.');
  return dot < 0 ? 0 : text.length - dot - 1;
}

export class PanelAjustes {
  open = false;
  /** Saved values are written once the station is up. */
  applied = false;
  /** key → { range, box } */
  inputs = new Map();

  constructor() {
    const veil = document.createElement('div');
    Object.assign(veil.style, {
      position: 'fixed', top: '60px', right: '12px', bottom: '60px', width: '420px', zIndex: 40, display: 'none',
      flexDirection: 'column', background: 'rgba(14,16,12,0.94)', border: '1px solid #4b5a33', borderRadius: '10px',
      font: '12px system-ui, sans-serif', color: '#e8eadf', boxShadow: '0 10px 40px rgba(0,0,0,0.7)',
    });
    // Clicks, the wheel and keys typed in it stay in the panel.
    for (const kind of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'wheel', 'keydown', 'keyup']) {
      veil.addEventListener(kind, (event) => event.stopPropagation());
    }
    const head = document.createElement('div');
    Object.assign(head.style, { display: 'flex', gap: '6px', alignItems: 'center', padding: '10px 12px', borderBottom: '1px solid #333' });
    const title = document.createElement('div');
    title.textContent = 'Ajustes (P cierra)';
    Object.assign(title.style, { fontWeight: '700', fontSize: '14px', flex: '1' });
    head.appendChild(title);
    head.appendChild(this.button('Copiar JSON', () => this.copy()));
    head.appendChild(this.button('Todo por defecto', () => this.resetAll()));
    veil.appendChild(head);
    this.note = document.createElement('div');
    Object.assign(this.note.style, { padding: '4px 12px', color: '#9ec3ff', minHeight: '14px' });
    veil.appendChild(this.note);
    const body = document.createElement('div');
    Object.assign(body.style, { overflowY: 'auto', padding: '4px 12px 12px', flex: '1' });
    veil.appendChild(body);

    let group = '';
    for (const entry of TUNING) {
      if (entry.group !== group) {
        group = entry.group;
        const heading = document.createElement('div');
        heading.textContent = group;
        Object.assign(heading.style, { fontWeight: '700', color: '#b8d98a', margin: '12px 0 4px' });
        body.appendChild(heading);
      }
      body.appendChild(this.row(entry));
    }
    document.body.appendChild(veil);
    this.veil = veil;
  }

  button(text, onClick) {
    const b = document.createElement('button');
    b.textContent = text;
    Object.assign(b.style, {
      background: '#2c3520', color: '#e8eadf', border: '1px solid #4b5a33', borderRadius: '6px', padding: '4px 8px',
      font: '12px system-ui, sans-serif', cursor: 'pointer',
    });
    b.addEventListener('click', onClick);
    return b;
  }

  row(entry) {
    const line = document.createElement('div');
    Object.assign(line.style, { display: 'grid', gridTemplateColumns: '1fr 70px', gap: '2px 8px', margin: '4px 0' });
    const label = document.createElement('div');
    label.textContent = entry.label;
    label.title = `${entry.key} (por defecto ${entry.value})`;
    Object.assign(label.style, { gridColumn: '1 / 3' });
    const range = document.createElement('input');
    Object.assign(range, { type: 'range', min: entry.min, max: entry.max, step: entry.step, value: entry.value });
    range.style.width = '100%';
    const box = document.createElement('input');
    Object.assign(box, { type: 'number', min: entry.min, max: entry.max, step: entry.step, value: entry.value });
    Object.assign(box.style, { width: '66px', background: '#222', color: '#fff', border: '1px solid #444', borderRadius: '4px' });
    const set = (value) => this.set(entry, Number(value));
    range.addEventListener('input', () => set(range.value));
    box.addEventListener('change', () => set(box.value));
    line.append(label, range, box);
    this.inputs.set(entry.key, { range, box, label });
    return line;
  }

  /** Writes one value to the game and the store, and shows it. */
  set(entry, value, keep = true) {
    if (!Number.isFinite(value)) return;
    const p = partida();
    if (p >= 0) AjustesState[entry.key][p] = value;
    this.show(entry, value);
    if (!keep) return;
    const store = saved();
    if (value === entry.value) delete store[entry.key];
    else store[entry.key] = value;
    try {
      localStorage.setItem(STORE, JSON.stringify(store));
    } catch {
      // A browser that keeps nothing: the value holds until the page reloads.
    }
  }

  show(entry, value) {
    const input = this.inputs.get(entry.key);
    if (!input) return;
    input.range.value = String(value);
    input.box.value = value.toFixed(digits(entry.step));
    input.label.style.color = value === entry.value ? '' : '#ffd27a';
  }

  resetAll() {
    for (const entry of TUNING) this.set(entry, entry.value, false);
    try {
      localStorage.removeItem(STORE);
    } catch {
      // Nothing kept.
    }
    this.say('Todo volvió a los valores por defecto.');
  }

  copy() {
    const changed = {};
    const p = partida();
    for (const entry of TUNING) {
      const value = p >= 0 ? AjustesState[entry.key][p] : tuningDefault(entry.key);
      if (Math.abs(value - entry.value) > 1e-6) changed[entry.key] = Number(value.toFixed(digits(entry.step)));
    }
    const text = JSON.stringify(changed, null, 1);
    navigator.clipboard?.writeText(text).then(
      () => this.say(`Copiado: ${Object.keys(changed).length} valores cambiados.`),
      () => this.say(text),
    );
  }

  say(text) {
    this.note.textContent = text;
  }

  toggle() {
    this.open = !this.open;
    this.veil.style.display = this.open ? 'flex' : 'none';
    if (this.open) this.refresh();
  }

  /** The values the game has now (main thread, every HUD refresh): saved ones written once the station is up. */
  update() {
    if (this.applied) return;
    const p = partida();
    if (p < 0) return;
    const store = saved();
    for (const entry of TUNING) if (typeof store[entry.key] === 'number') this.set(entry, store[entry.key], false);
    this.applied = true;
    if (this.open) this.refresh();
  }

  refresh() {
    const p = partida();
    if (p < 0) return;
    for (const entry of TUNING) this.show(entry, AjustesState[entry.key][p]);
  }

  remove() {
    this.veil.remove();
  }
}
