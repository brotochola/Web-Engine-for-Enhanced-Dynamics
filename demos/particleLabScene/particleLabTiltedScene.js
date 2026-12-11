// particleLabTiltedScene.js — the Particle Lab with a camera that draws a particle's height up the picture
// (particleLabScene.js loads it for the modes and presets made for this camera, and takes over for the others).

import { ParticleLabScene } from './particleLabScene.js';

export class ParticleLabTiltedScene extends ParticleLabScene {
  // No pitch: the floor is drawn as deep as it is, and a px of height is a px up.
  static config = { ...ParticleLabScene.config, camera: {} };

  static file = 'particleLabTiltedScene.js';
}
