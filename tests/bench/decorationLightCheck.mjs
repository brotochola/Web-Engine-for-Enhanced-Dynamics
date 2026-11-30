#!/usr/bin/env node
/**
 * A decoration takes the light of the floor it stands over (the owner, 2026-11-30: "las decoraciones no deberían tener
 * nada de luz o sombra"; a thing with a light and a shadow of its own is an entity). Predator light3d's tall grass shone
 * in the dark among the squad: each blade a standing card with a light of its own, and with the light at half the
 * canvas a blade (1 px wide) took a lit person's light.
 *
 * checks/spriteEdgeLightScene.js with ?grass=N, captured three times: lit; with the light at 1 (?albedo=1: each pixel's
 * colour as drawn on the white floor, A); and lit without the grass (?grass=0: the floor's light at every floor pixel,
 * F = lit / 255, with the people's shadows). A pixel the grass covers (A differs from the albedo without grass) over the
 * floor should read A · F; counted, the ones brighter than that by more than --threshold levels (luminance), and those
 * darker.
 *
 *   node tests/bench/decorationLightCheck.mjs [--backend webgl|webgpu|both] [--grass 400] [--threshold 8]
 *     [--max-bright 0.02] [--save dir] [--headless] [--wait-ms 3000] [--query k=v ...]
 *
 * --save writes the captures and marks.png (the lit capture, grass pixels brighter than the floor's light in magenta,
 * darker in cyan). Exit 0 when at most --max-bright of the grass pixels over the floor are brighter than A · F.
 */
import fs from 'node:fs';
import path from 'node:path';

import { captureStill, encodePng, flatColour, parseCheckCli, queryOf, verdict, withCheckBrowser } from './checks/checkLib.mjs';

const USAGE = 'node tests/bench/decorationLightCheck.mjs [--backend webgl|webgpu|both] [--grass 400] [--threshold 8] [--max-bright 0.02] [--save dir] [--headless] [--query k=v]';
const SCENE = '/tests/bench/checks/spriteEdgeLightScene.js';
const SCENE_EXPORT = 'SpriteEdgeLightScene';

const lum = (d, o) => 0.299 * d[o] + 0.587 * d[o + 1] + 0.114 * d[o + 2];

/** A capture once the scene stands still: two in a row the same and not one flat colour, up to 30 s. */
async function stillCapture(ctx, query, waitMs, save) {
  let prev = null;
  const drawn = (pixels) => {
    const same = prev !== null && Buffer.compare(Buffer.from(prev.data.buffer), Buffer.from(pixels.data.buffer)) === 0;
    prev = pixels;
    return same && flatColour(pixels) === null;
  };
  const shot = await captureStill(ctx, { scene: SCENE, sceneExport: SCENE_EXPORT, query, waitMs, save, drawn, ceilingMs: 30000 });
  if (!shot.drawn) throw new Error(`decorationLightCheck: no still frame after ${shot.waitedMs} ms (${JSON.stringify(query)})`);
  return shot;
}

async function main() {
  const opts = parseCheckCli(process.argv.slice(2), { usage: USAGE, flags: { grass: 400, threshold: 8, maxBright: 0.02 } });
  await withCheckBrowser(opts, async (ctx) => {
    for (const backend of opts.backends) {
      const base = queryOf(opts, { backend, grass: opts.grass });
      const file = (name) => (opts.save ? path.join(opts.save, `${backend}-${name}.png`) : null);
      const lit = await stillCapture(ctx, base, opts.waitMs, file('lit'));
      const albedo = await stillCapture(ctx, { ...base, albedo: 1 }, opts.waitMs, file('albedo'));
      const bare = await stillCapture(ctx, { ...base, grass: 0 }, opts.waitMs, file('bare-lit'));
      const bareAlbedo = await stillCapture(ctx, { ...base, grass: 0, albedo: 1 }, opts.waitMs, file('bare-albedo'));
      const errors = [lit, albedo, bare, bareAlbedo].flatMap((s) => s.errors);
      const L = lit.pixels.data;
      const A = albedo.pixels.data;
      const F = bare.pixels.data;
      const B = bareAlbedo.pixels.data;
      const n = lit.pixels.width * lit.pixels.height;
      const marks = new Uint8Array(L);
      let grass = 0;
      let overFloor = 0;
      let bright = 0;
      let brightSum = 0;
      let dark = 0;
      let darkSum = 0;
      for (let i = 0; i < n; i++) {
        const o = i * 4;
        // Covered by grass: its colour as drawn differs from the scene's without grass.
        if (Math.abs(A[o] - B[o]) + Math.abs(A[o + 1] - B[o + 1]) + Math.abs(A[o + 2] - B[o + 2]) <= 6) continue;
        grass++;
        // Over the floor: the white floor's own pixel without grass.
        if (B[o] < 250 || B[o + 1] < 250 || B[o + 2] < 250) continue;
        overFloor++;
        const ideal = 0.299 * A[o] * F[o] / 255 + 0.587 * A[o + 1] * F[o + 1] / 255 + 0.114 * A[o + 2] * F[o + 2] / 255;
        const err = lum(L, o) - ideal;
        if (err > opts.threshold) {
          bright++;
          brightSum += err;
          marks.set([255, 0, 255], o);
        } else if (err < -opts.threshold) {
          dark++;
          darkSum -= err;
          marks.set([0, 255, 255], o);
        }
      }
      if (opts.save) fs.writeFileSync(file('marks'), encodePng({ width: lit.pixels.width, height: lit.pixels.height, data: marks }));
      const pc = (k) => (overFloor > 0 ? ((100 * k) / overFloor).toFixed(1) : 'n/a');
      const mean = (s, k) => (k > 0 ? (s / k).toFixed(1) : '0');
      console.log(`  ${backend}: grass pixels ${grass}, over the floor ${overFloor}; brighter than the floor's light by > ${opts.threshold}: ${bright} (${pc(bright)} %), mean ${mean(brightSum, bright)}; darker: ${dark} (${pc(dark)} %), mean ${mean(darkSum, dark)}`);
      if (errors.length) console.log(`  ${backend}: page errors: ${errors.slice(0, 3).join(' | ')}`);
      verdict(`decorationLight ${backend}`, errors.length === 0 && overFloor > 0 && bright <= opts.maxBright * overFloor,
        `${pc(bright)} % of the grass pixels over the floor brighter than the floor's light (at most ${(opts.maxBright * 100).toFixed(1)} %)`);
    }
  });
}

await main();
