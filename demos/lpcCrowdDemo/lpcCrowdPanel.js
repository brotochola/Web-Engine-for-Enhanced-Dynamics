// lpcCrowdPanel.js – the LPC Crowd demo's panel. Main thread only: the scene builds it in create() and removes it in
// destroy(). The slider writes how many people it wants into CrowdSettings.target; the CrowdDirector, on a logic worker,
// brings the crowd there and reports how many are alive.

const PANEL_ID = 'lpc-crowd-panel';

const CSS = `
#${PANEL_ID} {
  position: fixed; right: 12px; top: 56px; width: 260px; z-index: 950; box-sizing: border-box;
  pointer-events: auto; padding: 12px 14px 14px; border-radius: 10px;
  background: rgba(28, 34, 30, 0.94); color: #e8efe6; border: 1px solid #38463c;
  font: 13px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
}
#${PANEL_ID} h1 { font: 600 18px/1 ui-monospace, Menlo, Consolas, monospace; margin: 0 0 6px; }
#${PANEL_ID} p { color: #9fb0a3; margin: 0 0 10px; }
#${PANEL_ID} label { display: flex; justify-content: space-between; gap: 8px; font-weight: 500; }
#${PANEL_ID} output { color: #9fb0a3; font-variant-numeric: tabular-nums; white-space: nowrap; }
#${PANEL_ID} input[type=range] { width: 100%; accent-color: #5aa469; margin: 6px 0 2px; }
#${PANEL_ID} .alive { font-size: 12px; color: #9fb0a3; font-variant-numeric: tabular-nums; margin: 0 0 10px; }
#${PANEL_ID} button {
  width: 100%; box-sizing: border-box; padding: 5px 6px; border-radius: 4px; cursor: pointer;
  border: 1px solid #38463c; background: #26302a; color: inherit; font: inherit;
}
#${PANEL_ID} button:hover { border-color: #9fb0a3; }
`;

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  for (const child of children) node.append(child);
  return node;
}

const formatCount = (n) => n.toLocaleString('en-US').replace(/,/g, ' ');

/**
 * Build the panel.
 * @param {object} opts
 * @param {typeof import('./lpcCrowdDemo.js').CrowdSettings} opts.settings
 * @param {number} opts.max the slider's top
 * @param {number} opts.characters how many different characters there are
 * @param {() => void} opts.onFit the camera on the whole crowd
 * @returns {{ toggle: () => void, showAlive: (n: number) => void, remove: () => void }}
 */
export function buildCrowdPanel({ settings, max, characters, onFit }) {
  const style = el('style', { textContent: CSS });
  const panel = el('aside', { id: PANEL_ID });

  const output = el('output');
  const slider = el('input', { type: 'range', min: '0', max: String(max), step: '500', value: String(settings.target[0]) });
  const showTarget = () => {
    output.textContent = formatCount(Number(slider.value));
  };
  slider.addEventListener('input', () => {
    settings.target[0] = Number(slider.value);
    showTarget();
  });
  showTarget();

  const alive = el('div', { className: 'alive' });
  const fit = el('button', { type: 'button', textContent: 'Fit the crowd in view (F)' });
  fit.addEventListener('click', onFit);

  panel.append(
    el('h1', { textContent: 'LPC Crowd' }),
    el('p', {
      textContent: `${characters} characters, each person doing random actions: walking, running, standing, ` +
        'shooting, falling and getting up. Wheel zooms, right drag pans, H hides this.',
    }),
    el('label', {}, ['People', output]),
    slider,
    alive,
    fit,
  );
  document.head.append(style);
  document.body.append(panel);

  let shown = -1;
  return {
    toggle: () => {
      panel.style.display = panel.style.display === 'none' ? '' : 'none';
    },
    showAlive: (n) => {
      if (n === shown) return;
      shown = n;
      alive.textContent = `${formatCount(n)} in the scene`;
    },
    remove: () => {
      panel.remove();
      style.remove();
    },
  };
}
