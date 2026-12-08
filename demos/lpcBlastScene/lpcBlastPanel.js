// lpcBlastPanel.js – the LPC Blast demo's small panel. Main thread only: the scene builds it in create() and removes it
// in destroy(). Everything it sets goes to LpcBlastSettings, read by the Detonator and the people on the logic workers.

const PANEL_ID = 'lpc-blast-panel';

const CSS = `
#${PANEL_ID} {
  position: fixed; right: 12px; top: 56px; width: 260px; z-index: 950; box-sizing: border-box;
  pointer-events: auto; padding: 12px 14px 14px; border-radius: 10px;
  background: rgba(34, 30, 39, 0.94); color: #efe6d8; border: 1px solid #3f3847;
  font: 13px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
}
#${PANEL_ID} h1 { font: 600 18px/1 ui-monospace, Menlo, Consolas, monospace; margin: 0 0 6px; }
#${PANEL_ID} p { color: #a69caa; margin: 0 0 10px; }
#${PANEL_ID} .row { margin: 8px 0; }
#${PANEL_ID} .row label { display: flex; justify-content: space-between; gap: 8px; font-weight: 500; }
#${PANEL_ID} .row output { color: #a69caa; font-variant-numeric: tabular-nums; }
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

/**
 * Build the panel. Returns a function that removes it.
 * @param {object} opts
 * @param {object[]} opts.presets Blastforge's presets, in LpcBlastSettings.preset's order
 * @param {typeof import('./lpcBlastScene.js').LpcBlastSettings} opts.settings
 * @param {(presetIndex: number, size: number) => number} opts.coreKick the kick (px/s) a blast gives a body at its core
 */
export function buildLpcBlastPanel({ presets, settings, coreKick }) {
  const style = el('style', { textContent: CSS });
  const panel = el('aside', { id: PANEL_ID });
  panel.append(
    el('h1', { textContent: 'LPC Blast' }),
    el('p', {
      textContent: 'Click (or press Space) to set off a blast. People it kicks harder than the threshold burst; ' +
        'the others are thrown. R or Respawn brings a new crowd.',
    })
  );

  // What a body at the blast's core gets, next to the threshold: whether this blast bursts the people it lands on.
  const coreNote = el('p', { className: 'note' });
  const updateCoreNote = () => {
    const kick = Math.round(coreKick(settings.preset[0], settings.size[0]));
    coreNote.textContent = `This blast kicks a body at its core about ${kick} px/s.`;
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
    panel.append(el('div', { className: 'row' }, [el('label', {}, [label, output]), input]));
    update();
  };
  slider('Blast size', 0.5, 2.5, 0.05, settings.size[0], (v) => (settings.size[0] = v), (v) => '×' + v.toFixed(2));
  const setGibKick = (v) => (settings.gibKick[0] = v);
  slider('Burst past a kick of', 100, 2000, 25, settings.gibKick[0], setGibKick, (v) => v + ' px/s');
  panel.append(coreNote);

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
