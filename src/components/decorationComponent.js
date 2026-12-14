// DecorationComponent.js - Self-contained decoration data
// Decorations are NOT GameObjects - they have their own separate pool
// This component contains ALL data needed for static decorations (position, visuals)
// Decorations are static sprites with optional sway - no physics, no lighting

import { Component } from '../core/component.js';
import { EntityIdArray, entityIdNone } from '../util/entityIdWidth.js';
import { onSceneReset } from '../util/sceneReset.js';

export class DecorationComponent extends Component {
  static ARRAY_SCHEMA = {
    // === State ===
    active: Uint8Array, // 0 = inactive (in pool), 1 = active
    generation: Uint32Array, // increments on spawn; prevents stale facades mutating recycled slots

    // === Position ===
    x: Float32Array,
    y: Float32Array,
    // Draw offset in world px: the sprite is drawn this far from its position (x, y, or parent + local when
    // attached); the point it sorts and culls at stays there (e.g. y on the ground, the sprite drawn above it)
    offsetX: Float32Array,
    offsetY: Float32Array,

    // === Visuals ===
    textureId: Uint16Array, // Index into texture atlas (bigAtlas animation index)
    scaleX: Float32Array, // Scale X
    scaleY: Float32Array, // Scale Y
    baseRotC: Float32Array, // Base facing cos (sway composes onto this)
    baseRotS: Float32Array, // Base facing sin
    rotC: Float32Array, // Current world facing cos (after parent compose + sway)
    rotS: Float32Array, // Current world facing sin
    alpha: Float32Array, // Opacity (0-1)
    tint: Uint32Array, // Color tint (0xRRGGBB)
    anchorX: Float32Array, // Anchor X (0-1, default 0.5)
    anchorY: Float32Array, // Anchor Y (0-1, default 0.5)

    // === Visibility ===
    isItOnScreen: Uint8Array, // 0 = not on screen, 1 = on screen (set by culling)

    // === Sway Animation ===
    // sway: 0 = off, 1 = continuous loop, 2 = one-shot impulse, 3 = loop shear
    sway: Uint8Array,
    swaySkew: Uint8Array, // 1 = it sways by shearing (spawned with swaySkew): what sway = true turns back on
    swayAmplitude: Float32Array, // Rotation amplitude in radians (e.g., 0.025 ≈ 1.4°)
    swayFrequency: Float32Array, // Speed multiplier (1.0 = normal, 0.5 = slow, 2.0 = fast)
    swayPhase: Float32Array, // Impulse progress in radians [0, π); unused for loop
    // E-203: an impulse's start on the sim clock (animationClock.js clockTime), where the GPU's half sine counts from
    swayStart: Uint32Array,

    // === Layer Routing ===
    layerMask: Uint16Array,

    // === Parent attachment (GameObject-owned decorations) ===
    parentEntityIndex: Uint16Array, // rebound to EntityIdArray when entityIdWidth is 32
    localX: Float32Array,
    localY: Float32Array,
    inheritParentRotation: Uint8Array, // 1 = add parent Transform.rotation to baseRotation for display
    innerZ: Int8Array, // signed; clamp to DECORATION_INNER_Z_MIN..MAX; composite = worldY*SCALE + innerZ

    // === Sort point ===
    // World px added to the y the decoration sorts at (its own y, or its parent's sort line when attached); the y it
    // is drawn and culled at stays. Lets a tall piece sort at its foot and cull at its centre.
    sortOffsetY: Float32Array,
    // N-450: pre-render's, set by nothing else: how far below its drawn y the painter sorts it this frame (world px: its
    // y plus sortOffsetY, or its parent's sort line plus sortOffsetY, less where it is drawn), written by the collect
    // and read by the emit, which hands it to the depth programs (renderer.pixelDepth) as the foot they stand a
    // decoration that is no face on (src/render/depthFootTerms.js).
    depthFootDy: Float32Array,

    // === Shear (DX-DECOSKEW) ===
    // The scaled sprite, about its anchor: x += skewX·y, y += skewY·x (a wall seen at an angle: vertical lines stay
    // vertical, the horizontal ones slant). As set; what is drawn is in the facing columns: a sheared decoration does
    // not turn or sway (attached, it hangs unturned: inheritParentRotation 0), and its baseRotC/rotC hold skewMarkerC
    // (in (1.01, 1.99), which the sprite shader reads as a shear) and its baseRotS/rotS skewX, copied to the render queue
    // like any facing. No pass reads these two columns.
    skewX: Float32Array,
    skewY: Float32Array,

    // === Face (DX-FACES) ===
    // A flat face of a volume, lit as a surface: its normal (octahedral, 12 bits a component, 0 = no face) and the height
    // of its position above the floor, in 1/FACE_ROW_Z_UNITS px, innerZ above it (src/render/faceMap.js).
    faceOct: Uint32Array,
    faceZ: Uint32Array,
    // N-273: the entity this decoration is part of, + 1 (0: none): a house's walls and roofs, whose own shadow volume must
    // not fall on them. Its rows carry that entity's G-buffer id (gbufWord.js), so the light pass takes its pixels as the
    // entity's.
    owner: Uint32Array,

    // === Place in the active list (E-273) ===
    // DecorationPool's activeDecorationsData row this decoration sits in, plus 1 (0: not listed), so a despawn swaps it
    // out without walking the list under its lock (decoChurn's logic workers spun 65 and 70 ms of the window there).
    listPos: Uint32Array,
  };

  // Static pool tracking (set during initialization)
  static decorationCount = 0;

  static getBufferSize(count) {
    this.ARRAY_SCHEMA.parentEntityIndex = EntityIdArray();
    return super.getBufferSize(count);
  }

  static initializeArrays(buffer, count, byteOffset = 0) {
    this.ARRAY_SCHEMA.parentEntityIndex = EntityIdArray();
    super.initializeArrays(buffer, count, byteOffset);
    // Fresh buffers default to 0; 0 is a valid entity index — use sentinel for "no parent"
    if (this.parentEntityIndex) {
      this.parentEntityIndex.fill(entityIdNone);
    }
    if (this.baseRotC) this.baseRotC.fill(1);
    if (this.rotC) this.rotC.fill(1);
    // baseRotS / rotS default 0
  }
}

// N-75: its views of the scene's memories go with the scene, and (N-666) its pool's size.
onSceneReset(() => {
  DecorationComponent.clearArrays();
  DecorationComponent.decorationCount = 0;
});
