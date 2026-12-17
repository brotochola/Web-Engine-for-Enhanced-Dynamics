// DX-QUERYHOOK: Box2D's and LiquidFun's queries answered a frame later, through the entity's onPhysicsQuery hook, with
// nothing allocated a query and no wait. One SharedArrayBuffer holds a ring for each logic worker, made by the physics
// host when some entity type defines the hook (physics.queryRingCapacity, 'auto').
// ESM: imported by box2dQueryRing.js (logic). Classic: importScripts from weedjsPost.js (physics).
//
// A worker's ring is BANKS banks. A bank is free (the worker may fill it), posted (physics may answer it) or answered
// (the worker calls the hooks, then frees it); each side writes only a bank in its own state, and the state word,
// stored last with Atomics, hands the bank over. Logic fills one bank in its frame (Box2d.queryAABBNextFrame and the
// rest), posts it when the frame's work is out and rings POST_SEQ; physics answers every posted bank between its steps
// (its wake, from the world it last published), and the worker calls the hooks at the start of its next frame, before
// the ticks. An entity despawned (or its slot reused) before its answer gets none: the request carries Transform.life.
//
// Layout (Int32 words; the floats share the buffer through a Float32Array view):
//   header (HEADER_WORDS): POST_SEQ, WORKERS, REQUEST_CAP, HIT_CAP, BANKS
//   per worker, per bank (bankWords, a multiple of 16):
//     bank header (BANK_HEADER_WORDS): STATE, COUNT (requests), STAMP (the worker's frame), HITS (hits written)
//     requests: REQUEST_CAP x REQUEST_WORDS: kind, entity, life, requestId, categoryBits, maskBits, a, b, c, d (f32)
//     answers: REQUEST_CAP x 2: hits found and kept, first hit
//     hits: HIT_CAP each of index (i32), fraction, x, y (f32)

(function (global) {
  var POST_SEQ = 0;
  var H_WORKERS = 1;
  var H_REQUEST_CAP = 2;
  var H_HIT_CAP = 3;
  var H_BANKS = 4;
  var HEADER_WORDS = 16;

  var B_STATE = 0;
  var B_COUNT = 1;
  var B_STAMP = 2;
  var B_HITS = 3;
  var BANK_HEADER_WORDS = 16;

  var STATE_FREE = 0;
  var STATE_POSTED = 1;
  var STATE_ANSWERED = 2;

  var R_KIND = 0;
  var R_ENTITY = 1;
  var R_LIFE = 2;
  var R_ID = 3;
  var R_CATEGORY = 4;
  var R_MASK = 5;
  var R_A = 6;
  var R_B = 7;
  var R_C = 8;
  var R_D = 9;
  var REQUEST_WORDS = 10;

  var KIND_AABB = 0;
  var KIND_OVERLAP_CIRCLE = 1;
  var KIND_RAY_CLOSEST = 2;
  var KIND_RAY_ALL = 3;
  var KIND_PARTICLE_AABB = 4;
  var KIND_PARTICLE_RAY = 5;

  /** Three banks: one filled, one posted, one answered and not yet heard (physics a frame behind). */
  var BANKS = 3;
  /** Hits a bank holds, per request it holds. */
  var HITS_PER_REQUEST = 8;
  /** physics.queryRingCapacity 'auto' with a type that defines onPhysicsQuery. */
  var AUTO_REQUEST_CAP = 1024;

  function bankWordsFor(requestCap, hitCap) {
    var words = BANK_HEADER_WORDS + requestCap * REQUEST_WORDS + requestCap * 2 + hitCap * 4;
    return (words + 15) & ~15;
  }

  /** The hits a bank of `requestCap` requests holds. */
  function hitCapFor(requestCap) {
    return requestCap * HITS_PER_REQUEST;
  }

  /** The buffer's bytes for `workers` rings of `requestCap` requests a frame (0: none). */
  function queryRingBytes(workers, requestCap) {
    var w = workers | 0;
    var cap = requestCap | 0;
    if (w <= 0 || cap <= 0) return 0;
    return (HEADER_WORDS + w * BANKS * bankWordsFor(cap, hitCapFor(cap))) * 4;
  }

  /** Physics host: the rings of `workers` logic workers, or null when `requestCap` is 0. */
  function createQueryRingSab(workers, requestCap) {
    var bytes = queryRingBytes(workers, requestCap);
    if (bytes <= 0) return null;
    var sab = new SharedArrayBuffer(bytes);
    var i32 = new Int32Array(sab);
    i32[H_WORKERS] = workers | 0;
    i32[H_REQUEST_CAP] = requestCap | 0;
    i32[H_HIT_CAP] = hitCapFor(requestCap | 0);
    i32[H_BANKS] = BANKS;
    return sab;
  }

  // -------------------------------------------------------------------------------------------------------------------
  // The views, on either side.
  var i32 = new Int32Array(0);
  var f32 = new Float32Array(0);
  var workers = 0;
  var requestCap = 0;
  var hitCap = 0;
  var bankWords = 0;
  /** Where each bank's parts start, in words, from the bank's first word. */
  var requestsAt = 0;
  var answersAt = 0;
  var hitIndexAt = 0;
  var hitFractionAt = 0;
  var hitXAt = 0;
  var hitYAt = 0;
  /** What views() hands physics: the same object, its fields set as the rings bind. */
  var boundViews = { i32: i32, f32: f32, hitCap: 0 };

  // The logic side: this worker's ring.
  var ownBase = -1;
  var fillBank = -1;
  var fillCount = 0;
  var warnedFull = false;
  var warnedBanks = false;

  function bankBase(worker, bank) {
    return HEADER_WORDS + (worker * BANKS + bank) * bankWords;
  }

  /**
   * Bind the rings (null: unbind). `worker`: a logic worker's index (its own ring), or -1 on physics (every ring).
   */
  function bindQueryRingSab(sab, worker) {
    servedSeq = 0;
    fillBank = -1;
    fillCount = 0;
    warnedFull = false;
    warnedBanks = false;
    if (!sab) {
      i32 = new Int32Array(0);
      f32 = new Float32Array(0);
      workers = 0;
      requestCap = 0;
      hitCap = 0;
      bankWords = 0;
      requestsAt = 0;
      answersAt = 0;
      hitIndexAt = 0;
      hitFractionAt = 0;
      hitXAt = 0;
      hitYAt = 0;
      ownBase = -1;
      setViews();
      return;
    }
    i32 = new Int32Array(sab);
    f32 = new Float32Array(sab);
    workers = i32[H_WORKERS] | 0;
    requestCap = i32[H_REQUEST_CAP] | 0;
    hitCap = i32[H_HIT_CAP] | 0;
    bankWords = bankWordsFor(requestCap, hitCap);
    requestsAt = BANK_HEADER_WORDS;
    answersAt = requestsAt + requestCap * REQUEST_WORDS;
    hitIndexAt = answersAt + requestCap * 2;
    hitFractionAt = hitIndexAt + hitCap;
    hitXAt = hitFractionAt + hitCap;
    hitYAt = hitXAt + hitCap;
    var w = worker == null ? -1 : worker | 0;
    ownBase = w >= 0 && w < workers ? bankBase(w, 0) : -1;
    setViews();
  }

  function setViews() {
    boundViews.i32 = i32;
    boundViews.f32 = f32;
    boundViews.hitCap = hitCap;
  }

  function isQueryRingBound() {
    return ownBase >= 0;
  }

  /** The hits one answer may hold: the size of a worker's `hits` arrays. */
  function queryRingHitCapacity() {
    return hitCap;
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Logic: requests.

  /** A free bank of this worker's to fill, or -1. */
  function openBank() {
    for (var b = 0; b < BANKS; b++) {
      if (Atomics.load(i32, ownBase + b * bankWords + B_STATE) === STATE_FREE) return b;
    }
    return -1;
  }

  /**
   * Logic: queue one request in this worker's bank. False when the ring is not bound, this frame's bank is full
   * (physics.queryRingCapacity) or every bank still waits for physics (each said once).
   */
  function requestNextFrame(kind, entity, life, requestId, categoryBits, maskBits, a, b, c, d) {
    if (ownBase < 0) return false;
    if (fillBank < 0) {
      fillBank = openBank();
      fillCount = 0;
      if (fillBank < 0) {
        if (!warnedBanks) {
          warnedBanks = true;
          console.warn(
            'WeedJS: a physics query ...NextFrame was refused: this logic worker\'s ' + BANKS + ' banks of requests all ' +
              'wait for physics (its step is more than two frames behind). It returned false; ask again next frame.',
          );
        }
        return false;
      }
    }
    if (fillCount >= requestCap) {
      if (!warnedFull) {
        warnedFull = true;
        console.warn(
          'WeedJS: a physics query ...NextFrame was refused: this logic worker asked ' + requestCap + ' this frame, ' +
            'physics.queryRingCapacity. It returned false; raise the key in the scene config.',
        );
      }
      return false;
    }
    var at = ownBase + fillBank * bankWords + requestsAt + fillCount * REQUEST_WORDS;
    i32[at + R_KIND] = kind;
    i32[at + R_ENTITY] = entity;
    i32[at + R_LIFE] = life;
    i32[at + R_ID] = requestId;
    i32[at + R_CATEGORY] = categoryBits;
    i32[at + R_MASK] = maskBits;
    f32[at + R_A] = a;
    f32[at + R_B] = b;
    f32[at + R_C] = c;
    f32[at + R_D] = d;
    fillCount++;
    return true;
  }

  /** Logic, when its frame's work is out: the bank it filled goes to physics, which the post word wakes. */
  function postFrame(frame) {
    if (fillBank < 0 || fillCount === 0) return;
    var base = ownBase + fillBank * bankWords;
    i32[base + B_COUNT] = fillCount;
    i32[base + B_STAMP] = frame | 0;
    i32[base + B_HITS] = 0;
    Atomics.store(i32, base + B_STATE, STATE_POSTED);
    fillBank = -1;
    fillCount = 0;
    Atomics.add(i32, POST_SEQ, 1);
    Atomics.notify(i32, POST_SEQ);
  }

  /** Logic: whether a bank of this worker's has answers to hear (a load per bank). */
  function hasAnswers() {
    if (ownBase < 0) return false;
    for (var b = 0; b < BANKS; b++) {
      if (Atomics.load(i32, ownBase + b * bankWords + B_STATE) === STATE_ANSWERED) return true;
    }
    return false;
  }

  /**
   * Logic, at the start of its frame: each answered bank in the order it was posted, each answer in the order it was
   * asked. For each answer: its hits copied into `hits` (index; fraction, x and y for the rays), then
   * `onAnswer.call(thisArg, entity, life, requestId, count)`. Each bank is free again after its answers.
   * @returns {number} the answers heard
   */
  function takeAnswers(hits, onAnswer, thisArg) {
    var heard = 0;
    for (;;) {
      var bank = -1;
      var stamp = 0;
      for (var b = 0; b < BANKS; b++) {
        var at = ownBase + b * bankWords;
        if (Atomics.load(i32, at + B_STATE) !== STATE_ANSWERED) continue;
        var s = i32[at + B_STAMP] | 0;
        if (bank < 0 || ((s - stamp) | 0) < 0) {
          bank = b;
          stamp = s;
        }
      }
      if (bank < 0) return heard;
      heard += takeBank(ownBase + bank * bankWords, hits, onAnswer, thisArg);
    }
  }

  function takeBank(base, hits, onAnswer, thisArg) {
    var count = i32[base + B_COUNT] | 0;
    var index = hits.index;
    var fraction = hits.fraction;
    var hx = hits.x;
    var hy = hits.y;
    try {
      for (var r = 0; r < count; r++) {
        var at = base + requestsAt + r * REQUEST_WORDS;
        var ans = base + answersAt + r * 2;
        var n = i32[ans] | 0;
        var first = i32[ans + 1] | 0;
        var kind = i32[at + R_KIND] | 0;
        var from = base + hitIndexAt + first;
        for (var k = 0; k < n; k++) index[k] = i32[from + k];
        if (kind === KIND_RAY_CLOSEST || kind === KIND_RAY_ALL) {
          var fa = base + hitFractionAt + first;
          var xa = base + hitXAt + first;
          var ya = base + hitYAt + first;
          for (var j = 0; j < n; j++) {
            fraction[j] = f32[fa + j];
            hx[j] = f32[xa + j];
            hy[j] = f32[ya + j];
          }
        }
        onAnswer.call(thisArg, i32[at + R_ENTITY] | 0, i32[at + R_LIFE] | 0, i32[at + R_ID] | 0, n);
      }
    } finally {
      Atomics.store(i32, base + B_STATE, STATE_FREE);
    }
    return count;
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Physics: answers.

  var servedSeq = 0;

  /**
   * Physics, between steps: answer every posted bank of every worker. `answerOne(kind, at, categoryBits, maskBits,
   * hitBase, room)` reads the request's four floats at words at + REQUEST_A .. at + REQUEST_A + 3 of views().f32 (a
   * double passed to a call that is not inlined is boxed: these stay in the buffer), writes up to `room` hits from word
   * `hitBase` (index at hitBase + k; fraction, x and y at hitBase + k + the hit capacity, twice, three times) and returns
   * how many it kept. The filter comes as int32 (mask 0xffffffff as -1: the same bits for Box2D, and no heap number). A bank's requests share its hits:
   * each may keep an even share of what the ones before it left (one request alone, all of them).
   * @returns {number} the requests answered
   */
  function serviceQueryRings(answerOne) {
    if (workers <= 0) return 0;
    servedSeq = Atomics.load(i32, POST_SEQ) | 0;
    var answered = 0;
    for (var w = 0; w < workers; w++) {
      for (var b = 0; b < BANKS; b++) {
        var base = bankBase(w, b);
        if (Atomics.load(i32, base + B_STATE) !== STATE_POSTED) continue;
        var count = i32[base + B_COUNT] | 0;
        var used = 0;
        for (var r = 0; r < count; r++) {
          var at = base + requestsAt + r * REQUEST_WORDS;
          var room = ((hitCap - used) / (count - r)) | 0;
          var kept = answerOne(
            i32[at + R_KIND] | 0, at, i32[at + R_CATEGORY] | 0, i32[at + R_MASK] | 0, base + hitIndexAt + used, room,
          ) | 0;
          var ans = base + answersAt + r * 2;
          i32[ans] = kept;
          i32[ans + 1] = used;
          used += kept;
        }
        i32[base + B_HITS] = used;
        Atomics.store(i32, base + B_STATE, STATE_ANSWERED);
        answered += count;
      }
    }
    return answered;
  }

  /** Physics: whether a bank was posted since the last service (one load). */
  function queryRingsPosted() {
    return workers > 0 && (Atomics.load(i32, POST_SEQ) | 0) !== servedSeq;
  }

  /**
   * Physics: call `onPosted` when a logic worker next posts a bank.
   * @returns {boolean} false when it could not arm: no rings, no Atomics.waitAsync, or a bank was posted since the last
   *   service (serve it, then arm again)
   */
  function armQueryRingWake(onPosted) {
    if (workers <= 0 || typeof Atomics.waitAsync !== 'function') return false;
    // On the value the last service saw: a bank posted since makes it return at once (not armed), never missed.
    var wait = Atomics.waitAsync(i32, POST_SEQ, servedSeq);
    if (!wait || wait.async === false) return false;
    wait.value.then(onPosted);
    return true;
  }

  global.Box2dQueryRing = {
    KIND_AABB: KIND_AABB,
    KIND_OVERLAP_CIRCLE: KIND_OVERLAP_CIRCLE,
    KIND_RAY_CLOSEST: KIND_RAY_CLOSEST,
    KIND_RAY_ALL: KIND_RAY_ALL,
    KIND_PARTICLE_AABB: KIND_PARTICLE_AABB,
    KIND_PARTICLE_RAY: KIND_PARTICLE_RAY,
    AUTO_REQUEST_CAP: AUTO_REQUEST_CAP,
    /** A request's first float (a), from its first word: b, c and d follow. */
    REQUEST_A: R_A,
    BANKS: BANKS,
    HITS_PER_REQUEST: HITS_PER_REQUEST,
    queryRingBytes: queryRingBytes,
    createQueryRingSab: createQueryRingSab,
    bindQueryRingSab: bindQueryRingSab,
    isQueryRingBound: isQueryRingBound,
    queryRingHitCapacity: queryRingHitCapacity,
    requestNextFrame: requestNextFrame,
    postFrame: postFrame,
    hasAnswers: hasAnswers,
    takeAnswers: takeAnswers,
    serviceQueryRings: serviceQueryRings,
    queryRingsPosted: queryRingsPosted,
    armQueryRingWake: armQueryRingWake,
    /** The views physics writes hits through, as the rings are bound (one object, its fields updated by each bind). */
    views: function () {
      return boundViews;
    },
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
