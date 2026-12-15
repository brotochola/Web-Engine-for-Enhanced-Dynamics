// DX-GPUDECALS: a Decal.stamp into one slot of a decal page (src/render/pixi/decalStamps.js), an instance a stamp and
// tile it reaches. The quad is the whole stamp, turned and scaled as wasm/decalStamp.c stamped it: a world offset d from
// the centre took the texel u = (c dx + s dy) / scaleX + w / 2, v = (c dy - s dx) / scaleY + h / 2 of the frame, so the
// corner q (0..1) of the frame lies at the centre plus R (q - 0.5) w scale, R turning by (c, s) clockwise on screen. A
// negative scale mirrors. The fragment (decalStamp.frag.glsl) keeps only the slot's texels. Page space: the page's
// texels from its top-left corner, y down; Pixi's projection of the render target turns it the right way on both
// backends.
in vec2 aPosition;   // the quad's corner, 0..1
in vec4 aStampPlace; // the stamp's centre (page texels), its half width and height (page texels, signed: a mirror)
in vec4 aStampTurn;  // the turn's cosine and sine; the slot's top-left corner (page texels)
in vec4 aStampUv;    // the frame's rectangle in the atlas: u0, v0, u1, v1
in vec4 aStampLook;  // the frame's page of the atlas, the tint (0xRRGGBB as a number), alpha, mode (0 normal, 1 multiply)

uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
uniform vec4 uPage; // the page's index, its slots a side, a slot's texels a side, the page's texels a side

out vec2 vUv;
flat out float vPage;
out vec4 vColor;
flat out float vMode;
out vec2 vPagePos;
flat out vec4 vSlot;

void main() {
  vec2 local = (aPosition * 2.0 - 1.0) * aStampPlace.zw;
  float c = aStampTurn.x;
  float s = aStampTurn.y;
  vec2 pagePos = aStampPlace.xy + vec2(local.x * c - local.y * s, local.x * s + local.y * c);
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  vec3 clip = mvp * vec3(pagePos, 1.0);
  gl_Position = vec4(clip.xy, 0.0, 1.0);
  vUv = mix(aStampUv.xy, aStampUv.zw, aPosition);
  vPage = aStampLook.x;
  // The tint's bytes: a 24-bit integer is exact in a float, and so is each step here.
  float tint = aStampLook.y;
  float r = floor(tint / 65536.0);
  float g = floor((tint - r * 65536.0) / 256.0);
  float b = tint - r * 65536.0 - g * 256.0;
  vColor = vec4(vec3(r, g, b) / 255.0, aStampLook.z);
  vMode = aStampLook.w;
  vPagePos = pagePos;
  vSlot = vec4(aStampTurn.zw, aStampTurn.zw + uPage.z);
}
