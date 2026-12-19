// Playwright's chromium for every script that opens a browser: a headed Chrome opens its windows behind whatever the
// owner has in front (a game in full screen, the editor) instead of taking the foreground. Playwright makes each page
// with CDP's Target.createTarget, which brings the browser window to the foreground unless it is given `focus: false`;
// a headed browser launched here makes its pages that way, through public APIs only (a browser CDP session and the
// context's 'page' event). A covered window still draws at full rate: the bench's launch flags
// (--disable-backgrounding-occluded-windows, CalculateNativeWinOcclusion off) keep the page visible (2026-12-19: a
// page opened this way ran rAF at 60 fps behind a full-screen game, which kept the foreground).
//
// Headless launches, launchPersistentContext and connectOverCDP pass through unchanged. Never call page.bringToFront()
// in a bench: it takes the foreground.
import { chromium as playwrightChromium } from 'playwright';

export const chromium = new Proxy(playwrightChromium, {
  get(target, key) {
    if (key === 'launch') return launchBehind;
    const value = target[key];
    return typeof value === 'function' ? value.bind(target) : value;
  },
});

async function launchBehind(options = {}) {
  const browser = await playwrightChromium.launch(options);
  if (options.headless === false) openPagesBehind(browser);
  return browser;
}

/** From now on `browser`'s contexts open their pages in new windows that do not take the foreground. */
function openPagesBehind(browser) {
  const newContext = browser.newContext.bind(browser);
  let cdp = null;
  // One context at a time: its id is the one Target.getBrowserContexts gains across its creation.
  let queue = Promise.resolve();
  const contextIds = async () => (await cdp.send('Target.getBrowserContexts')).browserContextIds;
  browser.newContext = (options) => {
    const made = queue.then(async () => {
      cdp ??= await browser.newBrowserCDPSession();
      const before = new Set(await contextIds());
      const context = await newContext(options);
      const added = (await contextIds()).filter((id) => !before.has(id));
      if (added.length !== 1) throw new Error(`benchChromium: expected one new browser context, found ${added.length}`);
      const browserContextId = added[0];
      context.newPage = async () => {
        const page = context.waitForEvent('page');
        await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId, newWindow: true, focus: false });
        return page;
      };
      return context;
    });
    queue = made.catch(() => {});
    return made;
  };
  // As Playwright's browser.newPage: a context of its own, closed with the page.
  browser.newPage = async (options) => {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.once('close', () => { context.close().catch(() => {}); });
    return page;
  };
}
