// F4: the WebAssembly kernels' column tables, written once. A table is a row of u32 slots in the kernel's memory: a
// column's byte offset, or a value. Its client fills it by these names, and its kernel reads it by index:
// scripts/buildWasm.mjs writes each list as the kernel's C enum (wasm/gen/<kernel>Table.h, gitignored; the names in
// UPPER_SNAKE after the kernel's prefix, then its count: scripts/kernelHeaders.mjs). Slots are appended, never moved.
// This module imports nothing, so a build can read the tables of any revision (tests/asan/asanBuild.mjs).

/** wasm/bulletTick.c's. */
export const BULLET_TICK_SLOTS = [
  'bActive', 'bX', 'bY', 'bPrevX', 'bPrevY', 'bVx', 'bVy', 'bSpeed', 'bRotC', 'bRotS', 'bDamage', 'bOwner', 'bShooter',
  'bOwnerLife', // u16: the owner's life (tLife's low 16 bits) at the shot
  'oActive', // the active list, u16 (u32 with wideSlots): [0] the count, then the bullets that stay
  'oImpacts', // f32 × 6 per impact: entity, damage, x, y, owner, shooter type + 256 × the owner's life
  'oReturned', // u32: the bullets that hit, in the walk's order, for returnToPool
  // i32: [0] the active list's next slot, [1] impacts written, [2] their cap, [3] returned; and the hit of a bullet that the
  // tick's loop left to go through it: [4] whom, [6] an f64, how far. [5]: the step's own (gone_t's met).
  'results',
  'tActive', 'tX', 'tY', 'tRotC', 'tRotS', 'tLife',
  'cActive', 'cShape', 'cLayer', 'cOffX', 'cOffY', 'cRadius', 'cWidth', 'cHeight',
  'cPolyCount', 'cFixtureCount', 'cPvx', 'cPvy', 'cPnx', 'cPny', 'cTrigger',
  'gGrid', // the grid's first cell: [count:u8, pad:3, ids × maxEntitiesPerCell] per cell (u16, u32 with wideIds)
  'gStamp', // u32 per entity: the ray that last tested it (Ray._rayGenStamp's role)
  'gGen', // a value: the last ray's number, kept here between calls
  // ColliderFixture: a compound polygon's convex pieces, a list per entity from its head (0xffff ends it).
  'fActive', 'fNext', 'fVertCount', 'fVx', 'fVy', 'fNx', 'fNy', 'fHead',
  'fMax', // a value: the pool's size, which bounds a walk whose list another worker is relinking
  // ChainPoints: x, y pairs, and each entity's first point, count and whether the last joins the first.
  'pXY', 'pBegin', 'pCount', 'pLoop',
  'bHits', // u32: the collision layers the bullet hits, a bit each
  'bPierce', // u16: how many it can still go through, and 0x100 once it has gone through one
  'bThrough', // u32 × 8: whom it has gone through, the last seven (an id, 12 bits of its life above it) and a bit for each before
  'rActive', 'rStatic', // RigidBody's, in a scene with physics: what stands still stops a bullet that goes through others
];

/** wasm/rayCast.c's. */
export const RAY_TABLE_COLUMNS = [
  'gInvCell', 'gInvCellHigh', // a value, f64: 1 / the cell's size
  'gCell', 'gCellHigh', // a value, f64: the cell's size
  'gSkinSlop', 'gSkinSlopHigh', // a value, f64: Box2D's linear slop (Ray._skinSlop)
  'gCols', 'gRows', 'gCellBytes', 'entities', // values
  'gGrid', // the grid's first cell: [count:u8, pad:3, ids × maxEntitiesPerCell] per cell (u16, u32 with wideIds)
  'tActive', 'tX', 'tY', 'tRotC', 'tRotS',
  'cActive', 'cShape', 'cLayer', 'cOffX', 'cOffY', 'cRadius', 'cWidth', 'cHeight',
  'cPolyCount', 'cFixtureCount', 'cPvx', 'cPvy', 'cPnx', 'cPny',
  'fActive', 'fNext', 'fVertCount', 'fVx', 'fVy', 'fNx', 'fNy', 'fHead', 'fMax',
  'pXY', 'pBegin', 'pCount', 'pLoop',
  'cMask', // Collider.collisionMask (N-689)
];

/** wasm/meshCorners.c's. */
export const MESH_CORNER_SLOTS = [
  'out', 'count', 'step', 'entity', 'gen', 'genLen', 'last', 'lastLen',
  'vertOffset', 'vertCount', 'indexOffset', 'indexCount', 'geomN',
  'vertexX', 'vertexY', 'uvU', 'uvV', 'vertCap', 'indices', 'indexCap',
  // E-118, rewrite_verts only: the UV generations captured this frame and drawn, and their lengths.
  'uvGen', 'uvGenLen', 'lastUv', 'lastUvLen',
  // DX-MESHUPLOAD, written by the kernel: the rows the call rewrote, [firstRow, pastRow); firstRow >= pastRow: none.
  'firstRow', 'pastRow',
  // E-453, rewrite_verts only: the UV batch's indices, its span table (each entity's first index there and their count,
  // 2 u32 an entity) and the entities it covers; written by the kernel, the indices the call rewrote,
  // [firstIndex, pastIndex).
  'drawIndices', 'span', 'spanLen', 'firstIndex', 'pastIndex',
];

/** wasm/shadowStamp.c's. */
export const STAMP_SLOTS = [
  'sun', 'sunN', 'lights', 'lightBegin', 'lightEnd', 'lightStride', 'maxPL', 'maxPE',
  'tmpIdx', 'dist', 'order', 'keep', 'tmpCap',
  'gridCounts', 'gridStarts', 'gridItems', 'gridCountsCap', 'gridItemsCap',
  'stamp', 'stampCap', 'stampBase', 'stampLightIdx',
  // E-358: 'nearDist' is the casters' records of nearest lights (maxShadowsPerEntity pairs of a float distance and an
  // int32 light, 8 bytes a pair); the stamp does not read 'nearSlot' (the float32 test module,
  // wasm/test/shadowStampF32.c, keeps its own light slots there).
  'nearDist', 'nearSlot', 'nearCount',
  // E-160: the casters' x and y packed in the grid's order, each caster's cell, the candidates' double distances.
  'packedX', 'packedY', 'cellOf', 'dist64',
  // E-331: the caster scan's x, y and bounds for this call's rows (pack_casters_keyed_scan_xy), 0 when the rows bring
  // their own.
  'scanX', 'scanY', 'scanBounds',
];

/** wasm/visibilityGather.c's. */
export const GATHER_SLOTS = [
  'nRows', // Grid's neighbour rows: the light's row is [count, ids...] at light * stride
  'nStride', // a value: the row stride, in ids
  'tActive', 'tX', 'tY', 'tRotC', 'tRotS',
  'oActive', 'oBlock', // LightOccluder
  'cActive', 'cShape', 'cRadius', 'cWidth', 'cHeight', 'cOffX', 'cOffY', 'cPolyCount', 'cPolyX', 'cPolyY',
  'cCentroidX', 'cCentroidY', 'cFixtures',
  'fHeads', // a value: ColliderFixture.head's length (0: no fixture pool); an entity past it has no solid
  'bActive', 'pX', 'pY', 'pRotC', 'pRotS', 'qX', 'qY', 'qRotC', 'qRotS',
  'bInterpolate', // a value: 1 when pre-render interpolates the physics pose
  'vKind', 'vCx', 'vCy', 'vCr', 'vVertStart', 'vVertCount', 'vVertsX', 'vVertsY', // the gather scratch
  'vMaxOccluders', // a value: the scratch's occluder cap
  'eEvents', // the event records
  'eSelfLit', // a value: 1 when the light's packed occluders are self-lit candidates
  'results', // i32: [0] occluders packed, [1] vertices packed, [2] events, [3] 1 when the cap stopped the walk
  // OL-12: optional (0: not asked for). An int32 a packed occluder: its code for the walls' rows (lampWallRow.js
  // wallEdgeCode: its entity's G-buffer id and its opacity). Asked for, no occluder event is sent: the rows need
  // nothing else of a packed occluder.
  'vOccCode',
];
/**
 * N-158: the slot of the gather table where the light's doubles start (8-byte aligned): lx, ly, radius, alpha, then a
 * cone's edges e1x, e1y, e2x, e2y, written before each gather call (the calls take integers only: E-85).
 */
export const GATHER_ARGS_SLOT = 48;

/**
 * wasm/visibilitySweep.c's: byte offsets, then counts and capacities. The edge terms are indexed like the vertex pool
 * (edge i of a polygon is vertex vertStart + i to the next), the circle terms like the occluders.
 */
export const SWEEP_SLOTS = [
  'kind', 'cx', 'cy', 'cr', 'vertStart', 'vertCount', 'vertsX', 'vertsY',
  'outX', 'outY', 'maxVerts',
  'evKey', 'evC', 'evS', 'evOcc', 'evType', 'sort', 'maxEvents',
  'occOpen', 'occClose', 'occValid', 'seen', 'occCache',
  'active', 'maxActive',
  'consts', 'fullC', 'fullS', 'fullSegs',
  'polarDist', 'polarOwner', 'polarCos', 'polarSin', 'polarPseudo', 'polarBins',
  'rayAng', 'rayCos', 'raySin', 'rayBest',
  'ownerSeen', 'ownerSeenCap', 'ownerStamp',
  'edgeFx', 'edgeFy', 'edgeEx', 'edgeEy', 'edgeTn',
  'edge32Fx', 'edge32Fy', 'edge32Ex', 'edge32Ey', 'edge32Tn',
  'circDx', 'circDy', 'circDd', 'circR2',
  'occF32',
  'results',
  // OL-4: optional (0: not asked for). 'outOcc': for each vertex of the polygon, what its ray hit (lampWallRow.js makes
  // a lamp's row of it): the occluder's index in the light's list, -1 for a free ray (the vertex past the radius),
  // -2 - entity for a compound solid's boundary (the polar bins' owner). 'rayOcc': the merge's scratch for it, a word a
  // ray.
  'outOcc', 'rayOcc',
  // OL-11: wall_row's. 'occCode': each occluder of the light's list as the row names it (its entity's id and its
  // opacity: lampWallRow.js wallEdgeCode), an int32 each; 'rowOut': the row, floats; 'rowMarks': its scratch,
  // ROW_BINS + 1 int32.
  'occCode', 'rowOut', 'rowMarks',
];

/** wasm/solidSegments.c's context table. */
export const SOLID_CTX = [
  'dist', // f32[512]: each bin's nearest hit (the JS's _polarDist)
  'owner', // i32[512]: who stamped it (_polarOwner)
  'active', // i32: set to 1 when a bin is stamped (_polarActive)
  'cos', // f64[512]: cos of bin b's centre ray (the JS's _polarCos[2b + 1])
  'sin', // f64[512]: sin of it (_polarSin[2b + 1])
  'cosF', // f32[516]: 'cos' rounded to float, then [0..3] again (four-lane loads at bin 511)
  'sinF', // f32[516]
  'tan', // f64[65]: tan(k pi / 256); [0] = 0, [64] = 1
];

/** wasm/preRenderCollect.c's. */
export const COLLECT_SLOTS = [
  'list', // the sprite query's entity list, or 0 for a scan of every index
  'listU32', // a value: 1 when the list holds 32-bit ids, 0 for 16-bit
  'tActive', 'tX', 'tY', 'tRotC', 'tRotS',
  'sActive', 'sVisible', 'sHalfW', 'sHalfH', 'sSheet', 'sMask',
  'cVisualRange',
  'oY', 'oType', 'oIndex', 'oX', 'oPy', 'oRotC', 'oRotS',
  'results', // i32: [0] the collector's count, [1] sprites queued or full, [2] 1 once the collector was full
  // MODE_BODIES: RigidBody.active, the latched pose (x, y, rotC, rotS) and the one before it (0 when none).
  'bActive', 'pX', 'pY', 'pRotC', 'pRotS', 'qX', 'qY', 'qRotC', 'qRotS',
  'bInterpolate', // a value: 1 when pre-render interpolates the physics pose
  // MODE_SORT_Y: SpriteRenderer's anchor, scale and own facing, the last texture, the frame sizes.
  'sAnchorX', 'sAnchorY', 'sScaleX', 'sScaleY', 'sInherit', 'sFaceC', 'sFaceS',
  'eLastTexture', 'eFrameW', 'eFrameH',
  'eFrames', // a value: the frame sizes' length
  // DX-WORLD3D: Transform.z (px of height above the floor) and the collector's z column (the queue's, as the pose's).
  'tZ', 'oZ',
  // ShadowCaster.active in a frame where a shadow may fall in the view from past it (0: in none, and the walks ask nothing).
  'cCasts',
  // E-702: per entity, the row the collect wrote for its sprite or piece root this frame (int32), stored beside the row:
  // pre-render's _spriteRowOf, which its _drawnPose reads (the collectRowOf region).
  'oRowOf',
  'oFlatRows', // a value: how many of the collector's first rows hold a turn of (1, +0) and a z of +0 already
  // With cCasts: how tall a caster stands (ShadowCaster.heightMultiplier) and its silhouette's own frame, scale and anchor
  // (setSprite({ frame }): textureId + 1, 0 none; scale 0 and anchor NaN the sprite's).
  'cHeight', 'cTexture', 'cTexScaleX', 'cTexScaleY', 'cTexAnchorX', 'cTexAnchorY',
  // With cCasts, float32 values: where the walk's shadows land, in screen px on the view's axes. The sun's shift a px of
  // height, the px of height a drawn px of a caster stands, how far a lamp past the view throws one a px of height and at
  // most, and how much narrower than the cull's box the view a shadow counts in is, on each side.
  'lSunX', 'lSunY', 'lTop', 'lLampK', 'lLampReach', 'lInsetX', 'lInsetY',
];

/** wasm/preRenderEmit.c's. */
export const EMIT_SLOTS = [
  'cType', 'cIndex', 'cY', 'stashX', 'stashY', 'stashRc', 'stashRs',
  'sScaleX', 'sScaleY', 'sAlpha', 'sTint', 'sAnchorX', 'sAnchorY', 'sInherit', 'sRotC', 'sRotS',
  'sRepeatX', 'sRepeatY', 'sTileMode', 'sTileOffU', 'sTileOffV', 'sHalfW', 'sHalfH',
  'sSheet', 'sAnim', 'sAnimated', 'sRate', 'sLoop', 'sZ',
  'scActive', 'scH', 'scOffX', 'scOffY',
  'aFrame', 'aLastTex',
  'tSheetSpans', 'tSheets', 'tFrameCount', 'tFrameStart', 'tAnims', 'tFrameW', 'tFrameH', 'tFrames',
  'qX', 'qY', 'qScaleX', 'qScaleY', 'qRotC', 'qRotS', 'qAlpha', 'qTint', 'qTexture', 'qAnchorX', 'qAnchorY',
  'qType', 'qSortKey', 'qRepeatX', 'qRepeatY', 'qTileMode', 'qTileOffU', 'qTileOffV', 'qTileMulX',
  'qTileMulY', 'qShadowH', 'qShadowOffX', 'qShadowOffY',
  'rWarns', 'rForeign', 'rCounts',
  // W4c: the sprites' dirty flags, the rows of the queue buffer being written as it last held them (type, entity,
  // frame, animation state) and the length of the frame column (a value, not an offset).
  'sDirty', 'pType', 'pEntity', 'pFrame', 'pAnim', 'aEntities',
  // W27: AdobeAnimComponent's columns (DX-GPUANIM: its clock's start and rate); the asset directory (0: no Adobe tables
  // this frame, so a frame with a root is declined) and its records (a value).
  'aaActive', 'aaStart', 'aaRate', 'aaLoop', 'aaAsset', 'aaClip',
  'aaScaleX', 'aaScaleY', 'aaAnchorX', 'aaAnchorY', 'aaRotC', 'aaRotS', 'aaAlpha', 'aaTint',
  'adDir', 'adAssets',
  // The glow rows (type 3): LightEmitter's columns ('lColor' 0: not in the memory, so they are listed for the JS), the
  // light entity's Transform x and y, and the halo's texture (a value: _resolveBuiltinTextureId('_lightHalo'), E-498's
  // compact glow, every halo's since E-547). DX-LIGHTAPI: brightness, radius, glowOffsetY and glow, in the slots
  // intensity, its root, the glow's height and hasGlowSprite had (append, don't move).
  'lColor', 'lBrightness', 'lRadius', 'lGlowOffset', 'lGlow', 'tX', 'tY', 'lGlowTexture',
  // The LiquidFun rows (type 7): their default texture (a value: _resolveBuiltinTextureId('_whiteCircle')), the emit's
  // doubles ('eParams'[0]: the pose alpha), the render buffer's columns ('lfX' 0: not in the memory, so a frame with one
  // is declined; x, y and alpha may be views of LiquidFun's heap in Box2D's memory; 'lfBaseAlpha' may be 0),
  // pre-render's previous positions and how many of them to interpolate from (a value, 0 without interpolation).
  'lfWhiteTexture', 'eParams',
  'lfX', 'lfY', 'lfScaleX', 'lfScaleY', 'lfAlpha', 'lfBaseAlpha', 'lfRotC', 'lfRotS', 'lfTint', 'lfTexture',
  'lfPrevX', 'lfPrevY', 'lfPrevCount',
  // E-177: the queue's key column (0: a queue without one, or one whose frames are not keyed): a sprite row's entity,
  // KEY_CHANGED or-ed in when its statics changed since the emit before (E-189: with KEY_TEX_ONLY too when its texture
  // alone did); a keyed LiquidFun particle's (E-194) its own; KEY_NONE for every other row.
  'qKey',
  // E-177: SpriteRenderer.keyedDirty (set by whatever changes a sprite's statics; the emit clears it as it flags them).
  // E-189: bit 1 (KEYED_DIRTY_STATICS, what the setters write) any static, bit 2 (KEYED_DIRTY_TEXTURE, the persist
  // path's clock and repairs) the texture alone.
  'sKeyedDirty',
  // E-188: the keyed records' epoch (a value, from 1: pre-render moves it when Pixi asks for every statics again, which
  // makes every record stale).
  'keyEpoch',
  // DX-LIGHTOFFSET: the glow rows' light offset (local px) and the light entity's facing that turns it.
  'lOffsetX', 'lOffsetY', 'tRotC', 'tRotS',
  // E-194: the keyed LiquidFun particles' records (KEYED_RECORD_WORDS u32 a particle index, under 'keyEpoch'; 0:
  // LiquidFun rows keyless), the key of particle 0 (a value: past the decorations' keys) and how many records (a value).
  'lfKeyed', 'lfKeyBase', 'lfKeyedCount',
  // E-194 step 2: the compare epoch each particle's record was last checked at (u32 an index; 0: every record read) and
  // the current one (a value, from 1): no static can have changed since a record checked at it.
  'lfChecked', 'lfCmpEpoch',
  // E-312, keyed frames v2: a keyed row's KEY_CHANGED says its statics changed in a queue frame after 'kSince', the frame
  // Pixi last drew keyed (a value; 0: none yet, every keyed row marked), so a queue frame Pixi skips loses no change.
  // 'kChange': K_CHANGE_WORDS u32 an entity, the queue frame its statics last changed, the one its texture last did and
  // (N-238) the last one it was emitted in; 'lfChange': CHANGE_WORDS u32 a keyed LiquidFun particle, the frame its
  // record last changed and the last one it was emitted in (0 for each: the old marks, this frame's changes only).
  // 'kFrame': the queue frame being written (a value). N-238: a key missing from the queue frame before (it entered the
  // view; the emitted frames start at 0, never) counts as changed in this one: a mark it took in a frame Pixi never drew
  // keyed, while it was out of view in the one Pixi then drew keyed, would otherwise be lost, its statics never sent.
  'kChange', 'lfChange', 'kFrame', 'kSince',
  // E-312 step 2: 1 when nothing reads an unmarked keyed sprite row's statics this frame (a value): the emit leaves its
  // tint and anchor unwritten (Pixi's statics texture holds them by key). Its alpha and scale it writes every frame: the
  // per-row passes read them (sprite_row).
  'kSkip',
  // DX-GLOWRADIUS: the glow rows' halo radius (LightEmitter.glowRadius, px; 0: 0.85 of the light's radius).
  'lGlowRadius',
  // DX-GPUANIM: the sprites' clock starts (SpriteRenderer.animationStart; 'sRate' above is animationRate) and the
  // frame's clock time (a value: the worker's _clockNow).
  'sStart', 'clockNow',
  // DX-GPUANIM phase 4: the keyed queue's animation records (renderQueueLayout's animStart and animWord; 0 in every other
  // queue): a sprite whose frame the GPU picks carries its clock there instead of its frame ('qAnimStart': start |
  // loop << 30; 'qAnimWord': ANIM_RECORD | clip << 16 | rate as an f16; 0 for a row that shows its texture).
  'qAnimStart', 'qAnimWord',
  // DX-GPUANIM phase 5: LpcAnimComponent's columns (EMIT_LPC_COLUMNS), in the Adobe ones' order (0 without the
  // component).
  'lpActive', 'lpStart', 'lpRate', 'lpLoop', 'lpAsset', 'lpClip',
  'lpScaleX', 'lpScaleY', 'lpAnchorX', 'lpAnchorY', 'lpRotC', 'lpRotS', 'lpAlpha', 'lpTint',
  // DX-GPUANIM phase 6: the keyed queue's instance counts (0 unless the GPU expands piece roots), SpriteRenderer.active
  // and the roots' last emitted records. DX-ONEPATH: without 'qPieces' a root has no row (held back: Pixi's by-row batch
  // has not yet said its clip table holds the piece clips, or its shadow maps that they draw keyed caster rows, both
  // told at load before the first frame); the emit never expands one into its layers.
  'qPieces', 'sActive', 'rootKeyed',
  // DX-ONEPATH decision 2: the sheet map, the global animation of each (sheet, state) from its sheet's span
  // ('tSheetSpans').
  'tSheetMap',
  // DX-WORLD3D: the collector's z column (beside 'stashX'..'stashRs') and the queue's: each row's height above the
  // floor, its entity's, 0 for every row with no height.
  'stashZ', 'qZ',
  // DX-WORLD3D 1d: Transform.z, a glow's entity's height (its halo drawn that much higher, as its light is).
  'tZ',
  // N-677: Transform.lifeEnd, the pre-render frame each entity's life last ended in (a despawn stamps it), and this
  // frame's number (a value, stamped before the collect): a slot whose life ended in this frame may have been recycled
  // between the collect and the emit. 'tLifeEnd' 0 where the lives are not in the memory: no row is checked.
  'tLifeEnd', 'eDrawFrame',
];

/** wasm/gpuPack.c's: the queue columns the kernel reads, by renderQueueLayout's names. */
export const GPU_PACK_COLUMNS = [
  'x', 'y', 'scaleX', 'scaleY', 'rotC', 'rotS', 'alpha', 'tint', 'textureId', 'anchorX', 'anchorY',
  'tileMulX', 'tileMulY', 'tileOffsetU', 'tileOffsetV', 'shadowH', 'shadowOffX', 'shadowOffY',
  // DX-GPUANIM phase 4: the keyed queue's animation records (src/render/animRecord.js), optional: a queue without them
  // packs its textures. A row whose animWord is non-zero sends it as its statics' word 6 and its animStart as word 4,
  // and the GPU picks its frame.
  'animStart', 'animWord',
  // DX-GPUANIM phase 6: the instances of a row the GPU expands (renderQueueLayout's pieces, u8: a piece root's layers, 0
  // for a plain row), optional: the by-row keyed pack reads it only in a frame whose emit wrote it (keyed.pieces).
  'pieces',
  // DX-WORLD3D 1b: the rows' height above the floor (renderQueueLayout's z, px of height, positive up): the by-row pose
  // blocks' fifth, as the lift it draws (z times the camera's heightScaleY; keyed_pose_diff).
  'z',
];

/**
 * wasm/spatialPublish.c's neighbour aggregates (src/util/neighborAggregatesSpec.js writes it): where each region is,
 * and the nearest columns' slots per entity (a value). The header is 16 words; a config per type follows it.
 */
export const AGGREGATE_SLOTS = [
  'class', 'configs', 'sepX', 'sepY', 'sepN', 'cohX', 'cohY', 'cohN', 'velX', 'velY', 'nearId', 'nearD2', 'nearN', 'nearSlots',
];

/**
 * wasm/painterRadix.c's: a painter state's arrays, the JS painter state's order, scratch, prevKey and prevRows (the keys
 * and rows the order was made from, by place in the list), runHeads (u32 per row) and runLen (u32 per slot)
 * (createPainterState, tests/reference/painterJs.mjs), then the kernel's histograms (PAINTER_HIST_WORDS u32, the JS
 * radix's radixHist4) and its two ordinal buffers for the key-value variants (u32 per row).
 */
export const PAINTER_SLOTS = ['order', 'scratch', 'prevKey', 'prevRows', 'runHeads', 'runLen', 'hist', 'ordsA', 'ordsB'];

/** wasm/navFlowfield.c's. */
export const FLOWFIELD_SLOTS = [
  'walk', // u8 per cell: NavGrid's walkability, 0 = blocked
  'width', // gridWidth
  'height', // gridHeight
  'maxDist', // scratch.maxDistance: the last bucket
  'state', // u8 per cell: S_*
  'dist', // u16 per cell: scratch.distance
  'dir', // u8 per cell: scratch.direction (DIRECTION)
  'next', // i32 per cell: the bucket lists, toward the tail
  'prev', // i32 per cell: toward the head
  'head', // i32 per bucket, maxDistance + 1
  'sums', // u32 per cell: the smoothing's row sums
  'quotient', // i8, QUOTIENT_BYTES: the smoothing's rounded quotients
  'out', // i8 pairs per cell: the smoothed vectors (scratch.smoothedVectors)
  // E-207: astar_path's (navAstar.js's searchAstar).
  'aG', // u32 per cell: the cost from the start (heapGCost)
  'aF', // u32 per cell: g plus the octile estimate (heapFCost)
  'aCame', // u32 per cell: the cell it was reached from (cameFrom)
  'aGen', // u32 per cell: 2 * search open, 2 * search + 1 closed (stamp, inOpenSet)
  'aHeap', // u32 per cell: the open set's heap (heapCell)
  'aPos', // u32 per cell: a cell's place in the heap (heapPos)
  'aPath', // u32 per path cell: the path, origin first (pathResult)
  'aPathMax', // the path's room: maxPathLength
  'aSearch', // the search counter the generations come from (written here)
  'aKey', // u32 per heap place: the f of the cell there, so the sifts compare without a second load
];

/** wasm/childCompose.c's (N-711: logic's walk of the entity trees, src/core/childLinks.js). */
export const CHILD_COMPOSE_SLOTS = [
  // The child list's, in the engine block (ChildLinks over the childWalk region): per entry, in depth order.
  'list', // i32: the entry's entity
  'kind', // u8: CHILD_BODYLESS (0), CHILD_KINEMATIC, CHILD_OTHER_BODY
  'turn', // f32: the localRotation its cos and sin are of (NaN: none yet)
  'cos', // f32: cos(turn)
  'sin', // f32: sin(turn)
  'queued', // u8 per entity: queued as an orphan since the list was built
  // Transform's.
  'parent', // u16 (u32 with wide ids): the entity followed
  'active', 'life', 'parentLife', 'x', 'y', 'rotation', 'rotC', 'rotS', 'localX', 'localY', 'localRot', 'z', 'localZ',
  // E-698: u8 per entity, Transform._poseMoved and _poseTurned (the link region's): set where the walk changed a pose.
  'moved', 'turned',
  'none', // a value: the parent column's none (0xffff, 0xffffffff with wide ids)
];

/** wasm/facingScan.c's (WS-1: the facing pass's scan, src/core/facingScanClient.js), a table per facing component. */
export const FACING_SCAN_SLOTS = [
  // The worker's slice of the logicScan region (logicScanLayout.js).
  'ids', // u32: the chunk of the type's list the kernel tests
  'out', // u32: the ids it keeps, in list order
  'active', // u8: Transform.active
  'facingFrom', // u8: the component's FACING_FROM
  'body', // u8: RigidBody.active
  'directionIndex', // u16: the component's direction drawn (NO_DIRECTION: none yet)
  'notified', // u16: the direction onDirectionChanged last heard
  'vx', // f32: RigidBody.vx, px/s (Box2D's memory)
  'vy', // f32: RigidBody.vy
];

/** wasm/screenScan.c's (WS-5: the screen pass's scan, src/core/screenScanClient.js), its logic worker's table. */
export const SCREEN_SCAN_SLOTS = [
  // The worker's slice of the logicScan region (logicScanLayout.js).
  'ids', // u32: the chunk of the type's list the kernel tests
  'active', // u8: Transform.active
  'x', // f32: Transform.x
  'y', // f32: Transform.y
  'seen', // u8: on screen when onScreenEnter / onScreenExit last told it (logicWorker.js previousScreenVisibility)
  'visited', // u32, the kernel's: the active ids up to the one it stopped at
  'on', // u32, the kernel's: whether the one it stopped at is on screen (1) or off (0)
];

/**
 * wasm/childPlace.c's (WS-7: pre-render's children passes, src/workers/childPlaceClient.js). Written whole each frame
 * before the compose (the pose columns Transform is bound to then: the held logic frame's copy when one is held), its
 * rows and sort line before the placement.
 */
export const CHILD_PLACE_SLOTS = [
  // Transform's.
  'list', // i32: the child list logic published (Transform.childList), parents before children
  'parent', // u16 (u32 with wide ids)
  'active', // u8
  'drawnApart', // u8 per entity: a parent drawn apart from Transform (RigidBody.active held, the marks, or active)
  'x', 'y', 'rotC', 'rotS', 'z', // f32: Transform's pose as the frame reads it
  'localX', 'localY', 'localRot', 'localZ', // f32: the live local poses
  // N-714: the held logic frame's local poses and the frame each was copied in (the live ones when none is held).
  'heldX', 'heldY', 'heldRot', 'heldZ', 'heldAt',
  'held', // a value: the frame heldAt must hold for a child to take the held local pose
  // The bodies'.
  'body', // u8: RigidBody.active (the region's zeros without bodies)
  'pX', 'pY', 'pRotC', 'pRotS', // f32: the latched generation (MODE_BODIES)
  'qX', 'qY', 'qRotC', 'qRotS', // f32: the one before it (interpolate)
  'interpolate', // a value: 1 when the bodies' poses are lerped by alpha from the generation before
  // The childPlace region's (childPlaceLayout.js).
  'poseX', 'poseY', 'poseC', 'poseS', // f32: each child's drawn pose (what _displayPose gives it)
  'turn', 'cos', 'sin', // f32: the localRotation its cos and sin were made of (NaN: none yet)
  'locX', 'locY', 'locZ', // f32: the local pose the compose took, which the placement places with
  'mark', // u8: 1 where the compose drew a child where its parent is drawn
  'marked', // i32: those children, in the list's order
  'back', // i32: children whose row's sort key the JavaScript writes (a frame not resolved, a piece root)
  'results', // i32: the results words (childPlaceLayout.js PLACE_*)
  // The main collector's (placement).
  'oX', 'oPy', 'oRotC', 'oRotS', 'oZ', // f32: its pose columns
  'oIndex', // i32
  'oType', // u8
  'oY', // f32: the sort key
  'rowOf', // i32 per entity: its sprite's or piece root's row (_spriteRowOf)
  'rows', // a value: the collector's rows this frame
  // The sort line's (MODE_SORT_Y): SpriteRenderer's and the emit's copy of the frame sizes.
  'sAnchorX', 'sAnchorY', 'sScaleX', 'sScaleY', 'sInherit', 'sFaceC', 'sFaceS',
  'eLastTexture', // u32: each entity's last texture (INVALID_TEXTURE_ID: none)
  'eFrameW', 'eFrameH', // u16
  'eFrames', // a value: the frames in eFrameW and eFrameH
  'entities', // a value: the entities every per-entity column holds (a parent past them is none)
];

/**
 * wasm/animScan.c's (WS-4: the animation-end pass's scan, src/core/animScanClient.js), a table per kind: sprites
 * (SpriteRenderer), Adobe clips (AdobeAnimComponent), .lpc actions (LpcAnimComponent).
 */
export const ANIM_SCAN_SLOTS = [
  // The worker's slice of the logicScan region (logicScanLayout.js).
  'ids', // u32: the chunk of the type's list the kernel tests
  'out', // u32: the places in `ids` of the ones it keeps, in list order
  'loop', // u8: the component's loop (most of a list loops: the kernel's first test)
  'rate', // f32: its animationRate (0: a frozen clock)
  'start', // u32: its animationStart
  'seen', // u32: its animationEndSeen (start + 1: the play's end told)
];

/**
 * WS-6: the .lpc step-event scan's table (wasm/animScan.c lpc_event_scan, src/core/animScanClient.js
 * writeEventScanTable): byte offsets into the engine block.
 */
export const LPC_EVENT_SLOTS = [
  'ids', // u32: the chunk of the type's list it scans (the worker's logicScan slice, the end scan's ids)
  'active', // u8: Transform.active
  'lpc', // u8: LpcAnimComponent.active
  'rate', // f32: its animationRate (not > 0: a frozen clock, skipped)
  'start', // u32: its animationStart
  'eventStart', // u32: its eventStart (start + 1: the play's told range carries on)
  'eventUnits', // u32: its eventUnits (the told range's end), which the scan moves on
  'eventNext', // u32: its eventNext (the next step with an event; 0 not known)
];

/**
 * wasm/netState.c's (docs/internal/MULTIPLAYER_PLAN.md): the host's half and the client's, a table each in the netState
 * region (src/core/network/netStateLayout.js). Byte offsets into the engine block.
 *
 * What a side keeps of its units is in blocks of four of them, each field's four values side by side (NET_SENT_FIELDS,
 * NET_PATH_FIELDS): one pointer for all of it, where a column a field took more than the registers there are and a
 * third of a loop's instructions went on loading them again.
 */
export const NET_HOST_SLOTS = [
  'args', // f32: NET_HOST_ARGS
  // This send's poses, where logic's capture or physics' ring has them.
  'x', 'y', 'c', 's', // f32
  'life', // i32: the capture's
  'active', // u8: the capture's
  'keep', 'kept', // f32: x and y in blocks of four, this send's and the last one's
  'sent', // NET_SENT_FIELDS in blocks of four: what the client was last sent, as it reads it
  // u8: 0, or how far off it is (1 to NET_BUCKETS), + 32 for a near record with a fine velocity, + 64 for a near one, + 128 when
  // it turned; + 32 + 128 for one that the client may not have yet; a new one, NET_BUCKETS + 32
  'mark',
  'known', // u8: 1 where the client was told of one, and not that it is gone
  'histogram', // u32: how many of each mark (net_rank)
  'results', // i32: NET_RESULTS
];
/**
 * A unit's key is life * 4 and how far the client is with that life: 0, seen here and not told yet (at: the send that first
 * saw it); 1, told (at: when), and not known to be there; 2, there: it can be told that it moved.
 */
export const NET_SENT_FIELDS = ['x', 'y', 'vx', 'vy', 'c', 's', 'at', 'key'];
/** The host's floats. */
export const NET_HOST_ARGS = [
  'originX', 'originY', 'stepX', 'stepY', // a position's 0 and its step
  'invStepX', 'invStepY',
  'maxSpeed', // px a ms: a velocity's 127
  'invDt', // 1 over the ms between the two poses
  'invTol2', // 1 over the tolerance squared
  'cosTol', // the cosine of the angle's tolerance
  // A near record's position: its step, the inverse, and the last one there is (netStateLayout.js positionScale).
  'nearStepX', 'nearStepY', 'invNearX', 'invNearY', 'nearMostX', 'nearMostY',
  // What the client looks at, a rectangle of the world; and for a unit out of it, 1 over its tolerance squared.
  'viewLeft', 'viewTop', 'viewRight', 'viewBottom', 'invOutTol2',
];
/** What net_pack leaves: the units it wrote, the first one's index, the bytes, the units of the least mark it may still take. */
export const NET_RESULTS = ['count', 'first', 'bytes', 'quota'];

export const NET_CLIENT_SLOTS = [
  'args', // f32: NET_CLIENT_ARGS
  'synced', // u8: 1 where the entity's class has networkSync
  'state', // u8: NET_MOVES and NET_TURNS, 0 for a unit that stands where it is drawn
  'path', // NET_PATH_FIELDS in blocks of four
  'aRot', 'dRot', // f32: the angle at t0, and how far it turns until te
  'bodyVx', 'bodyVy', 'bodySpeed', // f32: RigidBody's, px a second: the host's last word on each (0: no class has a body)
  // Transform's.
  'x', 'y', 'rotation', 'rotC', 'rotS', // f32
  'active', 'moved', 'turned', // u8
];
/**
 * The path a unit goes to (b, as sent, at tb), which it reaches at te; the send it came in (seq; 0: none); and the path it
 * was on (a, from t0), which only a unit on its way reads: the block's third cache line. Times are the host's clock.
 */
export const NET_PATH_FIELDS = ['bx', 'by', 'bvx', 'bvy', 'tb', 'te', 'seq', 't0', 'ax', 'ay', 'avx', 'avy'];
/** The client's floats. */
export const NET_CLIENT_ARGS = [
  'originX', 'originY', 'stepX', 'stepY',
  'maxSpeed',
  'snap2', // px squared: a correction past it is a jump, not a path
  'nearStepX', 'nearStepY', 'invNearX', 'invNearY',
];
