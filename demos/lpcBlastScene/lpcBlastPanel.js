// lpcBlastPanel.js – the LPC Blast demo's panel. Main thread only: the scene builds it in create() and removes it in
// destroy(). Everything it sets goes to LpcBlastSettings, read by the Detonator and the people on the logic workers:
// the blast, and every knob of how people take a kick (lpcBlastScene.js KNOBS).

const PANEL_ID = 'lpc-blast-panel';

const CSS = `
#${PANEL_ID} {
  position: fixed; right: 12px; top: 56px; width: 270px; z-index: 950; box-sizing: border-box;
  max-height: calc(100vh - 68px); overflow-y: auto;
  pointer-events: auto; padding: 12px 14px 14px; border-radius: 10px;
  background: rgba(34, 30, 39, 0.94); color: #efe6d8; border: 1px solid #3f3847;
  font: 13px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
}
#${PANEL_ID} h1 { font: 600 18px/1 ui-monospace, Menlo, Consolas, monospace; margin: 0 0 6px; }
#${PANEL_ID} h2 { font: 600 13px/1.2 system-ui, sans-serif; margin: 14px 0 2px; color: #d9c9b4; }
#${PANEL_ID} p { color: #a69caa; margin: 0 0 10px; }
#${PANEL_ID} .row { margin: 8px 0; }
#${PANEL_ID} .row label { display: flex; justify-content: space-between; gap: 8px; font-weight: 500; }
#${PANEL_ID} .row output { color: #a69caa; font-variant-numeric: tabular-nums; white-space: nowrap; }
#${PANEL_ID} input[type=range] { width: 100%; accent-color: #c8302a; margin: 4px 0 0; }
#${PANEL_ID} select, #${PANEL_ID} button {
  width: 100%; box-sizing: border-box; margin-top: 4px; padding: 5px 6px; border-radius: 4px;
  border: 1px solid #3f3847; background: #2c2732; color: inherit; font: inherit;
}
#${PANEL_ID} button { cursor: pointer; }
#${PANEL_ID} button:hover, #${PANEL_ID} select:hover { border-color: #a69caa; }
#${PANEL_ID} .note { font-size: 12px; margin: 2px 0 0; }
`;

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  for (const child of children) node.append(child);
  return node;
}

/** A knob's value as the panel shows it. */
function formatKnob(knob, v) {
  if (knob.unit === '%') return `±${Math.round(v * 100)} %`;
  if (knob.unit === '×') return '×' + v.toFixed(2);
  const digits = knob.step < 0.1 ? 2 : knob.step < 1 ? 1 : 0;
  return `${v.toFixed(digits)} ${knob.unit}`;
}

/**
 * Build the panel. Returns a function that removes it.
 * @param {object} opts
 * @param {object[]} opts.presets Blastforge's presets, in LpcBlastSettings.preset's order
 * @param {typeof import('./lpcBlastScene.js').LpcBlastSettings} opts.settings
 * @param {typeof import('./lpcBlastScene.js').KNOBS} opts.knobs the knobs: settings field -> label, range, unit, section
 * @param {(presetIndex: number, size: number) => number} opts.coreKick the kick (px/s) a blast gives a body at its core
 */
export function buildLpcBlastPanel({ presets, settings, knobs, coreKick }) {
  const style = el('style', { textContent: CSS });
  const panel = el('aside', { id: PANEL_ID });
  panel.append(
    el('h1', { textContent: 'LPC Blast' }),
    el('p', {
      textContent: 'Click (or press Space) to set off a blast. A small kick knocks people down, a bigger one throws them, ' +
        'and only a very hard one bursts them. R or Respawn brings a new crowd.',
    })
  );

  // What a body at the blast's core gets, and what that does to a person of middling toughness.
  const coreNote = el('p', { className: 'note' });
  const updateCoreNote = () => {
    const kick = coreKick(settings.preset[0], settings.size[0]);
    const what = kick >= settings.burstKick[0] ? 'bursts'
      : kick >= settings.flyKick[0] ? 'is thrown'
        : kick >= settings.fallKick[0] ? 'falls' : 'stands';
    coreNote.textContent = `This blast kicks a body at its core about ${Math.round(kick)} px/s: a person there ${what}.`;
  };

  const select = el('select');
  presets.forEach((preset, index) => select.append(el('option', { value: String(index), textContent: preset.name })));
  select.value = String(settings.preset[0]);
  select.addEventListener('change', () => {
    settings.preset[0] = Number(select.value);
    updateCoreNote();
    select.blur(); // the keys (Space, R) go back to the scene
  });
  panel.append(el('div', { className: 'row' }, [el('label', { textContent: 'Explosion' }), select]));

  const slider = (label, min, max, step, value, apply, format) => {
    const input = el('input', { type: 'range', min, max, step, value });
    const output = el('output');
    const update = () => {
      const v = Number(input.value);
      apply(v);
      output.textContent = format(v);
      updateCoreNote();
    };
    input.addEventListener('input', update);
    input.addEventListener('change', () => input.blur());
    panel.append(el('div', { className: 'row' }, [el('label', {}, [label, output]), input]));
    update();
  };
  slider('Blast size', 0.5, 2.5, 0.05, settings.size[0], (v) => (settings.size[0] = v), (v) => '×' + v.toFixed(2));
  panel.append(coreNote);

  // The knobs in order, under headings: a knob with a section starts a new one.
  let section = 'How people take a kick';
  panel.append(el('h2', { textContent: section }));
  for (const [name, knob] of Object.entries(knobs)) {
    if (knob.section && knob.section !== section) {
      section = knob.section;
      panel.append(el('h2', { textContent: section }));
    }
    slider(knob.label, knob.min, knob.max, knob.step, settings[name][0], (v) => (settings[name][0] = v), (v) => formatKnob(knob, v));
  }

  const respawn = el('button', { type: 'button', textContent: 'Respawn the crowd' });
  respawn.addEventListener('click', () => {
    Atomics.add(settings.respawn, 0, 1);
    respawn.blur(); // or Space, which sets off a blast, would press it again
  });
  panel.append(respawn);

  document.head.append(style);
  document.body.append(panel);
  return () => {
    panel.remove();
    style.remove();
  };
}
