import globals from 'globals';

import weed from './scripts/eslint/plugin.js';

/**
 * `npm run lint` (CI's checks, and tests/node/engineLint.test.js on src/) fails on an error. The engine's rules
 * (scripts/eslint/) are CLAUDE.md's engine code rules, and the source's other guards, that a parse can check. The
 * blank-line rule warns: written for the formatting of January 2026 and not run since, it no longer holds in about 170
 * files, and its job is Prettier's (npm run format).
 */
export default [
  { ignores: ['dist/**', 'src/vendor/**', 'tests/results/**'] },
  {
    files: ['**/*.js'],
    rules: {
      'no-multiple-empty-lines': ['warn', { max: 1, maxEOF: 0, maxBOF: 0 }],
    },
  },
  {
    files: ['src/**/*.js'],
    rules: {
      // H-03: hypot is slower, and what it guards against (overflow past 1e154) no coordinate reaches.
      'no-restricted-properties': ['error', { object: 'Math', property: 'hypot', message: 'Math.sqrt(dx * dx + dy * dy) (CLAUDE.md).' }],
    },
  },
  {
    files: ['src/**/*.js'],
    plugins: { weed },
    rules: {
      // DX-GUARDS C1 (a misspelt config key named at load): a key the engine reads is a key of src/util/configKeys.js.
      'weed/known-config-keys': 'error',
      // A float table (RGBA32F) read through a lowp sampler is 16-bit on a phone's GPU; desktops ignore the qualifier.
      'weed/float-table-highp': 'error',
      // A module-level copy of an import (HOW_WE_MEASURE, "Imports in hot code") runs at evaluation: no import cycle, no let.
      'weed/safe-import-alias': 'error',
    },
  },
  {
    // Worker classes and the renderer's subsystems: per-frame objects (LW-2: and the light pass's two classes; LW-6: the
    // list of lights in view; F11: pre-render's parts; F2: the sprite batch and its parts).
    files: [
      'src/workers/*.js', 'src/workers/preRender/*.js', 'src/render/pixi/*.js', 'src/render/shadowPack.js',
      'src/render/visibility/wallRowsPass.js', 'src/render/visibleLights.js', 'src/render/instancedSpriteBatch.js',
      'src/render/batch/*.js',
    ],
    plugins: { weed },
    rules: {
      'weed/fields-in-constructor': [
        'error',
        {
          // E-350: AbstractWorker's methods that the 'init' message runs, before the frame loop.
          bootMethods: {
            AbstractWorker: ['initializeCommonBuffers', 'initializeAllComponents', 'registerCoreClasses', 'initSeededRandom', 'initializeWorkerPorts'],
          },
          // E-250: typed arrays whose class follows the pool's or the entity id's width (Uint16Array or Uint32Array), so
          // they are born in initialize: declared earlier as null or a guessed class, V8 would type the field Any (E-71).
          bornInBoot: {
            MiscWorker: ['visibleDecorationsData'],
            LogicWorker: ['_tickAllScratch'],
          },
          // Fields a method writes by name (`this[key] = …`): PW-8's keyed columns, the lathe casters' two passes, the walls'
          // sweep's warnings that fire once.
          writtenByName: {
            PixiShadowMaps: ['sunMapKeyedColumns', 'lampMapKeyedColumns'],
            PixiLatheCasters: ['_sun', '_lamp'],
            WallRowsPass: ['_warnedVisibilityGatherColumns', '_warnedVisibilityPolygonOccluderCap', '_warnedVisibilityPolygonLightCap'],
          },
        },
      ],
    },
  },
  {
    // H-19 (the collect hoist of the Math-allocation audit): these methods' loops read fields, static columns and optional
    // chains from consts set before the loop.
    files: ['src/workers/preRenderWorker.js'],
    plugins: { weed },
    rules: {
      'weed/hoisted-loop-reads': ['error', { methods: { PreRenderWorker: ['_collectEntityGlowRows'] } }],
    },
  },
  {
    // Review R3: the six sync query kinds share one slot protocol, and every wait on it lives in box2dSyncSlot.js. A
    // private copy of the wait is how the six files drifted before.
    files: [
      'src/box2d/box2dCastRayAll.js', 'src/box2d/box2dOverlapCircle.js', 'src/box2d/box2dQueryAabb.js',
      'src/box2d/box2dRayCast.js', 'src/box2d/liquidFunExtract.js', 'src/box2d/liquidFunQuery.js',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.object.name='Atomics'][callee.property.name=/^wait(Async)?$/]",
          message: 'A sync query waits only through box2dSyncSlot.js, not on its own.',
        },
      ],
    },
  },
  {
    // E-692: the pose (Transform's x, y, z, rotation, rotC, rotS) is written through Transform's methods or the entity's
    // setters, which mark the entity moved: logic's capture copies only those. Left out: the files that write the pose
    // and mark it themselves (the methods and setters, a spawn's reset and position before its activation marks it, the
    // tweens, a save's restore).
    files: ['src/**/*.js', 'demos/**/*.js', 'tests/bench/stressScenes/**/*.js'],
    ignores: [
      'demos/tests/**', 'src/components/transform.js', 'src/core/gameObject.js', 'src/core/scene.js', 'src/core/spawnRows.js',
      'src/core/tween.js', 'src/core/save/entitySaveSnapshot.js', 'src/workers/customWorkerHost.js',
    ],
    plugins: { weed },
    rules: {
      'weed/no-pose-column-write': 'error',
    },
  },
  {
    // A demo's scene and entities run in a browser only, and their tests do not run every method: a name whose import was
    // lost breaks nothing until a worker reaches it. WEED and rng are the engine's own globals.
    files: ['demos/**/*.{js,mjs}'],
    ignores: ['demos/**/vendor/**'],
    languageOptions: { globals: { ...globals.browser, WEED: 'readonly', rng: 'readonly' } },
    rules: {
      'no-undef': 'error',
    },
  },
  {
    // The demos' tests, and the tools that make their pictures and maps, run in Node.
    files: ['demos/tests/**/*.js', 'demos/**/*.mjs'],
    languageOptions: { globals: globals.node },
  },
  {
    // Playwright's own chromium brings a headed window to the foreground, over the owner's game in full screen.
    files: ['tests/**/*.{js,mjs}', 'scripts/**/*.{js,mjs}'],
    ignores: ['tests/bench/benchChromium.mjs'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [{
            name: 'playwright',
            importNames: ['chromium'],
            message: 'Import chromium from tests/bench/benchChromium.mjs: its headed windows open behind what the owner has in front.',
          }],
        },
      ],
    },
  },
];
