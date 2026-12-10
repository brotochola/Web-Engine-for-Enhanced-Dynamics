#!/usr/bin/env node
/**
 * types/weed.d.ts is written by hand, so it drifts from the code: methods ship
 * untyped, and declarations outlive what they describe. This compares the
 * public members the runtime really has with what the .d.ts declares.
 *
 *   node scripts/checkTypesDrift.mjs            # fails on a missing declaration
 *   node scripts/checkTypesDrift.mjs --all      # also list classes that only report
 *
 * Gated (exit 1 when the runtime has a public member the .d.ts lacks, or the
 * .d.ts declares a method the runtime lost): the classes in GATED, and the keys
 * of the WEED namespace. Public = not starting with "_". The others in
 * REPORTED only list their gaps (with --all). Engine helpers that have no
 * underscore are listed in INTERNAL.
 * No TypeScript dependency: the class blocks are read with a brace counter.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dts = fs.readFileSync(path.join(root, 'types/weed.d.ts'), 'utf8');
const showAll = process.argv.includes('--all');

/** Body text of `export declare class Name … { … }` or `export interface Name … { … }`. */
function blockOf(kind, name) {
  const re = new RegExp(`export (?:declare )?${kind} ${name}\\b[^{]*\\{`);
  return bodyAfter(re.exec(dts));
}

/** The brace-counted body after a match that ends at its opening brace (null: no match). */
function bodyAfter(m) {
  if (!m) return null;
  let depth = 1;
  let i = m.index + m[0].length;
  const start = i;
  for (; i < dts.length && depth > 0; i++) {
    const c = dts[i];
    if (c === '{') depth++;
    else if (c === '}') depth--;
  }
  return dts.slice(start, i - 1);
}

/** Member names declared at the top level of a block (static ones separately; methods noted). */
function declaredMembers(body) {
  const inst = new Set();
  const stat = new Set();
  const methods = new Set();
  if (body === null) return { inst, stat, methods };
  let depth = 0;
  let line = '';
  const flush = () => {
    const m = /^\s*(static\s+)?(?:readonly\s+)?(get\s+|set\s+)?(?:async\s+)?([A-Za-z_$][\w$]*)\s*([?!]?)\s*([(:<])/.exec(line);
    if (m && !/^\s*(\/\/|\*|\/\*)/.test(line)) {
      (m[1] ? stat : inst).add(m[3]);
      // A required method (not an optional field typed as a function) must exist at runtime.
      if (!m[2] && m[4] !== '?' && (m[5] === '(' || m[5] === '<')) methods.add(m[3]);
    }
    line = '';
  };
  for (const c of body) {
    if (depth === 0 && c === '\n') {
      flush();
      continue;
    }
    if (c === '{' || c === '(' || c === '<' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === '>' || c === ']') depth = Math.max(0, depth - 1);
    if (depth === 0 || line.length < 200) line += c;
  }
  flush();
  return { inst, stat, methods };
}

function runtimeMembers(Cls) {
  const inst = new Set();
  for (let p = Cls.prototype; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    for (const k of Object.getOwnPropertyNames(p)) {
      if (k !== 'constructor' && !k.startsWith('_')) inst.add(k);
    }
    if (Object.getPrototypeOf(p) === Object.prototype) break;
  }
  // Statics are inherited too (Scene's send is SceneCore's).
  const stat = new Set();
  for (let C = Cls; typeof C === 'function' && C !== Function.prototype; C = Object.getPrototypeOf(C)) {
    for (const k of Object.getOwnPropertyNames(C)) {
      if (!['length', 'name', 'prototype'].includes(k) && !k.startsWith('_')) stat.add(k);
    }
  }
  return { inst, stat };
}

const idx = await import(pathToFileURL(path.join(root, 'src/index.js')).href);
const WEED = idx.default;

const GATED = ['GameObject', 'Scene', 'GameEngine', 'Collider', 'SpriteRenderer', 'LiquidFun', 'Box2d', 'Ray', 'Query'];
/**
 * Public by name, engine plumbing in fact: not part of the game-facing types. A name under a class holds for the
 * classes that extend it (every component has Component's).
 */
const INTERNAL = new Set([
  'GameObject.bindToEntitySlot',
  'GameObject.ENTITY_TYPE_FORCE_PROCESS_FLAG_COUNT',
  'GameObject.activeEntitiesData',
  'GameObject.cameraData',
  'GameObject.globalEntityCount',
  'GameObject.initializeArrays',
  'GameObject.initializeFreeList',
  'GameObject.neighborData',
  'GameObject.nextTick',
  'Scene.ensureOptionalComponentPools',
  'Scene.killWorkers',
  'Component.clearArrays',
  'Component.getBufferSize',
  'Collider.MAX_POLYGON_VERTICES',
  'Collider.polyBase',
  'Collider.polygonArea',
  'Collider.polygonInertia',
  'Collider.setPolygonShape',
  'SpriteRenderer.bakeLocalOffsetFromWorld',
  'SpriteRenderer.fract01',
  'SpriteRenderer.packTileOffset01',
  'SpriteRenderer.unpackTileOffset01',
  'SpriteRenderer.recountRow',
  'SpriteRenderer.usersOfRow',
  'SpriteRenderer.zIndexUsers',
]);
// Layer and SoundManager hold every member a game uses, but each has a dozen or two engine helpers without an
// underscore: gated, the exceptions above would be longer than what they guard. The rest are not typed yet.
const REPORTED = ['RigidBody', 'Tween', 'Camera', 'Layer', 'SoundManager'];

/** `Collider`, `Component`: the class and what it extends in the .d.ts, nearest first. */
function chainOf(name) {
  const chain = [];
  for (let n = name; n; n = new RegExp(`export (?:declare )?class ${n}\\s+extends\\s+(\\w+)`).exec(dts)?.[1]) chain.push(n);
  return chain;
}

let missingCount = 0;
const lines = [];
for (const name of [...GATED, ...(showAll ? REPORTED : [])]) {
  const run = runtimeMembers(WEED[name]);
  const chain = chainOf(name);
  const decl = { inst: new Set(), stat: new Set(), methods: new Set() };
  for (const c of chain) {
    const d = declaredMembers(blockOf('class', c));
    for (const kind of Object.keys(decl)) for (const k of d[kind]) decl[kind].add(k);
  }
  const isInternal = (k) => chain.some((c) => INTERNAL.has(`${c}.${k}`));
  const missing = [...run.inst].filter((k) => !decl.inst.has(k) && !decl.stat.has(k) && !isInternal(k));
  const missingStatic = [...run.stat].filter((k) => !decl.stat.has(k) && !decl.inst.has(k) && !isInternal(k));
  // Fields and component accessors are made at runtime, so only declared methods can be stale.
  const stale = [...decl.methods].filter((k) => k !== 'constructor' && !run.inst.has(k) && !run.stat.has(k));
  const gated = GATED.includes(name);
  if (gated) missingCount += missing.length + missingStatic.length + stale.length;
  if (missing.length || missingStatic.length || stale.length) {
    lines.push(`${name}${gated ? '' : ' (report only)'}:`);
    if (missing.length) lines.push(`  missing in .d.ts: ${missing.sort().join(', ')}`);
    if (missingStatic.length) lines.push(`  missing static in .d.ts: ${missingStatic.sort().join(', ')}`);
    if (stale.length) lines.push(`  declared, not at runtime: ${stale.sort().join(', ')}`);
  }
}

const ns = declaredMembers(blockOf('interface', 'WeedNamespace'));
const enums = declaredMembers(blockOf('interface', 'WeedEnums'));
const nsMissing = Object.keys(WEED).filter((k) => !ns.inst.has(k) && !enums.inst.has(k) && !k.startsWith('_'));
if (nsMissing.length) {
  missingCount += nsMissing.length;
  lines.push(`WEED namespace:\n  missing in WeedNamespace: ${nsMissing.sort().join(', ')}`);
}
if (lines.length) console.log(lines.join('\n'));
if (missingCount > 0) {
  console.error(`\ntypes drift: ${missingCount} public runtime member(s) not declared in types/weed.d.ts`);
  process.exitCode = 1;
} else {
  console.log(`types drift: ${GATED.join(', ')} and the WEED namespace are declared`);
}
