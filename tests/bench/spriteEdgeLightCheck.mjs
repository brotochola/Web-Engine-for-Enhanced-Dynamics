#!/usr/bin/env node
/**
 * The light on a sprite's soft edge (Predator ?light3d=1 at night: a bright line round each person standing in front of
 * their own shadow). A pixel on a sprite's edge is part sprite, part floor (a linear atlas, a scale that is not whole),
 * and the canvas multiplies it by one light: the entity's where its alpha reaches the cut (0.5: it writes depth), the
 * floor's under it. The floor's share of a pixel that takes the entity's light shows the entity's light: lit grass
 * round a lit person, over the shade of their own shadow.
 *
 * checks/spriteEdgeLightScene.js, captured three times: lit; with the light at 1 (?albedo=1, the colours as drawn on the
 * white floor: W); and so without the floor (?floor=0, on black: B). Per pixel and channel the sprite covers
 * a = 1 - (W - B) / 255, its own colour is B, the floor's share W - B. Each pixel's light is lit / W. Against the light
 * the pixel would have if each share took its own surface's light,
 *
 *   ideal = B · (the entity's light) + (W - B) · (the floor's light),
 *
 * the entity's light read at the nearest pixels all sprite (a > 0.97) and the floor's at the nearest all floor
 * (a < 0.03), each pixel of the edge (0.03 to 0.97) is brighter or darker than it by some levels (luminance). Also
 * counted: floor pixels beside a sprite brighter than every floor pixel two and three px off (a floor pixel that took an
 * entity's light from the light pass at a share of the canvas), and the sprite's own pixels within 2 px of its outline
 * darker than the sprite's light 3 to 5 px inside (what a rule that darkens the edge costs the sprite).
 *
 *   node tests/bench/spriteEdgeLightCheck.mjs [--backend webgl|webgpu|both] [--threshold 8] [--max-bright 0.05]
 *     [--save dir] [--headless] [--wait-ms 3000] [--query k=v ...]
 *
 * --query passes the scene's knobs (nearest=1, lightRes=1, zoom=3, ...) to all three captures. --save writes the three
 * captures and marks.png: the lit capture with the edge pixels brighter than the ideal in magenta, darker in cyan, the
 * floor's bright pixels in yellow, the outline's darkened ones in blue. Exit 0 when at most --max-bright of the edge
 * pixels are brighter than the ideal. `--query hour=16 --query lamp=0` is the day (the sun's shadows, the lamp off).
 */
import fs from 'node:fs';
import path from 'node:path';

import { captureStill, encodePng, flatColour, parseCheckCli, queryOf, verdict, withCheckBrowser } from './checks/checkLib.mjs';

const USAGE = 'node tests/bench/spriteEdgeLightCheck.mjs [--backend webgl|webgpu|both] [--threshold 8] [--max-bright 0.05] [--save dir] [--headless] [--query k=v]';
const SCENE = '/tests/bench/checks/spriteEdgeLightScene.js';
const SCENE_EXPORT = 'SpriteEdgeLightScene';

/** Under this coverage a pixel is all floor, over 1 - it all sprite. */
const PURE = 0.03;
/** How far (px, a square ring) the nearest all-floor and all-sprite pixels are looked for. */
const REACH = 4;
const FLOOR = 0;
const SPRITE = 1;
const EDGE = 2;

const lum = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;

/**
 * A capture once the scene stands still: taken again every half second until two in a row are the same and not one
 * flat colour (the page before its first frame), up to 30 s.
 */
async function stillCapture(ctx, query, waitMs, save) {
  let prev = null;
  const drawn = (pixels) => {
    const same = prev !== null && Buffer.compare(Buffer.from(prev.data.buffer), Buffer.from(pixels.data.buffer)) === 0;
    prev = pixels;
    return same && flatColour(pixels) === null;
  };
  const shot = await captureStill(ctx, { scene: SCENE, sceneExport: SCENE_EXPORT, query, waitMs, save, drawn, ceilingMs: 30000 });
  if (!shot.drawn) throw new Error(`spriteEdgeLightCheck: no still frame after ${shot.waitedMs} ms (${JSON.stringify(query)})`);
  return shot;
}

/**
 * Each pixel's kind (FLOOR, SPRITE, EDGE) and light per channel (lit / W; NaN where W is under 24, too dark to read).
 */
function lightsOf(lit, white, black) {
  const n = lit.width * lit.height;
  const kind = new Uint8Array(n);
  const light = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    let floorShare = 0;
    for (let c = 0; c < 3; c++) {
      floorShare += (white.data[o + c] - black.data[o + c]) / 255;
      const w = white.data[o + c];
      light[i * 3 + c] = w >= 24 ? lit.data[o + c] / w : NaN;
    }
    const a = 1 - floorShare / 3;
    kind[i] = a < PURE ? FLOOR : a > 1 - PURE ? SPRITE : EDGE;
  }
  return { kind, light };
}

/** The mean light (into out[0..2]) of the pixels of `want` kind nearest (x, y), within REACH; false when none is. */
function nearestLight(x, y, want, { kind, light }, width, height, out) {
  for (let d = 1; d <= REACH; d++) {
    let count = 0;
    out[0] = out[1] = out[2] = 0;
    for (let v = y - d; v <= y + d; v++) {
      if (v < 0 || v >= height) continue;
      for (let u = x - d; u <= x + d; u++) {
        if (u < 0 || u >= width || (Math.abs(u - x) !== d && Math.abs(v - y) !== d)) continue;
        const j = v * width + u;
        if (kind[j] !== want || !Number.isFinite(light[j * 3] + light[j * 3 + 1] + light[j * 3 + 2])) continue;
        out[0] += light[j * 3];
        out[1] += light[j * 3 + 1];
        out[2] += light[j * 3 + 2];
        count++;
      }
    }
    if (count > 0) {
      out[0] /= count;
      out[1] /= count;
      out[2] /= count;
      return true;
    }
  }
  return false;
}

/**
 * The mean light (into out[0..2]) of the sprite pixels 3 to 5 px (square rings) off (x, y) that are off the outline's
 * ring: the light of the sprite inside, for a pixel of its ring; false when none is.
 */
function deepSpriteLight(x, y, { kind, light }, ring, width, height, out) {
  let count = 0;
  out[0] = out[1] = out[2] = 0;
  for (let v = y - 5; v <= y + 5; v++) {
    if (v < 0 || v >= height) continue;
    for (let u = x - 5; u <= x + 5; u++) {
      if (u < 0 || u >= width || Math.max(Math.abs(u - x), Math.abs(v - y)) < 3) continue;
      const j = v * width + u;
      if (kind[j] !== SPRITE || ring[j] || !Number.isFinite(light[j * 3] + light[j * 3 + 1] + light[j * 3 + 2])) continue;
      out[0] += light[j * 3];
      out[1] += light[j * 3 + 1];
      out[2] += light[j * 3 + 2];
      count++;
    }
  }
  if (count === 0) return false;
  out[0] /= count;
  out[1] /= count;
  out[2] /= count;
  return true;
}

/** The brightest luminance of the floor pixels 2 and 3 px (a square ring) off (x, y) that touch no sprite; -1 if none. */
function farFloorMax(x, y, lit, kind, touches) {
  const { width, height, data } = lit;
  let best = -1;
  for (let v = y - 3; v <= y + 3; v++) {
    if (v < 0 || v >= height) continue;
    for (let u = x - 3; u <= x + 3; u++) {
      if (u < 0 || u >= width || Math.max(Math.abs(u - x), Math.abs(v - y)) < 2) continue;
      const j = v * width + u;
      if (kind[j] !== FLOOR || touches[j]) continue;
      const o = j * 4;
      best = Math.max(best, lum(data[o], data[o + 1], data[o + 2]));
    }
  }
  return best;
}

function analyse(lit, white, black, threshold) {
  const { width, height } = lit;
  const lights = lightsOf(lit, white, black);
  const { kind } = lights;
  const marks = new Uint8Array(lit.data);
  const paint = (i, r, g, b) => {
    marks[i * 4] = r;
    marks[i * 4 + 1] = g;
    marks[i * 4 + 2] = b;
  };
  // A floor pixel with a pixel of a sprite or of its edge among its 8 neighbours.
  const touches = new Uint8Array(width * height);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      if (kind[i] !== FLOOR) continue;
      for (let dy = -1; dy <= 1 && !touches[i]; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (kind[i + dy * width + dx] !== FLOOR) {
            touches[i] = 1;
            break;
          }
        }
      }
    }
  }
  // A sprite pixel with a pixel that is not all sprite within 2 px (its outline's ring).
  const ring = new Uint8Array(width * height);
  for (let y = 2; y < height - 2; y++) {
    for (let x = 2; x < width - 2; x++) {
      if (kind[y * width + x] === SPRITE) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const j = (y + dy) * width + x + dx;
          if (kind[j] === SPRITE) ring[j] = 1;
        }
      }
    }
  }
  const out = {
    edge: 0, measured: 0, bright: 0, brightSum: 0, dark: 0, darkSum: 0, absSum: 0, floorEdge: 0, floorHalo: 0, floorHaloSum: 0,
    ring: 0, ringMeasured: 0, ringDark: 0, ringDarkSum: 0,
  };
  const le = [0, 0, 0];
  const lf = [0, 0, 0];
  for (let y = 2; y < height - 2; y++) {
    for (let x = 2; x < width - 2; x++) {
      const i = y * width + x;
      const o = i * 4;
      const read = lum(lit.data[o], lit.data[o + 1], lit.data[o + 2]);
      if (kind[i] === FLOOR) {
        if (!touches[i]) continue;
        const ref = farFloorMax(x, y, lit, kind, touches);
        if (ref < 0) continue;
        out.floorEdge++;
        if (read > ref + threshold) {
          out.floorHalo++;
          out.floorHaloSum += read - ref;
          paint(i, 255, 255, 0);
        }
        continue;
      }
      if (kind[i] === SPRITE) {
        if (!ring[i]) continue;
        out.ring++;
        const deep = deepSpriteLight(x, y, lights, ring, width, height, le);
        if (!deep) continue;
        out.ringMeasured++;
        const err = read - lum(white.data[o] * le[0], white.data[o + 1] * le[1], white.data[o + 2] * le[2]);
        if (err < -threshold) {
          out.ringDark++;
          out.ringDarkSum -= err;
          paint(i, 0, 96, 255);
        }
        continue;
      }
      if (kind[i] !== EDGE) continue;
      out.edge++;
      if (!nearestLight(x, y, SPRITE, lights, width, height, le) || !nearestLight(x, y, FLOOR, lights, width, height, lf)) continue;
      out.measured++;
      const ideal = [0, 1, 2].map((c) => black.data[o + c] * le[c] + (white.data[o + c] - black.data[o + c]) * lf[c]);
      const err = read - lum(ideal[0], ideal[1], ideal[2]);
      out.absSum += Math.abs(err);
      if (err > threshold) {
        out.bright++;
        out.brightSum += err;
        paint(i, 255, 0, 255);
      } else if (err < -threshold) {
        out.dark++;
        out.darkSum -= err;
        paint(i, 0, 255, 255);
      }
    }
  }
  return { ...out, marks: { width, height, data: marks } };
}

async function main() {
  const opts = parseCheckCli(process.argv.slice(2), { usage: USAGE, flags: { threshold: 8, maxBright: 0.05 } });
  await withCheckBrowser(opts, async (ctx) => {
    for (const backend of opts.backends) {
      const base = queryOf(opts, { backend });
      const file = (name) => (opts.save ? path.join(opts.save, `${backend}-${name}.png`) : null);
      const lit = await stillCapture(ctx, base, opts.waitMs, file('lit'));
      const white = await stillCapture(ctx, { ...base, albedo: 1 }, opts.waitMs, file('white'));
      const black = await stillCapture(ctx, { ...base, albedo: 1, floor: 0 }, opts.waitMs, file('black'));
      const errors = [...lit.errors, ...white.errors, ...black.errors];
      const r = analyse(lit.pixels, white.pixels, black.pixels, opts.threshold);
      if (opts.save) fs.writeFileSync(file('marks'), encodePng(r.marks));
      const share = (n) => (r.measured > 0 ? ((100 * n) / r.measured).toFixed(1) : 'n/a');
      const mean = (sum, n) => (n > 0 ? (sum / n).toFixed(1) : '0');
      console.log(`  ${backend}: edge pixels ${r.edge} (measured ${r.measured}); mean |error| ${mean(r.absSum, r.measured)} levels`);
      console.log(`  ${backend}: brighter than the ideal by > ${opts.threshold}: ${r.bright} (${share(r.bright)} %), mean ${mean(r.brightSum, r.bright)}; darker: ${r.dark} (${share(r.dark)} %), mean ${mean(r.darkSum, r.dark)}`);
      console.log(`  ${backend}: floor pixels beside a sprite ${r.floorEdge}, brighter than the floor round them: ${r.floorHalo}, mean ${mean(r.floorHaloSum, r.floorHalo)}`);
      const ringShare = r.ringMeasured > 0 ? ((100 * r.ringDark) / r.ringMeasured).toFixed(1) : 'n/a';
      console.log(`  ${backend}: sprite pixels within 2 px of the outline ${r.ring} (measured ${r.ringMeasured}), darker than the sprite inside by > ${opts.threshold}: ${r.ringDark} (${ringShare} %), mean ${mean(r.ringDarkSum, r.ringDark)}`);
      if (errors.length) console.log(`  ${backend}: page errors: ${errors.slice(0, 3).join(' | ')}`);
      verdict(
        `spriteEdgeLight ${backend}`,
        errors.length === 0 && r.measured > 0 && r.bright <= opts.maxBright * r.measured,
        `${share(r.bright)} % of the edge pixels brighter than the ideal (at most ${(opts.maxBright * 100).toFixed(1)} %)`,
      );
    }
  });
}

await main();
