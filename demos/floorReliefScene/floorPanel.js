// The scene's panel: what floor the beam is on and the one line of config that gives it its relief, the state of each
// switch, the mouse's and the keys' use, and the workers' times. A button per key does the same as the key.

const PANEL_CSS =
  'position:fixed;right:12px;bottom:12px;z-index:940;width:470px;color:#e8e8ee;' +
  'font:13px/1.4 system-ui,sans-serif;background:rgba(8,10,18,0.8);padding:10px 12px;border-radius:8px;';
const TITLE_CSS = 'font-weight:600;letter-spacing:0.04em;color:#ffd98a;margin-bottom:4px;';
const ZONE_CSS = 'font-weight:600;';
const CODE_CSS =
  'display:block;margin:3px 0;padding:3px 6px;border-radius:4px;background:rgba(255,255,255,0.07);color:#bfe3ff;' +
  'font:12px/1.35 ui-monospace,Consolas,monospace;white-space:pre-wrap;word-break:break-word;';
const NOTE_CSS = 'color:#aab;font-size:12px;';
const ROW_CSS = 'display:flex;flex-wrap:wrap;gap:5px;margin-top:7px;';
const BUTTON_CSS =
  'padding:3px 8px;border:1px solid #556;border-radius:5px;color:#eee;background:rgba(255,255,255,0.06);' +
  'font:inherit;font-size:12px;cursor:pointer;';
const READOUT_CSS = 'margin-top:6px;color:#aab;font-size:12px;white-space:pre;font-variant-numeric:tabular-nums;';

export class FloorPanel {
  el = document.createElement('div');
  zone = document.createElement('div');
  code = document.createElement('code');
  note = document.createElement('div');
  state = document.createElement('div');
  readout = document.createElement('div');
  buttons = new Map();

  /**
   * @param {string} title
   * @param {string} help the mouse's and the keys' use, a line or two
   * @param {{ key: string, label: string, title: string, press: () => void }[]} keys a button each
   */
  constructor(title, help, keys) {
    this.el.style.cssText = PANEL_CSS;
    const head = document.createElement('div');
    head.style.cssText = TITLE_CSS;
    head.textContent = title;
    this.zone.style.cssText = ZONE_CSS;
    this.code.style.cssText = CODE_CSS;
    this.note.style.cssText = NOTE_CSS;
    this.state.style.marginTop = '6px';
    const helpLine = document.createElement('div');
    helpLine.style.cssText = NOTE_CSS + 'margin-top:4px;';
    helpLine.textContent = help;
    const row = document.createElement('div');
    row.style.cssText = ROW_CSS;
    for (const k of keys) {
      const button = document.createElement('button');
      button.style.cssText = BUTTON_CSS;
      button.title = k.title;
      // No focus: Space or Enter would press the button again.
      button.addEventListener('mousedown', (e) => e.preventDefault());
      button.addEventListener('click', k.press);
      row.append(button);
      this.buttons.set(k.key, { button, label: k.label });
      this.show(k.key, '');
    }
    this.readout.style.cssText = READOUT_CSS;
    this.el.append(head, this.zone, this.code, this.note, this.state, helpLine, row, this.readout);
    document.body.append(this.el);
  }

  /** The floor under the beam: its name, its config line and what that holds. */
  showZone(zone) {
    this.zone.textContent = zone.title;
    this.code.textContent = zone.api;
    this.note.textContent = zone.note;
  }

  /** A key's button reads "[K] label: state". */
  show(key, state) {
    const b = this.buttons.get(key);
    b.button.textContent = state ? `[${key.toUpperCase()}] ${b.label}: ${state}` : `[${key.toUpperCase()}] ${b.label}`;
  }

  toggle() {
    this.el.style.display = this.el.style.display === 'none' ? '' : 'none';
  }

  remove() {
    this.el.remove();
  }
}
