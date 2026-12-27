// customWorkerHost.js — the engine worker that runs one copy of a game's CustomWorker class (DX-CUSTOMWORKER).
//
// The game writes `class WeatherWorker extends WEED.CustomWorker` and declares it on its scene (static customWorkers).
// This worker is an AbstractWorker like every engine worker: boot, init, the buffers, pause, the frame clock. After its
// init has loaded the scene's module it finds the class by name, makes it, awaits its create() and reports ready. The
// game's object is a façade apart from this one, so none of the worker's fields or methods become the game's API.
//
// Off the frame chain: nothing waits for this worker. Its frames run at its declaration's pace (fixedFps, noLimitFPS,
// else the display's); a class without update() gets none and runs when a message arrives. A message from
// `WeatherWorker.send(data)` arrives on a MessagePort and goes to onMessage(data) at once, between frames, or waits
// while the game is paused (or not started yet). The copy's unfinished-message counter drops by one when onMessage
// returns (customWorkerRoutes.js picks the least busy copy by it).

import { AbstractWorker } from './abstractWorker.js';
import { GameObject, bindRemoteRealm, emptyInstanceTable } from '../core/gameObject.js';
import { noteEntityType } from '../core/entityTypes.js';
import { Transform } from '../components/transform.js';
import { CustomWorker } from '../core/customWorker.js';
import { CUSTOM_SEND_ENVELOPE, customWorkerRoutes } from '../core/customWorkerRoutes.js';
import { connectRayKernel, loadRayKernel } from '../core/rayClient.js';
import { Messages } from '../core/messages.js';
import { DecorationPool } from '../core/decorationPool.js';
import { Mouse } from '../core/mouse.js';
import { Network } from '../core/network/network.js';
import { SpriteSheetRegistry } from '../core/spriteSheetRegistry.js';
import { CUSTOM_STATS, createMultiWorkerStatsWriter } from '../util/workersUtils.js';
import { reportWorkerError } from '../util/errorReport.js';
import { addFrame } from '../util/frameTotals.js';
import { popEntity } from '../util/atomicFreeList.js';
import { reportPoolExhausted } from '../util/poolExhaustion.js';
import { isXyOnlySpawnConfig, postableSpawnConfig } from '../util/createSpawnBatch.js';
import { isSpawnCommandRingBound, tryPushDespawn, tryPushSpawn } from '../util/spawnCommandRing.js';
import { resolveForceProcessOnLogicWorker } from '../util/logicOwner.js';

class CustomWorkerHost extends AbstractWorker {
  constructor(selfRef) {
    super(selfRef);
    // Scene scripts load here as in every worker; entity instances are made on first use (GameObject.get).
    this.needsGameScripts = true;

    // The declaration: the game's class name, this copy, the class's copies, this copy's stats stride.
    this.className = '';
    this.workerIndex = 0;
    this.workerCount = 1;
    this.statsIndex = -1;
    this.totalLogicWorkers = 1;

    // The game's object (its CustomWorker subclass) and which hooks it has.
    this.game = null;
    this.gameHasUpdate = false;
    this.gameHasOnMessage = false;
    this.created = false;
    // create() runs once, when the init is done and the pose is bound (at init without physics, box2dReady with it).
    // box2dReady can come while the init still waits for the scene's scripts: the init's end creates then.
    this._initDone = false;
    this._box2dReady = false;
    this._createStarted = false;
    // That early box2dReady, bound again after the init's own component views (they would hide Box2D's pose).
    this._earlyBox2dReady = null;

    // The unfinished-message counters (customWorkerRoutes.js) and this copy's.
    this.counters = new Int32Array(0);
    this.counterAt = 0;
    // Messages' data that arrived while paused or before the start, in order.
    this.inbox = [];
    // The ports this copy hears send() on, and its loopback (a send to itself).
    this.heard = [];
    this.loopback = null;
    this.messagesHandled = 0;
    this._warnedNoOnMessage = false;
    this._warnedNoClass = false;

    // GameObject.get(i) here: the entity classes by type, and the maker of an index's instance on its first use.
    this._entityClassByType = [];
    this._makeAtFn = (index) => this._makeInstance(index);
    this._arrivedFn = (e) => this._arrived(e.data);
  }

  async initialize(data) {
    const spec = data.customWorker || {};
    this.className = String(spec.name || '');
    this.workerIndex = spec.copy | 0;
    this.workerCount = spec.count | 0 || 1;
    this.statsIndex = Number.isInteger(spec.statsIndex) ? spec.statsIndex : -1;
    this.totalLogicWorkers = data.totalLogicWorkers | 0 || 1;

    // The pace is the declaration's, not a config section's (AbstractWorker reads none for this class).
    const table = data.customWorkers || null;
    const row = table ? table.rows.find((r) => r.name === this.className) : null;
    this.fixedFps = row && row.fixedFps > 0 ? row.fixedFps : 0;
    this.noLimitFPS = !(this.fixedFps > 0) && row !== null && row !== undefined && row.noLimitFPS === true;

    if (data.buffers && data.buffers.customStats && this.statsIndex >= 0) {
      this.stats = createMultiWorkerStatsWriter(data.buffers.customStats, CUSTOM_STATS, this.statsIndex);
    }
    if (table) {
      this.counters = new Int32Array(table.counters);
      this.counterAt = (row ? row.base : 0) + this.workerIndex;
    }

    // An entity's send from here goes to its logic worker's port, as the page's does.
    Messages.bindPorts(data.messagePorts || null, -1);

    // The sheets' animations by name (SpriteRenderer.setAnimation), as a logic worker has them.
    if (data.spritesheetMetadata) SpriteSheetRegistry.deserialize(data.spritesheetMetadata);

    const GameClass = self[this.className];
    if (typeof GameClass !== 'function' || !(GameClass.prototype instanceof CustomWorker)) {
      throw new Error(
        `WeedJS: custom worker ${this.className} was not found in its worker. List it in the scene's static ` +
          `customWorkers and import it into the scene's module (import { ${this.className} } from './...').`,
      );
    }
    const game = new GameClass();
    game.workerIndex = this.workerIndex;
    game.workerCount = this.workerCount;
    this.game = game;
    this.gameHasUpdate = typeof game.update === 'function';
    this.gameHasOnMessage = typeof game.onMessage === 'function';
    // A class without update() gets no frames: the scheduler is never started, and its messages wake it.
    this.usesCustomScheduler = !this.gameHasUpdate;

    // A send to itself (its own class, picked by the sender or by the engine) goes round its loopback.
    const loopback = new MessageChannel();
    loopback.port2.onmessage = this._arrivedFn;
    this.loopback = loopback;
    customWorkerRoutes.setPort(this.className, this.workerIndex, loopback.port1);
    for (const port of data.customWorkerHeard || []) {
      port.onmessage = this._arrivedFn;
      this.heard.push(port);
    }

    // Spawns and despawns from here go to the logic workers, as the page's do.
    bindRemoteRealm(this);
    this._bindEntityRealm();

    await loadRayKernel(data.renderQueueMemory || null, data.renderQueueLayout?.collect || null);

    // create() may use RigidBody and the pose: with physics, it runs once Box2D's fields are bound (box2dReady).
    this._initDone = true;
    if (this._earlyBox2dReady !== null) {
      super.handleCustomMessage(this._earlyBox2dReady);
      connectRayKernel();
      this._earlyBox2dReady = null;
    }
    if (this._weedPoseBound || this._box2dReady) await this._createGame();
  }

  shouldReportReadyAfterInit() {
    return this.created;
  }

  handleCustomMessage(data) {
    super.handleCustomMessage(data);
    if (data?.msg !== 'box2dReady') return;
    connectRayKernel();
    this._box2dReady = true;
    if (!this._initDone) this._earlyBox2dReady = data;
    // During the init, its end creates (it reads _box2dReady); after it, create now. _createGame reports a throw.
    if (this._initDone && !this._createStarted) {
      this._createGame().then(
        () => this.reportReady(),
        () => {},
      );
    }
  }

  /** The game's create(), awaited (the scene starts once every copy's has resolved). */
  async _createGame() {
    this._createStarted = true;
    try {
      await this.game.create();
    } catch (error) {
      this.reportError(`${this.className}.create() threw`, error);
      throw error;
    }
    this.created = true;
  }

  /**
   * GameObject.get(i) and Enemy.spawn's instance here: each registered class's pool, made on an index's first use
   * (the logic workers write every slot's type at their boot; this worker writes no slot).
   */
  _bindEntityRealm() {
    GameObject._bindRealm(this.config, null);
    GameObject._useInstanceTables(this.globalEntityCount);
    this._entityClassByType = [];
    for (const info of this.registeredClasses) {
      const EntityClass = self[info.name];
      if (typeof EntityClass !== 'function') continue;
      EntityClass.startIndex = info.startIndex;
      EntityClass.poolSize = info.poolSize;
      EntityClass.endIndex = info.endIndex;
      EntityClass.entityType = info.entityType;
      this._entityClassByType[info.entityType] = EntityClass;
      GameObject.classByType[info.entityType] = EntityClass;
      noteEntityType(info.entityType, EntityClass);
      GameObject._assignComponentClassMap(EntityClass);
      EntityClass.instances = emptyInstanceTable();
      EntityClass._ensureComponentAccessors();
    }
    GameObject._makeAt = this._makeAtFn;
  }

  /** The instance at `index` on its first use here, without touching its slot (it may be live); null for no pool's. */
  _makeInstance(index) {
    if (!(index >= 0)) return null;
    const made = GameObject.instances[index];
    if (made !== null && made !== undefined) return made;
    const EntityClass = this._entityClassByType[Transform.entityType[index]];
    if (EntityClass === undefined || !(index >= EntityClass.startIndex && index < EntityClass.startIndex + EntityClass.poolSize)) {
      return null;
    }
    return new EntityClass(index, this.config, null, { lazy: true });
  }

  // ---- spawns and despawns: the page's way (gameObject.js calls these here: bindRemoteRealm) ----

  /**
   * Enemy.spawn / spawnIndex here: the index is taken from the pool now and the entity is set up by its logic worker,
   * live on its next frame. A config of x and y alone rides the spawn ring; any other goes by message to the owner.
   * @returns {number} the index, or -1 (the pool is empty, or the class is not in the scene)
   */
  spawnRemote(EntityClass, spawnConfig) {
    if (!EntityClass.freeList || !EntityClass.freeListTop) {
      if (!this._warnedNoClass) {
        this._warnedNoClass = true;
        console.error(`WeedJS: ${EntityClass.name}.spawn(): ${EntityClass.name} is not in this scene's static entities.`);
      }
      return -1;
    }
    const index = popEntity(EntityClass.freeListTop, EntityClass.freeList, EntityClass.startIndex);
    if (index < 0) {
      reportPoolExhausted(EntityClass);
      return -1;
    }
    // N-507: a new life of the slot, reserved until its logic worker sets it up: a message sent to it now waits for it.
    Messages.reserveGeneration(index);
    // DX-GPUDECO: a decoration attached to the slot's last entity after that one's release (a spawn on another worker
    // that raced its despawn) goes now, or it would follow this one (a few reads when there is none).
    DecorationPool.clearAttachedAndDespawnAll(index);
    const x = spawnConfig.x ?? 0;
    const y = spawnConfig.y ?? 0;
    Transform.x[index] = x;
    Transform.y[index] = y;
    const owner = resolveForceProcessOnLogicWorker(
      typeof spawnConfig.forceProcessOnLogicWorker === 'number'
        ? spawnConfig.forceProcessOnLogicWorker
        : typeof EntityClass.forceProcessOnLogicWorker === 'number'
          ? EntityClass.forceProcessOnLogicWorker
          : -1,
      this.totalLogicWorkers,
    );
    GameObject.writeForceProcessOnLogicWorker(index, EntityClass.entityType, owner);
    if (
      owner <= 0 &&
      isSpawnCommandRingBound() &&
      isXyOnlySpawnConfig(spawnConfig) &&
      tryPushSpawn(EntityClass.entityType | 0, index, x, y, owner)
    ) {
      return index;
    }
    try {
      this.sendDataToWorker(`logic${owner >= 0 ? owner : 0}`, {
        msg: 'spawn',
        className: EntityClass.name,
        spawnConfig: postableSpawnConfig(spawnConfig),
        entityIndex: index,
      });
    } catch (error) {
      GameObject._returnReservedSlot(EntityClass, index); // its config does not clone
      throw error;
    }
    return index;
  }

  /** Enemy.despawn(i) / this.despawn() here: logic0 despawns it. */
  despawnRemote(entityIndex) {
    const generation = Messages.generationOf(entityIndex);
    if (isSpawnCommandRingBound() && tryPushDespawn(entityIndex, generation)) return;
    this.sendDataToWorker('logic0', { msg: 'despawn', entityIndex, generation });
  }

  /** Enemy.despawnAll() here: logic0 runs it. */
  despawnAllRemote(EntityClass) {
    this.sendDataToWorker('logic0', GameObject._despawnAllMessage(EntityClass));
  }

  // ---- messages ----

  /** A send() envelope from any of this copy's ports. */
  _arrived(envelope) {
    if (envelope === null || typeof envelope !== 'object' || envelope.msg !== CUSTOM_SEND_ENVELOPE) return;
    if (this.isPaused || !this.created) {
      this.inbox.push(envelope.data);
      return;
    }
    this._deliver(envelope.data);
  }

  /** The messages that waited (a pause, the start, a lockstep step), in the order they came. */
  _drainInbox() {
    const inbox = this.inbox;
    if (inbox.length === 0) return;
    this.inbox = [];
    for (let k = 0; k < inbox.length; k++) this._deliver(inbox[k]);
  }

  /** One message through the game's onMessage; the copy's unfinished count drops when it returns (or throws). */
  _deliver(data) {
    const start = performance.now();
    try {
      if (this.gameHasOnMessage) {
        this.game.onMessage(data);
      } else if (!this._warnedNoOnMessage) {
        this._warnedNoOnMessage = true;
        console.warn(`WeedJS: ${this.className} got a message and defines no onMessage(data); it was dropped.`);
      }
    } catch (error) {
      reportWorkerError(error, 'onMessage', this.className);
    }
    Atomics.sub(this.counters, this.counterAt, 1);
    const ms = performance.now() - start;
    this.messageTimeThisFrame += ms;
    this.messagesHandled++;
    if (!this.gameHasUpdate) this._publishMessage(ms);
  }

  /** A copy without update() has no frames: each message publishes its time as the copy's step. */
  _publishMessage(ms) {
    const stats = this.stats;
    if (stats !== null) {
      stats[CUSTOM_STATS.STEP_MS] = ms;
      stats[CUSTOM_STATS.MSG_MS] = ms;
      stats[CUSTOM_STATS.MESSAGES] = this.messagesHandled;
      stats[CUSTOM_STATS.UNFINISHED] = Atomics.load(this.counters, this.counterAt);
    }
    if (this._frameTotals) addFrame(this._frameTotals, this._frameClockSlot, ms, 0, 0);
    this.messageTimeThisFrame = 0;
  }

  // ---- frames ----

  startGameLoop(paused) {
    if (paused) return; // the messages create() sent wait with it
    super.startGameLoop();
    this._drainInbox();
  }

  resume() {
    super.resume();
    if (!this.isPaused) this._drainInbox();
  }

  update(deltaTime, dtRatio) {
    // The mouse's edges and last positions, kept per thread (the keys' and the gamepads' are AbstractWorker's frame's).
    Mouse.updateEdgeFlags();
    // Messages that waited reach onMessage first (a lockstep step runs a paused worker's frame).
    if (this.inbox.length !== 0) this._drainInbox();
    if (!this.gameHasUpdate) return;
    try {
      this.game.update(dtRatio, deltaTime);
    } catch (error) {
      reportWorkerError(error, 'update', this.className);
    }
    Mouse.snapshotPreviousFrame();
    Network._endFrame();
  }

  reportFPS() {
    const stats = this.stats;
    if (stats === null) return;
    this._writeFrameMeters(CUSTOM_STATS);
    stats[CUSTOM_STATS.MSG_MS] = this.messageTimeThisFrame;
    stats[CUSTOM_STATS.MESSAGES] = this.messagesHandled;
    stats[CUSTOM_STATS.UNFINISHED] = Atomics.load(this.counters, this.counterAt);
  }
}

self.customWorkerHost = new CustomWorkerHost(self);
