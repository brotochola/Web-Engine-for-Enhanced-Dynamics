import weed from './scripts/eslint/plugin.js';

/**
 * `npm run lint` (CI's checks, and tests/node/engineLint.test.js on src/) fails on an error. The engine's rules are
 * CLAUDE.md's engine code rules that a parse of the source can check (scripts/eslint/). The blank-line rule warns:
 * written for the formatting of January 2026 and not run since, it no longer holds in about 170 files, and its job is
 * Prettier's (npm run format).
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
    // Worker classes and the renderer's subsystems: per-frame objects (LW-2: and the light pass's two classes; LW-6: the
    // list of lights in view).
    files: [
      'src/workers/*.js', 'src/render/pixi/*.js', 'src/render/shadowPack.js', 'src/render/visibility/wallRowsPass.js',
      'src/render/visibleLights.js',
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
            ParticleWorker: ['visibleDecorationsData'],
            LogicWorker: ['_tickAllScratch'],
          },
          // Fields a method writes by name (`this[key] = …`): PW-8's keyed columns, the lathe casters' two passes, the
          // pre-render's and the walls' sweep's warnings that fire once.
          writtenByName: {
            PixiShadowMaps: ['sunMapKeyedColumns', 'lampMapKeyedColumns'],
            PixiLatheCasters: ['_sun', '_lamp'],
            PreRenderWorker: ['_warnedVisibleLightsCap'],
            WallRowsPass: ['_warnedVisibilityGatherColumns', '_warnedVisibilityPolygonOccluderCap', '_warnedVisibilityPolygonLightCap'],
          },
        },
      ],
    },
  },
];
