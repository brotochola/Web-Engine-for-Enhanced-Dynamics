// isometricPrismScene.js – isometric pictures that cast and take light as the solids they show, with no numbers typed by
// hand: each building's spritesheet entry says `isometricPrism: true`, and when the atlas is built the engine reads each
// frame's outline (where its walls meet the floor, how tall they stand, where the roof's back edge is) and makes a footprint,
// a height map and a normal map from it (DX-PRISM). From there a building is lit and casts as a 3D render with maps does.
//
// The buildings, left to right:
//   - a corner house drawn in true isometric (30° lines: floorScaleY 0.577), with a balcony, an awning and a bay window
//     that jut out of its walls;
//   - a brick building drawn in 2:1 pixel isometric (floorScaleY 0.5), with a cornice wider than its walls and two awnings;
//   - the light bench's barn, its frame turned 45° (granero_4), its picture alone: inferred like the other two;
//   - the same barn frame with the height and normal maps its 3D render made: what the inferred one is checked against.
// Each picture says the camera it was drawn for (its json's meta.artCamera); the scene's camera is the barn's unless
// ?camera= picks another, and the engine fits the others' floors and heights to it.
//
// What the inference reads and what it cannot (the guide's isometricPrism): what juts out past the walls (eaves, cornices,
// awnings) is drawn and lit but not cast as wall; a pitched roof is cut flat at the eaves (the barn shows it next to its
// render); an L-shaped plan keeps the wing its front edge draws.
//
// Each building's collider is the footprint its picture shows (collider.fitToFootprint(), DX-FOOTCOLLIDER): the white
// walkers wander between them and stop at the drawn walls (the debug UI's physics view draws the polygons over the pictures).
//
// Controls:
//   drag              a building or a street lamp: move it on the floor
//   wheel / right drag  zoom / pan
//   H                 hide the panel
// The panel (isometricPrismPanel.js, main thread) has the sun's direction, height and strength, the lamps' strength, and
// the debug UI's 3D world (the inferred plans as solids).
//
// Knobs (query parameters of the page):
//   ?camera=barn|iso|pixel   the scene's camera: the barn's art camera (default), true isometric, or 2:1 pixel isometric
//   ?sunShading=painted   the engine's default sun shading (painted light kept), not this demo's whole shading by normals
//   ?tour=1          the sun turns by itself (films)
//   ?plans=1         start with the 3D world's solids drawn (the inferred plans)
//   ?walkers=0       no walkers (default 10)
//   ?concave=1       each building's collider is its exact plan in convex pieces (fitToFootprint({ concave: true })),
//                    not one convex polygon: the corner house's bays
//   ?sunAngle=215 ?sunHeight=40 ?sunStrength=1   the sun to start with
//   ?backend=webgpu

import { BENCH_ASSETS, benchSheetSpec } from '../lightBenchScene/benchAssets.js';

const { Scene, GameObject, SpriteRenderer, ShadowCaster, LightEmitter, Collider, RigidBody, Transform, Camera, Sun, Keyboard, Mouse, LAYER_KIND, enums } = WEED;
const { ShapeType } = enums;

const param = (name) => WEED.params?.get(name) ?? null;

/** A number from the page's address, or `fallback` when it is not one; clamped to [lo, hi]. */
function numberParam(name, fallback, lo, hi) {
  const raw = param(name);
  const v = Number(raw ?? '');
  return raw !== null && raw !== '' && Number.isFinite(v) ? clamp(v, lo, hi) : fallback;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// ---------------------------------------------------------------------------------------------------------------------
// The cameras the pictures were drawn for
// ---------------------------------------------------------------------------------------------------------------------

/** floorScaleY: how tall the floor is drawn against its width; heightScaleY: screen px a px of height rises. */
export const CAMERAS = {
  // The light bench's renders (the barn) and the LPC art.
  barn: { floorScaleY: 0.7364193217154872, heightScaleY: 0.7516549042792687 },
  // True isometric: the camera 35.26° above the floor, floor lines at 30° on the screen (the corner house).
  iso: { floorScaleY: Math.sqrt(1 / 3), heightScaleY: Math.sqrt(2 / 3) },
  // 2:1 pixel isometric: the camera 30° above the floor, floor lines two px across for one down (the brick building).
  pixel: { floorScaleY: 0.5, heightScaleY: Math.sqrt(3) / 2 },
};
const CAMERA = CAMERAS[param('camera')] ?? CAMERAS.barn;

// ---------------------------------------------------------------------------------------------------------------------
// The buildings
// ---------------------------------------------------------------------------------------------------------------------

const ASSET_DIR = '/demos/isometricPrismScene/assets/';
/** The barn frame turned 45°: the bench sheet's 32 renders start at 90° and go counter-clockwise, 11.25° a frame. */
const BARN_FRAME = 'granero_4';

/**
 * Each building: its sheet and animation, the anchor it is drawn on (for the inferred ones, its json's pivot: the centre of
 * the plan the engine reads, so the y-sort and a drag work from the middle of the building), where it stands, and what the
 * panel calls it.
 */
export const BUILDINGS = [
  { sheet: 'cornerHouse', animation: 'cornerHouse', anchorX: 0.519, anchorY: 0.8848, x: 580, label: 'Corner house: true isometric, inferred' },
  { sheet: 'brickBuilding', animation: 'brickBuilding', anchorX: 0.4976, anchorY: 0.8738, x: 950, label: 'Brick building: 2:1 isometric, inferred' },
  { sheet: 'barn45', animation: 'barn45', anchorX: BENCH_ASSETS.granero.anchorX, anchorY: BENCH_ASSETS.granero.anchorY, x: 1380,
    label: 'Barn at 45°: its picture alone, inferred' },
  { sheet: 'granero', animation: BARN_FRAME, anchorX: BENCH_ASSETS.granero.anchorX, anchorY: BENCH_ASSETS.granero.anchorY, x: 1850,
    label: 'The same barn with its 3D render\'s maps' },
];
const BUILDING_Y = 760;

/** The bench barn's sheet with its maps, the 45° frame alone in the atlas. */
function renderedBarnSheet() {
  const spec = benchSheetSpec('granero');
  spec.excludeAnimations = Array.from({ length: 32 }, (_, i) => `granero_${i}`).filter((name) => name !== BARN_FRAME);
  return spec;
}

/** An isometric picture: the engine infers its prism (its json says the camera it was drawn for). */
const isometricSheet = (name) => ({ json: `${ASSET_DIR}${name}.json`, png: `${ASSET_DIR}${name}.png`, isometricPrism: true });

// What the scene's main thread tells an entity (GameObject.sendFast): [MSG_MOVE, x, y] puts it there.
const MSG_MOVE = 1;

/**
 * A building: its picture, and the solid the engine made for it. Nothing here says how it casts: a sheet with maps and a
 * footprint (inferred, or a render's) casts its solid by default.
 */
export class Building extends GameObject {
  static components = [SpriteRenderer, ShadowCaster, Collider, RigidBody];

  onSpawned({ building = 0 } = {}) {
    const b = BUILDINGS[building];
    this.setSpritesheet(b.sheet);
    this.spriteRenderer.anchorX = b.anchorX;
    this.spriteRenderer.anchorY = b.anchorY;
    this.setAnimation(b.animation);
    // Its walls stop bodies where the picture draws them: the polygon it stands on, read from the picture.
    this.rigidBody.static = 1;
    this.collider.fitToFootprint({ concave: CONCAVE });
  }

  onMessage(data) {
    if (data[0] === MSG_MOVE) this.setPosition(data[1], data[2]);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Walkers: something that bumps into the buildings' colliders
// ---------------------------------------------------------------------------------------------------------------------

/** ?concave=1: the buildings' exact plans, in convex pieces of the fixture pool. */
const CONCAVE = param('concave') === '1';
const WALKERS = Math.round(numberParam('walkers', 10, 0, 100));
const WALKER_RADIUS = 9;
const WALKER_SPEED = 110;
/** Where a walker picks its next goal: the street around the row of buildings. */
const WALK_AREA = { x0: 320, x1: 2180, y0: 420, y1: 1100 };

/** A white ball that walks to a goal on the street and picks another every few seconds, around whatever stands between. */
export class Walker extends GameObject {
  static components = [SpriteRenderer, Collider, RigidBody];

  _seed = 1;
  _goalX = 0;
  _goalY = 0;
  _left = 0;

  onSpawned() {
    this.setSprite('_whiteCircle');
    this.setDisplaySize(WALKER_RADIUS * 2, WALKER_RADIUS * 2);
    this.collider.shapeType = ShapeType.Circle;
    this.collider.radius = WALKER_RADIUS;
    this.rigidBody.fixedRotation = 1;
    this._seed = this.index * 7919 + 17;
    this._left = 0;
  }

  /** A number in [0, 1) of this walker's own sequence. */
  _random() {
    this._seed = (this._seed * 1103515245 + 12345) % 2147483648;
    return this._seed / 2147483648;
  }

  tick(dtRatio) {
    this._left -= dtRatio / 60;
    if (this._left <= 0) {
      this._goalX = WALK_AREA.x0 + this._random() * (WALK_AREA.x1 - WALK_AREA.x0);
      this._goalY = WALK_AREA.y0 + this._random() * (WALK_AREA.y1 - WALK_AREA.y0);
      this._left = 3 + this._random() * 4;
    }
    const dx = this._goalX - Transform.x[this.index];
    const dy = this._goalY - Transform.y[this.index];
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < 4) this.setVelocity(0, 0);
    else this.setVelocity((dx / d) * WALKER_SPEED, (dy / d) * WALKER_SPEED);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Street lamps
// ---------------------------------------------------------------------------------------------------------------------

/** demos/img/tallLight.png's bulb: this many screen px above the post's foot. */
const POST_BULB_DRAWN = 110;
/** The lamp's light at that bulb: px of height, the drawn height over the scene's heightScaleY. */
export const POST_LIGHT_HEIGHT = POST_BULB_DRAWN / CAMERA.heightScaleY;
const LAMP_COLOR = 0xffc987;
const LAMP_REACH = 700;
export const LAMP_BRIGHTNESS = 2.2;

/** A street lamp (predatorScene's tall light): its light at the drawn bulb, casting the buildings' shadows. */
export class StreetLamp extends GameObject {
  static components = [Collider, SpriteRenderer, LightEmitter, ShadowCaster];

  onSpawned() {
    this.setSprite('tallLight');
    this.setAnchor(0.5, 0.9);
    this.collider.shapeType = ShapeType.Circle;
    this.collider.radius = 8;
    const light = this.lightEmitter;
    light.color = LAMP_COLOR;
    light.brightness = LAMP_BRIGHTNESS;
    light.radius = LAMP_REACH;
    light.castShadows = 1;
    light.elevation = POST_LIGHT_HEIGHT;
    light.glowOffsetY = -POST_BULB_DRAWN; // the halo on the drawn bulb
    light.glow = 0.3;
    // The post is round: other lights cast it as the solid its picture implies.
    this.shadowCaster.setLathe();
  }

  onMessage(data) {
    if (data[0] === MSG_MOVE) this.setPosition(data[1], data[2]);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The scene
// ---------------------------------------------------------------------------------------------------------------------

// Grass all round the row, so the camera (which keeps its view inside the world) can frame it left of the panel.
const WORLD_WIDTH = 2700;
const WORLD_HEIGHT = 1400;
/** The row of buildings from the left edge of the first to the right edge of the last (world px), framed at the start. */
const ROW_SPAN = [380, 2120];
/** The panel's width on the canvas, with its margin: the first view leaves it free. */
const PANEL_WIDTH = 300;
const LAMP_SPOTS = [[770, 880], [1615, 660]];
/** A building is grabbed within this many world px of its anchor, a lamp along its post. */
const GRAB_BUILDING = 90;
const GRAB_LAMP = 16;
const TOUR = param('tour') === '1';
/** The sun's turn on the tour, degrees a second. */
const TOUR_SUN_RATE = 20;

/** The sun the panel starts with, in the panel's degrees (Sun takes radians: sunInRadians). */
const START_SUN = {
  angle: numberParam('sunAngle', 215, 0, 359),
  elevation: numberParam('sunHeight', 40, 2, 90),
  intensity: numberParam('sunStrength', 1, 0, 2),
};

/** The panel's sun (its direction and height in degrees) as Sun takes it: radians. */
function sunInRadians(sun) {
  return { ...sun, angle: (sun.angle * Math.PI) / 180, elevation: (sun.elevation * Math.PI) / 180 };
}

/**
 * How much the sun shades a wall by the normal the engine inferred for it. The engine's default (?sunShading=painted)
 * keeps painted light: only what turns well away from the sun darkens, by a tenth at most. This demo is about those
 * normals, so by default each wall takes the sun by where it faces, whole.
 */
const SUN_SHADING = param('sunShading') === 'painted' ? undefined : { sun: { strength: 1, subtract: 0 } };

export class IsometricPrismScene extends Scene {
  static config = {
    worldWidth: WORLD_WIDTH,
    worldHeight: WORLD_HEIGHT,
    logic: { numberOfLogicWorkers: 1 },
    // Seen from above: nothing falls. The buildings' colliders are their footprints, the walkers stop at them.
    physics: { gravity: { x: 0, y: 0 }, maxFixturePoolSize: CONCAVE ? 32 : 0 },
    particle: { maxParticlesPerThread: 0, decals: false },
    // The y-sort puts a lamp in front of or behind a building.
    renderer: { backend: param('backend') === 'webgpu' ? 'webgpu' : 'webgl', ySort: true },
    camera: { floorScaleY: CAMERA.floorScaleY, heightScaleY: CAMERA.heightScaleY },
    // The light bench's grass: a floor with some texture, so shading and shadow edges read.
    layers: { ground: { kind: LAYER_KIND.TILING, texture: 'grass', tileScale: 1, parallax: 1, zIndex: 0 } },
    lighting: {
      enabled: true,
      baseAmbient: 0.18,
      shadows: true,
      maxLights: 8,
      maxShadowCastingLights: LAMP_SPOTS.length,
      resolution: 1,
      shadowResolution: 1,
      // The panel drives the sun: no day cycle moves it.
      sun: { enabled: true, ...sunInRadians(START_SUN), dayCycle: { enabled: false }, shadowAlpha: 0.7 },
      ...(SUN_SHADING ? { normalShading: SUN_SHADING } : {}),
    },
  };

  static entities = [
    [Building, BUILDINGS.length],
    [StreetLamp, LAMP_SPOTS.length],
    [Walker, Math.max(1, WALKERS)],
  ];

  static assets = {
    spritesheets: {
      cornerHouse: isometricSheet('cornerHouse'),
      brickBuilding: isometricSheet('brickBuilding'),
      barn45: isometricSheet('barn45'),
      granero: renderedBarnSheet(),
    },
    textures: { tallLight: '/demos/img/tallLight.png', grass: '/demos/lightBenchScene/assets/pasto.png' },
  };

  /** Everything the mouse can move: { kind: 'building' | 'lamp', index, x, y }. */
  _things = [];
  /** What the mouse holds: { thing, offsetX, offsetY } or null. */
  _drag = null;
  _pan = null;
  _panel = null;
  _sun = { ...START_SUN };
  _lampBrightness = LAMP_BRIGHTNESS;

  async create() {
    // The whole row of buildings in the first view, left of the panel.
    const freeWidth = Math.max(200, Camera.canvasWidth - PANEL_WIDTH);
    const zoom = clamp(Math.min(freeWidth / (ROW_SPAN[1] - ROW_SPAN[0]), Camera.canvasHeight / 760), 0.3, 2);
    Camera.setZoom(zoom);
    Camera.centerOn((ROW_SPAN[0] + ROW_SPAN[1]) / 2 + PANEL_WIDTH / 2 / zoom, BUILDING_Y - 140);
    this._applySun();
    // The panel is DOM: main thread only, so it is loaded here rather than imported by the workers.
    const { buildPrismPanel } = await import('./isometricPrismPanel.js');
    const plans = param('plans') === '1';
    this._panel = buildPrismPanel({
      buildings: BUILDINGS.map((b) => b.label),
      sun: this._sun,
      lampBrightness: this._lampBrightness,
      camera: CAMERAS[param('camera')] ? param('camera') : 'barn',
      plans,
      onSun: (changes) => {
        Object.assign(this._sun, changes);
        this._applySun();
      },
      onLamps: (brightness) => this._setLampBrightness(brightness),
      onPlans: (on) => this.debugFlags?.showWorld3d(on ? 'solids' : false),
      onCamera: (name) => this._reloadWith({ camera: name }),
    });
    if (plans) this.debugFlags?.showWorld3d('solids');
  }

  createNewGame() {
    BUILDINGS.forEach((b, building) => {
      const spawned = Building.spawn({ x: b.x, y: BUILDING_Y, building });
      if (spawned) this._things.push({ kind: 'building', index: spawned.index, x: b.x, y: BUILDING_Y });
    });
    for (const [x, y] of LAMP_SPOTS) {
      const spawned = StreetLamp.spawn({ x, y });
      if (spawned) this._things.push({ kind: 'lamp', index: spawned.index, x, y });
    }
    for (let k = 0; k < WALKERS; k++) Walker.spawn({ x: WALK_AREA.x0 + ((k * 397) % (WALK_AREA.x1 - WALK_AREA.x0)), y: WALK_AREA.y1 - 40 });
  }

  update(dtRatio, deltaTimeMs) {
    if (Keyboard.isPressed('h')) this._panel?.toggle();
    if (TOUR) {
      this._sun.angle = (this._sun.angle + (deltaTimeMs / 1000) * TOUR_SUN_RATE) % 360;
      this._applySun();
      this._panel?.showSunAngle(this._sun.angle);
    }
    this._mouse();
  }

  async destroy() {
    this.debugFlags?.showWorld3d(false);
    this._panel?.remove();
    this._panel = null;
    await super.destroy();
  }

  // -------------------------------------------------------------------------------------------------------------------

  _applySun() {
    const sun = sunInRadians(this._sun);
    Sun.angle = sun.angle;
    Sun.elevation = sun.elevation;
    Sun.intensity = sun.intensity;
  }

  _setLampBrightness(brightness) {
    this._lampBrightness = brightness;
    for (const thing of this._things) if (thing.kind === 'lamp') LightEmitter.brightness[thing.index] = brightness;
  }

  /** The page again with these knobs, and the sun as the panel has it now. */
  _reloadWith(changes) {
    const p = new URLSearchParams(location.search);
    const sun = { sunAngle: Math.round(this._sun.angle), sunHeight: this._sun.elevation, sunStrength: this._sun.intensity };
    for (const [k, v] of Object.entries({ ...sun, ...changes })) p.set(k, String(v));
    location.search = p.toString();
  }

  /** Left drag moves a building or a lamp; right drag pans; the wheel zooms about the cursor. */
  _mouse() {
    const mx = Mouse.x;
    const my = Mouse.y;
    if (Mouse.isButton0Pressed) {
      const hit = pickThing(this._things, mx, my);
      this._drag = hit ? { thing: hit, offsetX: hit.x - mx, offsetY: hit.y - my } : null;
    }
    const drag = this._drag;
    if (drag !== null) {
      if (!Mouse.isButton0Down) {
        this._drag = null;
      } else {
        const x = clamp(mx + drag.offsetX, 0, WORLD_WIDTH);
        const y = clamp(my + drag.offsetY, 0, WORLD_HEIGHT);
        if (drag.thing.x !== x || drag.thing.y !== y) {
          drag.thing.x = x;
          drag.thing.y = y;
          GameObject.sendFast([MSG_MOVE, x, y], drag.thing.index);
        }
      }
    }
    if (Mouse.isButton2Down) {
      const px = Mouse.canvasXAt(0);
      const py = Mouse.canvasYAt(0);
      if (this._pan !== null) {
        const zoom = Camera.zoom || 1;
        Camera.centerOn(Camera.centerX - (px - this._pan.x) / zoom, Camera.centerY - (py - this._pan.y) / zoom);
      }
      this._pan = { x: px, y: py };
    } else {
      this._pan = null;
    }
    const wheel = Mouse.wheel;
    if (wheel !== 0) {
      const z0 = Camera.zoom || 1;
      const z1 = clamp(z0 * Math.exp(-wheel * 0.0015), 0.25, 4);
      const cx = Camera.centerX;
      const cy = Camera.centerY;
      Camera.setZoom(z1);
      Camera.centerOn(mx + ((cx - mx) * z0) / z1, my + ((cy - my) * z0) / z1);
    }
  }
}

/**
 * The thing under the point (px, py), or null: a lamp anywhere along its drawn post (from its foot up to the bulb), a
 * building near its anchor (the middle of its plan); the nearest wins.
 * @param {{ kind: 'building' | 'lamp', x: number, y: number }[]} things
 */
export function pickThing(things, px, py) {
  let best = null;
  let bestDistance = Infinity;
  for (const thing of things) {
    const lamp = thing.kind === 'lamp';
    const nearestY = lamp ? clamp(py, thing.y - POST_BULB_DRAWN, thing.y) : thing.y;
    const dx = px - thing.x;
    const dy = py - nearestY;
    const distance = Math.sqrt(dx * dx + dy * dy);
    if (distance <= (lamp ? GRAB_LAMP : GRAB_BUILDING) && distance < bestDistance) {
      best = thing;
      bestDistance = distance;
    }
  }
  return best;
}
