#!/usr/bin/env node
/**
 * Plays Predator in a browser, as a person does: opens the demo, lets the fight start, clicks, and looks at what
 * happened. The suites test the parts alone (a bullet against one target, the mouse's edges, a worker's loop), and a
 * fight can break with all of them green: in December 2026 every click was dropped in the logic workers, and once the
 * player's click had grown the rally point round the squad, every bullet ended on it at its own muzzle.
 *
 *   npm run test:play
 *   node tests/bench/predatorPlaySmoke.mjs [--root <checkout to play>] [--headed]
 *
 * It asks:
 *   1. the bullets of the opening fight hit civilians, and civilians die;
 *   2. a click moves the rally point under the mouse and sends the squad there;
 *   3. after it the squad still hits civilians, and its shots do not end on the rally point;
 *   4. no page or console error on the way.
 * Audio is muted. Exit 1, with what failed, when any of them is not so.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

import { createStaticBenchmarkServer } from '../helpers/createStaticBenchmarkServer.mjs';

const argv = process.argv.slice(2);
const rootArg = argv.indexOf('--root');
const root = path.resolve(rootArg >= 0 ? argv[rootArg + 1] : fileURLToPath(new URL('../../', import.meta.url)));

const VIEWPORT = { width: 1280, height: 720 };
/** Where the player clicks, in page pixels: the middle of the view's right half, off the squad. */
const CLICK = { x: 980, y: 420 };
/** The impacts after the click that the third question is asked of, and how long it waits for them. */
const IMPACTS_AFTER_CLICK = 60;
const FIGHT_TIMEOUT_MS = 20000;

const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

/** In the page: counts every bullet impact by its target's class, and answers where the fight stands. */
async function installWatcher() {
  const [{ default: WEED }, { bindImpactRing, IMPACT_FLOATS }, { Destination }, { Civilian }, { MySoldier }] = await Promise.all([
    import('/src/index.js'),
    import('/src/util/impactRing.js'),
    import('/demos/predatorScene/gameObjects/destination.js'),
    import('/demos/predatorScene/gameObjects/civilian.js'),
    import('/demos/predatorScene/gameObjects/mySoldier.js'),
  ]);
  const { GameObject, Transform, Collider, Mouse } = WEED;
  const { buffers, config } = window.scene;
  const ring = bindImpactRing(buffers.impactBuffer, config.bullet.maxImpactsPerFrame);
  let read = Atomics.load(ring.header, 0);
  let hits = {};
  setInterval(() => {
    for (const end = Atomics.load(ring.header, 0); read !== end; read = (read + 1) | 0) {
      const target = ring.data[(read & ring.mask) * IMPACT_FLOATS] | 0;
      const name = GameObject.classByType[Transform.entityType[target]]?.name ?? 'none';
      hits[name] = (hits[name] || 0) + 1;
    }
  }, 4);
  window.__play = {
    forget: () => { hits = {}; },
    look: () => {
      const rally = Destination.getFirstActiveIndex();
      const x = Transform.x[rally];
      const y = Transform.y[rally];
      let distance = 0;
      const squad = MySoldier.getAllActive();
      for (const i of squad) distance += Math.sqrt((Transform.x[i] - x) ** 2 + (Transform.y[i] - y) ** 2);
      return {
        hits,
        civilians: Civilian.activeCount,
        rally: { x, y, radius: Collider.radius[rally] },
        mouse: { x: Mouse.x, y: Mouse.y },
        squadDistance: distance / Math.max(1, squad.length),
      };
    },
  };
}

const total = (hits) => Object.values(hits).reduce((a, b) => a + b, 0);

const server = await createStaticBenchmarkServer(root);
const browser = await chromium.launch({
  headless: !argv.includes('--headed'),
  args: ['--mute-audio', '--use-angle=d3d11', '--ignore-gpu-blocklist'],
});
try {
  const page = await browser.newPage({ viewport: VIEWPORT });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (msg) => {
    // The static server has no hot reload stream: its 404 is the only resource the page asks for in vain.
    if (msg.type() === 'error' && !msg.text().includes('Failed to load resource')) errors.push(msg.text());
  });
  const look = () => page.evaluate(() => window.__play.look());
  /** Waits until `done(state)`, at most `ms`, and answers the last state either way. */
  const until = async (done, ms) => {
    const end = Date.now() + ms;
    let state = await look();
    while (!done(state) && Date.now() < end) {
      await page.waitForTimeout(100);
      state = await look();
    }
    return state;
  };

  // The whole map's middle, where the squad starts, wide enough for the click to land among the civilians.
  await page.goto(`http://127.0.0.1:${server.port}/demos/index.html?scene=predators&debug=0&cam=5000,2500&zoom=0.4`);
  await page.waitForFunction(() => window.scene?.views?.frameRate?.[1] > 5, undefined, { timeout: 60000 });
  await page.evaluate(installWatcher);

  const before = await look();
  const opening = await until((s) => (s.hits.Civilian || 0) > 200 && s.civilians < before.civilians, FIGHT_TIMEOUT_MS);
  check((opening.hits.Civilian || 0) > 200, `the opening fight's bullets hit civilians (${opening.hits.Civilian || 0} of ${total(opening.hits)} impacts)`);
  check(opening.civilians < before.civilians, `civilians die (${before.civilians} -> ${opening.civilians})`);

  await page.mouse.move(CLICK.x, CLICK.y);
  await page.waitForTimeout(100);
  await page.mouse.down();
  await page.waitForTimeout(60);
  await page.mouse.up();
  const clicked = await until((s) => s.rally.x !== opening.rally.x, 2000);
  const off = Math.sqrt((clicked.rally.x - clicked.mouse.x) ** 2 + (clicked.rally.y - clicked.mouse.y) ** 2);
  check(clicked.rally.x !== opening.rally.x && off < 5, `a click moves the rally point under the mouse (${off.toFixed(1)} px off it)`);
  check(clicked.rally.radius > 500, `it grows to hold the squad (radius ${clicked.rally.radius.toFixed(0)})`);

  // The bullets in the air at the click are the old fight's.
  await page.waitForTimeout(1500);
  await page.evaluate(() => window.__play.forget());
  const after = await until((s) => total(s.hits) >= IMPACTS_AFTER_CLICK, FIGHT_TIMEOUT_MS);
  const impacts = total(after.hits);
  const onRally = after.hits.Destination || 0;
  check(after.squadDistance < clicked.squadDistance, `the squad walks to it (mean distance ${clicked.squadDistance.toFixed(0)} -> ${after.squadDistance.toFixed(0)} px)`);
  check(impacts >= IMPACTS_AFTER_CLICK, `the squad still shoots after the click (${impacts} impacts)`);
  check((after.hits.Civilian || 0) >= 10, `and still hits civilians (${after.hits.Civilian || 0} of ${impacts})`);
  check(onRally <= impacts * 0.05, `its shots do not end on the rally point (${onRally} of ${impacts})`);
  check(errors.length === 0, `no page or console error${errors.length ? `: ${errors.slice(0, 5).join(' | ').slice(0, 600)}` : ''}`);
} finally {
  await browser.close();
  await server.close();
}

if (failures.length) {
  console.error(`\npredatorPlaySmoke: ${failures.length} of the checks failed`);
  process.exit(1);
}
console.log('\npredatorPlaySmoke: ok');
