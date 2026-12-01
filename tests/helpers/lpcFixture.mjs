// DX-GPUANIM phase 5: the owner's .lpc fixture for the tests. The fixture is a document version 2 export (layers inline
// in each step); the engine reads version 3 (frames defined once, actions as steps of frame, duration and events), so
// the tests make a version 3 document from it, as the generator's version 3 export lays it out: LPC's frames by their
// names where the version 2 document has them, the rest `<action>_<dir>_<i>`, identical frames (layers and points)
// stored once. Replace the fixture with a version 3 export when the owner has one.
import fs from 'node:fs';
import zlib from 'node:zlib';

import { LPC_DIRECTIONS } from '../../src/core/animationClips.js';
import { readZip } from '../../src/core/lpcFile.js';

export const LPC_FIXTURE = new URL('../fixtures/lpc/character_male.lpc', import.meta.url);

/**
 * A version 2 document as version 3.
 * @param {object} doc
 * @returns {object}
 */
export function lpcDocV3(doc) {
  const frames = {};
  const idOfKey = new Map();
  const keyOf = (layers, points) => JSON.stringify([layers, points ?? null]);
  // LPC's standard frames by name first (the version 2 document's `frames`: layers only).
  for (const [name, layers] of Object.entries(doc.frames || {})) {
    const key = keyOf(layers, undefined);
    if (!idOfKey.has(key)) {
      idOfKey.set(key, name);
      frames[name] = { layers };
    }
  }
  const actions = {};
  for (const [name, action] of Object.entries(doc.actions)) {
    const directions = {};
    for (const dir of LPC_DIRECTIONS) {
      const list = action.directions[dir];
      if (!list) continue;
      directions[dir] = list.map((frame, i) => {
        const key = keyOf(frame.layers, frame.points);
        let id = idOfKey.get(key);
        if (id === undefined) {
          id = `${name}_${dir}_${i}`;
          idOfKey.set(key, id);
          frames[id] = frame.points ? { layers: frame.layers, points: frame.points } : { layers: frame.layers };
        }
        return frame.events ? { f: id, t: frame.t, events: frame.events } : { f: id, t: frame.t };
      });
    }
    const { directions: _, ...rest } = action;
    actions[name] = { ...rest, directions };
  }
  return { ...doc, version: 3, frames, actions };
}

/** The fixture's files, by name. */
export async function lpcFixtureFiles() {
  return readZip(fs.readFileSync(LPC_FIXTURE));
}

/** The fixture's document, as version 3. */
export async function lpcFixtureDocV3() {
  const files = await lpcFixtureFiles();
  return lpcDocV3(JSON.parse(new TextDecoder().decode(files['character-extended.json'])));
}

/**
 * A ZIP of `files` ({ name: bytes or string }), each stored or deflated, with a data descriptor (sizes after the data)
 * when asked.
 */
export function makeZip(files, { deflate = true, descriptor = false } = {}) {
  const enc = new TextEncoder();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, raw] of Object.entries(files)) {
    const data = typeof raw === 'string' ? enc.encode(raw) : raw;
    const body = deflate ? zlib.deflateRawSync(data) : data;
    const n = enc.encode(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(descriptor ? 8 : 0, 6);
    local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(descriptor ? 0 : body.length, 18);
    local.writeUInt32LE(descriptor ? 0 : data.length, 22);
    local.writeUInt16LE(n.length, 26);
    const parts = [local, n, body];
    if (descriptor) {
      const d = Buffer.alloc(16);
      d.writeUInt32LE(0x08074b50, 0);
      d.writeUInt32LE(body.length, 8);
      d.writeUInt32LE(data.length, 12);
      parts.push(d);
    }
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(descriptor ? 8 : 0, 8);
    central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, n);
    for (const p of parts) offset += p.length;
    locals.push(...parts);
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, eocd]));
}

/** The fixture as a version 3 .lpc file: its files with the document made version 3. */
export async function lpcFixtureV3Bytes() {
  const files = await lpcFixtureFiles();
  const doc = lpcDocV3(JSON.parse(new TextDecoder().decode(files['character-extended.json'])));
  return makeZip({ ...files, 'character-extended.json': JSON.stringify(doc) });
}
