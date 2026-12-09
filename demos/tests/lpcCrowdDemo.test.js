import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

import '../../tests/helpers/registerWebRoot.mjs';

// The LPC Crowd demo (demos/lpcCrowdDemo): every character of demos/img/lpc, and every action of theirs in exactly one
// of the demo's groups (or left out on purpose), so an action the generator adds shows up here. The crowd itself, its
// slider and its frame times are seen in Chromium. Its atlas comes baked: the bake must not be older than the characters.

const { decodeLpc } = await import('../../src/core/lpcFile.js');
const { ACTION_GROUPS, CHARACTERS, GET_UP, MAX_PEOPLE, UNPLAYED_ACTIONS, crowdArea } = await import('../../demos/lpcCrowdDemo/lpcCrowdDemo.js');

const lpcFile = (name) => new URL(`../img/lpc/${name}.lpc`, import.meta.url);

test('the crowd deals every character in demos/img/lpc', () => {
  const index = JSON.parse(readFileSync(new URL('../img/lpc/index.json', import.meta.url), 'utf8'));
  assert.deepEqual(CHARACTERS.map((name) => `${name}.lpc`), index.characters);
});

test('every action of a character is in one group, get_up, or left out', async () => {
  const { doc } = await decodeLpc(readFileSync(lpcFile(CHARACTERS[0])));
  const grouped = Object.values(ACTION_GROUPS).flat();
  assert.equal(new Set(grouped).size, grouped.length, 'an action in two groups');
  const known = new Set([...grouped, GET_UP, ...UNPLAYED_ACTIONS]);
  const actions = Object.keys(doc.actions);
  assert.deepEqual(actions.filter((a) => !known.has(a)), [], 'actions in no group');
  assert.deepEqual([...known].filter((a) => !actions.includes(a)), [], 'groups name actions the file lacks');
  // The groups played once are the file's play-once actions, and the rest loop.
  for (const group of ['once', 'fall']) {
    for (const a of ACTION_GROUPS[group]) assert.equal(doc.actions[a].loop, false, `${a} plays once`);
  }
  for (const group of ['walk', 'run', 'backOff', 'stand']) {
    for (const a of ACTION_GROUPS[group]) assert.notEqual(doc.actions[a].loop, false, `${a} loops`);
  }
});

test('the crowd\'s area grows with its count and stays in the world', () => {
  const small = crowdArea(1000);
  const big = crowdArea(MAX_PEOPLE);
  assert.ok(big.width > small.width * 5);
  assert.ok(Math.abs(small.width * small.height / 1000 - 1600) < 1, 'about 40 px between people');
  assert.ok(big.x > 0 && big.y > 0);
});

test('the baked atlas holds every character as its .lpc is now', () => {
  const sources = JSON.parse(readFileSync(new URL('../lpcCrowdDemo/baked/bigAtlas.sources.json', import.meta.url), 'utf8'));
  const again = 'bake it again (the command is in lpcCrowdDemo.js, beside BAKED), or open the demo with ?baked=0';
  const baked = Object.keys(sources).filter((url) => url.endsWith('.lpc')).sort();
  assert.deepEqual(baked, CHARACTERS.map((name) => `/demos/img/lpc/${name}.lpc`).sort(), `the bake has other characters: ${again}`);
  for (const [url, sha256] of Object.entries(sources)) {
    const now = createHash('sha256').update(readFileSync(new URL(`../..${url}`, import.meta.url))).digest('hex');
    assert.equal(now, sha256, `${url} changed after the bake: ${again}`);
  }
});
