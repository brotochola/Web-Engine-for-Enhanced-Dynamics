// lpcLightLabPanel.js – the LPC Light Lab's panel. Main thread only: the scene builds it in create() and removes it in
// destroy(). It holds no state of the scene's: each control calls the scene back (lpcLightLabScene.js), and the scene
// tells it what to show (the character's place, the selected lamp).

const PANEL_ID = 'lpc-light-lab-panel';

const CSS = `
#${PANEL_ID} {
  position: fixed; right: 12px; top: 56px; width: 280px; box-sizing: border-box;
  /* over the debug UI's canvas (9998), where the 3D world's wireframes are drawn */
  z-index: 9999;
  max-height: calc(100vh - 68px); overflow-y: auto;
  padding: 10px 14px 14px; border-radius: 10px;
  background: rgba(24, 26, 34, 0.94); color: #e8e6ee; border: 1px solid #3a3d4c;
  font: 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
}
#${PANEL_ID} h1 { font: 600 17px/1 ui-monospace, Menlo, Consolas, monospace; margin: 2px 0 6px; }
#${PANEL_ID} h2 { font: 600 13px/1.2 system-ui, sans-serif; margin: 14px 0 2px; color: #cdd3ea; }
#${PANEL_ID} p { color: #9ca1b6; margin: 0 0 6px; font-size: 12px; }
#${PANEL_ID} .row { margin: 6px 0; }
#${PANEL_ID} .row label { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
#${PANEL_ID} .row output, #${PANEL_ID} .readout { color: #9ca1b6; font-variant-numeric: tabular-nums; white-space: nowrap; }
#${PANEL_ID} input[type=range] { width: 100%; accent-color: #e0a64a; margin: 3px 0 0; }
#${PANEL_ID} select, #${PANEL_ID} button {
  width: 100%; box-sizing: border-box; margin-top: 4px; padding: 4px 6px; border-radius: 4px;
  border: 1px solid #3a3d4c; background: #2a2d3a; color: inherit; font: inherit;
}
#${PANEL_ID} .pair { display: flex; gap: 6px; }
#${PANEL_ID} button { cursor: pointer; }
#${PANEL_ID} button:hover, #${PANEL_ID} select:hover { border-color: #9ca1b6; }
#${PANEL_ID} button:disabled, #${PANEL_ID} input:disabled { opacity: 0.45; cursor: default; }
#${PANEL_ID} .keys { white-space: pre; font: 11px/1.45 ui-monospace, Consolas, monospace; color: #b6bbd0; margin-top: 4px; }
`;

const KEYS = [
  'WASD / arrows  walk',
  'R / F          rise / sink',
  'Space          jump',
  'drag           a lamp, a tree, the character',
  'wheel          zoom    right drag: pan',
  'H              hide this panel',
].join('\n');

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  for (const child of children) node.append(child);
  return node;
}

/** A control that keeps no focus after use: the keys (WASD, Space) go back to the scene. */
function unfocus(control) {
  control.addEventListener('change', () => control.blur());
  control.addEventListener('mouseup', () => control.blur());
  return control;
}

/** A slider row: its label, its value as `format` writes it, and `apply` called as it moves. */
function slider(label, { min, max, step, value }, apply, format) {
  const input = unfocus(el('input', { type: 'range', min, max, step, value }));
  const output = el('output');
  const show = () => (output.textContent = format(Number(input.value)));
  input.addEventListener('input', () => {
    show();
    apply(Number(input.value));
  });
  show();
  const row = el('div', { className: 'row' }, [el('label', {}, [label, output]), input]);
  /** The scene sets the value without calling `apply` back. */
  const set = (v) => {
    input.value = String(v);
    show();
  };
  return { row, input, set };
}

function checkbox(label, checked, apply) {
  const input = unfocus(el('input', { type: 'checkbox', checked }));
  input.addEventListener('change', () => apply(input.checked));
  return { row: el('div', { className: 'row' }, [el('label', {}, [label, input])]), input };
}

const hex6 = (color) => `#${color.toString(16).padStart(6, '0')}`;

/**
 * Build the panel. Returns what the scene calls on it.
 * @param {object} o
 * @param {string[]} o.characters demos/img/lpc's characters; o.character the one shown
 * @param {string[]} o.actions the character's actions, in its file's order (onAction gets an index, or -1 for auto)
 * @param {{ enabled: boolean, angle: number, elevation: number, intensity: number }} o.sun
 */
export function buildLabPanel(o) {
  const style = el('style', { textContent: CSS });
  const panel = el('aside', { id: PANEL_ID });
  panel.append(
    el('h1', { textContent: 'LPC Light Lab' }),
    el('p', { textContent: 'One .lpc character under the sun and the lamps you place: its shading, the shadow each light ' +
      'casts of it, and its shadows when it leaves the floor.' })
  );

  // The character.
  panel.append(el('h2', { textContent: 'Character' }));
  const characterSelect = unfocus(el('select'));
  for (const name of o.characters) characterSelect.append(el('option', { value: name, textContent: name }));
  characterSelect.value = o.character;
  characterSelect.addEventListener('change', () => o.onCharacter(characterSelect.value));
  panel.append(el('div', { className: 'row' }, [el('label', { textContent: 'Who (reloads)' }), characterSelect]));

  const actionSelect = unfocus(el('select'));
  actionSelect.append(el('option', { value: '-1', textContent: 'auto: walk, idle, jump' }));
  o.actions.forEach((name, index) => actionSelect.append(el('option', { value: String(index), textContent: name })));
  actionSelect.addEventListener('change', () => o.onAction(Number(actionSelect.value)));
  panel.append(el('div', { className: 'row' }, [el('label', { textContent: 'Action (loops)' }), actionSelect]));

  const height = slider('Height (Transform.z)', { min: 0, max: o.maxHeight, step: 1, value: 0 }, o.onHeight,
    (v) => `${Math.round(v)} px`);
  const jump = unfocus(el('button', { type: 'button', textContent: 'Jump (Space)' }));
  jump.addEventListener('click', () => o.onJump());
  const readout = el('div', { className: 'readout' });
  panel.append(height.row, jump, readout);

  // The sun.
  panel.append(el('h2', { textContent: 'Sun' }));
  const sunOn = checkbox('On', o.sun.enabled, (on) => o.onSun({ enabled: on }));
  const sunAngle = slider('Direction (Sun.angle)', { min: 0, max: 359, step: 1, value: o.sun.angle },
    (v) => o.onSun({ angle: v }), (v) => `${v}°`);
  const sunElevation = slider('Height (Sun.elevation)', { min: 2, max: 90, step: 1, value: o.sun.elevation },
    (v) => o.onSun({ elevation: v }), (v) => `${v}°`);
  const sunIntensity = slider('Strength (Sun.intensity)', { min: 0, max: 2, step: 0.05, value: o.sun.intensity },
    (v) => o.onSun({ intensity: v }), (v) => v.toFixed(2));
  // lighting.baseAmbient applies when the scene loads: the slider reloads the scene when it is let go.
  const ambient = slider('Ambient (baseAmbient, reloads)', { min: 0, max: 1, step: 0.01, value: o.ambient }, () => {},
    (v) => v.toFixed(2));
  ambient.input.addEventListener('change', () => o.onAmbient(Number(ambient.input.value)));
  panel.append(sunOn.row, sunAngle.row, sunElevation.row, sunIntensity.row, ambient.row);

  // The lamps.
  panel.append(el('h2', { textContent: 'Lamps' }));
  const addPost = unfocus(el('button', { type: 'button', textContent: '+ street lamp' }));
  addPost.addEventListener('click', () => o.onAddLamp('post'));
  const addHanging = unfocus(el('button', { type: 'button', textContent: '+ hanging light' }));
  addHanging.addEventListener('click', () => o.onAddLamp('hanging'));
  panel.append(el('div', { className: 'pair' }, [addPost, addHanging]));
  const selectedNote = el('p');
  const lampHeight = slider('Light height (elevation)', { min: 5, max: 400, step: 1, value: 90 },
    (v) => o.onLampChange({ height: v }), (v) => `${Math.round(v)} px`);
  const brightness = slider('Brightness', { min: 0, max: 6, step: 0.05, value: 2.4 }, (v) => o.onLampChange({ brightness: v }),
    (v) => v.toFixed(2));
  const reach = slider('Reach (radius)', { min: 40, max: 1200, step: 10, value: 600 }, (v) => o.onLampChange({ reach: v }),
    (v) => `${v} px`);
  const color = unfocus(el('input', { type: 'color', value: '#ffc987' }));
  color.addEventListener('input', () => o.onLampChange({ color: parseInt(color.value.slice(1), 16) }));
  const colorRow = el('div', { className: 'row' }, [el('label', {}, ['Colour', color])]);
  const shadows = checkbox('Casts shadows', true, (on) => o.onLampChange({ castsShadows: on }));
  const remove = unfocus(el('button', { type: 'button', textContent: 'Remove this lamp' }));
  remove.addEventListener('click', () => o.onRemoveLamp());
  const lampControls = [lampHeight.input, brightness.input, reach.input, color, shadows.input, remove];
  panel.append(selectedNote, lampHeight.row, brightness.row, reach.row, colorRow, shadows.row, remove);

  // What the engine builds.
  panel.append(el('h2', { textContent: 'View' }));
  const wireframes = checkbox('3D world as wireframes', o.wireframes, o.onWireframes);
  panel.append(wireframes.row,
    el('p', { textContent: 'The debug UI\'s 3D world: each caster\'s card and lathe, and each light\'s stem and reach.' }),
    el('div', { className: 'keys', textContent: KEYS }));

  document.head.append(style);
  document.body.append(panel);

  return {
    /** The character's place, read back from Transform each tenth of a second. */
    showCharacter({ x, y, z, direction }) {
      readout.textContent = `x ${Math.round(x)}  y ${Math.round(y)}  z ${Math.round(z)}  facing ${direction}`;
      if (document.activeElement !== height.input) height.set(Math.round(z));
    },
    /** The sun's direction when the scene turns it (?tour=1). */
    showSunAngle(angle) {
      if (document.activeElement !== sunAngle.input) sunAngle.set(Math.round(angle));
    },
    /** The selected lamp's values in the controls, or none selected (click a lamp to select it). */
    showLamp(lamp) {
      for (const control of lampControls) control.disabled = !lamp;
      if (!lamp) {
        selectedNote.textContent = 'Click a lamp to select it; drag it to move it.';
        return;
      }
      const post = lamp.kind === 'post';
      selectedNote.textContent = post ? 'Selected: a street lamp (its light on the drawn bulb).' : 'Selected: a hanging light.';
      lampHeight.input.disabled = post;
      lampHeight.set(Math.round(lamp.height));
      brightness.set(lamp.brightness);
      reach.set(lamp.reach);
      color.value = hex6(lamp.color);
      shadows.input.checked = lamp.castsShadows;
    },
    toggle() {
      panel.style.display = panel.style.display === 'none' ? '' : 'none';
    },
    remove() {
      panel.remove();
      style.remove();
    },
  };
}
