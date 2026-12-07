// DX-FLOORNORMALS: a tiling or static layer's picture's relief for the floor normal target (src/render/floorNormals.js),
// over the layer's own rectangle, in its colour sprite's units (scenery.js _addPictureNormals): each corner's place in
// the picture's normal page is its local px times uUvMap.xy plus uUvMap.zw (a TILING picture repeats: its sampler wraps).
in vec2 aPosition;
uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;
uniform vec4 uUvMap;
out vec2 vUv;

void main() {
  vUv = aPosition * uUvMap.xy + uUvMap.zw;
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  vec3 clip = mvp * vec3(aPosition, 1.0);
  gl_Position = vec4(clip.xy, 0.0, 1.0);
}
