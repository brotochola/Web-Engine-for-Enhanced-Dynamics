// isometricPrismPanel.js – the Isometric Prisms demo's panel. Main thread only: the scene builds it in create() and removes
// it in destroy(). It keeps no state of the scene's: each control calls the scene back (isometricPrismScene.js).

const PANEL_ID = 'isometric-prism-panel';

const CSS = `
#${PANEL_ID} {
  position: fixed; right: 12px; top: 56px; width: 280px; box-sizing: border-box;
  /* over the debug UI's canvas (9998), where the 3D world's solids are drawn */
  z-index: 9999;
  max-height: calc(100vh - 68px); overflow-y: auto;
  padding: 10px 14px 14px; border-radius: 10px;
  background: rgba(24, 26, 34, 0.94); color: #e8e6ee; border: 1px solid #3a3d4c;
  font: 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
}
#${PANEL_ID} h1 { font: 600 17px/1 ui-monospace, Menlo, Consolas, monospace; margin: 2px 0 6px; }
#${PANEL_ID} h2 { font: 600 13px/1.2 system-ui, sans-serif; margin: 14px 0 2px; color: #cdd3ea; }
#${PANEL_ID} p, #${PANEL_ID} ol { color: #9ca1b6; margin: 0 0 6px; font-size: 12px; }
#${PANEL_ID} ol { padding-left: 18px; }
#${PANEL_ID} .row { margin: 6px 0; }
#${PANEL_ID} .row label { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
#${PANEL_ID} .row output { color: #9ca1b6; font-variant-numeric: tabular-nums; white-space: nowrap; }
#${PANEL_ID} input[type=range] { width: 100%; accent-color: #e0a64a; margin: 3px 0 0; }
#${PANEL_ID} select {
  width: 100%; box-sizing: border-box; margin-top: 4px; padding: 4px 6px; border-radius: 4px;
  border: 1px solid #3a3d4c; background: #2a2d3a; color: inherit; font: inherit;
}
#${PANEL_ID} .keys { white-space: pre; font: 11px/1.45 ui-monospace, Consolas, monospace; color: #b6bbd0; margin-top: 4px; }
`;

const KEYS = [
  'drag        a building or a lamp',
  'wheel       zoom    right drag: pan',
  'H           hide this panel',
].join('\n');

const CAMERA_CHOICES = [
  ['barn', "The barn's art camera (floor 0.736)"],
  ['iso', 'True isometric (floor 0.577)'],
  ['pixel', '2:1 pixel isometric (floor 0.5)'],
];

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  for (const child of children) node.append(child);
  return node;
}

/** A control that keeps no focus after use: H goes back to the scene. */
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
  return { row, set };
}

/**
 * The panel, on the page.
 * @param {{ buildings: string[], sun: { angle: number, elevation: number, intensity: number }, lampBrightness: number,
 *   camera: string, plans: boolean, onSun: (changes: object) => void, onLamps: (brightness: number) => void,
 *   onPlans: (on: boolean) => void, onCamera: (name: string) => void }} options
 */
export function buildPrismPanel(options) {
  document.getElementById(PANEL_ID)?.remove();
  if (!document.getElementById(`${PANEL_ID}-css`)) document.head.append(el('style', { id: `${PANEL_ID}-css`, textContent: CSS }));

  const sunAngle = slider('Sun direction', { min: 0, max: 359, step: 1, value: options.sun.angle },
    (angle) => options.onSun({ angle }), (v) => `${Math.round(v)}°`);
  const sunHeight = slider('Sun height', { min: 2, max: 90, step: 1, value: options.sun.elevation },
    (elevation) => options.onSun({ elevation }), (v) => `${v}°`);
  const sunStrength = slider('Sun strength', { min: 0, max: 2, step: 0.05, value: options.sun.intensity },
    (intensity) => options.onSun({ intensity }), (v) => v.toFixed(2));
  const lamps = slider('Street lamps', { min: 0, max: 5, step: 0.1, value: options.lampBrightness },
    options.onLamps, (v) => v.toFixed(1));

  const plans = unfocus(el('input', { type: 'checkbox', checked: options.plans }));
  plans.addEventListener('change', () => options.onPlans(plans.checked));

  const camera = unfocus(el('select', {}, CAMERA_CHOICES.map(([value, text]) => el('option', { value, textContent: text }))));
  camera.value = options.camera;
  camera.addEventListener('change', () => options.onCamera(camera.value));

  const panel = el('div', { id: PANEL_ID }, [
    el('h1', { textContent: 'Isometric prisms' }),
    el('p', { textContent: 'Each picture casts and takes light as the solid the engine reads from it (isometricPrism: true).' }),
    el('ol', {}, options.buildings.map((text) => el('li', { textContent: text }))),
    el('h2', { textContent: 'Light' }),
    sunAngle.row,
    sunHeight.row,
    sunStrength.row,
    lamps.row,
    el('h2', { textContent: 'Look' }),
    el('div', { className: 'row' }, [el('label', {}, ['The inferred plans (3D world: solids)', plans])]),
    el('div', { className: 'row' }, [el('label', { textContent: "The scene's camera (reloads)" }), camera]),
    el('div', { className: 'keys', textContent: KEYS }),
  ]);
  document.body.append(panel);

  return {
    toggle() {
      panel.style.display = panel.style.display === 'none' ? '' : 'none';
    },
    showSunAngle(angle) {
      sunAngle.set(angle);
    },
    remove() {
      panel.remove();
    },
  };
}
