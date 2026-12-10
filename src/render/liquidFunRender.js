/**
 * Thin LiquidFun render SAB. Not ParticleComponent. Size = physics.liquidFun.maxCount.
 * px/py are the previous-frame position (snapshotted in weedjsPost.js's
 * syncLiquidFunParticlesToSharedBuffers right before x/y get overwritten with
 * this step's new values) - they feed preRender.interpolation 'interpolate'
 * (configDefaults.js PRE_RENDER_DEFAULTS.interpolation). This SAB is single-buffered (overwritten in place every
 * step) unlike poseDataA/B, so px/py are a real snapshot, not a second buffer.
 *
 * alpha = WASM life-fade (1→0 when fadeToAlpha0). baseAlpha = emit opacity
 * (never overwritten by sync). rqAlpha = alpha * baseAlpha.
 * layerMask = emit subscriptions (bit i = Layer.id). Same idea as SpriteRenderer.layerMask.
 * Close-out group B: a region of the render-queue memory when the scene has one (its byte offset in
 * buffers.liquidFunRenderByte), so pre-render's emit kernel reads the rows there.
 */

export function liquidFunRenderByteSize(maxCount) {
  const n = maxCount | 0;
  let off = 8;
  off += 9 * n * 4; // x y scaleX scaleY rotC rotS alpha px py
  off += n * 4; // tint
  off += n * 2; // textureId
  off = (off + 3) & ~3; // baseAlpha needs f32 align (2 bytes when n odd)
  off += n * 4;
  off += n * 2; // layerMask
  return ((off + 3) & ~3) + 4; // reorders
}

export function bindLiquidFunRender(sab, maxCount, byte = 0) {
  const n = maxCount | 0;
  const at = byte | 0;
  let off = at + 8;
  const count = new Int32Array(sab, at, 1);
  // E-194: the header's second word counts the changes physics makes to the statics (tint, texture, scale, rotation,
  // base alpha, the fading alpha), so pre-render reads its records of them only after one.
  const staticsEpoch = new Int32Array(sab, at + 4, 1);
  const x = new Float32Array(sab, off, n);
  off += n * 4;
  const y = new Float32Array(sab, off, n);
  off += n * 4;
  const scaleX = new Float32Array(sab, off, n);
  off += n * 4;
  const scaleY = new Float32Array(sab, off, n);
  off += n * 4;
  const rotC = new Float32Array(sab, off, n);
  off += n * 4;
  const rotS = new Float32Array(sab, off, n);
  off += n * 4;
  const alpha = new Float32Array(sab, off, n);
  off += n * 4;
  const px = new Float32Array(sab, off, n);
  off += n * 4;
  const py = new Float32Array(sab, off, n);
  off += n * 4;
  const tint = new Uint32Array(sab, off, n);
  off += n * 4;
  const textureId = new Uint16Array(sab, off, n);
  off += n * 2;
  off = at + ((off - at + 3) & ~3);
  const baseAlpha = new Float32Array(sab, off, n);
  off += n * 4;
  const layerMask = new Uint16Array(sab, off, n);
  off += n * 2;
  // Counts the steps after which a particle was at another index (a compaction, a join, an extraction, a split): what a
  // reader kept by index from before one is another particle's.
  const reorders = new Int32Array(sab, at + ((off - at + 3) & ~3), 1);
  return {
    count,
    staticsEpoch,
    x,
    y,
    scaleX,
    scaleY,
    rotC,
    rotS,
    alpha,
    px,
    py,
    tint,
    textureId,
    baseAlpha,
    layerMask,
    reorders,
    maxCount: n,
  };
}
