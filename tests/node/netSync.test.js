// static networkSync (src/core/network/netSync.js): what it may say, with an error that names what was meant; the two pages'
// fingerprints, and what is said when they differ; and a client's ticks, taken out and given back. And the client's clock.
import test from 'node:test';
import assert from 'node:assert/strict';

import { Component, GameObject, SpriteRenderer, Transform } from '../../src/index.js';
import { bindNetworkTicks, fingerprintDifference, networkSyncFields, resourceSyncFields, sceneFingerprint, syncedSpans } from '../../src/core/network/netSync.js';
import { HostClock } from '../../src/core/network/hostClock.js';
import { resetEngineModules } from '../../src/util/engineModuleReset.js';

class Health extends Component {
  static ARRAY_SCHEMA = { hp: Float32Array, armor: Uint8Array };
}
class Soldier extends GameObject {
  static components = [SpriteRenderer, Health];
  static networkSync = { Health: ['hp'] };
  tick() {
    return 'host';
  }
  clientTick() {
    return 'client';
  }
}
class Captain extends Soldier {
  tick() {
    return 'captain';
  }
}
class Crowd extends GameObject {
  static networkSync = true;
  static tickAll() {}
}
class Tree extends GameObject {
  tick() {
    return 'tree';
  }
}

test('networkSync: true, or fields that exist; a wrong name is an error with the right one', () => {
  assert.deepEqual(networkSyncFields(Tree), []);
  assert.deepEqual(networkSyncFields(Crowd), []);
  assert.deepEqual(networkSyncFields(Soldier), [[Health, [{ name: 'hp', tolerance: 0, smooth: false }]]]);
  const wrong = (networkSync) => networkSyncFields(class Wrong extends Soldier {
    static networkSync = networkSync;
  });
  assert.throws(() => wrong({ Helth: ['hp'] }), /Wrong has no component Helth\. Did you mean Health\?/);
  assert.throws(() => wrong({ Health: ['hpp'] }), /Health has no field hpp\. Did you mean hp\?/);
  assert.throws(() => wrong({ Health: ['shield'] }), /It has: hp, armor\./);
  assert.throws(() => wrong({ Health: 'hp' }), /a list of field names/);
  assert.throws(() => wrong(['hp']), /true, or the fields of each component/);
});

test('the synced spans join neighbouring pools and leave the rest out', () => {
  const at = (C, startIndex, count) => ({ C, startIndex, endIndex: startIndex + count });
  const registered = [at(Tree, 0, 10), at(Soldier, 10, 5), at(Crowd, 15, 5), at(Tree, 20, 1), at(Captain, 21, 4), at(Crowd, 25, 0)];
  assert.deepEqual([...syncedSpans(registered, (r) => r.C)], [10, 20, 21, 25]);
  // A crowd, its tanks and its balls side by side: the balls alone have bodies, and are not the crowd's span's.
  const side = [[0, 100], [100, 120], [120, 200]].map(([startIndex, endIndex], i) => ({ C: Soldier, startIndex, endIndex, body: i === 2 }));
  assert.deepEqual([...syncedSpans(side, (r) => r.C)], [0, 200]);
  assert.deepEqual([...syncedSpans(side, (r) => r.C, (r) => r.body)], [120, 200]);
  assert.deepEqual([...syncedSpans(side, (r) => r.C, (r) => !r.body)], [0, 120]);
});

test('a field may have options, and a SharedResource says its own; what is wrong is said by its name', () => {
  const of = (networkSync) => networkSyncFields(class Wrong extends Soldier {
    static networkSync = networkSync;
  });
  assert.deepEqual(of({ Health: { hp: { tolerance: 2 } } })[0][1], [{ name: 'hp', tolerance: 2, smooth: false }]);
  assert.throws(() => of({ Health: { hp: { tolerence: 2 } } }), /Wrong\.networkSync\.Health\.hp: no option tolerence\. Did you mean tolerance\?/);
  assert.throws(() => of({ Health: { hp: { tolerance: -1 } } }), /tolerance: a number from 0, not -1/);
  assert.throws(() => of({ Health: { hp: { smooth: 'yes' } } }), /smooth: true, or 'angle'/);
  assert.throws(() => of({ Health: 'hp' }), /Wrong\.networkSync\.Health: a list of field names/);
  class Soil {}
  const schema = { amount: { type: Float32Array, length: 100 }, kind: Uint8Array };
  const resource = (networkSync) => resourceSyncFields(Object.assign(Soil, { networkSync }), schema);
  assert.deepEqual(resource(undefined), []);
  assert.deepEqual(resource(false), []);
  assert.deepEqual(resource({ amount: { width: 10, tolerance: 0.1 }, kind: true }), [
    { name: 'amount', tolerance: 0.1, width: 10 }, { name: 'kind', tolerance: 0, width: 0 }]);
  assert.throws(() => resource(true), /Soil\.networkSync: which of its fields: \{ amount/);
  assert.throws(() => resource({ amonut: true }), /Soil has no field amonut\. Did you mean amount\?/);
  assert.throws(() => resource({ amount: { width: 1.5 } }), /width: the cells of a row, not 1.5/);
  assert.throws(() => resource({ amount: { smooth: true } }), /not a SharedResource's/);
});

test('two pages with another pool, another field or another class are told which', () => {
  const scene = (soldiers, last = Crowd) => {
    let startIndex = 0;
    const registeredClasses = [[Soldier, soldiers], [last, 20]].map(([C, count]) => {
      const row = { class: C, count, startIndex, components: [Transform, ...(C.components || [])] };
      startIndex += count;
      return row;
    });
    return { config: { worldWidth: 100, worldHeight: 50, entityIdWidth: 16 }, registeredClasses };
  };
  const host = sceneFingerprint(scene(100));
  assert.equal(fingerprintDifference(host, JSON.parse(JSON.stringify(sceneFingerprint(scene(100))))), '');
  assert.match(fingerprintDifference(host, sceneFingerprint(scene(200))), /^Soldier: the host has 100 from 0;.*the client, 200 from 0/);
  assert.match(fingerprintDifference(host, sceneFingerprint(scene(100, Tree))), /the host's class or resource 2 is Crowd and the client's Tree/);
  assert.match(fingerprintDifference(host, host.slice(0, 2)), /the client's nothing/);
});

test('on a client the synced classes run clientTick or nothing, until the scene ends', () => {
  const ticks = () => [Soldier, Captain, Tree].map((C) => C.prototype.tick.call({}));
  assert.deepEqual(ticks(), ['host', 'captain', 'tree']);
  bindNetworkTicks([Soldier, Captain, Crowd, Tree], false);
  assert.deepEqual(ticks(), ['host', 'captain', 'tree']);
  bindNetworkTicks([Soldier, Captain, Crowd, Tree], true);
  assert.deepEqual(ticks(), ['client', 'client', 'tree']);
  assert.equal(GameObject.typeNeedsLogicTick(Soldier), true);
  assert.equal(GameObject.typeHasTickAll(Crowd), false);
  assert.equal(GameObject.typeNeedsLogicTick(Crowd), false);
  bindNetworkTicks([Soldier, Captain, Crowd, Tree], true); // the next scene, with none between
  assert.deepEqual(ticks(), ['client', 'client', 'tree']);
  resetEngineModules([], [], null);
  assert.deepEqual(ticks(), ['host', 'captain', 'tree']);
  assert.equal(GameObject.typeHasTickAll(Crowd), true);
  assert.ok(!Object.hasOwn(Crowd.prototype, 'tick'));
});

test("the client's clock draws the host's time a delay ago, evenly, whatever the packets do", () => {
  const clock = new HostClock(100);
  assert.ok(Number.isNaN(clock.draw(0)));
  let last = -Infinity;
  let far = 0;
  let gap = 0;
  let next = 0;
  const arrivals = [];
  for (let sim = 0; sim < 20000; sim += 100) arrivals.push([sim, sim + 5040 + ((sim / 100) % 7) * 6]);
  for (let local = 5040; local < 25000; local += 1000 / 60) {
    while (next < arrivals.length && arrivals[next][1] <= local) clock.hear(...arrivals[next++]);
    const t = clock.draw(local);
    assert.ok(t >= last, 'never back');
    if (local > 8000) {
      gap = Math.max(gap, Math.abs(t - last - 1000 / 60));
      far = Math.max(far, Math.abs(t - (local - 5040 - 18 - 100)));
    }
    last = t;
  }
  assert.ok(far < 20, `${far.toFixed(1)} ms from the time it should be`);
  assert.ok(gap < 5, `a frame ${gap.toFixed(1)} ms longer or shorter than it should be`);
  // The host stops: the units are carried on a little, then wait for it.
  assert.equal(clock.draw(60000), 19900 + 250);
  // It begins again, its clock too.
  clock.hear(20000, 70000);
  assert.ok(Math.abs(clock.draw(70050) - 19950) < 1);
});
