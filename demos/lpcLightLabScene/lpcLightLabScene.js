// lpcLightLabScene.js – a test bench for an .lpc character's light and shadows: one character you move in three
// dimensions, street lamps and hanging lights you drag around, two trees that cast their round volume, and the sun.
//
// What it is for: looking at how the engine lights a character of layers (its .lpc normal map under each light), how
// every light casts it (each light casts the side of the character that faces it: DX-LPCFACING), and how its shadows
// leave the floor when it flies (Transform.z: the shadow stays on the floor, the light comes from its height). The trees
// cast lathes (shadowCaster.setLathe: the round volume their picture implies, cut by the leaves' alpha), so the
// character can walk into a 3D shadow, and the posts cast full lathes.
//
// Controls:
//   WASD / arrows     walk on the floor (the character faces where it walks: facingFrom 'velocity')
//   R / F             rise / sink (Transform.z, px of height above the floor; it stays up there)
//   Space             jump (the scene's own gravity pulls it back down)
//   drag              a lamp, a hanging light, a tree or the character: move it on the floor
//   wheel / right drag  zoom / pan
//   H                 hide the panel
// The panel (lpcLightLabPanel.js, main thread) has the character's action and height, the sun's direction, height and
// strength, the lamps (add, remove, and the selected one's height, brightness, reach, colour and shadows), the ambient
// light, and the debug UI's 3D world as wireframes (the cards, lathes and light stems the engine builds).
//
// Knobs (query parameters of the page):
//   ?char=w04       which of demos/img/lpc's 47 characters (default m01); the panel's list reloads with it
//   ?trees=0        no trees
//   ?tour=1         the scene plays by itself (films, and a look without the keys): the character walks a circle round
//                   the lamps, rising off the floor and coming back down, and the sun turns
//   ?wireframes=1   start with the 3D world drawn as wireframes
//   ?ambient=0.12   lighting.baseAmbient, which applies when the scene loads: the panel's slider reloads with it
//   ?sun=0 ?sunAngle=215 ?sunHeight=45 ?sunStrength=1   the sun to start with (a reload keeps the panel's)
//   ?backend=webgpu

import { BENCH_ASSETS, benchSheetSpec } from '../lightBenchScene/benchAssets.js';

const { Scene, GameObject, LpcAnimComponent, SpriteRenderer, LightEmitter, ShadowCaster, Collider, Transform } = WEED;
const { Keyboard, Mouse, Camera, Sun, LAYER_KIND, AdobeAnimRegistry, enums } = WEED;
const { ShapeType } = enums;

const param = (name) => WEED.params?.get(name) ?? null;

// ---------------------------------------------------------------------------------------------------------------------
// The world
// ---------------------------------------------------------------------------------------------------------------------

const WORLD_WIDTH = 1600;
const WORLD_HEIGHT = 1200;
/** Each world pixel drawn 2 × 2: the 64-px LPC frames read well. */
const PIXEL_ZOOM = 2;
// LPC art's camera (as LPC Blast's and the light bench's): the floor drawn this tall against its width, and a px of
// height drawn this many px up the screen. The trees' renders were made with the same camera.
const ART_FLOOR_SCALE_Y = 0.7364193217154872;
const ART_HEIGHT_SCALE_Y = 0.7516549042792687;
const CENTER_X = WORLD_WIDTH / 2;
const CENTER_Y = WORLD_HEIGHT / 2;

/** A number from the page's address, or `fallback` when it is not one. */
const numberParam = (name, fallback) => {
  const v = Number(param(name) ?? '');
  return param(name) !== null && param(name) !== '' && Number.isFinite(v) ? v : fallback;
};
const AMBIENT = clamp(numberParam('ambient', 0.12), 0, 1);
/** The sun the panel starts with, in the panel's degrees (Sun takes radians: sunInRadians). */
const START_SUN = {
  enabled: param('sun') !== '0',
  angle: clamp(numberParam('sunAngle', 215), 0, 359),
  elevation: clamp(numberParam('sunHeight', 45), 2, 90),
  intensity: clamp(numberParam('sunStrength', 1), 0, 2),
};

/** The panel's sun (its direction and height in degrees) as Sun takes it: radians. */
function sunInRadians(sun) {
  return { ...sun, angle: (sun.angle * Math.PI) / 180, elevation: (sun.elevation * Math.PI) / 180 };
}

// ---------------------------------------------------------------------------------------------------------------------
// The character
// ---------------------------------------------------------------------------------------------------------------------

/** ?char=: a file name of demos/img/lpc (letters, digits and dashes), m01 by default. */
const CHARACTER = /^[a-z0-9-]+$/.test(param('char') ?? '') ? param('char') : 'm01';
/** Floor px a second it walks. */
const WALK_SPEED = 90;
/** Px of height a second R and F raise and lower it. */
const CLIMB_SPEED = 120;
/** The highest it goes (px of height). */
const MAX_HEIGHT = 400;
/** A jump's start speed (px of height a second, up) and the gravity that brings it back (px of height a second²). */
const JUMP_SPEED = 300;
const GRAVITY = 1100;
/** The panel's "walk when it moves, idle when it stands" in place of one action played over and over. */
export const AUTO_ACTION = -1;

/** ?tour=1: the character walks a circle of this radius (floor px) round the middle, this many radians a second. */
const TOUR = param('tour') === '1';
const TOUR_RADIUS = 150;
const TOUR_TURN_RATE = 0.45;
/** Half of each of its rise-and-fall cycles (this many radians a second) it is in the air, up to this height. */
const TOUR_FLY_RATE = 0.9;
const TOUR_HEIGHT = 140;
/** The sun's turn on the tour, degrees a second. */
const TOUR_SUN_RATE = 18;

// What the scene's main thread tells an entity (GameObject.sendFast): the message's first number says which.
const MSG_MOVE = 1; // [MSG_MOVE, x, y]: stand there
const MSG_SET_HEIGHT = 2; // [MSG_SET_HEIGHT, z]: the character's height above the floor
const MSG_JUMP = 3; // [MSG_JUMP]
const MSG_PLAY = 4; // [MSG_PLAY, index into the character's actions, or AUTO_ACTION]

/** The actions the character's file has, in its order (the same list on every thread: the panel sends an index). */
function characterActions() {
  return AdobeAnimRegistry.getAsset(CHARACTER)?.lpcActions ?? [];
}

/** The one character: walks with the keys, rises and sinks, jumps, and plays what the panel picks. */
export class LabCharacter extends GameObject {
  static components = [LpcAnimComponent, ShadowCaster];
  /** Vertical speed while it jumps, px of height a second (0 when it is not jumping). */
  verticalSpeed = 0;
  jumping = false;
  /** The panel's action ('' for AUTO_ACTION) and the one it plays now. */
  chosenAction = '';
  playingAction = '';
  /** Seconds into ?tour=1's walk. */
  tourSeconds = 0;

  onSpawned() {
    this.lpcAnimComponent.setAsset(CHARACTER, 'idle');
    this.playingAction = 'idle';
    // It faces where it walks; standing, the last way it walked.
    this.lpcAnimComponent.facingFrom = 'velocity';
    // Its layers cast as drawn, from their own height (a character of layers: the guide's ShadowCaster).
    this.shadowCaster.setSprite({ heightScale: 1 });
    // N-492: the bottom rows of its boots lie on the floor, so the sun's shadow starts under both feet. `?footLength=0`
    // shows the card standing on the feet as before.
    this.shadowCaster.footLength = Number(param('footLength') ?? 3);

  }

  onMessage(data) {
    if (data[0] === MSG_MOVE) this.setPosition(data[1], data[2]);
    else if (data[0] === MSG_SET_HEIGHT) {
      this.jumping = false;
      this.verticalSpeed = 0;
      this.z = clamp(data[1], 0, MAX_HEIGHT);
    } else if (data[0] === MSG_JUMP) this.jump();
    else if (data[0] === MSG_PLAY) this.chosenAction = data[1] === AUTO_ACTION ? '' : characterActions()[data[1]] ?? '';
  }

  jump() {
    if (this.jumping) return;
    this.jumping = true;
    this.verticalSpeed = JUMP_SPEED;
  }

  tick(dtRatio, deltaTimeMs) {
    const seconds = Math.min(deltaTimeMs, 100) / 1000;
    let moving = true;
    if (TOUR) {
      this.tour(seconds);
    } else {
      moving = this.walk(seconds);
      this.fly(seconds);
    }
    const action = this.chosenAction !== '' ? this.chosenAction : this.jumping ? 'jump' : moving ? 'walk' : 'idle';
    if (action !== this.playingAction) {
      LpcAnimComponent.play(this.index, action, true);
      this.playingAction = action;
    }
  }

  /** ?tour=1: round the middle, half of the time in the air (it faces where it goes, as when it walks by the keys). */
  tour(seconds) {
    this.tourSeconds += seconds;
    const angle = this.tourSeconds * TOUR_TURN_RATE;
    this.setPosition(CENTER_X + Math.cos(angle) * TOUR_RADIUS, CENTER_Y + Math.sin(angle) * TOUR_RADIUS * ART_FLOOR_SCALE_Y);
    this.z = Math.max(0, Math.sin(this.tourSeconds * TOUR_FLY_RATE)) * TOUR_HEIGHT;
  }

  /** WASD or the arrows: a step on the floor. True when it moved. */
  walk(seconds) {
    let dx = 0;
    let dy = 0;
    if (Keyboard.isDown('a') || Keyboard.isDown('arrowleft')) dx -= 1;
    if (Keyboard.isDown('d') || Keyboard.isDown('arrowright')) dx += 1;
    if (Keyboard.isDown('w') || Keyboard.isDown('arrowup')) dy -= 1;
    if (Keyboard.isDown('s') || Keyboard.isDown('arrowdown')) dy += 1;
    if (dx === 0 && dy === 0) return false;
    const step = (WALK_SPEED * seconds) / Math.sqrt(dx * dx + dy * dy);
    // North and south cover fewer world px for the same floor distance: the floor is drawn ART_FLOOR_SCALE_Y tall.
    this.setPosition(
      clamp(this.x + dx * step, 20, WORLD_WIDTH - 20),
      clamp(this.y + dy * step * ART_FLOOR_SCALE_Y, 40, WORLD_HEIGHT - 10)
    );
    return true;
  }

  /** R and F move it up and down; Space jumps; a jump falls back to the floor. */
  fly(seconds) {
    if (Keyboard.isPressed('space')) this.jump();
    if (this.jumping) {
      this.verticalSpeed -= GRAVITY * seconds;
      const z = this.z + this.verticalSpeed * seconds;
      if (z <= 0) {
        this.z = 0;
        this.jumping = false;
        this.verticalSpeed = 0;
      } else {
        this.z = z;
      }
      return;
    }
    const climb = (Keyboard.isDown('r') ? 1 : 0) - (Keyboard.isDown('f') ? 1 : 0);
    if (climb !== 0) this.z = clamp(this.z + climb * CLIMB_SPEED * seconds, 0, MAX_HEIGHT);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Lamps and trees
// ---------------------------------------------------------------------------------------------------------------------

/** demos/img/tallLight.png's bulb: this many screen px above the post's foot. */
const POST_BULB_DRAWN = 110;
/** The post's light at that bulb: its height above the floor (px of height) is the drawn height over heightScaleY. */
export const POST_LIGHT_HEIGHT = POST_BULB_DRAWN / ART_HEIGHT_SCALE_Y;
/** What a new lamp starts with (the panel changes each one). */
export const LAMP_DEFAULTS = { color: 0xffc987, brightness: 2.4, reach: 600, castsShadows: true };
/** A new hanging light's height (px of height). */
export const HANGING_LIGHT_HEIGHT = 90;

/** The parts of a lamp's light the panel sets, written into LightEmitter's columns (onSpawned's first ones too). */
function lightSettings(light, { color, brightness, reach, castsShadows }) {
  light.color = color;
  light.brightness = brightness;
  light.radius = reach;
  light.castShadows = castsShadows ? 1 : 0;
  // The shadow tiles cover where shadows show: the light reaches further than they matter.
  light.shadowRange = Math.min(reach, 450);
}

// A lamp's spawn config holds its light under `lampLight`, a key of its own: spawn copies a config key that names one of
// the entity's properties onto it (x, y, but also index or height), so the lamp's other values stay out of the top.

/** A street lamp (predatorScene's tall light): its bulb up at the art's height, its post casting a full lathe. */
export class StreetLamp extends GameObject {
  static components = [Collider, SpriteRenderer, LightEmitter, ShadowCaster];

  onSpawned({ lampLight = LAMP_DEFAULTS } = {}) {
    this.setSprite('tallLight');
    this.setAnchor(0.5, 0.933);
    this.collider.shapeType = ShapeType.Circle;
    this.collider.radius = 8;
    const light = this.lightEmitter;
    lightSettings(light, { ...LAMP_DEFAULTS, ...lampLight });
    light.elevation = POST_LIGHT_HEIGHT;
    light.glowOffsetY = -POST_BULB_DRAWN; // the halo on the drawn bulb
    light.glow = 0.3;
    // The post is round: other lights cast it as the solid its picture implies, from any side.
    // this.shadowCaster.setLathe();
  }

  onMessage(data) {
    if (data[0] === MSG_MOVE) this.setPosition(data[1], data[2]);
  }
}

/** A light with no post, at any height (the panel's slider): a bulb with its halo where that height is drawn. */
export class HangingLight extends GameObject {
  static components = [Collider, LightEmitter];

  onSpawned({ lampLight = LAMP_DEFAULTS } = {}) {
    this.collider.shapeType = ShapeType.Circle;
    this.collider.radius = 4;
    const light = this.lightEmitter;
    lightSettings(light, { ...LAMP_DEFAULTS, ...lampLight });
    setHangingHeight(this.index, lampLight.height ?? HANGING_LIGHT_HEIGHT);
    light.glow = 0.6;
  }

  onMessage(data) {
    if (data[0] === MSG_MOVE) this.setPosition(data[1], data[2]);
  }
}

/** A hanging light's height, and its halo drawn there. */
function setHangingHeight(index, height) {
  LightEmitter.elevation[index] = height;
  LightEmitter.glowOffsetY[index] = -height * ART_HEIGHT_SCALE_Y;
}

/** The light bench's tree (rendered with height and normal maps), casting the lathe its leaves' alpha cuts. */
export class LabTree extends GameObject {
  static components = [SpriteRenderer, ShadowCaster];

  onSpawned({ look = 'arbol_verde' } = {}) {

    this.setSpritesheet('arboles');
    // this.spriteRenderer.anchorX = BENCH_ASSETS.arboles.anchorX;
    // this.spriteRenderer.anchorY = BENCH_ASSETS.arboles.anchorY;
    this.setAnchor(0.5, 0.933);
    this.setAnimation(look);
    this.shadowCaster.setLathe({ alphaCut: true });
  }

  onMessage(data) {
    if (data[0] === MSG_MOVE) this.setPosition(data[1], data[2]);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Picking things on the floor (main thread)
// ---------------------------------------------------------------------------------------------------------------------

/**
 * The thing whose drawn upright (from its foot (x, y) to `drawnTop` px above it) passes nearest the point (px, py), within
 * `radius` world px, or null. A post is grabbed anywhere along it, a hanging light at its bulb (an upright of no length
 * there), the character from its feet to its head.
 * @param {{ x: number, y: number, drawnBottom: number, drawnTop: number }[]} things drawnBottom/drawnTop: px above the foot
 */
export function pickNearest(things, px, py, radius) {
  let best = null;
  let bestDistance = radius;
  for (const thing of things) {
    const top = thing.y - thing.drawnTop;
    const bottom = thing.y - thing.drawnBottom;
    const nearestY = clamp(py, top, bottom);
    const dx = px - thing.x;
    const dy = py - nearestY;
    const distance = Math.sqrt(dx * dx + dy * dy);
    if (distance <= bestDistance) {
      best = thing;
      bestDistance = distance;
    }
  }
  return best;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// ---------------------------------------------------------------------------------------------------------------------
// The scene
// ---------------------------------------------------------------------------------------------------------------------

const MAX_LAMPS = 12;
const GRAB_RADIUS = 16; // world px
/** ?wireframes=1: the 3D world drawn from the start. */
const WIREFRAMES = param('wireframes') === '1';

export class LpcLightLabScene extends Scene {
  static config = {
    worldWidth: WORLD_WIDTH,
    worldHeight: WORLD_HEIGHT,
    logic: { numberOfLogicWorkers: 1 },
    particle: { maxParticlesPerThread: 0, decals: false },
    // Pixel art sampled nearest, the y-sort that puts the character in front of or behind a post.
    renderer: { backend: param('backend') === 'webgpu' ? 'webgpu' : 'webgl', ySort: true, atlasScaleMode: 'nearest' },
    camera: { floorScaleY: ART_FLOOR_SCALE_Y, heightScaleY: ART_HEIGHT_SCALE_Y },
    // The light bench's grass: a floor with some texture, so shading and shadow edges read.
    layers: { ground: { kind: LAYER_KIND.TILING, texture: 'grass', tileScale: 1, parallax: 1, zIndex: 0 } },
    lighting: {
      enabled: true,
      baseAmbient: AMBIENT,
      shadows: true,
      pixelArt: true, // each pixel of the art lit or shaded whole, the shadows' edges on the LPC pixel grid
      maxLights: 32,
      maxShadowCastingLights: MAX_LAMPS,
      resolution: 1,
      shadowResolution: 1,
      // The panel drives the sun: no day cycle moves it.
      sun: { ...sunInRadians(START_SUN), dayCycle: { enabled: false }, shadowAlpha: 0.7 },
    },
  };

  static entities = [
    [LabCharacter, 1],
    [StreetLamp, MAX_LAMPS],
    [HangingLight, MAX_LAMPS],
    [LabTree, 4],
  ];

  static assets = {
    LpcCharacters: { [CHARACTER]: { url: `/demos/img/lpc/${CHARACTER}.lpc` } },
    spritesheets: { arboles: benchSheetSpec('arboles') },
    textures: { tallLight: '/demos/img/tallLight.png', grass: '/demos/lightBenchScene/assets/pasto.png' },
  };

  /** The character's entity. */
  _characterIndex = -1;
  /** Every lamp: { kind: 'post' | 'hanging', index, x, y, height, color, brightness, reach, castsShadows }. */
  _lamps = [];
  /** Every tree: { index, x, y }. */
  _trees = [];
  /** What the mouse holds: { kind: 'lamp' | 'tree' | 'character', thing, offsetX, offsetY } or null. */
  _drag = null;
  _pan = null;
  _selectedLamp = null;
  _panel = null;
  _sun = { ...START_SUN };
  _readoutMs = 0;

  async create() {
    Camera.setZoom(PIXEL_ZOOM);
    Camera.centerOn(CENTER_X, CENTER_Y);
    this._applySun();
    // The panel is DOM: main thread only, so it is loaded here rather than imported by the workers.
    const { buildLabPanel } = await import('./lpcLightLabPanel.js');
    const characters = await fetch('/demos/img/lpc/index.json')
      .then((r) => r.json())
      .then((index) => index.characters.map((file) => file.replace(/\.lpc$/, '')))
      .catch(() => [CHARACTER]);
    this._panel = buildLabPanel({
      characters,
      character: CHARACTER,
      actions: characterActions(),
      sun: this._sun,
      ambient: this.config.lighting.baseAmbient,
      maxHeight: MAX_HEIGHT,
      onCharacter: (name) => this._reloadWith({ char: name }),
      onAction: (index) => this._tellCharacter([MSG_PLAY, index]),
      onHeight: (z) => this._tellCharacter([MSG_SET_HEIGHT, z]),
      onJump: () => this._tellCharacter([MSG_JUMP]),
      onSun: (changes) => {
        Object.assign(this._sun, changes);
        this._applySun();
      },
      // lighting.baseAmbient applies when the scene loads: a reload with ?ambient= (the sun kept).
      onAmbient: (v) => this._reloadWith({ ambient: v }),
      onAddLamp: (kind) => this._addLamp(kind, Camera.centerX + 60, Camera.centerY + 40),
      onRemoveLamp: () => this._removeSelectedLamp(),
      onLampChange: (changes) => this._changeSelectedLamp(changes),
      wireframes: WIREFRAMES,
      onWireframes: (on) => this.debugFlags?.showWorld3d(on),
    });
    if (WIREFRAMES) this.debugFlags?.showWorld3d(true);
  }

  createNewGame() {
    this._characterIndex = LabCharacter.spawn({ x: CENTER_X, y: CENTER_Y }).index;
    this._addLamp('post', CENTER_X - 150, CENTER_Y - 40);
    this._addLamp('post', CENTER_X + 170, CENTER_Y + 70, { color: 0xbfd6ff });
    this._addLamp('hanging', CENTER_X + 20, CENTER_Y - 110);
    if (param('trees') !== '0') {
      this._addTree(CENTER_X - 260, CENTER_Y + 120, 'arbol_verde');
      this._addTree(CENTER_X + 300, CENTER_Y - 120, 'arbol_jacaranda');
    }
    this._selectLamp(null);
  }

  update(dtRatio, deltaTimeMs) {
    if (Keyboard.isPressed('h')) this._panel?.toggle();
    if (TOUR) {
      this._sun.angle = (this._sun.angle + (deltaTimeMs / 1000) * TOUR_SUN_RATE) % 360;
      this._applySun();
      this._panel?.showSunAngle(this._sun.angle);
    }
    this._mouse();
    this._readoutMs -= deltaTimeMs;
    if (this._readoutMs <= 0 && this._characterIndex >= 0) {
      this._readoutMs = 100;
      const i = this._characterIndex;
      this._panel?.showCharacter({
        x: Transform.x[i], y: Transform.y[i], z: Transform.z[i], direction: LpcAnimComponent.directionName(i) ?? '-',
      });
    }
  }

  async destroy() {
    this.debugFlags?.showWorld3d(false);
    this._panel?.remove();
    this._panel = null;
    await super.destroy();
  }

  // -------------------------------------------------------------------------------------------------------------------

  /** The sun as the panel has it (no day cycle: its direction and height are the panel's). */
  _applySun() {
    const sun = sunInRadians(this._sun);
    Sun.enabled = sun.enabled;
    Sun.angle = sun.angle;
    Sun.elevation = sun.elevation;
    Sun.intensity = sun.intensity;
  }

  _tellCharacter(message) {
    if (this._characterIndex >= 0) GameObject.sendFast(message, this._characterIndex);
  }

  _addLamp(kind, x, y, settings = {}) {
    if (this._lamps.length >= MAX_LAMPS) return;
    const lamp = {
      kind, index: -1, x, y, height: kind === 'post' ? POST_LIGHT_HEIGHT : HANGING_LIGHT_HEIGHT,
      ...LAMP_DEFAULTS, ...settings
    };
    const lampLight = {
      color: lamp.color, brightness: lamp.brightness, reach: lamp.reach, castsShadows: lamp.castsShadows,
      height: lamp.height
    };
    const spawned = kind === 'post' ? StreetLamp.spawn({ x, y, lampLight }) : HangingLight.spawn({ x, y, lampLight });
    if (!spawned) return;
    lamp.index = spawned.index;
    this._lamps.push(lamp);
    this._selectLamp(lamp);
  }

  _removeSelectedLamp() {
    const lamp = this._selectedLamp;
    if (!lamp) return;
    GameObject.despawn(lamp.index);
    this._lamps.splice(this._lamps.indexOf(lamp), 1);
    this._selectLamp(null);
  }

  /** The panel changed the selected lamp: its light's columns take it at once (nothing else writes them). */
  _changeSelectedLamp(changes) {
    const lamp = this._selectedLamp;
    if (!lamp) return;
    Object.assign(lamp, changes);
    const i = lamp.index;
    LightEmitter.color[i] = lamp.color;
    LightEmitter.brightness[i] = lamp.brightness;
    LightEmitter.radius[i] = lamp.reach;
    LightEmitter.shadowRange[i] = Math.min(lamp.reach, 450);
    LightEmitter.castShadows[i] = lamp.castsShadows ? 1 : 0;
    if (lamp.kind === 'hanging') setHangingHeight(i, lamp.height);
  }

  _selectLamp(lamp) {
    this._selectedLamp = lamp;
    this._panel?.showLamp(lamp);
  }

  _addTree(x, y, look) {
    const spawned = LabTree.spawn({ x, y, look });
    if (spawned) this._trees.push({ index: spawned.index, x, y });
  }

  /** The page again with these knobs, and the sun as the panel has it now. */
  _reloadWith(changes) {
    const p = new URLSearchParams(location.search);
    const sun = {
      sun: this._sun.enabled ? '1' : '0', sunAngle: Math.round(this._sun.angle),
      sunHeight: this._sun.elevation, sunStrength: this._sun.intensity
    };
    for (const [k, v] of Object.entries({ ...sun, ...changes })) p.set(k, String(v));
    location.search = p.toString();
  }

  /** Every thing the mouse can grab, with its drawn upright (pickNearest). */
  _grabbable() {
    const things = [];
    for (const lamp of this._lamps) {
      const drawnTop = lamp.kind === 'post' ? POST_BULB_DRAWN : lamp.height * ART_HEIGHT_SCALE_Y;
      // A post from its foot to its bulb; a hanging light at its bulb alone.
      things.push({ kind: 'lamp', thing: lamp, x: lamp.x, y: lamp.y, drawnBottom: lamp.kind === 'post' ? 0 : drawnTop, drawnTop });
    }
    for (const tree of this._trees) things.push({ kind: 'tree', thing: tree, x: tree.x, y: tree.y, drawnBottom: 0, drawnTop: 60 });
    const i = this._characterIndex;
    if (i >= 0) {
      const lift = Transform.z[i] * ART_HEIGHT_SCALE_Y;
      things.push({ kind: 'character', thing: null, x: Transform.x[i], y: Transform.y[i], drawnBottom: lift, drawnTop: lift + 52 });
    }
    return things;
  }

  /** Left drag moves what it grabbed (a click on a lamp selects it); right drag pans; the wheel zooms about the cursor. */
  _mouse() {
    const mx = Mouse.x;
    const my = Mouse.y;
    if (Mouse.isButton0Pressed) {
      const hit = pickNearest(this._grabbable(), mx, my, GRAB_RADIUS);
      this._drag = hit ? { ...hit, offsetX: hit.x - mx, offsetY: hit.y - my } : null;
      if (hit?.kind === 'lamp') this._selectLamp(hit.thing);
    }
    const drag = this._drag;
    if (drag !== null) {
      if (!Mouse.isButton0Down) {
        this._drag = null;
      } else {
        const x = clamp(mx + drag.offsetX, 0, WORLD_WIDTH);
        const y = clamp(my + drag.offsetY, 0, WORLD_HEIGHT);
        if (drag.kind === 'character') {
          this._tellCharacter([MSG_MOVE, x, y]);
        } else if (drag.thing.x !== x || drag.thing.y !== y) {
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
      const z1 = clamp(z0 * Math.exp(-wheel * 0.0015), 0.5, 6);
      const cx = Camera.centerX;
      const cy = Camera.centerY;
      Camera.setZoom(z1);
      Camera.centerOn(mx + ((cx - mx) * z0) / z1, my + ((cy - my) * z0) / z1);
    }
  }
}
