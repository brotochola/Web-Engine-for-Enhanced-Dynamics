#!/usr/bin/env node
/**
 * The guide's and the README's `js` examples, type-checked against types/weed.d.ts (`npm run check:types` runs it).
 * An example that names a member, an option or an export the types do not have fails, so the guide cannot describe an
 * API that is gone, and the types cannot lag behind an example. scripts/guideExamples.mjs reads the examples.
 *
 * Examples are fragments, so what TypeScript says is filtered, and only in two explicit ways (below): the codes that
 * mean "the rest of the program is not shown", and the names that are the game's own. Needs @babel/parser (a dev
 * dependency) and TypeScript, which it takes through npx as the other checks do.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { guideExamples, loadParser, usesTopLevelThis, walk } from './guideExamples.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** TypeScript's codes that a fragment cannot avoid, each with why. Anything else is a finding. */
const IGNORED = {
  TS2304: 'a name the fragment leaves to the game: a variable, a class of its own, an import shown elsewhere',
  TS2552: 'the same, with a suggestion',
  TS18004: 'the same, as a shorthand property: { x, y }',
  TS2584: 'a browser global (document): the DOM types are not loaded, they clash with the engine\'s Gamepad and Keyboard',
  TS2307: 'a module of the game (./heatWorker.js) or a path in this repo, which tests/node/guideExamples.test.js checks',
  TS2417:
    'a static field (config, assets) is read by JavaScript as `string` where the type is a literal union (\'webgpu\'), ' +
    "so none can match; the config's keys are checked by tests/node/guideExamples.test.js",
};

/**
 * Members the game gives its own classes, which no type can say: a component's accessor on an entity (`this.health`),
 * its columns (`Panic.flag`, from its ARRAY_SCHEMA), the entity's own methods. Names the fragments use, nothing more.
 */
const GAME_OWN = new Set([
  'health', 'coinsLeft', 'level', 'score', 'spin', 'fade', 'vz', 'flag', 'version',
  'collect', 'bounce', 'flee', 'applyDamage', 'buildLevel', 'spawnLevel', 'startQuest', 'pauseExpensiveAI',
  'control', 'gold', 'left', 'show',
]);

/** A fragment's `this` is a GameObject's or a Scene's; a member must exist on one of them. */
const BASES = ['GameObject', 'Scene'];

const IMPORT_LINE = /^import .+;?\s*$/;

/** The generated file of an example's code, by how it is wrapped; `firstLine` is where the code starts in it. */
const WRAPS = {
  module: (code) => ({ text: `${code}\nexport {};\n`, firstLine: 1 }),
  // Statements lifted from a method: a function whose `this` is the base. Its imports (one line each) go before it.
  thisInModule: (code, base) => {
    const lines = code.split('\n');
    const imports = lines.filter((l) => IMPORT_LINE.test(l)).join(' ');
    const body = lines.map((l) => (IMPORT_LINE.test(l) ? '' : l)).join('\n');
    return {
      text: `${imports} /** @this {import('@weed.js/engine').${base}} */ async function f() {\n${body}\n}\nexport {};\n`,
      firstLine: 2,
    };
  },
  class: (code, base) => ({ text: `class X extends ${base} {\n${code}\n}\nexport {};\n`, firstLine: 2 }),
  object: (code) => ({ text: `(({\n${code}\n}));\nexport {};\n`, firstLine: 2 }),
};

/** The pieces to check as `{ name, file, line, variants: [{ text, firstLine }] }`, and how many name nothing of the engine. */
function generate(examples, engineNames) {
  const out = [];
  let skipped = 0;
  for (const example of examples) {
    example.pieces.forEach((piece, k) => {
      const ids = new Set();
      walk(piece.ast, (n) => void (n.type === 'Identifier' && ids.add(n.name)));
      const thisInStatements = piece.form === 'module' && usesTopLevelThis(piece.ast);
      // Statements that name nothing of the engine and have no `this` (a service worker) have nothing to check.
      if (piece.form === 'module' && !thisInStatements && ![...ids].some((id) => id === 'WEED' || engineNames.has(id))) {
        return void skipped++;
      }
      const code = piece.code.replace(/from '(\/src\/index\.js|https:\/\/cdn\.jsdelivr[^']*)'/g, "from '@weed.js/engine'");
      const wrap = thisInStatements ? WRAPS.thisInModule : WRAPS[piece.form];
      const bases = wrap === WRAPS.module || wrap === WRAPS.object ? [null] : BASES;
      out.push({
        name: `${path.basename(example.file, '.md')}_${piece.line}_${k}.js`,
        file: example.file,
        line: piece.line,
        variants: bases.map((base) => wrap(code, base)),
      });
    });
  }
  return { generated: out, skipped };
}

/**
 * The engine's runtime exports as ambient names, so an example needs no import (and one it declares or imports itself
 * shadows it); an export the types lack is an error in this file.
 */
const globalsFile = (names) =>
  `import * as E from '@weed.js/engine';
declare global {
  interface ImportMeta { url: string }
  const WEED: typeof E.default;
${names.map((n) => `  const ${n}: typeof E.${n};`).join('\n')}
}
export {};
`;

/** tsc's output for the generated files, in a temporary folder that is removed. */
function typeCheck(generated, engineNames) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weed-guide-'));
  try {
    fs.writeFileSync(path.join(dir, 'globals.ts'), globalsFile([...engineNames]));
    for (const g of generated) g.variants.forEach((v, i) => fs.writeFileSync(path.join(dir, `${g.name}.${i}.js`), v.text));
    const dts = path.join(root, 'types/weed.d.ts').replaceAll('\\', '/');
    fs.writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify({
      compilerOptions: {
        allowJs: true, checkJs: true, noEmit: true, skipLibCheck: true, strict: false, target: 'es2022', module: 'es2022',
        moduleResolution: 'bundler', lib: ['es2022'], types: [],
        paths: { '@weed.js/engine': [dts], '@weed.js/engine/debug': [dts] },
      },
      include: ['*.js', 'globals.ts'],
    }));
    const win = process.platform === 'win32';
    try {
      const args = ['--yes', '-p', 'typescript@5.7.2', 'tsc', '-p', '.', '--pretty', 'false'];
      return execFileSync(win ? 'npx.cmd' : 'npx', args, { cwd: dir, encoding: 'utf8', maxBuffer: 1 << 28, shell: win });
    } catch (e) {
      if (/error TS\d+/.test(e.stdout ?? '')) return e.stdout; // tsc exits 2 when it has errors to say
      throw new Error(`tsc failed: ${String(e.stderr || e.message).split('\n').slice(0, 6).join('\n')}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** What tsc said that is not a fragment's gap: `{ findings, ignored }` (`ignored`: how many of each IGNORED code). */
function sift(output, generated) {
  const byName = new Map(generated.map((g) => [g.name, g]));
  const votes = new Map(); // an error of a class or `this` statements counts when every variant has it
  const findings = [];
  const ignored = {};
  for (const [, file, row, col, code, message] of output.matchAll(/^(\S+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/gm)) {
    const g = byName.get(file.replace(/\.\d+\.js$/, ''));
    if (!g) {
      findings.push(`${file} ${code} ${message}\n      (a runtime export that types/weed.d.ts does not declare)`);
      continue;
    }
    if (code in IGNORED) {
      ignored[code] = (ignored[code] ?? 0) + 1;
      continue;
    }
    const member = /^Property '(\w+)' does not exist/.exec(message)?.[1];
    if (GAME_OWN.has(member)) continue;
    const key = `${g.name} ${row} ${col} ${code}`;
    votes.set(key, (votes.get(key) ?? 0) + 1);
    if (votes.get(key) < g.variants.length) continue;
    const line = g.line + Number(row) - g.variants[0].firstLine;
    const text = fs.readFileSync(path.join(root, g.file), 'utf8').split(/\r?\n/)[line - 1] ?? '';
    findings.push(`${g.file}:${line} ${code} ${message.slice(0, 220)}\n      ${text.trim().slice(0, 160)}`);
  }
  return { findings, ignored };
}

const parse = loadParser();
if (!parse) {
  console.error('checkGuideExamples: @babel/parser is not installed (npm install)');
  process.exit(1);
}
const engine = await import(pathToFileURL(path.join(root, 'src/index.js')).href);
const engineNames = new Set(Object.keys(engine).filter((k) => k !== 'default' && k !== 'WEED'));
const { generated, skipped } = generate(guideExamples(root, parse), engineNames);
const { findings, ignored } = sift(typeCheck(generated, engineNames), generated);

const counts = `${generated.length} fragments checked, ${skipped} name nothing of the engine`;
if (findings.length) {
  console.error(findings.join('\n'));
  console.error(`\nguide examples: ${findings.length} finding(s); ${counts}`);
  process.exit(1);
}
const gaps = Object.entries(ignored).map(([code, n]) => `${code} x${n}`).join(', ');
console.log(`guide examples: ${counts}; every name is in types/weed.d.ts (fragment gaps ignored: ${gaps})`);
