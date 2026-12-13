/**
 * N-508: the running scene's config as a game reads and writes it: `Scene.config` on every thread (the page, an entity
 * on a logic worker, a custom worker), and a scene's own `this.config` on the page once its workers have their config.
 * It is the scene's resolved config (its static config over the engine's defaults), seen through a view:
 *
 * - A live key reads its value now and takes a write from the next frame on every worker: lighting.updateInterval and
 *   the day cycle's keys (LightingControl's words), the sun's keys Sun changes at run time (Sun's words: a write is
 *   `Sun.skyLight = v`, a read is `Sun.skyLight`, so the two ways see each other), and renderer.atlasMipmapFilter
 *   (E-595, RendererControl's word: the renderer restyles the atlas at its next frame), and DX-AUTOQUALITY's
 *   renderer.renderScale, renderer.autoQuality and renderer.autoQualityMinFps (RendererControl's words too).
 * - Every other key applies when the scene loads: a write after the start throws, naming the key (a write that changed
 *   nothing on the workers was a silent no-op before). So do a new key and a delete.
 *
 * The engine's own code keeps the plain objects (the scene's _rawConfig on the page, `this.config` in a worker); the
 * view is for game code, off the hot paths. In a scene without lighting or without a sun a live key keeps what is
 * written and changes nothing (there is nothing to change).
 */

import { LightingControl } from './lightingControl.js';
import { RendererControl, atlasMipmapFilterOf, autoQualityMinFpsOf, renderScaleOf } from './rendererControl.js';
import { Sun } from './sun.js';
import { LIGHT_UPDATE_INTERVAL_MAX } from '../util/configDefaults.js';

/**
 * A key of lighting.sun that Sun changes at run time, through Sun's accessor `name`. With no sun on this thread the
 * plain value is read and kept.
 * @param {string} name Sun's static accessor
 */
function sunKey(name) {
  return {
    read(raw, key) {
      return Sun.isInitialized ? Sun[name] : raw[key];
    },
    write(raw, key, value) {
      Sun[name] = value;
      raw[key] = Sun.isInitialized ? Sun[name] : value;
    },
  };
}

/** Every live key by its path, and how it reads and writes. */
const LIVE_KEYS = new Map([
  [
    'lighting.updateInterval',
    {
      read(raw, key) {
        return LightingControl.isBound ? LightingControl.updateInterval : raw[key];
      },
      write(raw, key, value) {
        if (!Number.isInteger(value) || value < 1 || value > LIGHT_UPDATE_INTERVAL_MAX) {
          throw new RangeError(
            `WeedJS: config.lighting.updateInterval takes an integer from 1 (the light every frame) to ` +
              `${LIGHT_UPDATE_INTERVAL_MAX}; got ${describe(value)}.`
          );
        }
        LightingControl.updateInterval = value;
        raw[key] = value;
      },
    },
  ],
  [
    'lighting.sun.dayCycle.enabled',
    {
      read(raw, key) {
        return LightingControl.isBound ? LightingControl.dayCycleEnabled : raw[key];
      },
      write(raw, key, value) {
        LightingControl.dayCycleEnabled = value;
        raw[key] = !!value;
      },
    },
  ],
  [
    'lighting.sun.dayCycle.dayDurationMinutes',
    {
      read(raw, key) {
        return LightingControl.isBound ? LightingControl.dayDurationMinutes : raw[key];
      },
      write(raw, key, value) {
        if (typeof value !== 'number' || !(value > 0) || value === Infinity) {
          throw new RangeError(
            `WeedJS: config.lighting.sun.dayCycle.dayDurationMinutes takes the real minutes of a whole day, a number ` +
              `above 0; got ${describe(value)}.`
          );
        }
        LightingControl.dayDurationMinutes = value;
        raw[key] = value;
      },
    },
  ],
  ['lighting.sun.enabled', sunKey('enabled')],
  ['lighting.sun.angle', sunKey('angle')],
  ['lighting.sun.elevation', sunKey('elevation')],
  ['lighting.sun.intensity', sunKey('intensity')],
  ['lighting.sun.color', sunKey('color')],
  ['lighting.sun.shadowAlpha', sunKey('shadowAlpha')],
  ['lighting.sun.skyLight', sunKey('skyLight')],
  ['lighting.sun.maxElevation', sunKey('maxElevation')],
  ['lighting.sun.shadowAngleOffset', sunKey('shadowAngleOffset')],
  ['lighting.sun.shadowMaxLengthRatio', sunKey('shadowMaxLengthRatio')],
  ['lighting.sun.night.intensity', sunKey('nightIntensity')],
  ['lighting.sun.night.color', sunKey('nightColor')],
  ['lighting.sun.night.from', sunKey('nightFrom')],
  ['lighting.sun.night.to', sunKey('nightTo')],
  [
    'renderer.atlasMipmapFilter',
    {
      read(raw, key) {
        return RendererControl.isBound ? RendererControl.atlasMipmapFilter : raw[key];
      },
      write(raw, key, value) {
        const filter = atlasMipmapFilterOf(value);
        RendererControl.atlasMipmapFilter = filter;
        raw[key] = filter;
      },
    },
  ],
  [
    'renderer.renderScale',
    {
      read(raw, key) {
        return RendererControl.isBound ? RendererControl.renderScale : raw[key];
      },
      write(raw, key, value) {
        const scale = renderScaleOf(value);
        RendererControl.renderScale = scale;
        raw[key] = scale;
      },
    },
  ],
  [
    'renderer.autoQuality',
    {
      read(raw, key) {
        return RendererControl.isBound ? RendererControl.autoQuality : raw[key];
      },
      write(raw, key, value) {
        if (typeof value !== 'boolean') {
          throw new TypeError(`WeedJS: config.renderer.autoQuality is true or false; got ${describe(value)}.`);
        }
        RendererControl.autoQuality = value;
        raw[key] = value;
      },
    },
  ],
  [
    'renderer.autoQualityMinFps',
    {
      read(raw, key) {
        return RendererControl.isBound ? RendererControl.autoQualityMinFps : raw[key];
      },
      write(raw, key, value) {
        const fps = autoQualityMinFpsOf(value);
        RendererControl.autoQualityMinFps = fps;
        raw[key] = fps;
      },
    },
  ],
]);

/** The paths of the live keys, for the guide, the types and the tests. */
export const LIVE_CONFIG_KEYS = Object.freeze([...LIVE_KEYS.keys()]);

/** What a load-only key's error adds for the keys a game may reach for while the scene runs. */
const LOAD_ONLY_HINTS = new Map([
  ['lighting.sun.startHour', ' (Sun.hour = h sets the hour now)'],
  ['lighting.sun.colors', ' (the hour-to-color table each thread built at load)'],
  ['canvasWidth', ' (the engine sets it from the canvas: resize the canvas)'],
  ['canvasHeight', ' (the engine sets it from the canvas: resize the canvas)'],
]);

/** A value as an error names it. */
function describe(value) {
  if (typeof value === 'string') return `'${value}'`;
  if (typeof value === 'object' && value !== null) return Array.isArray(value) ? 'an array' : 'an object';
  return String(value);
}

/** The error a write to `path` gets when it is not a live key. */
function loadOnlyError(path) {
  for (const live of LIVE_KEYS.keys()) {
    if (live.startsWith(`${path}.`)) {
      return new TypeError(
        `WeedJS: config.${path} is not replaced while the scene runs: set its keys one by one (config.${live} = …).`
      );
    }
  }
  return new TypeError(
    `WeedJS: config.${path} applies when the scene loads: set it in the scene's static config` +
      `${LOAD_ONLY_HINTS.get(path) || ''}. While it runs, the scene's config takes lighting.updateInterval, the ` +
      `sun's keys (lighting.sun), renderer.atlasMipmapFilter, renderer.renderScale, renderer.autoQuality and ` +
      `renderer.autoQualityMinFps (see the guide's "The scene's config while it runs").`
  );
}

/** Whether the view wraps `value` (a plain object or an array of the config), or hands it out as it is. */
function wraps(value) {
  if (value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return true;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Each plain object's view, made once, so a view reads the same object each time. */
const views = new WeakMap();

function viewOf(target, path) {
  let view = views.get(target);
  if (view !== undefined) return view;
  // A frozen object (the game's own, shared into the config) keeps its values: a proxy may not hand out others.
  const frozen = Object.isFrozen(target);
  view = new Proxy(target, {
    get(obj, key) {
      if (typeof key !== 'string') return obj[key];
      const keyPath = path === '' ? key : `${path}.${key}`;
      const live = LIVE_KEYS.get(keyPath);
      if (live !== undefined) return live.read(obj, key);
      const value = obj[key];
      return !frozen && wraps(value) ? viewOf(value, keyPath) : value;
    },
    set(obj, key, value) {
      const keyPath = path === '' ? String(key) : `${path}.${String(key)}`;
      const live = typeof key === 'string' ? LIVE_KEYS.get(keyPath) : undefined;
      if (live === undefined) throw loadOnlyError(keyPath);
      live.write(obj, key, value);
      return true;
    },
    deleteProperty(obj, key) {
      throw loadOnlyError(path === '' ? String(key) : `${path}.${String(key)}`);
    },
    defineProperty(obj, key) {
      throw loadOnlyError(path === '' ? String(key) : `${path}.${String(key)}`);
    },
  });
  views.set(target, view);
  return view;
}

/**
 * The running scene's config as game code sees it (the module's header): `raw` itself stays the engine's.
 * @param {object} raw the resolved config
 * @returns {object}
 */
export function liveSceneConfig(raw) {
  return viewOf(raw, '');
}
