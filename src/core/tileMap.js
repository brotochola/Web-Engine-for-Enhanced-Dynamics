// TileMap.js - Tiled tilemap data with SharedArrayBuffer backing
// Static class with facade instances, backed by SharedArrayBuffer
//
// ARCHITECTURE:
// - Tilemaps loaded from scene config assets (Tiled JSON + tileset PNG)
// - Each TileMap instance is a lightweight facade over SAB-backed Int32Arrays
// - TileMap.myTilemap.sidewalk.getTileId(x, y) -- direct property access, zero lookups
// - TileMap.get('name') / tilemap.getLayer('name') -- dictionary fallback for dynamic names
// - TileMapLayer objects provide per-layer tile queries
//
// THREAD SAFETY:
// - Tile data arrays written once at init (read-only after)
// - All workers share the same SharedArrayBuffer memory -- zero duplication
// - No Atomics needed since data is immutable after initialization

import { onSceneReset } from '../util/sceneReset.js';

/**
 * A Tiled map's JSON from its file's bytes (SST-11: the tilemap worker parses it off the page's main thread). A body that
 * is not JSON says so with how it starts, as fetchAssetJson does (DX-GUARDS C6: a dev server answers a missing file with
 * its index page and a 200).
 * @param {ArrayBuffer} bytes
 * @param {string} what what it is, for the message ('tilemap "city" JSON')
 * @param {string} url
 * @returns {object}
 */
export function tiledFromBytes(bytes, what, url) {
    const text = new TextDecoder().decode(bytes);
    try {
        return JSON.parse(text);
    } catch {
        const start = text.slice(0, 40).replace(/\s+/g, ' ').trim();
        throw new Error(`WeedJS: could not load ${what} ${url}: it is not JSON (it starts "${start}"), so the URL serves something else`);
    }
}

/**
 * What of a Tiled map the tilemap layer does not draw as Tiled does (it takes square rows of tiles from the first
 * tileset's picture, tile against tile), or null. The queries read the map as it is either way.
 * @param {object} tiledData
 * @param {object[]} tileLayers
 * @returns {string|null}
 */
function drawnWrong({ orientation, tilesets = [] }, tileLayers) {
    if (orientation && orientation !== 'orthogonal') return `it is ${orientation}, and only orthogonal maps are drawn`;
    if (tilesets[0]?.margin || tilesets[0]?.spacing) return 'its tileset has a margin or spacing between tiles: export the picture without them';
    const second = tilesets[1]?.firstgid;
    if (second && tileLayers.some((layer) => layer.data.some((gid) => (gid & 0x1fffffff) >= second))) {
        return `its tiles come from ${tilesets.length} tilesets, and only the first one's are drawn: put them in one picture`;
    }
    return null;
}

/**
 * The map's tile layers in the order Tiled draws them, those inside its groups too: a group that is hidden or faded
 * hides or fades its layers.
 * @returns {Array<{ layer: object, visible: boolean, opacity: number }>}
 */
function tileLayersOf(layers, visible = true, opacity = 1, out = []) {
    for (const layer of layers) {
        const shown = visible && layer.visible !== false;
        const alpha = opacity * (layer.opacity ?? 1);
        if (layer.type === 'group') tileLayersOf(layer.layers || [], shown, alpha, out);
        else if (layer.type === 'tilelayer') out.push({ layer, visible: shown, opacity: alpha });
    }
    return out;
}

/**
 * A single tile layer within a TileMap.
 * Backed by an Int32Array view into a SharedArrayBuffer.
 */
class TileMapLayer {
    /**
     * @param {string} name
     * @param {Int32Array} data - View into SAB
     * @param {number} mapWidth - Map width in tiles
     * @param {number} mapHeight - Map height in tiles
     * @param {number} tileWidth - Tile width in pixels
     * @param {number} tileHeight - Tile height in pixels
     * @param {boolean} visible
     * @param {number} opacity - 0..1
     */
    constructor(name, data, mapWidth, mapHeight, tileWidth, tileHeight, visible, opacity) {
        this.name = name;
        this.data = data;
        this.mapWidth = mapWidth;
        this.mapHeight = mapHeight;
        this.tileWidth = tileWidth;
        this.tileHeight = tileHeight;
        this.widthPx = mapWidth * tileWidth;
        this.heightPx = mapHeight * tileHeight;
        this.visible = visible;
        this.opacity = opacity;
    }

    /**
     * Get tile GID at world pixel coordinates.
     * @param {number} worldX
     * @param {number} worldY
     * @returns {number} Raw tile GID (includes flip flags in top 3 bits). 0 = empty, and outside the map (a negative,
     *   NaN or infinite coordinate too).
     */
    getTileId(worldX, worldY) {
        // The world bounds first: truncation would put (-tileWidth, 0), NaN and the infinities on tile 0 (N-78).
        if (!(worldX >= 0 && worldX < this.widthPx && worldY >= 0 && worldY < this.heightPx)) return 0;
        const tileX = (worldX / this.tileWidth) | 0;
        const tileY = (worldY / this.tileHeight) | 0;
        // A tile size that is not a power of two can round a quotient just under the edge up to it.
        if (tileX >= this.mapWidth || tileY >= this.mapHeight) return 0;
        return this.data[tileY * this.mapWidth + tileX];
    }

    /**
     * Get tile GID at tile grid coordinates.
     * @param {number} tileX - a fraction is the tile it falls on
     * @param {number} tileY
     * @returns {number} Raw tile GID. 0 = empty, and outside the map (NaN too).
     */
    getTileIdAt(tileX, tileY) {
        // Inside, or nothing: NaN passes a test of what is outside, and then read undefined, "a tile" to hasTileAt.
        if (!(tileX >= 0 && tileX < this.mapWidth && tileY >= 0 && tileY < this.mapHeight)) return 0;
        return this.data[(tileY | 0) * this.mapWidth + (tileX | 0)];
    }

    /**
     * @param {number} worldX
     * @param {number} worldY
     * @returns {boolean}
     */
    hasTile(worldX, worldY) {
        return this.getTileId(worldX, worldY) !== 0;
    }

    /**
     * @param {number} tileX
     * @param {number} tileY
     * @returns {boolean}
     */
    hasTileAt(tileX, tileY) {
        return this.getTileIdAt(tileX, tileY) !== 0;
    }
}

/**
 * TileMap - SAB-backed tilemap data accessible from any thread.
 *
 * Static registry mirrors the Layer.js pattern:
 * - Main thread: `TileMap.initializeFromLoaded()` creates SABs from Tiled JSON
 * - Workers: `TileMap.initializeFromBuffers()` creates Int32Array views over shared SABs
 * - All threads: `TileMap.get('name')` returns the same logical tilemap, backed by shared memory
 */
export class TileMap {
    static _byName = {};
    static _byId = [];
    static count = 0;
    static initialized = false;
    static _sabs = [];
    static _metadata = null;

    /**
     * @param {number} id
     * @param {string} name
     * @param {number} mapWidth - Map width in tiles
     * @param {number} mapHeight - Map height in tiles
     * @param {number} tileWidth - Tile width in pixels
     * @param {number} tileHeight - Tile height in pixels
     * @param {Array<{firstgid:number, columns:number, tileWidth:number, tileHeight:number}>} tilesets
     */
    constructor(id, name, mapWidth, mapHeight, tileWidth, tileHeight, tilesets) {
        this.id = id;
        this.name = name;
        this.mapWidth = mapWidth;
        this.mapHeight = mapHeight;
        this.tileWidth = tileWidth;
        this.tileHeight = tileHeight;
        this.widthPx = mapWidth * tileWidth;
        this.heightPx = mapHeight * tileHeight;
        this.tilesets = tilesets;

        /** @type {TileMapLayer[]} */
        this._layers = [];
        /** @type {Object<string, TileMapLayer>} */
        this._layersByName = {};
        /** @type {string[]} */
        this._layerNames = [];

        // Pre-allocated result object for getAllTileIds() -- zero GC pressure
        // Populated with layer name keys after layers are added (_finalize)
        this._allTileIdsResult = null;
    }

    /**
     * Build pre-allocated result objects and assign direct layer property access.
     * Called once after all layers are registered.
     * After this, `tilemap.sidewalk` returns the TileMapLayer directly.
     * @private
     */
    _finalize() {
        const result = Object.create(null);
        for (let i = 0; i < this._layers.length; i++) {
            const layer = this._layers[i];
            result[layer.name] = 0;

            if (!(layer.name in this)) {
                this[layer.name] = layer;
            }
        }
        this._allTileIdsResult = result;
    }

    // ========================================
    // INSTANCE QUERY API
    // ========================================

    /**
     * @param {string} name - Layer name
     * @returns {TileMapLayer|null}
     */
    getLayer(name) {
        return this._layersByName[name] || null;
    }

    /** @returns {string[]} */
    getLayerNames() {
        return this._layerNames;
    }

    /** @returns {TileMapLayer[]} */
    getLayers() {
        return this._layers;
    }

    /**
     * Get tile GID at world coordinates, optionally from a specific layer.
     * Without layerName, returns the first non-zero GID scanning all layers.
     * @param {number} worldX
     * @param {number} worldY
     * @param {string} [layerName]
     * @returns {number} Tile GID. 0 = empty / out of bounds.
     */
    getTileId(worldX, worldY, layerName) {
        if (layerName !== undefined) {
            const layer = this._layersByName[layerName];
            return layer ? layer.getTileId(worldX, worldY) : 0;
        }
        for (let i = 0; i < this._layers.length; i++) {
            const gid = this._layers[i].getTileId(worldX, worldY);
            if (gid !== 0) return gid;
        }
        return 0;
    }

    /**
     * Get every layer's tile GID at world coordinates in one call.
     * Returns a pre-allocated object `{ layerName: gid, ... }` -- no allocation per call.
     * @param {number} worldX
     * @param {number} worldY
     * @returns {Object<string, number>} Reused object. Copy values if you need to store them.
     */
    getAllTileIds(worldX, worldY) {
        const inside = worldX >= 0 && worldX < this.widthPx && worldY >= 0 && worldY < this.heightPx;
        const tileX = inside ? (worldX / this.tileWidth) | 0 : 0;
        const tileY = inside ? (worldY / this.tileHeight) | 0 : 0;
        const oob = !inside || tileX >= this.mapWidth || tileY >= this.mapHeight;
        const idx = tileY * this.mapWidth + tileX;
        const result = this._allTileIdsResult;
        const layers = this._layers;
        for (let i = 0; i < layers.length; i++) {
            result[layers[i].name] = oob ? 0 : layers[i].data[idx];
        }
        return result;
    }

    /**
     * Convert world pixel coordinates to tile grid coordinates: the tile holding the point, so a point left of or
     * above the map gets a negative tile (-1 for (-tileWidth, 0)), not tile 0.
     * Writes into caller-owned output storage to avoid borrowed-object footguns.
     * @param {number} worldX
     * @param {number} worldY
     * @param {{tileX:number, tileY:number}} out
     * @returns {{tileX: number, tileY: number}} The same `out` object.
     */
    worldToTile(worldX, worldY, out) {
        out.tileX = Math.floor(worldX / this.tileWidth);
        out.tileY = Math.floor(worldY / this.tileHeight);
        return out;
    }

    /**
     * Convert tile grid coordinates to world pixel coordinates (center of tile).
     * Writes into caller-owned output storage to avoid borrowed-object footguns.
     * @param {number} tileX
     * @param {number} tileY
     * @param {{x:number, y:number}} out
     * @returns {{x: number, y: number}} The same `out` object.
     */
    tileToWorld(tileX, tileY, out) {
        out.x = tileX * this.tileWidth + this.tileWidth * 0.5;
        out.y = tileY * this.tileHeight + this.tileHeight * 0.5;
        return out;
    }

    // ========================================
    // STATIC API
    // ========================================

    /** @param {string} name @returns {TileMap|null} */
    static get(name) { return this._byName[name] || null; }

    /** @param {number} id @returns {TileMap|null} */
    static getById(id) { return this._byId[id] || null; }

    /** @returns {TileMap[]} */
    static getAll() { return this._byId.filter(Boolean); }

    /**
     * Register a tilemap in the static registry and assign it as a direct property
     * on the class for zero-lookup access (e.g. TileMap.myTilemap).
     * Skips property assignment if the name collides with an existing class member.
     * @param {TileMap} tilemap
     * @private
     */
    static _registerInstance(tilemap) {
        this._byName[tilemap.name] = tilemap;
        this._byId[tilemap.id] = tilemap;

        if (!(tilemap.name in this)) {
            this[tilemap.name] = tilemap;
        }
    }

    // ========================================
    // INITIALIZATION (main thread) - from loaded Tiled JSON
    // ========================================

    /**
     * A Tiled map's tile layers in one SharedArrayBuffer (an Int32Array a layer, one after another) and the metadata a
     * thread builds its TileMap from (initializeFromBuffers). SST-11: the tilemap worker (src/workers/tilemapWorker.js)
     * runs this off the page's main thread on the JSON it parses; initializeFromLoaded runs it on the page.
     * @param {object} tiledData the Tiled JSON
     * @param {string} tilemapId
     * @param {number} id its index among the scene's tilemaps
     * @returns {{ sab: SharedArrayBuffer, meta: { id: number, name: string, mapWidth: number, mapHeight: number,
     *   tileWidth: number, tileHeight: number, layers: Array<{ name: string, index: number, visible: boolean, opacity: number }>,
     *   tilesets: Array<{ firstgid: number, columns: number, tileWidth: number, tileHeight: number }> } }}
     */
    static buffersFromTiled(tiledData, tilemapId, id) {
        const mapWidth = tiledData.width;
        const mapHeight = tiledData.height;
        const tileWidth = tiledData.tilewidth;
        const tileHeight = tiledData.tileheight;
        const tilesets = (tiledData.tilesets || []).map(ts => ({
            firstgid: ts.firstgid || 1,
            columns: ts.columns || 0, // 0: the tileset is a file of its own (its .tsx has them), see loadTilemaps
            tileWidth: ts.tilewidth || tileWidth,
            tileHeight: ts.tileheight || tileHeight,
        }));

        if (tiledData.infinite) {
            throw new Error(`WeedJS: tilemap "${tilemapId}" is an infinite map: turn "Infinite" off in Tiled's map properties and save it again`);
        }
        const tileLayers = [];
        for (const entry of tileLayersOf(tiledData.layers)) {
            const layer = entry.layer;
            if (typeof layer.data === 'string') {
                throw new Error(`WeedJS: tilemap "${tilemapId}" layer "${layer.name}" is saved as ${layer.encoding || 'text'}`
                    + `${layer.compression ? ` (${layer.compression})` : ''}: set the map's Tile Layer Format to CSV in Tiled and save it again`);
            }
            if (!layer.data || layer.data.length === 0) continue;
            tileLayers.push(entry);
        }

        const wrong = drawnWrong(tiledData, tileLayers.map((entry) => entry.layer));
        if (wrong !== null) console.warn(`WeedJS: the floor of tilemap "${tilemapId}" comes out wrong: ${wrong}`);

        const tilesPerLayer = mapWidth * mapHeight;
        const sab = new SharedArrayBuffer(tileLayers.length * tilesPerLayer * 4);

        const layerMetas = [];
        for (let li = 0; li < tileLayers.length; li++) {
            const { layer, visible, opacity } = tileLayers[li];
            const view = new Int32Array(sab, li * tilesPerLayer * 4, tilesPerLayer);

            const src = layer.data;
            for (let i = 0; i < tilesPerLayer; i++) {
                view[i] = src[i];
            }

            layerMetas.push({ name: layer.name, index: li, visible, opacity });
        }

        return {
            sab,
            meta: {
                id, name: tilemapId,
                mapWidth, mapHeight, tileWidth, tileHeight,
                layers: layerMetas, tilesets,
            },
        };
    }

    /**
     * Parse loaded tilemap data and create SAB-backed TileMap instances.
     * @param {Object<string, {data: Object, tilesetBitmap: ImageBitmap}>} loadedTilemaps
     */
    static initializeFromLoaded(loadedTilemaps) {
        const sabs = {};
        const metadata = {};
        let id = 0;
        for (const [tilemapId, loaded] of Object.entries(loadedTilemaps)) {
            const built = this.buffersFromTiled(loaded.data, tilemapId, id++);
            sabs[tilemapId] = built.sab;
            metadata[tilemapId] = built.meta;
        }
        this.initializeFromBuffers({ sabs, metadata });
    }

    // ========================================
    // SERIALIZATION (main thread -> workers)
    // ========================================

    /**
     * @returns {{sabs: Object<string, SharedArrayBuffer>, metadata: Object}|null}
     */
    static getSerializableData() {
        if (!this.initialized) return null;

        const sabs = {};
        for (let i = 0; i < this.count; i++) {
            const tilemap = this._byId[i];
            if (tilemap && this._sabs[i]) {
                sabs[tilemap.name] = this._sabs[i];
            }
        }

        return { sabs, metadata: this._metadata };
    }

    // ========================================
    // INITIALIZATION (workers) - from SABs + metadata
    // ========================================

    /**
     * Reconstruct TileMap instances from shared SABs + cloned metadata.
     * @param {{sabs: Object<string, SharedArrayBuffer>, metadata: Object}} data
     */
    static initializeFromBuffers(data) {
        if (!data || !data.metadata) return;

        this._byName = {};
        this._byId = [];
        this._sabs = [];
        this.count = 0;

        for (const [tilemapName, meta] of Object.entries(data.metadata)) {
            const sab = data.sabs[tilemapName];
            if (!sab) continue;

            const id = this.count++;
            this._sabs[id] = sab;

            const tilemap = new TileMap(
                id, meta.name,
                meta.mapWidth, meta.mapHeight,
                meta.tileWidth, meta.tileHeight,
                meta.tilesets,
            );

            const tilesPerLayer = meta.mapWidth * meta.mapHeight;

            for (let i = 0; i < meta.layers.length; i++) {
                const layerMeta = meta.layers[i];
                const view = new Int32Array(sab, layerMeta.index * tilesPerLayer * 4, tilesPerLayer);

                const tileLayer = new TileMapLayer(
                    layerMeta.name, view,
                    meta.mapWidth, meta.mapHeight,
                    meta.tileWidth, meta.tileHeight,
                    layerMeta.visible, layerMeta.opacity,
                );

                tilemap._layers.push(tileLayer);
                tilemap._layersByName[layerMeta.name] = tileLayer;
                tilemap._layerNames.push(layerMeta.name);
            }

            tilemap._finalize();
            this._registerInstance(tilemap);
        }

        this._metadata = data.metadata;
        this.initialized = true;
    }

    // ========================================
    // RESET (scene cleanup)
    // ========================================

    static reset() {
        for (const name of Object.keys(this._byName)) {
            if (this[name] === this._byName[name]) {
                delete this[name];
            }
        }
        this._byName = {};
        this._byId = [];
        this._sabs = [];
        this.count = 0;
        this.initialized = false;
        this._metadata = null;
    }
}

onSceneReset(() => TileMap.reset());
