// `.lpc` document version 4: every frame of every action rests on its action's anchor (`ground`), so a game switches
// action at any frame and nothing jumps; motion (a jump, a flight, a knock-back) is the game's. The generator's export
// moves the frames LPC and its own generators drew off the floor back onto it (characters.lpc sources/extended/align.ts;
// scripts/check-lpc-alignment.ts is this gate there). Over the 88 characters of demos/img/lpc, each step's figure (the
// character's pixels, props left out) must have a pixel within REST_TOLERANCE of the row above the ground line (a foot
// drawn nearer the camera, lower in LPC's 3/4 view, still rests) and span the anchor's column within it. The pixels are
// the ones the generator draws: nearest, sampled at each pixel's centre (format.ts's drawing rule).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { decodeLpc } from '../../src/core/lpcFile.js';
import { decodePngAlpha, lpcFixtureBytes } from '../helpers/lpcFixture.mjs';

const LPC_DIR = new URL('../../demos/img/lpc/', import.meta.url);
const CELL = 64;
/** A frame drawn whole: the cell in the middle of a square three cells wide. */
const VIEW = CELL * 3;
const REST_TOLERANCE = 1;
const DEFAULT_GROUND = [32, 62];

/**
 * Where the character's pixels of `layers` are: which rows of the VIEW square hold one, and the bounds in the cell
 * (`bottom` and `right` exclusive); null when it draws none. A piece is the character's when it was cut from one of its
 * frames (`<frame>.<part>`, or a frame stored whole under its name); props are named by themselves.
 */
function figureOf(doc, atlas, layers) {
  const rows = new Uint8Array(VIEW);
  let x0 = VIEW;
  let x1 = -1;
  for (const layer of layers) {
    if ((layer.a ?? 1) <= 0 || !(layer.p.includes('.') || layer.p in doc.frames)) continue;
    const piece = doc.pieces[layer.p];
    const [rx, ry, w, h] = piece.rect;
    const [px, py] = piece.pivot;
    const r = ((layer.r ?? 0) * Math.PI) / 180;
    const sx = layer.sx ?? 1;
    const sy = layer.sy ?? 1;
    const cos = Math.cos(r);
    const sin = Math.sin(r);
    const pvx = piece.at[0] + px + (layer.x ?? 0) + CELL;
    const pvy = piece.at[1] + py + (layer.y ?? 0) + CELL;
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const [u, v] of [[0, 0], [w, 0], [0, h], [w, h]]) {
      const lx = (u - px) * sx;
      const ly = (v - py) * sy;
      const X = pvx + lx * cos - ly * sin;
      const Y = pvy + lx * sin + ly * cos;
      left = Math.min(left, X);
      top = Math.min(top, Y);
      right = Math.max(right, X);
      bottom = Math.max(bottom, Y);
    }
    const yEnd = Math.min(VIEW, Math.ceil(bottom) + 1);
    const xEnd = Math.min(VIEW, Math.ceil(right) + 1);
    for (let Y = Math.max(0, Math.floor(top) - 1); Y < yEnd; Y++) {
      for (let X = Math.max(0, Math.floor(left) - 1); X < xEnd; X++) {
        const dx = X + 0.5 - pvx;
        const dy = Y + 0.5 - pvy;
        const u = Math.floor((dx * cos + dy * sin) / sx + px + 1e-9);
        const v = Math.floor((-dx * sin + dy * cos) / sy + py + 1e-9);
        if (u < 0 || v < 0 || u >= w || v >= h || atlas.alpha[(ry + v) * atlas.width + rx + u] === 0) continue;
        rows[Y] = 1;
        if (X < x0) x0 = X;
        if (X > x1) x1 = X;
      }
    }
  }
  if (x1 < 0) return null;
  return { rows, top: rows.indexOf(1) - CELL, bottom: rows.lastIndexOf(1) + 1 - CELL, left: x0 - CELL, right: x1 + 1 - CELL };
}

/** Why a figure does not rest on its anchor `[gx, gy]`, or null. */
function alignmentFault(figure, [gx, gy]) {
  if (figure === null) return null;
  let rests = false;
  for (let y = gy - 1 - REST_TOLERANCE; y <= gy - 1 + REST_TOLERANCE; y++) if (figure.rows[y + CELL] === 1) rests = true;
  if (!rests) return `rows ${figure.top}..${figure.bottom - 1}, not on the ground row ${gy - 1}`;
  if (figure.left > gx + REST_TOLERANCE || figure.right < gx - REST_TOLERANCE) {
    return `columns ${figure.left}..${figure.right - 1}, not over the anchor ${gx}`;
  }
  return null;
}

test('every step of the 88 characters rests on its action\'s anchor (document version 4)', async () => {
  const files = fs.readdirSync(LPC_DIR).filter((f) => f.endsWith('.lpc')).sort();
  // The 47 of index.json and the Buenos Aires game's 41 (demos/img/lpc/README.md).
  assert.equal(files.length, 88);
  const faults = [];
  let steps = 0;
  for (const file of files) {
    const lpc = await decodeLpc(fs.readFileSync(new URL(file, LPC_DIR)));
    const atlas = decodePngAlpha(lpc.png);
    // A frame's figure once, whichever steps show it; each step's anchor is its action's in its direction.
    const figures = new Map();
    for (const [action, act] of Object.entries(lpc.doc.actions)) {
      for (const [dir, list] of Object.entries(act.directions || {})) {
        const ground = act.ground?.[dir] ?? DEFAULT_GROUND;
        list.forEach((step, i) => {
          let figure = figures.get(step.f);
          if (figure === undefined) {
            figure = figureOf(lpc.doc, atlas, lpc.doc.frames[step.f].layers);
            figures.set(step.f, figure);
          }
          steps++;
          const why = alignmentFault(figure, ground);
          if (why !== null) faults.push(`${file} ${action}/${dir}/${i} (${step.f}): ${why}`);
        });
      }
    }
  }
  assert.deepEqual(faults.slice(0, 20), [], `${faults.length} steps off their anchor`);
  assert.ok(steps > files.length * 2000, `${steps} steps`);
});

test('the gate sees a frame off its anchor: lifted, wholly below the ground, or beside the anchor', async () => {
  const lpc = await decodeLpc(lpcFixtureBytes());
  const atlas = decodePngAlpha(lpc.png);
  const { doc } = lpc;
  const walk = doc.actions.walk;
  const frame = doc.frames[walk.directions.down[0].f];
  const moved = (dx, dy) => figureOf(doc, atlas, frame.layers.map((l) => ({ ...l, x: (l.x ?? 0) + dx, y: (l.y ?? 0) + dy })));
  const ground = walk.ground.down;
  const standing = moved(0, 0);
  assert.equal(standing.bottom - 1, ground[1] - 1, 'the walk stands on the row above the ground line');
  assert.equal(alignmentFault(standing, ground), null);
  assert.equal(alignmentFault(moved(0, -1), ground), null, 'a px off: within the tolerance');
  assert.match(alignmentFault(moved(0, -2), ground), /^rows -?\d+\.\.59, not on the ground row 61$/);
  assert.match(alignmentFault(moved(0, standing.bottom - standing.top + 2), ground), /not on the ground row 61/);
  assert.match(alignmentFault(moved(40, 0), ground), /not over the anchor 32$/);
  // Props are not the figure: a frame of props alone has none, and nothing to rest.
  const props = Object.keys(doc.pieces).find((p) => !p.includes('.') && !(p in doc.frames));
  assert.ok(props, 'the fixture has a prop');
  assert.equal(figureOf(doc, atlas, [{ p: props }]), null);
});
