import WEED from '/src/index.js';
import { WALL_CHIPS, WALL_HIT_FLASH } from '../effectPresets.js';
import { ART_FLOOR_SCALE_Y, ART_HEIGHT_SCALE_Y, BARN, HOUSE_SCALE, LIGHT3D } from '../light3d.js';

// Destructure what we need from WEED
const {
  GameObject,
  Collider,
  SpriteRenderer,
  DirectionalSprite,
  Transform,
  LightEmitter,
  RigidBody,
  Flash,
  ParticleEmitter,
  enums,
  ShadowCaster,
  rng,
} = WEED;
const { ShapeType } = enums;

// Written ECS-style (E-530): every hook is static, takes the house's index and writes its components' columns, so the
// logic workers make no instance for a house.
export class House extends GameObject {
  static serializable = true;
  // ?light3d=1: a DirectionalSprite (the barn's view, turned at random) and a ShadowCaster (its shadow a box) too.
  static components = LIGHT3D
    ? [Collider, SpriteRenderer, DirectionalSprite, LightEmitter, RigidBody, ShadowCaster]
    : [Collider, SpriteRenderer, LightEmitter, RigidBody];

  /** A bullet hit house i: yellow chips fly off where it hit, with a short flash. */
  static onGotShot(i, damage, hitX, hitY, ownerId, shooterEntityType) {
    // As many chips as the damage, from 20 px up, and a short flash.
    const count = Math.floor(damage * 8) + 3;
    ParticleEmitter.emitPreset(WALL_CHIPS, hitX, hitY, -20, count);
    Flash.spawnPreset(WALL_HIT_FLASH, hitX, hitY);
  }

  /** House i spawned: one of the two house sprites, a static box for a body, and the light of its window. */
  static onSpawned(i, spawnConfig) {
    if (LIGHT3D) {
      this.spawnBarn(i);
      return;
    }
    RigidBody.setStatic(i, 1);
    const type = rng() > 0.5 ? 1 : 2;
    SpriteRenderer.setSprite(i, 'house' + type);

    // Its body: a box over the house's floor, 50 px up from the sprite's anchor.
    Collider.setShapeType(i, ShapeType.Box);
    Collider.setSize(i, 180, 110);
    Collider.setOffset(i, 0, -50);

    LightEmitter.color[i] = 0xffffaa;
    LightEmitter.offsetY[i] = -100; // the window's light, 100 px up the house
    LightEmitter.radius[i] = 632;
    LightEmitter.active[i] = 1;

    SpriteRenderer.setScale(i, 1, 1);
    LightEmitter.shadowRange[i] = 300;
  }

  /**
   * ?light3d=1: the barn (light3d.js BARN: a render with its height and normal maps, in 16 views) turned to one of its views
   * at random, with its collider its footprint, its shadow a box for the sun and the lamps, and a lamp over its door: all
   * three turned with it.
   */
  static spawnBarn(i) {
    RigidBody.setStatic(i, 1);
    const s = HOUSE_SCALE;
    const f = ART_FLOOR_SCALE_Y;
    const [x0, x1, y0, y1, height] = BARN.box;

    // View k is the model turned k sixteenths of a turn counter-clockwise on the floor (y down: by minus that angle), drawn
    // for a facing of 90° minus that (its sheet's stand table: view 0 looks south, at the camera). One at random, from the
    // scene's seeded stream.
    const view = Math.floor(rng() * BARN.views);
    const floorTurn = (-view * 2 * Math.PI) / BARN.views;
    const turnCos = Math.cos(floorTurn);
    const turnSin = Math.sin(floorTurn);
    SpriteRenderer.setSpritesheet(i, 'granero');
    SpriteRenderer.setAnchor(i, BARN.anchorX, BARN.anchorY);
    SpriteRenderer.setScale(i, s, s);
    DirectionalSprite.setFacing(i, Math.PI / 2 + floorTurn);
    SpriteRenderer.setAnimation(i, 'stand');

    // Its rotation turns its shadow's box and its body; the sprite stays upright (a DirectionalSprite changes frames
    // instead). A box turns on the floor to where the rotation points on the screen (meshUvFill.vert.glsl: the floor is
    // drawn f as tall as it is wide), so the rotation is where the floor's turned x axis is drawn.
    const rotation = Math.atan2(f * turnSin, turnCos);
    Transform.setRotation(i, rotation);
    const rotCos = Math.cos(rotation);
    const rotSin = Math.sin(rotation);

    // Its collider: the box's floor turned and drawn flat (a parallelogram on the screen), in the body's frame, which its
    // rotation turns back to where it is drawn. Counter-clockwise, as Box2D wants it.
    const corners = [x0, y0, x1, y0, x1, y1, x0, y1];
    const outline = [];
    for (let k = 0; k < corners.length; k += 2) {
      const floorX = corners[k] * s;
      const floorY = corners[k + 1] * s;
      const screenX = floorX * turnCos - floorY * turnSin;
      const screenY = f * (floorX * turnSin + floorY * turnCos);
      outline.push(screenX * rotCos + screenY * rotSin, -screenX * rotSin + screenY * rotCos);
    }
    Collider.setOffset(i, 0, 0);
    Collider.makePolygon(i, outline);

    // A box: its width and depth on the floor, its height in screen px (DX-CASTER: ShadowCaster.setBox).
    ShadowCaster.setBox(i, (x1 - x0) * s, (y1 - y0) * s, height * s * ART_HEIGHT_SCALE_Y);

    // The lamp over its door, 8 px in front of the front wall, turned with it: an offset in the entity's frame, which its
    // rotation turns (as the collider). In an oblique scene elevation is the bulb's real height: over the door, half the
    // 45 px it was over the bench's full-size barn's (at 45 it lit this barn's door from above its wall, too steep to see).
    const door = y1 * s + 8 / f;
    const lampX = -door * turnSin;
    const lampY = f * door * turnCos;
    LightEmitter.color[i] = 0xffffaa;
    LightEmitter.offsetX[i] = lampX * rotCos + lampY * rotSin;
    LightEmitter.offsetY[i] = -lampX * rotSin + lampY * rotCos;
    LightEmitter.elevation[i] = 22.5;
    LightEmitter.radius[i] = 632;
    LightEmitter.active[i] = 1;
    LightEmitter.shadowRange[i] = 300;
  }
}
