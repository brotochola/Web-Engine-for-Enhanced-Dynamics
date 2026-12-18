// tapan.frag: the look of the `tapan` layer (transparencia.js): the houses' pieces in front of the player, with a soft
// hole round the player (uPX, uPY, in world px), so the player shows through the wall.
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

varying vec2 vTextureCoord;
uniform sampler2D uTexture;

// Set by the engine every frame
uniform vec2 uCameraPos;   // the view's top-left, world px
uniform vec2 uViewSize;    // the view, world px

uniform float uPX, uPY;    // the hole's centre, world px
uniform float uR, uSoft;   // its radius and its soft edge
uniform float uMin;        // what is left of the wall inside it
uniform float uOn;

void main() {
  vec4 color = texture2D(uTexture, vTextureCoord);
  vec2 world = uCameraPos + vTextureCoord * uViewSize;
  float d = length(world - vec2(uPX, uPY));
  float keep = mix(uMin, 1.0, smoothstep(uR - uSoft, uR, d));
  gl_FragColor = color * mix(1.0, keep, uOn);
}
