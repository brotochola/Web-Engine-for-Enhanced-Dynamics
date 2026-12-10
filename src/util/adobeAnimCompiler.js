import { ATLAS_FRAME_IDS_MAX, atlasFramesError, framesBySheet } from '../core/atlas/frameIds.js';
import { PieceLayers } from '../core/pieceTables.js';

function getTimelineDurationFrames(layers) {
  let maxDuration = 0;
  for (let i = 0; i < layers.length; i++) {
    const frames = layers[i]?.Frames || [];
    let duration = 0;
    for (let j = 0; j < frames.length; j++) {
      duration += frames[j]?.duration || 1;
    }
    if (duration > maxDuration) maxDuration = duration;
  }
  return maxDuration;
}

function getFramesVisualDuration(frames, symbolsByName, cache, visiting) {
  let maxDuration = 0;
  let timelineDuration = 0;

  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    timelineDuration += frame?.duration || 1;

    const elements = frame?.elements || [];
    for (let j = 0; j < elements.length; j++) {
      const symbolName = elements[j]?.SYMBOL_Instance?.SYMBOL_name;
      if (!symbolName) continue;
      const nestedDuration = getSymbolVisualDuration(symbolName, symbolsByName, cache, visiting);
      if (nestedDuration > maxDuration) maxDuration = nestedDuration;
    }
  }

  return timelineDuration > maxDuration ? timelineDuration : maxDuration;
}

function getTimelineVisualDuration(layers, symbolsByName, cache, visiting = new Set()) {
  let maxDuration = getTimelineDurationFrames(layers);
  for (let i = 0; i < layers.length; i++) {
    const duration = getFramesVisualDuration(layers[i]?.Frames || [], symbolsByName, cache, visiting);
    if (duration > maxDuration) maxDuration = duration;
  }
  return maxDuration;
}

function getSymbolVisualDuration(symbolName, symbolsByName, cache, visiting = new Set()) {
  if (!symbolName) return 0;
  if (cache.has(symbolName)) return cache.get(symbolName);
  if (visiting.has(symbolName)) return 0;

  visiting.add(symbolName);

  const symbol = symbolsByName.get(symbolName);
  const layers = symbol?.TIMELINE?.LAYERS || [];
  const maxDuration = getTimelineVisualDuration(layers, symbolsByName, cache, visiting);

  visiting.delete(symbolName);
  cache.set(symbolName, maxDuration);
  return maxDuration;
}

/** The keyframe a layer shows at `frameIndex` of its timeline; null once the layer has ended, as Animate draws it. */
function getFrameAtIndex(frames, frameIndex) {
  if (!frames || frames.length === 0) return null;
  let cursor = 0;
  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    const duration = frame?.duration || 1;
    if (frameIndex >= cursor && frameIndex < cursor + duration) {
      return frame;
    }
    cursor += duration;
  }
  return null;
}

const IDENTITY_AFFINE = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
const SYMBOL_MATRIX_RESULT = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
const LEAF_MATRIX_RESULT = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
const DECOMPOSED_AFFINE_RESULT = { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 };
const PIECE_BOUNDS_RESULT = { minX: 0, minY: 0, maxX: 0, maxY: 0 };

function resolveInstanceFrameIndex(symbolInstance, relativeFrame, symbolDuration) {
  const firstFrame = symbolInstance?.firstFrame || 0;
  // Animate writes "singleframe" and "playonce" in its export; with a space they are the names its own scripts use.
  const loopMode = (symbolInstance?.loop || '').replace(' ', '');
  const symbolType = symbolInstance?.symbolType || '';

  if (symbolDuration <= 0) return 0;

  if (symbolType === 'graphic' || loopMode) {
    if (loopMode === 'singleframe') {
      return firstFrame;
    }
    if (loopMode === 'playonce') {
      const absoluteFrame = firstFrame + relativeFrame;
      return absoluteFrame >= symbolDuration ? symbolDuration - 1 : absoluteFrame;
    }
    return (firstFrame + relativeFrame) % symbolDuration;
  }

  return relativeFrame % symbolDuration;
}

function getElementAlpha(element) {
  if (!element) return 1;
  const color = element.color;
  if (color?.alphaMultiplier != null) return color.alphaMultiplier; // the modes Alpha and Advanced
  if (color?.a != null) return color.a;
  if (element.Alpha?.a != null) return element.Alpha.a;
  if (element.ColorTransform?.alphaMultiplier != null) return element.ColorTransform.alphaMultiplier;
  if (element.ColorTransform?.a != null) return element.ColorTransform.a;
  return 1;
}

function getRotationZ(matrix) {
  return matrix?.Rotation?.z || 0;
}

function getScaleX(matrix) {
  return matrix?.Scaling?.x ?? 1;
}

function getScaleY(matrix) {
  return matrix?.Scaling?.y ?? 1;
}

function getPositionX(matrix) {
  return matrix?.Position?.x || 0;
}

function getPositionY(matrix) {
  return matrix?.Position?.y || 0;
}

function multiplyAffine(parent, child) {
  return {
    a: parent.a * child.a + parent.c * child.b,
    b: parent.b * child.a + parent.d * child.b,
    c: parent.a * child.c + parent.c * child.d,
    d: parent.b * child.c + parent.d * child.d,
    tx: parent.a * child.tx + parent.c * child.ty + parent.tx,
    ty: parent.b * child.tx + parent.d * child.ty + parent.ty,
  };
}

function buildSymbolMatrix(element) {
  const matrix = element?.DecomposedMatrix || {};
  const rotation = getRotationZ(matrix);
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const scaleX = getScaleX(matrix);
  const scaleY = getScaleY(matrix);

  const a = cos * scaleX;
  const b = sin * scaleX;
  const c = -sin * scaleY;
  const d = cos * scaleY;
  const x = getPositionX(matrix);
  const y = getPositionY(matrix);

  const result = SYMBOL_MATRIX_RESULT;
  result.a = a;
  result.b = b;
  result.c = c;
  result.d = d;
  // transformationPoint is already baked into Position by Adobe Animate's
  // export — applying it again would double the offset.
  result.tx = x;
  result.ty = y;
  return result;
}

function buildLeafMatrix(element) {
  const matrix = element?.DecomposedMatrix || {};
  const rotation = getRotationZ(matrix);
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const scaleX = getScaleX(matrix);
  const scaleY = getScaleY(matrix);

  const result = LEAF_MATRIX_RESULT;
  result.a = cos * scaleX;
  result.b = sin * scaleX;
  result.c = -sin * scaleY;
  result.d = cos * scaleY;
  result.tx = getPositionX(matrix);
  result.ty = getPositionY(matrix);
  return result;
}

function decomposeAffine(matrix) {
  // H-03: sqrt, not Math.hypot. Animation scales never reach the overflow range.
  const scaleX = Math.sqrt(matrix.a * matrix.a + matrix.b * matrix.b) || 0;
  const scaleYAbs = Math.sqrt(matrix.c * matrix.c + matrix.d * matrix.d) || 0;
  const determinant = matrix.a * matrix.d - matrix.b * matrix.c;
  const scaleY = determinant < 0 ? -scaleYAbs : scaleYAbs;
  const rotation = Math.atan2(matrix.b, matrix.a);

  const result = DECOMPOSED_AFFINE_RESULT;
  result.x = matrix.tx;
  result.y = matrix.ty;
  result.rotation = rotation;
  result.scaleX = scaleX;
  result.scaleY = scaleY;
  return result;
}

function computePieceBounds(piece) {
  const width = piece.width;
  const height = piece.height;
  const anchorX = piece.anchorX;
  const anchorY = piece.anchorY;
  const cos = Math.cos(piece.rotation);
  const sin = Math.sin(piece.rotation);

  const left = -anchorX * width;
  const top = -anchorY * height;
  const right = left + width;
  const bottom = top + height;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  let x = left * piece.scaleX;
  let y = top * piece.scaleY;
  let worldX = piece.x + cos * x - sin * y;
  let worldY = piece.y + sin * x + cos * y;
  minX = maxX = worldX;
  minY = maxY = worldY;

  x = right * piece.scaleX;
  y = top * piece.scaleY;
  worldX = piece.x + cos * x - sin * y;
  worldY = piece.y + sin * x + cos * y;
  if (worldX < minX) minX = worldX;
  if (worldX > maxX) maxX = worldX;
  if (worldY < minY) minY = worldY;
  if (worldY > maxY) maxY = worldY;

  x = right * piece.scaleX;
  y = bottom * piece.scaleY;
  worldX = piece.x + cos * x - sin * y;
  worldY = piece.y + sin * x + cos * y;
  if (worldX < minX) minX = worldX;
  if (worldX > maxX) maxX = worldX;
  if (worldY < minY) minY = worldY;
  if (worldY > maxY) maxY = worldY;

  x = left * piece.scaleX;
  y = bottom * piece.scaleY;
  worldX = piece.x + cos * x - sin * y;
  worldY = piece.y + sin * x + cos * y;
  if (worldX < minX) minX = worldX;
  if (worldX > maxX) maxX = worldX;
  if (worldY < minY) minY = worldY;
  if (worldY > maxY) maxY = worldY;

  const result = PIECE_BOUNDS_RESULT;
  result.minX = minX;
  result.minY = minY;
  result.maxX = maxX;
  result.maxY = maxY;
  return result;
}

function getAtlasSpriteMap(atlasData) {
  const map = new Map();
  const sprites = atlasData?.ATLAS?.SPRITES || [];
  for (let i = 0; i < sprites.length; i++) {
    const sprite = sprites[i]?.SPRITE;
    if (!sprite?.name) continue;
    map.set(sprite.name, sprite);
  }
  return map;
}

function appendSpriteInstancePiece(spriteInstance, atlasSprites, parentMatrix, parentAlpha, pieces) {
  const spriteMeta = atlasSprites.get(spriteInstance.name);
  if (!spriteMeta) return;

  const combined = multiplyAffine(parentMatrix, buildLeafMatrix(spriteInstance));
  const transform = decomposeAffine(combined);
  const width = spriteMeta.w || 1;
  const height = spriteMeta.h || 1;
  const pivotX = spriteInstance.transformationPoint?.x || 0;
  const pivotY = spriteInstance.transformationPoint?.y || 0;

  pieces.push({
    spriteName: spriteInstance.name,
    x: transform.x,
    y: transform.y,
    rotation: transform.rotation,
    scaleX: transform.scaleX,
    scaleY: transform.scaleY,
    alpha: parentAlpha * getElementAlpha(spriteInstance),
    anchorX: width !== 0 ? pivotX / width : 0,
    anchorY: height !== 0 ? pivotY / height : 0,
    width,
    height,
  });
}

function appendSymbolInstancePieces(
  symbolInstance,
  relativeFrame,
  symbolsByName,
  atlasSprites,
  symbolDurationCache,
  parentMatrix,
  parentAlpha,
  pieces
) {
  const symbolMatrix = buildSymbolMatrix(symbolInstance);
  const childDuration = getSymbolVisualDuration(
    symbolInstance.SYMBOL_name,
    symbolsByName,
    symbolDurationCache
  );
  const childFrameIndex = resolveInstanceFrameIndex(
    symbolInstance,
    relativeFrame,
    childDuration
  );

  flattenSymbolFrame(
    symbolInstance.SYMBOL_name,
    childFrameIndex,
    symbolsByName,
    atlasSprites,
    multiplyAffine(parentMatrix, symbolMatrix),
    parentAlpha * getElementAlpha(symbolInstance),
    pieces
  );
}

function appendRootTimelineElements(
  elements,
  rootRelativeFrame,
  symbolsByName,
  atlasSprites,
  symbolDurationCache,
  pieces
) {
  for (let elementIndex = 0; elementIndex < elements.length; elementIndex++) {
    const element = elements[elementIndex];
    const symbolInstance = element?.SYMBOL_Instance;
    const spriteInstance = element?.ATLAS_SPRITE_instance;

    if (symbolInstance?.SYMBOL_name) {
      appendSymbolInstancePieces(
        symbolInstance,
        rootRelativeFrame,
        symbolsByName,
        atlasSprites,
        symbolDurationCache,
        IDENTITY_AFFINE,
        1,
        pieces
      );
      continue;
    }

    if (spriteInstance?.name) {
      appendSpriteInstancePiece(
        spriteInstance,
        atlasSprites,
        IDENTITY_AFFINE,
        1,
        pieces
      );
    }
  }
}

function appendCompositeRootFrame(
  rootLayers,
  localFrame,
  symbolsByName,
  atlasSprites,
  symbolDurationCache,
  pieces
) {
  // Past its own end (a symbol in it plays longer) a timeline holds its last frame.
  const heldFrame = Math.min(localFrame, getTimelineDurationFrames(rootLayers) - 1);
  for (let layerIndex = rootLayers.length - 1; layerIndex >= 0; layerIndex--) {
    const rootFrames = rootLayers[layerIndex]?.Frames || [];
    if (rootFrames.length === 0) continue;

    const rootFrame = getFrameAtIndex(rootFrames, heldFrame);
    if (!rootFrame) continue;

    const elements = rootFrame.elements || [];
    const rootFrameStart = rootFrame.index || 0;
    const rootRelativeFrame = localFrame - rootFrameStart;
    appendRootTimelineElements(
      elements,
      rootRelativeFrame,
      symbolsByName,
      atlasSprites,
      symbolDurationCache,
      pieces
    );
  }
}

function flattenSymbolFrame(symbolName, frameIndex, symbolsByName, atlasSprites, parentMatrix, parentAlpha, pieces) {
  const symbol = symbolsByName.get(symbolName);
  if (!symbol?.TIMELINE?.LAYERS) return;

  const layers = symbol.TIMELINE.LAYERS;
  const symbolDurationCache = flattenSymbolFrame._durationCache || (flattenSymbolFrame._durationCache = new Map());
  const symbolDuration = getSymbolVisualDuration(symbolName, symbolsByName, symbolDurationCache);
  const localFrameIndex = symbolDuration > 0 ? frameIndex % symbolDuration : 0;
  const heldFrame = Math.min(localFrameIndex, getTimelineDurationFrames(layers) - 1); // as appendCompositeRootFrame

  for (let layerIndex = layers.length - 1; layerIndex >= 0; layerIndex--) {
    const layer = layers[layerIndex];
    const frame = getFrameAtIndex(layer?.Frames || [], heldFrame);
    const elements = frame?.elements || [];
    const frameStart = frame?.index || 0;
    const relativeFrame = localFrameIndex - frameStart;

    for (let elementIndex = 0; elementIndex < elements.length; elementIndex++) {
      const element = elements[elementIndex];
      const symbolInstance = element?.SYMBOL_Instance;
      const spriteInstance = element?.ATLAS_SPRITE_instance;

      if (symbolInstance?.SYMBOL_name) {
        appendSymbolInstancePieces(
          symbolInstance,
          relativeFrame,
          symbolsByName,
          atlasSprites,
          symbolDurationCache,
          parentMatrix,
          parentAlpha,
          pieces
        );
        continue;
      }

      if (spriteInstance?.name) {
        appendSpriteInstancePiece(
          spriteInstance,
          atlasSprites,
          parentMatrix,
          parentAlpha,
          pieces
        );
      }
    }
  }
}

export { ATLAS_FRAME_IDS_MAX };

export class AdobeAnimCompiler {
  static buildAtlasSpritesheetJson(atlasData) {
    const frames = {};
    const animations = {};
    const sprites = atlasData?.ATLAS?.SPRITES || [];

    for (let i = 0; i < sprites.length; i++) {
      const sprite = sprites[i]?.SPRITE;
      if (!sprite?.name) continue;
      frames[sprite.name] = {
        frame: {
          x: sprite.x,
          y: sprite.y,
          w: sprite.w,
          h: sprite.h,
        },
        rotated: !!sprite.rotated,
        trimmed: false,
        spriteSourceSize: { x: 0, y: 0, w: sprite.w, h: sprite.h },
        sourceSize: { w: sprite.w, h: sprite.h },
      };
      animations[sprite.name] = [sprite.name];
    }

    return {
      frames,
      animations,
      meta: {
        image: atlasData?.meta?.image || 'spritemap.png',
        format: atlasData?.meta?.format || 'RGBA8888',
        size: atlasData?.meta?.size || { w: 0, h: 0 },
        scale: Number(atlasData?.meta?.resolution || 1) || 1,
      },
    };
  }

  static compile(assetName, animationData, atlasData) {
    const atlasSprites = getAtlasSpriteMap(atlasData);
    const symbolEntries = animationData?.SYMBOL_DICTIONARY?.Symbols || [];
    const symbolsByName = new Map();
    const symbolDurationCache = new Map();
    const durationVisiting = new Set();
    flattenSymbolFrame._durationCache = symbolDurationCache;
    for (let i = 0; i < symbolEntries.length; i++) {
      const symbol = symbolEntries[i];
      if (symbol?.SYMBOL_name) {
        symbolsByName.set(symbol.SYMBOL_name, symbol);
      }
    }

    const rootLayers = animationData?.ANIMATION?.TIMELINE?.LAYERS || [];
    const frameRate = animationData?.metadata?.framerate || 24;
    const mainSymbolName = animationData?.ANIMATION?.SYMBOL_name || assetName;

    const clipNames = [];
    const clipNameToId = Object.create(null);
    const clipFrameStart = [];
    const clipFrameCount = [];
    const clipFrameRate = [];
    const clipBoundsMinX = [];
    const clipBoundsMinY = [];
    const clipBoundsMaxX = [];
    const clipBoundsMaxY = [];
    const clipBoundsHalfW = [];
    const clipBoundsHalfH = [];
    const framePieceStart = [];
    const framePieceCount = [];
    const layers = new PieceLayers();
    let assetMinX = Infinity;
    let assetMinY = Infinity;
    let assetMaxX = -Infinity;
    let assetMaxY = -Infinity;
    const piecesScratch = [];

    const emitClip = (clipName, discreteFrameCount, frameBuilder) => {
      if (!clipName || discreteFrameCount <= 0 || clipNameToId[clipName] != null) return;

      clipNameToId[clipName] = clipNames.length;
      clipNames.push(clipName);
      clipFrameStart.push(framePieceStart.length);
      clipFrameCount.push(discreteFrameCount);
      clipFrameRate.push(frameRate);

      let clipMinX = Infinity;
      let clipMinY = Infinity;
      let clipMaxX = -Infinity;
      let clipMaxY = -Infinity;

      for (let localFrame = 0; localFrame < discreteFrameCount; localFrame++) {
        piecesScratch.length = 0;
        frameBuilder(localFrame);

        const start = layers.count;
        framePieceCount.push(piecesScratch.length);

        let frameMinX = Infinity;
        let frameMinY = Infinity;
        let frameMaxX = -Infinity;
        let frameMaxY = -Infinity;

        for (let i = 0; i < piecesScratch.length; i++) {
          const piece = piecesScratch[i];
          layers.add(layers.pieceOf(piece.spriteName, piece.anchorX, piece.anchorY), piece.x, piece.y,
            Math.cos(piece.rotation), Math.sin(piece.rotation), piece.scaleX, piece.scaleY, piece.alpha);

          const bounds = computePieceBounds(piece);
          if (bounds.minX < frameMinX) frameMinX = bounds.minX;
          if (bounds.minY < frameMinY) frameMinY = bounds.minY;
          if (bounds.maxX > frameMaxX) frameMaxX = bounds.maxX;
          if (bounds.maxY > frameMaxY) frameMaxY = bounds.maxY;
        }

        framePieceStart.push(layers.closeRun(start));

        if (piecesScratch.length === 0) {
          frameMinX = 0;
          frameMinY = 0;
          frameMaxX = 0;
          frameMaxY = 0;
        }

        if (frameMinX < clipMinX) clipMinX = frameMinX;
        if (frameMinY < clipMinY) clipMinY = frameMinY;
        if (frameMaxX > clipMaxX) clipMaxX = frameMaxX;
        if (frameMaxY > clipMaxY) clipMaxY = frameMaxY;
      }

      if (!Number.isFinite(clipMinX)) {
        clipMinX = 0;
        clipMinY = 0;
        clipMaxX = 0;
        clipMaxY = 0;
      }

      clipBoundsMinX.push(clipMinX);
      clipBoundsMinY.push(clipMinY);
      clipBoundsMaxX.push(clipMaxX);
      clipBoundsMaxY.push(clipMaxY);
      clipBoundsHalfW.push(Math.max(Math.abs(clipMinX), Math.abs(clipMaxX)));
      clipBoundsHalfH.push(Math.max(Math.abs(clipMinY), Math.abs(clipMaxY)));
      if (clipMinX < assetMinX) assetMinX = clipMinX;
      if (clipMinY < assetMinY) assetMinY = clipMinY;
      if (clipMaxX > assetMaxX) assetMaxX = clipMaxX;
      if (clipMaxY > assetMaxY) assetMaxY = clipMaxY;
    };

    durationVisiting.clear();
    const mainClipFrameCount = getTimelineVisualDuration(
      rootLayers,
      symbolsByName,
      symbolDurationCache,
      durationVisiting
    );
    emitClip(mainSymbolName, mainClipFrameCount, (localFrame) => {
      appendCompositeRootFrame(
        rootLayers,
        localFrame,
        symbolsByName,
        atlasSprites,
        symbolDurationCache,
        piecesScratch
      );
    });

    for (let i = 0; i < symbolEntries.length; i++) {
      const symbolName = symbolEntries[i]?.SYMBOL_name;
      if (!symbolName || symbolName === mainSymbolName) continue;

      durationVisiting.clear();
      const symbolFrameCount = getSymbolVisualDuration(
        symbolName,
        symbolsByName,
        symbolDurationCache,
        durationVisiting
      );
      emitClip(symbolName, symbolFrameCount, (localFrame) => {
        flattenSymbolFrame(
          symbolName,
          localFrame,
          symbolsByName,
          atlasSprites,
          IDENTITY_AFFINE,
          1,
          piecesScratch
        );
      });
    }

    if (!Number.isFinite(assetMinX)) {
      assetMinX = 0;
      assetMinY = 0;
      assetMaxX = 0;
      assetMaxY = 0;
    }

    flattenSymbolFrame._durationCache = undefined;

    return {
      name: assetName,
      clipNames,
      clipNameToId,
      clipFrameStart: Uint32Array.from(clipFrameStart),
      clipFrameCount: Uint16Array.from(clipFrameCount),
      clipFrameRate: Float32Array.from(clipFrameRate),
      assetBoundsMinX: assetMinX,
      assetBoundsMinY: assetMinY,
      assetBoundsMaxX: assetMaxX,
      assetBoundsMaxY: assetMaxY,
      clipBoundsMinX: Float32Array.from(clipBoundsMinX),
      clipBoundsMinY: Float32Array.from(clipBoundsMinY),
      clipBoundsMaxX: Float32Array.from(clipBoundsMaxX),
      clipBoundsMaxY: Float32Array.from(clipBoundsMaxY),
      clipBoundsHalfW: Float32Array.from(clipBoundsHalfW),
      clipBoundsHalfH: Float32Array.from(clipBoundsHalfH),
      framePieceStart: Uint32Array.from(framePieceStart),
      framePieceCount: Uint16Array.from(framePieceCount),
      ...layers.tables(),
    };
  }

  /**
   * The first global frame id of each big atlas animation, by its index (null with no big atlas): 20 bits in the piece
   * tables' layer words (frameIds.js). An atlas of ATLAS_FRAME_IDS_MAX + 1 frames or more does not fit them (a character
   * would draw another's pieces): the scene does not load.
   */
  static atlasFrameStarts(spriteSheetRegistry) {
    const bigAtlas = spriteSheetRegistry.spritesheets?.get('bigAtlas');
    if (!bigAtlas?.animations || !bigAtlas.indexToName) return null;

    const totalAnimations = bigAtlas.totalAnimations || 0;
    const frameStartByAnimIndex = new Uint32Array(totalAnimations);
    let currentOffset = 0;
    for (let animIndex = 0; animIndex < totalAnimations; animIndex++) {
      frameStartByAnimIndex[animIndex] = currentOffset;
      const animName = bigAtlas.indexToName[animIndex];
      const animData = animName ? bigAtlas.animations[animName] : null;
      currentOffset += animData ? animData.frameCount : 1; // as textureMetadata.js: an animation of no frames takes no id
    }
    if (currentOffset > ATLAS_FRAME_IDS_MAX) {
      const sheets = framesBySheet(spriteSheetRegistry.spritesheets || [], (name) => bigAtlas.animations[name]?.frameCount || 0);
      throw new Error(atlasFramesError(currentOffset, sheets, "a character would draw another frame's pieces"));
    }
    return frameStartByAnimIndex;
  }

  /**
   * Fill a character's `pieceTextureId`: the first global frame of each piece's sprite in the big atlas.
   * @param {object} asset compiled (its ids 0 so far)
   * @param {string} sheetName its sheet in the atlas
   * @param {typeof import('../core/spriteSheetRegistry.js').SpriteSheetRegistry} spriteSheetRegistry
   * @param {Uint32Array | null} [frameStarts] atlasFrameStarts's, which a caller with many characters reads once
   */
  static finalizeTextureIds(asset, sheetName, spriteSheetRegistry, frameStarts = this.atlasFrameStarts(spriteSheetRegistry)) {
    if (frameStarts === null) return;
    const { animations } = spriteSheetRegistry.spritesheets.get('bigAtlas');
    asset.pieceSpriteNames.forEach((spriteName, piece) => {
      const animName = spriteSheetRegistry.getBigAtlasAnimName(sheetName, spriteName);
      const animIndex = animName ? animations[animName]?.index : undefined;
      asset.pieceTextureId[piece] = animIndex === undefined ? 0 : frameStarts[animIndex];
    });
  }
}
