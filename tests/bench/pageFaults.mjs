// What goes wrong on a page and in its workers, as it comes. The engine draws from a worker, and a WebGL call the GPU's
// process refuses, or a WebGPU validation error, goes to that worker's log in DevTools and nowhere else: Playwright's
// page.on('console') never shows it, so a check that listens to the page alone passes a frame the GPU did not draw.
// toolTruthCheck.mjs --pass warnings plants one of each.
import { attachWorkers } from './workerCdp.mjs';

/** Chrome's notes, no fault of the page's: the driver's on performance, whose errors come under the same `[.WebGL-0x…]`. */
const NOTES = [/GL Driver Message \([^)]*\bPerformance\b/, /Automatic fallback to software WebGL/];

/**
 * Before the page loads. Outside Chromium, which alone speaks its protocol, there is no 'gpu'.
 * @param {import('playwright').Page} page
 * @param {(kind: 'page error'|'error'|'warning'|'gpu', text: string) => void} onFault an exception nobody caught, what the
 *   code printed, or what a worker's WebGL or WebGPU refused
 */
export async function watchFaults(page, onFault) {
  const tell = (kind, text) => {
    if (!NOTES.some((re) => re.test(text))) onFault(kind, text);
  };
  page.on('pageerror', (err) => tell('page error', String(err)));
  page.on('console', (msg) => {
    if (msg.type() === 'warning' || msg.type() === 'error') tell(msg.type(), msg.text());
  });
  if (page.context().browser()?.browserType().name() !== 'chromium') return;
  const { sendTo } = await attachWorkers(await page.context().newCDPSession(page), {
    // Enabled late, a log still sends what it held.
    onAttach: (sessionId) => sendTo(sessionId, 'Log.enable').catch(() => {}),
    onEvent(sessionId, method, params) {
      if (method === 'Log.entryAdded' && params.entry.source === 'rendering') tell('gpu', params.entry.text);
    },
  });
}

/** The same in a list that fills as they come, without the warnings the code prints. */
export async function pageFaults(page) {
  const faults = [];
  await watchFaults(page, (kind, text) => {
    if (kind !== 'warning') faults.push(text);
  });
  return faults;
}
