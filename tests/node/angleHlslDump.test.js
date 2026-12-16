import test from 'node:test';
import assert from 'node:assert/strict';

// angleHlslDump.mjs takes any program by name (BACKLOG_END_PLAN stage 1.0, item 6): the programs built from the
// engine's sources (the light pass's variants, its default, and the sprite programs'), the ones a scene's Pixi worker
// holds (walked from its renderer, named by Pixi's SHADER_NAME, whether Pixi bound them), --program's pick and --list's
// lines. No browser: the worker side runs here on fakes.

class GlProgram {
  constructor(name, vertex, fragment) {
    this.vertex = `#version 300 es\n#define SHADER_NAME ${name}-vertex\n${vertex}`;
    this.fragment = `#version 300 es\n#define SHADER_NAME ${name}-fragment\n${fragment}`;
    this._key = `key:${name}`;
  }
}
globalThis.self = globalThis;
globalThis.PIXI = { GlProgram };

const {
  builtPrograms, formatProgramList, pickPrograms, programName, programsInWorker, sceneProgramRecords,
} = await import('../bench/angleHlslDump.mjs');

test('the built programs: the light pass by flag (the default pick) and the sprite programs, as before', async () => {
  const programs = await builtPrograms({ maxLights: '16' });
  const names = (group) => programs.filter((p) => p.group === group).map((p) => p.name);
  assert.deepEqual(names('light'), ['plain', 'flat', 'light3d', 'light3dPixelArt', 'light3dNoLamps', 'predator', 'predatorLight3d']);
  assert.deepEqual(names('sprite'), ['spriteColour', 'opaque-heightAndNormal', 'edge-heightAndNormal', 'gbuffer-heightAndNormal',
    'opaque-normalOnly', 'edge-normalOnly', 'gbuffer-normalOnly', 'vertexDepth']);
  for (const p of programs) {
    assert.match(p.fragment, /^#version 300 es/, p.name);
    assert.equal(p.realVertex, false, `${p.name}: a stand-in vertex shader`);
  }
  assert.ok(programs.filter((p) => p.group === 'light').every((p) => !p.fragment.includes('MAX_LIGHTS')));
  assert.deepEqual(pickPrograms(programs, undefined, false).map((p) => p.name), names('light'));
  assert.deepEqual(pickPrograms(programs, 'sprite', false).map((p) => p.name), names('sprite'));
  assert.deepEqual(pickPrograms(programs, '^OPAQUE-', false).map((p) => p.name), ['opaque-heightAndNormal', 'opaque-normalOnly']);
  assert.deepEqual(pickPrograms(programs, 'light/predator', false).map((p) => p.name), ['predator', 'predatorLight3d']);
});

test("programName reads Pixi's SHADER_NAME: the -fragment suffix off, a repeat's number kept, a source's own name as is", () => {
  assert.equal(programName('#version 300 es\n#define SHADER_NAME bunnies-opaque-rows-fragment\nvoid main(){}'), 'bunnies-opaque-rows');
  assert.equal(programName('#define SHADER_NAME pixi-program-fragment-3\n'), 'pixi-program-3');
  assert.equal(programName('  #define SHADER_NAME lighting\n'), 'lighting');
  assert.equal(programName('void main(){}'), '');
});

test("programsInWorker walks the renderer's own data to every GlProgram, once a source pair, with whether Pixi bound it", () => {
  const rows = new GlProgram('bunnies-opaque-rows', 'in vec4 aRow;', 'out vec4 o;');
  const sprites = new GlProgram('bunnies', 'in vec2 aPos;', 'out vec4 o;');
  const sameSource = new GlProgram('bunnies', 'in vec2 aPos;', 'out vec4 o;');
  const destroyed = new GlProgram('gone', '', '');
  destroyed.vertex = null;
  const inMap = new GlProgram('lamp-casters', '', '#define CASTERS 1');
  const behindGetter = new GlProgram('behind-a-getter', '', '');
  const batch = { shader: { glProgram: rows }, twin: { shader: { glProgram: sameSource } }, poses: new Float32Array(1 << 16) };
  batch.self = batch;
  const lazy = {};
  Object.defineProperty(lazy, 'program', { enumerable: true, get() { throw new Error('a getter ran'); } });
  lazy.hidden = behindGetter; // reachable all the same as a data property
  globalThis.pixiRenderer = {
    batches: [batch, null, 3],
    lampMap: { passes: new Map([['casters', { shader: { glProgram: inMap } }]]), seen: new Set([destroyed]) },
    lazy,
    pixiApp: { renderer: { gl: {}, shader: { _programDataHash: { [rows._key]: {}, [sprites._key]: {} } }, mesh: { shader: { glProgram: sprites } } } },
  };
  const r = programsInWorker({});
  assert.equal(r.truncated, false);
  const records = sceneProgramRecords(r.programs);
  assert.deepEqual(records.map((p) => [p.name, p.used]), [
    ['behind-a-getter', false], ['bunnies', true], ['bunnies-opaque-rows', true], ['lamp-casters', false],
  ]);
  assert.ok(records.every((p) => p.group === 'scene' && p.realVertex));
  // By default a scene's pick is what Pixi drew with; a name, a group/name or a #define line picks by regex.
  assert.deepEqual(pickPrograms(records, undefined, true).map((p) => p.name), ['bunnies', 'bunnies-opaque-rows']);
  assert.deepEqual(pickPrograms(records, '^bunnies$', true).map((p) => p.name), ['bunnies']);
  assert.deepEqual(pickPrograms(records, 'scene/lamp', true).map((p) => p.name), ['lamp-casters']);
  assert.deepEqual(pickPrograms(records, 'CASTERS 1', true).map((p) => p.name), ['lamp-casters']);
  // `light` is a regex here (a scene's programs have no groups to pick).
  assert.deepEqual(pickPrograms(records, 'light', true), []);
  assert.throws(() => pickPrograms(records, '(', true));
  // A walk past its limit says so.
  assert.equal(programsInWorker({ maxVisits: 3 }).truncated, true);
  globalThis.pixiRenderer = { pixiApp: { renderer: {} } };
  assert.match(programsInWorker({}).error, /no WebGL renderer/);
});

test('sceneProgramRecords names each program once, safe for a file; --list marks the picked ones', () => {
  const p = (name, used) => ({ vertex: 'v', fragment: name === null ? 'void main(){}' : `#define SHADER_NAME ${name}-fragment\n`, used });
  const records = sceneProgramRecords([p('a:b', true), p('a:b', false), p(null, false), p('x/y', true)]);
  assert.deepEqual(records.map((r) => r.name), ['a_b', 'a_b~2', 'program-3', 'x_y']);
  const lines = formatProgramList(records, [records[0]]);
  assert.match(lines[0], /^\* scene\/a_b +used +vertex 1 lines, fragment 2 lines$/);
  assert.match(lines[1], /^ {2}scene\/a_b~2 +not used +vertex 1 lines/);
  const built = formatProgramList([{ group: 'light', name: 'plain', vertex: 'a\nb', fragment: 'c', realVertex: false }], []);
  assert.equal(built[0], '  light/plain  vertex 2 lines (a stand-in), fragment 1 lines');
});
