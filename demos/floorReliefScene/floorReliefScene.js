// Floor relief — a floor that brings maps is lit in relief (DX-FLOORNORMALS). At night a watchman walks after the mouse
// with a flashlight, a cone light opening in 3D from his hand, and points it where the mouse is; under its low beam
// each cobble, paver and stone catches the light on the side that faces it. Every way a floor brings its relief, in one
// scene. First three floors side by side:
//
//   street    a worldRect shader floor with shader.normalFragment   shaders/cobbles.frag + cobblesNormal.frag (.wgsl)
//   terrace   one tilemap, its relief four ways (M switches them):
//               made by an artist     its assets entry has a normalMap      assets/terrace_n.png (tools/makeTerrace.mjs)
//               made by the engine    its entry has a heightMap             assets/terrace_height.png (the same tool)
//               made in the browser   a heightMap the page makes from the tileset as it loads (terraceBrowserHeights.js)
//               none                  no map: lit flat
//   garden    a tilemap whose assets entry has a heightMap          assets/garden_height.png (tools/makeGardenHeightMap.mjs)
//
// F puts one floor over the whole world instead:
//
//   sidewalk  a TILING layer whose repeating picture has a heightMap   assets/sidewalk_height.png (tools/makeSidewalk.mjs)
//   plaza     a STATIC picture the world's size with a normalMap       assets/plaza_n.png (tools/makePlaza.mjs)
//
// There is no switch in the engine: a floor is lit in relief because it brings maps. So R shows the same floors without
// them: each tilemap, tiling and static floor has a twin without maps (terraceFlat, gardenFlat, sidewalkFlat, plazaFlat)
// whose layer is shown instead, and the street's normalFragment writes no normal while its uRelief uniform is 0. The
// terrace's four ways are four layers on four entries of the same tilemap, one shown at a time.
//
// Mouse: the watchman follows it and aims at it; hold the left button and he stands and only aims. Keys: R relief / flat,
// M the terrace's way, F the floor (three zones, a tiling picture, one big picture), N night / low sun, 1 2 3 a closer
// look at a zone, 0 the whole floor, H hides the panel; WASD or arrows pan, the wheel zooms (the relief fades out as a
// light texel grows past 2 world px: zoom out far and it is gone).
//
// URL: ?relief=0 starts flat, ?way=artist|engine|browser|flat the terrace's way, ?floor=zones|sidewalk|plaza the floor,
// ?hour=17 starts with the low sun, ?res=0.5 lighting.resolution (a share of the canvas),
// ?zone=1..3 starts close on a floor, ?pose=x,y,ax,ay stands the watchman at (x, y) aiming at (ax, ay) (pictures),
// ?pan=40 sways the camera that many world px a second (a view that never holds: the floor's normals redrawn every
// frame, to measure their pass; in a close view, ?zone=2, since the whole floor fits the canvas and cannot pan),
// ?maps=0 gives the floors no maps at all (the engine's flat floor, no relief pass: the baseline of what the relief
// costs), ?backend=webgpu.

import WEED from '/src/index.js';
import {
  FLOORS,
  SIDEWALK_MAX_HEIGHT,
  TERRACE_BROWSER_MAX_HEIGHT,
  TERRACE_MAX_HEIGHT,
  TERRACE_WAYS,
  WORLD_H,
  WORLD_W,
  ZONE_W,
  ZONES,
  zoneAt,
} from './floorLayout.js';
import { FloorPanel } from './floorPanel.js';
import { TERRACE_BROWSER_HEIGHTS } from './terraceBrowserHeights.js';
import { GRAIN_SIZE, StreetGrain, fillGrain } from './streetGrain.js';
import { ART_FLOOR_SCALE_Y, ART_HEIGHT_SCALE_Y, Watchman } from './watchman.js';

const { Scene, Camera, GameObject, Layer, Sun, LAYER_KIND } = WEED;

const param = (key, fallback) => Number(WEED.params?.get(key) ?? fallback);
const BACKEND = WEED.params?.get('backend') === 'webgpu' ? 'webgpu' : 'webgl';
/** `?maps=0`: no floor brings maps, so the engine runs no floor relief at all (R has nothing to switch). */
const MAPS = param('maps', 1) !== 0;
const START_RELIEF = MAPS && param('relief', 1) !== 0;
const NIGHT_HOUR = 22;
const LOW_SUN_HOUR = 17;
const START_HOUR = param('hour', NIGHT_HOUR);
// The light pass at half the canvas: a light texel is 1 / (zoom * 0.5) world px, so the relief shows whole from zoom 1.
const LIGHT_RESOLUTION = Math.min(1, Math.max(0.25, param('res', 0.5)));
const START_ZONE = Math.floor(param('zone', 0));
const CLOSE_ZOOM = 2.5;
/** `?pan=`: world px a second the camera sways by itself, 80 px each way about where it was put. */
const PAN = Math.max(0, param('pan', 0));
const PAN_REACH = 80;
const indexOrZero = (list, key) => Math.max(0, list.findIndex((item) => item.key === key));
const START_WAY = indexOrZero(TERRACE_WAYS, WEED.params?.get('way'));
const START_FLOOR = indexOrZero(FLOORS, WEED.params?.get('floor'));

const ASSETS = '/demos/floorReliefScene/assets/';
const SHADERS = '/demos/floorReliefScene/shaders/';
const PREDATOR_TILESET = '/demos/img/tilemap/2.png';
// The LPC animations the watchman never plays (only walk and idle, from four sides), not loaded.
const LPC_UNUSED = ['spellcast', 'thrust', 'slash', 'shoot', 'jump', 'sit', 'emote', 'run', 'combat', '1h_slash', '1h_halfslash']
  .flatMap((a) => ['up', 'left', 'down', 'right'].map((d) => `${a}_${d}`))
  .concat(['hurt', 'climb']);

export class FloorReliefScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    seed: 7,
    spatial: { cellSize: 128, maxNeighbors: 16, noLimitFPS: false },
    logic: { noLimitFPS: false },
    physics: { noLimitFPS: false, gravity: { x: 0, y: 0 } },
    particle: { noLimitFPS: false, maxParticles: 0, decals: false },
    renderer: { backend: BACKEND, noLimitFPS: false },
    // The art's camera: the LPC watchman is drawn for it, and pools and cones are foreshortened as he is.
    camera: { floorScaleY: ART_FLOOR_SCALE_Y, heightScaleY: ART_HEIGHT_SCALE_Y },
    layers: {
      // The street: cobbles painted per pixel, and their relief from a second fragment over the same rectangle. A
      // worldRect starts at the world's corner, so the street is the left zone and its rectangle is exactly the zone.
      street: {
        zIndex: 0.4,
        shader: {
          fragment: { webgl: SHADERS + 'cobbles.frag', webgpu: SHADERS + 'cobbles.wgsl' },
          ...(MAPS ? { normalFragment: { webgl: SHADERS + 'cobblesNormal.frag', webgpu: SHADERS + 'cobblesNormal.wgsl' } } : {}),
          worldRect: { width: ZONE_W, height: WORLD_H },
          // The granite's grain, which both fragments read (streetGrain.js); the scene writes it once in create().
          textures: [{ name: 'grain', format: 'r8unorm', size: { width: GRAIN_SIZE, height: GRAIN_SIZE } }],
          uniforms: { uRelief: { value: START_RELIEF ? 1 : 0, type: 'f32' } },
        },
      },
      // The terrace: a layer for each of its four ways (TERRACE_WAYS), each on its own entry of the same tilemap.
      terrace: { kind: LAYER_KIND.TILEMAP, tilemap: 'terrace', zIndex: 0.45 },
      terraceHeights: { kind: LAYER_KIND.TILEMAP, tilemap: 'terraceHeights', zIndex: 0.45 },
      terraceBrowser: { kind: LAYER_KIND.TILEMAP, tilemap: 'terraceBrowser', zIndex: 0.45 },
      terraceFlat: { kind: LAYER_KIND.TILEMAP, tilemap: 'terraceFlat', zIndex: 0.45 },
      // The garden's layer, and its twin without maps for R (one of the two is shown).
      garden: { kind: LAYER_KIND.TILEMAP, tilemap: 'garden', zIndex: 0.5 },
      gardenFlat: { kind: LAYER_KIND.TILEMAP, tilemap: 'gardenFlat', zIndex: 0.5 },
      // F's floors over the whole world, each with its twin without maps. A tiling or static layer names its maps beside
      // its texture, with the keys and forms of a tilemap's assets entry.
      sidewalk: {
        kind: LAYER_KIND.TILING,
        texture: 'sidewalk',
        zIndex: 0.3,
        ...(MAPS ? { heightMap: { png: ASSETS + 'sidewalk_height.png', maxHeight: SIDEWALK_MAX_HEIGHT } } : {}),
      },
      sidewalkFlat: { kind: LAYER_KIND.TILING, texture: 'sidewalk', zIndex: 0.3 },
      plaza: { kind: LAYER_KIND.STATIC, texture: 'plaza', zIndex: 0.35, ...(MAPS ? { normalMap: ASSETS + 'plaza_n.png' } : {}) },
      plazaFlat: { kind: LAYER_KIND.STATIC, texture: 'plaza', zIndex: 0.35 },
    },
    lighting: {
      enabled: true,
      resolution: LIGHT_RESOLUTION,
      baseAmbient: 0.05,
      sun: {
        enabled: true,
        dayCycle: { enabled: false }, // the hour only moves with N
        night: { intensity: 0.1, color: 0x4a6cff, from: 0.4, to: 0.1 }, // a blue night, so the floors are not black
      },
    },
  };

  static assets = {
    tilemaps: {
      // The terrace made by an artist: a normal map, RGB normals, a twin of the tileset (the same tiles in the same places).
      terrace: { json: ASSETS + 'terrace.json', png: ASSETS + 'terrace.png', ...(MAPS ? { normalMap: ASSETS + 'terrace_n.png' } : {}) },
      // Made by the engine: the same relief as greyscale heights; the engine derives the normals inside each tile.
      terraceHeights: {
        json: ASSETS + 'terrace.json',
        png: ASSETS + 'terrace.png',
        ...(MAPS ? { heightMap: { png: ASSETS + 'terrace_height.png', maxHeight: TERRACE_MAX_HEIGHT } } : {}),
      },
      // Made in the browser: heights from the tileset's pixels, a blob: URL made as the page loaded the scene
      // (terraceBrowserHeights.js), named as a heightMap like a shipped one.
      terraceBrowser: {
        json: ASSETS + 'terrace.json',
        png: ASSETS + 'terrace.png',
        ...(MAPS ? { heightMap: { png: TERRACE_BROWSER_HEIGHTS, maxHeight: TERRACE_BROWSER_MAX_HEIGHT } } : {}),
      },
      // A height map: greyscale, white 4 px above the floor; the engine derives the normals inside each tile.
      garden: {
        json: ASSETS + 'garden.json',
        png: PREDATOR_TILESET,
        ...(MAPS ? { heightMap: { png: ASSETS + 'garden_height.png', maxHeight: 4 } } : {}),
      },
      // The same two without maps: what R (and the terrace's fourth way) shows, the floors lit flat.
      terraceFlat: { json: ASSETS + 'terrace.json', png: ASSETS + 'terrace.png' },
      gardenFlat: { json: ASSETS + 'garden.json', png: PREDATOR_TILESET },
    },
    // The sidewalk's repeating picture and the plaza's, which their layers name as texture.
    textures: {
      sidewalk: ASSETS + 'sidewalk.png',
      plaza: ASSETS + 'plaza.png',
    },
    spritesheets: {
      civil7: {
        json: '/demos/img/civil1.json',
        png: '/demos/img/civil7.png',
        heightMap: '/demos/img/civil7_h.png',
        normalMap: '/demos/img/civil7_n.png',
        excludeAnimations: LPC_UNUSED,
      },
    },
  };

  static entities = [[Watchman, 1]];

  static sharedResources = [[StreetGrain, StreetGrain.schema]];

  panel = null;
  relief = START_RELIEF;
  // The terrace's way (TERRACE_WAYS) and the floor shown (FLOORS), by index.
  way = START_WAY;
  floor = START_FLOOR;
  night = START_HOUR >= 20 || START_HOUR < 6;
  zoneShown = -1;
  nextReadout = 0;
  // Where cameraTo() put the view, and how far ?pan's sway has gone (world px).
  viewX = 0;
  viewY = 0;
  swayed = 0;

  create() {
    // With the day cycle off, the hour sets the sun's light and colour once, here and on N.
    Sun.setTimeOfDay(START_HOUR);
    Camera.setFree(true, { panSpeed: 10 });
    if (START_ZONE >= 1 && START_ZONE <= 3) this.lookAtZone(START_ZONE - 1);
    else this.lookAtWhole();

    this.panel = new FloorPanel(
      'FLOOR RELIEF · DX-FLOORNORMALS',
      'Mouse: the watchman follows it and aims there; hold the left button: he stands and aims. WASD pan, wheel zoom.',
      [
        { key: 'r', label: 'Relief', title: 'The same floors without their maps: lit flat', press: () => this.setRelief(!this.relief) },
        {
          key: 'm',
          label: 'Terrace',
          title: "The terrace's relief: an artist's normalMap, a heightMap the engine reads, heights the page makes, none",
          press: () => this.nextWay(),
        },
        { key: 'f', label: 'Floor', title: 'Three zones, a tiling picture over the world, one big picture', press: () => this.nextFloor() },
        { key: 'n', label: 'Hour', title: 'Sun.setTimeOfDay: the low sun lights the relief too', press: () => this.toggleHour() },
        { key: '1', label: 'Street', title: 'A closer look at the street', press: () => this.lookAtZone(0) },
        { key: '2', label: 'Terrace', title: 'A closer look at the terrace', press: () => this.lookAtZone(1) },
        { key: '3', label: 'Garden', title: 'A closer look at the garden', press: () => this.lookAtZone(2) },
        { key: '0', label: 'All', title: 'The three floors', press: () => this.lookAtWhole() },
        { key: 'h', label: 'Hide', title: 'Hides this panel (H shows it again)', press: () => this.panel.toggle() },
      ],
    );
    Layer.get('street').updateTexture('grain', fillGrain(StreetGrain.grain));
    this.setRelief(this.relief);
    this.showStates();
  }

  createNewGame() {
    Watchman.spawn({ x: WORLD_W * 0.5, y: WORLD_H * 0.62 });
  }

  onKeyDown(key) {
    // Act once per press, not on the keyboard's repeats.
    const k = String(key).toLowerCase();
    const fresh = this.keyboard[key] !== true;
    super.onKeyDown(key);
    if (!fresh) return;
    if (k === 'r') this.setRelief(!this.relief);
    else if (k === 'm') this.nextWay();
    else if (k === 'f') this.nextFloor();
    else if (k === 'n') this.toggleHour();
    else if (k === '1' || k === '2' || k === '3') this.lookAtZone(Number(k) - 1);
    else if (k === '0') this.lookAtWhole();
    else if (k === 'h') this.panel?.toggle();
  }

  update(dtRatio) {
    if (PAN > 0) this.sway(dtRatio || 1);
    const now = performance.now();
    if (now < this.nextReadout) return;
    this.nextReadout = now + 250;
    this.showBeamZone();
    this.showReadout();
  }

  async destroy() {
    this.panel?.remove();
    this.panel = null;
    await super.destroy();
  }

  /**
   * Relief on: the floors that bring maps are shown and the street's normalFragment writes its normals. Off: the twins
   * without maps are shown instead and the normalFragment writes none, so every floor is lit as a flat one is.
   */
  setRelief(on) {
    // With ?maps=0 there is no relief to show, and the twins are the same floors.
    this.relief = MAPS && on;
    this.showFloors();
  }

  /** M: the terrace's next way to its relief. */
  nextWay() {
    this.way = (this.way + 1) % TERRACE_WAYS.length;
    this.showFloors();
  }

  /** F: the next floor (the zones, the sidewalk, the plaza). */
  nextFloor() {
    this.floor = (this.floor + 1) % FLOORS.length;
    this.showFloors();
  }

  /** Each layer shown or hidden for the floor, the terrace's way and R; the panel says so. */
  showFloors() {
    const relief = this.relief;
    const floor = FLOORS[this.floor];
    const zones = floor.key === 'zones';
    const terrace = relief ? TERRACE_WAYS[this.way].layer : 'terraceFlat';
    for (const way of TERRACE_WAYS) Layer.get(way.layer).visible = zones && way.layer === terrace;
    Layer.get('street').visible = zones;
    Layer.get('street').setUniform('uRelief', relief ? 1 : 0);
    Layer.get('garden').visible = zones && relief;
    Layer.get('gardenFlat').visible = zones && !relief;
    for (const f of FLOORS) {
      if (f.key === 'zones') continue;
      Layer.get(f.relief).visible = f === floor && relief;
      Layer.get(f.flat).visible = f === floor && !relief;
    }
    // The floor's lines in the panel again, whatever the beam is on.
    this.zoneShown = -1;
    this.showBeamZone();
    this.showStates();
  }

  toggleHour() {
    this.night = !this.night;
    Sun.setTimeOfDay(this.night ? NIGHT_HOUR : LOW_SUN_HOUR);
    this.showStates();
  }

  /** The whole world in view. */
  lookAtWhole() {
    const zoom = Math.min(innerWidth / WORLD_W, innerHeight / WORLD_H);
    this.cameraTo(WORLD_W * 0.5, WORLD_H * 0.5, zoom);
  }

  /** Close on one floor's middle. */
  lookAtZone(i) {
    this.cameraTo(ZONE_W * (i + 0.5), WORLD_H * 0.5, CLOSE_ZOOM);
  }

  cameraTo(x, y, zoom) {
    this.viewX = x;
    this.viewY = y;
    Camera.setFreeTarget(x, y);
    Camera.centerOn(x, y);
    Camera.setZoom(zoom);
  }

  /** ?pan: the view goes PAN_REACH px right and left of where it was put, and back, at PAN world px a second. */
  sway(dtRatio) {
    this.swayed += (PAN / 60) * dtRatio;
    const t = (this.swayed + PAN_REACH) % (PAN_REACH * 4); // starts at 0 offset, going right
    const offset = t < PAN_REACH * 2 ? t - PAN_REACH : PAN_REACH * 3 - t;
    Camera.setFreeTarget(this.viewX + offset, this.viewY);
    Camera.centerOn(this.viewX + offset, this.viewY);
  }

  /**
   * The panel names the floor under the beam, where the flashlight's axis meets the floor, and its line of config: in
   * the zones the zone's (the terrace's way's), else the floor's over the world.
   */
  showBeamZone() {
    if (this.panel === null) return;
    const floor = FLOORS[this.floor];
    if (floor.key !== 'zones') {
      if (this.zoneShown !== -2) this.panel.showZone(floor);
      this.zoneShown = -2;
      return;
    }
    const active = Watchman.getAllActive();
    if (active.length === 0) return;
    const watchman = GameObject.get(active[0]);
    const light = watchman.lightEmitter;
    const reach = light.tilt > 0.01 ? light.elevation / Math.tan(light.tilt) : 0;
    const hitX = watchman.x + light.offsetX + Math.cos(light.direction) * reach;
    const zone = zoneAt(hitX);
    if (zone === this.zoneShown) return;
    this.zoneShown = zone;
    this.panel.showZone(ZONES[zone].key === 'terrace' ? TERRACE_WAYS[this.way] : ZONES[zone]);
  }

  showStates() {
    if (this.panel === null) return;
    this.panel.show('r', !MAPS ? 'none (?maps=0)' : this.relief ? 'on' : 'off (flat)');
    this.panel.show('m', TERRACE_WAYS[this.way].label);
    this.panel.show('f', FLOORS[this.floor].label);
    this.panel.show('n', this.night ? `night ${NIGHT_HOUR}:00` : `low sun ${LOW_SUN_HOUR}:00`);
  }

  showReadout() {
    const zoom = Camera.zoom || 1;
    const texel = 1 / (zoom * LIGHT_RESOLUTION);
    const reliefAtZoom = texel <= 2 ? 'whole' : texel >= 4 ? 'gone: zoom in' : 'fading';
    const ms = this.readWorkerStepMs();
    this.panel.readout.textContent =
      `zoom ${zoom.toFixed(2)}: a light texel is ${texel.toFixed(2)} world px, relief ${reliefAtZoom} (whole to 2, gone at 4)\n` +
      `renderer ${ms.renderer.toFixed(2)} ms   pre-render ${ms.preRender.toFixed(2)} ms   logic ${ms.logic.toFixed(2)} ms`;
  }
}
