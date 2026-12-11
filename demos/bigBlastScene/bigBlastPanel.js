// bigBlastPanel.js – the Big Blast's panel: how many particles a blast throws and how wide it is, a button that sets one
// off, and how the engine copes. Main thread only: the scene builds it in create() and removes it in destroy().

const PANEL_ID = 'big-blast-panel';
const FEWEST_PARTICLES = 1000;
/** How often the readout changes (ms): faster is hard to read. */
const READOUT_MS = 250;

const CSS = `
#${PANEL_ID} {
  position: fixed; right: 12px; top: 56px; width: 270px; z-index: 950; box-sizing: border-box;
  pointer-events: auto; padding: 12px 14px 14px; border-radius: 10px;
  background: rgba(34, 28, 24, 0.94); color: #f2e9e0; border: 1px solid #4c3d32;
  font: 13px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
}
#${PANEL_ID} h1 { font: 600 18px/1 ui-monospace, Menlo, Consolas, monospace; margin: 0 0 6px; }
#${PANEL_ID} p { color: #b8a698; margin: 0 0 10px; }
#${PANEL_ID} label { display: flex; justify-content: space-between; gap: 8px; font-weight: 500; }
#${PANEL_ID} output { color: #ffb66b; font-variant-numeric: tabular-nums; white-space: nowrap; }
#${PANEL_ID} input[type=range] { width: 100%; accent-color: #e07a2c; margin: 6px 0 10px; }
#${PANEL_ID} button {
  width: 100%; box-sizing: border-box; padding: 7px 6px; border-radius: 4px; cursor: pointer;
  border: 1px solid #a3561c; background: #c4651f; color: #fff; font: inherit; font-weight: 600;
}
#${PANEL_ID} button:hover { background: #da7628; }
#${PANEL_ID} .times { font-size: 12px; color: #b8a698; font-variant-numeric: tabular-nums; margin: 10px 0 0; white-space: pre; }
`;

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  for (const child of children) node.append(child);
  return node;
}

const formatCount = (n) => Math.round(n).toLocaleString('en-US').replace(/,/g, ' ');
/** 123 456 as 120 000: two digits that count. */
function roundCount(n) {
  const step = 10 ** (Math.floor(Math.log10(n)) - 1);
  return Math.round(n / step) * step;
}

/**
 * Build the panel.
 * @param {object} opts
 * @param {typeof import('./bigBlastScene.js').BlastSettings} opts.settings
 * @param {number} opts.maxParticles the most the layers hold, and the slider's top
 * @returns {{ toggle: () => void, showTimes: (stepMs: Record<string, number>) => void, remove: () => void }}
 */
export function buildBigBlastPanel({ settings, maxParticles }) {
  const style = el('style', { textContent: CSS });
  const panel = el('aside', { id: PANEL_ID });

  // The particles' slider moves in powers: from a thousand to the most, each step the same share more.
  const powers = Math.log(maxParticles / FEWEST_PARTICLES);
  const countOutput = el('output');
  const countSlider = el('input', { type: 'range', min: '0', max: '1', step: '0.005' });
  countSlider.value = String(Math.log(settings.particles[0] / FEWEST_PARTICLES) / powers);
  const showCount = () => {
    countOutput.textContent = formatCount(settings.particles[0]);
  };
  countSlider.addEventListener('input', () => {
    const count = roundCount(FEWEST_PARTICLES * Math.exp(Number(countSlider.value) * powers));
    settings.particles[0] = Math.min(count, maxParticles);
    showCount();
  });
  showCount();

  const radiusOutput = el('output');
  const radiusSlider = el('input', { type: 'range', min: '40', max: '700', step: '10', value: String(settings.radius[0]) });
  const showRadius = () => {
    radiusOutput.textContent = `${settings.radius[0]} px`;
  };
  radiusSlider.addEventListener('input', () => {
    settings.radius[0] = Number(radiusSlider.value);
    showRadius();
  });
  showRadius();

  const button = el('button', { type: 'button', textContent: 'Blow it up' });
  button.addEventListener('click', () => Atomics.add(settings.blasts, 0, 1));

  const times = el('div', { className: 'times' });
  panel.append(
    el('h1', { textContent: 'Big Blast' }),
    el('p', { textContent: 'Click anywhere. Every particle is sorted among the trees, the cows and the fences. WASD and the wheel move the camera, H hides this.' }),
    el('label', {}, ['Particles in a blast', countOutput]),
    countSlider,
    el('label', {}, ['Radius', radiusOutput]),
    radiusSlider,
    button,
    times,
  );
  document.head.append(style);
  document.body.append(panel);

  let frames = 0;
  let shownAt = performance.now();
  return {
    toggle: () => {
      panel.style.display = panel.style.display === 'none' ? '' : 'none';
    },
    /** Once a frame: it counts the frames, and now and then writes how long each worker's step takes. */
    showTimes: ({ renderer, preRender, logic, particle }) => {
      frames++;
      const now = performance.now();
      const elapsed = now - shownAt;
      if (elapsed < READOUT_MS) return;
      const ms = (value) => `${value.toFixed(1).padStart(5)} ms`;
      times.textContent = `${Math.round((frames * 1000) / elapsed)} frames a second\n` +
        `renderer ${ms(renderer)}   pre-render ${ms(preRender)}\nlogic    ${ms(logic)}   particle   ${ms(particle)}`;
      frames = 0;
      shownAt = now;
    },
    remove: () => {
      panel.remove();
      style.remove();
    },
  };
}
