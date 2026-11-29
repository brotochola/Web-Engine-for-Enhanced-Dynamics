import test from 'node:test';
import assert from 'node:assert/strict';

import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { resetFreeList } from '../../src/util/atomicFreeList.js';

// SST-20. A spawn enters each FSM component of its class, in the class's component map's order. The map is read once
// (a for-in over it per spawn was about 2 ms of the barrio's start), and again only when the class gets another map.

const N = 4;

test('a spawn initializes its class\'s FSMs in map order, the list read once a map', { concurrency: false }, () => {
  Transform.initializeArrays(new SharedArrayBuffer(Transform.getBufferSize(N)), N);
  Transform.x = new Float32Array(N);
  Transform.y = new Float32Array(N);
  Transform.rotation = new Float32Array(N);
  const calls = [];
  const fsm = (name) => ({ isFSM: true, name, initializeEntity: (i) => calls.push(`${name}:${i}`) });
  const Walk = fsm('walk');
  const Talk = fsm('talk');
  const Plain = { isFSM: false, name: 'plain', initializeEntity: () => calls.push('plain') };

  class Talker extends GameObject {}
  const top = new Int32Array(new SharedArrayBuffer(8));
  const links = new Uint16Array(N);
  resetFreeList(top, links, N, 1);
  Object.assign(Talker, { startIndex: 0, endIndex: N, poolSize: N, entityType: 0, freeList: links, freeListTop: top });
  Talker.instances = Array.from({ length: N }, (_, index) => ({ index, _hasComponents: {} }));
  Talker._componentClassMap = { walk: Walk, plain: Plain, talk: Talk };
  const prevNextTick = GameObject.nextTick;
  const prevForce = GameObject.forceProcessOnLogicWorker;
  GameObject.nextTick = null;
  GameObject.forceProcessOnLogicWorker = null;
  try {
    let mapReads = 0;
    const map = Talker._componentClassMap;
    Talker._componentClassMap = new Proxy(map, {
      ownKeys(target) {
        mapReads++;
        return Reflect.ownKeys(target);
      },
    });
    const a = Talker.spawn({}).index;
    const b = Talker.spawn({}).index;
    assert.deepEqual(calls, [`walk:${a}`, `talk:${a}`, `walk:${b}`, `talk:${b}`], 'each FSM once a spawn, in map order');
    assert.equal(mapReads, 1, 'the map is walked once for both spawns');

    calls.length = 0;
    Talker._componentClassMap = { talk: Talk };
    const c = Talker.spawn({}).index;
    assert.deepEqual(calls, [`talk:${c}`], 'another map is read again');
  } finally {
    GameObject.nextTick = prevNextTick;
    GameObject.forceProcessOnLogicWorker = prevForce;
  }
});
