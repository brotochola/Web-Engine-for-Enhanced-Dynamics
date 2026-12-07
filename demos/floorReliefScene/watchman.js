// The night watchman: an LPC person (demos/img/civil7, with its height and normal maps) carrying a flashlight, a cone
// light that opens in 3D from his hand (DX-CONE3D). He walks after the mouse and points the beam at it, so moving the
// mouse moves the light and aims it at once; he stops a few steps short of it, so the beam always meets the floor at a
// low angle, the one that shows a floor's relief best. Holding the left button he stands still and only aims.
//
// Before the mouse first comes over the canvas (and in captures, which have none) he walks a slow round over the three
// floors by himself. ?pose=x,y,ax,ay stands him at (x, y) aiming at (ax, ay), still, for pictures.

import WEED from '/src/index.js';
import { WORLD_H, WORLD_W } from './floorLayout.js';

const { GameObject, DirectionalSprite, LightEmitter, Mouse } = WEED;

/** The art's camera (the LPC people's, the light bench's): the floor drawn 0.736 as tall, a px of height 0.752 px. */
export const ART_FLOOR_SCALE_Y = 0.7364193217154872;
export const ART_HEIGHT_SCALE_Y = 0.7516549042792687;

const DEG = Math.PI / 180;

/** The flashlight, set once at spawn; tick() only moves and aims it. */
export const FLASHLIGHT = {
  radius: 900, // px the beam reaches (its falloff is measured on the floor)
  color: 0xfff1d8, // a warm white bulb
  brightness: 1.8,
  coneAngle: 34 * DEG, // the whole aperture, 17 degrees each side of the axis
  coneSoftness: 0.6, // the outer 60 % of each half fades out: a soft-edged beam
  elevation: 34, // px above the floor: his hand, about 1.1 m at the LPC's 31.25 px a metre
  glow: 0.22, // the bulb's halo
  glowRadius: 16,
};

/**
 * Floor px he keeps from where he aims. Far enough for a low beam (its axis about 17 degrees down at 120 px), which
 * shows the relief as well as any lower one, and near enough that the aim is in the bright middle of the pool: a flat
 * floor takes less light the more it grazes, so a farther aim would sit at the pool's dim far tip.
 */
const KEEP_AWAY = 120;
/** Floor px a frame he walks (at 60 frames a second). */
const WALK_SPEED = 1.7;
/** Floor px from his feet to the bulb, toward where he aims. */
const HAND = 12;
/** He stays this far inside the world's edges. */
const MARGIN = 24;

/** `?pose=x,y,ax,ay`: [x, y, ax, ay] in world px, or null. */
function poseParam() {
  const raw = WEED.params?.get('pose');
  if (!raw) return null;
  const v = raw.split(',').map(Number);
  return v.length === 4 && v.every(Number.isFinite) ? v : null;
}
const POSE = poseParam();

/**
 * Where he aims while no mouse has come: a slow loop over the three floors (a Lissajous figure), at `t` seconds. Written
 * into `out` (x, y in world px).
 * @param {number} t
 * @param {Float64Array} out
 */
export function roundAimAt(t, out) {
  out[0] = WORLD_W * 0.5 + (WORLD_W * 0.5 - 110) * Math.sin(t * 0.11);
  out[1] = WORLD_H * 0.5 + (WORLD_H * 0.5 - 130) * Math.sin(t * 0.23 + 1.1);
}

export class Watchman extends GameObject {
  static components = [DirectionalSprite, LightEmitter];

  // Where he aims, in world px: the mouse's last place over the canvas, the round's point, or the pose's.
  aim = new Float64Array(2);
  mouseSeen = false;
  clock = 0; // seconds of his own round
  walking = false;

  onSpawned({ x = WORLD_W * 0.5, y = WORLD_H * 0.6 } = {}) {
    this.setSpritesheet('civil7');
    // An LPC frame is 64 px with the feet on row 62.
    this.spriteRenderer.anchorX = 0.5;
    this.spriteRenderer.anchorY = 62 / 64;
    this.directionalSprite.facing = -Math.PI / 2;
    this.setAnimation('idle');
    // Posed for a picture he does not even breathe, so two captures show the same frame.
    this.setAnimationSpeed(POSE === null ? 0.05 : 0);
    Object.assign(this.lightEmitter, FLASHLIGHT);
    if (POSE !== null) {
      this.setPosition(POSE[0], POSE[1]);
      this.aim[0] = POSE[2];
      this.aim[1] = POSE[3];
    } else {
      this.setPosition(x, y);
      roundAimAt(0, this.aim);
    }
    this.aimLight();
  }

  tick(dtRatio) {
    const dt = dtRatio || 1;
    if (POSE === null) {
      if (Mouse.isPresent) {
        this.mouseSeen = true;
        this.aim[0] = Mouse.x;
        this.aim[1] = Mouse.y;
      } else if (!this.mouseSeen) {
        this.clock += dt / 60;
        roundAimAt(this.clock, this.aim);
      }
      this.walkTowardAim(dt, Mouse.isPresent && Mouse.isButton0Down);
    }
    this.aimLight();
  }

  /** A few steps toward the aim until he is KEEP_AWAY from it; `stand` keeps him where he is. */
  walkTowardAim(dt, stand) {
    // On the floor: the picture's y over floorScaleY is the floor's depth.
    const dx = this.aim[0] - this.x;
    const dz = (this.aim[1] - this.y) / ART_FLOOR_SCALE_Y;
    const distance = Math.sqrt(dx * dx + dz * dz);
    const walk = stand ? 0 : Math.min(WALK_SPEED * dt, distance - KEEP_AWAY);
    const walking = walk > 0.05;
    if (walking) {
      const x = this.x + (dx / distance) * walk;
      const y = this.y + (dz / distance) * walk * ART_FLOOR_SCALE_Y;
      this.setPosition(Math.min(WORLD_W - MARGIN, Math.max(MARGIN, x)), Math.min(WORLD_H - MARGIN, Math.max(MARGIN * 2, y)));
    }
    if (walking !== this.walking) {
      this.walking = walking;
      this.setAnimation(walking ? 'walk' : 'idle');
      this.setAnimationSpeed(walking ? 0.16 : POSE === null ? 0.05 : 0);
    }
  }

  /**
   * Points the flashlight at the aim: the bulb HAND px ahead of his feet, its cone turned toward the aim on the floor
   * (`direction` is measured on the floor) and leaned down (`tilt`) just enough for its axis to meet the floor there.
   */
  aimLight() {
    const dx = this.aim[0] - this.x;
    const dz = (this.aim[1] - this.y) / ART_FLOOR_SCALE_Y;
    const heading = Math.atan2(dz, dx);
    const cos = Math.cos(heading);
    const sin = Math.sin(heading);
    const light = this.lightEmitter;
    light.offsetX = HAND * cos;
    light.offsetY = HAND * sin * ART_FLOOR_SCALE_Y;
    light.direction = heading;
    const reach = Math.max(1, Math.sqrt(dx * dx + dz * dz) - HAND);
    light.tilt = Math.atan2(FLASHLIGHT.elevation, reach);
    // The halo sits on the bulb, up the screen by its height.
    light.glowOffsetY = -FLASHLIGHT.elevation * ART_HEIGHT_SCALE_Y;
    // He faces where he aims (the sheet's four sides: the nearest is drawn).
    this.directionalSprite.facing = Math.atan2(this.aim[1] - this.y, dx);
  }
}
