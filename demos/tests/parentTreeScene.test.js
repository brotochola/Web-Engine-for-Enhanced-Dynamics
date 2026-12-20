// The Parent Trees demo (demos/parentTreeScene): its real create() runs here (the demo loads through the web-root hook)
// with every entity class's spawn caught, so the trees it builds can be read back: which entity follows which, at what
// offset, and which children are kinematic bodies. Its lift path stays inside the chasm, and its first view holds the
// cart, the lift and the crane.
import test from 'node:test';
import assert from 'node:assert/strict';
import '../../tests/helpers/registerWebRoot.mjs';

const W = 1280;
const H = 720;

/** create() on a fresh camera, every class's spawn recorded: the spawns in order, each with its class and config. */
async function built() {
  const { Camera } = await import('../../src/core/camera.js');
  const mod = await import('../../demos/parentTreeScene/parentTreeScene.js');
  const SceneClass = mod.ParentTreeScene;
  const { worldWidth, worldHeight } = SceneClass.config;
  const data = new Float32Array(new SharedArrayBuffer(Camera.FLOAT_COUNT * 4));
  data[0] = 1;
  Camera.initialize(data, W, H);
  Camera._setWorldBounds(worldWidth, worldHeight);
  const spawns = [];
  const restore = [];
  for (const [EntityClass] of SceneClass.entities) {
    const own = Object.getOwnPropertyDescriptor(EntityClass, 'spawn');
    restore.push([EntityClass, own]);
    Object.defineProperty(EntityClass, 'spawn', {
      value: (config = {}) => {
        const entity = { index: spawns.length, cls: EntityClass.name, config };
        spawns.push(entity);
        return entity;
      },
      configurable: true,
      writable: true,
    });
  }
  try {
    const scene = Object.create(SceneClass.prototype);
    scene.config = SceneClass.config;
    scene._chandelier = -1;
    scene._hud = null;
    SceneClass.prototype.create.call(scene);
  } finally {
    for (const [EntityClass, own] of restore) {
      if (own) Object.defineProperty(EntityClass, 'spawn', own);
      else delete EntityClass.spawn;
    }
  }
  return { mod, SceneClass, Camera, spawns };
}

/** The class of the entity a spawn names as its parent (an entity it got back from an earlier spawn), or null. */
function parentClass(spawn) {
  const p = spawn.config.parent;
  return p ? p.cls : null;
}

test('the demo builds its trees: cart -> wheels and turret -> cannon, hub -> boom -> magnet, pivot -> orbs -> moons', async () => {
  const { spawns, SceneClass } = await built();
  const of = (cls) => spawns.filter((s) => s.cls === cls);
  const [cart] = of('Cart');
  assert.equal(parentClass(cart), null, 'the cart is a root (a dynamic body)');
  assert.deepEqual(of('Wheel').map(parentClass), ['Cart', 'Cart']);
  const [turret] = of('Turret');
  assert.equal(turret.config.parent, cart);
  const [cannon] = of('Cannon');
  assert.equal(cannon.config.parent, turret, 'three levels: cart, turret, cannon');

  const [hub] = of('CraneHub');
  assert.equal(parentClass(hub), null);
  assert.deepEqual(SceneClass.entities.find(([C]) => C.name === 'CraneHub')[0].components.map((c) => c.name), ['SpriteRenderer'], 'the hub has no body');
  const [boom] = of('Boom');
  assert.equal(boom.config.parent, hub);
  const [magnet] = of('Magnet');
  assert.equal(magnet.config.parent, boom);
  assert.equal(magnet.config.isKinematic, true, 'a child with its own collider is a kinematic body');

  const [lift] = of('Lift');
  assert.equal(lift.config.isKinematic, true, 'the lift is a kinematic platform');

  const [pivot] = of('Chandelier');
  const orbs = of('Orb');
  const moons = of('Moon');
  assert.ok(orbs.length >= 3);
  for (const orb of orbs) assert.equal(orb.config.parent, pivot);
  assert.equal(moons.length, orbs.length * 2);
  for (const moon of moons) assert.equal(parentClass(moon), 'Orb', 'moons follow orbs, which follow the pivot');

  // Every child is spawned after its parent (a parent must be live to be linked to).
  for (const s of spawns) if (s.config.parent) assert.ok(s.config.parent.index < s.index, `${s.cls} after its parent`);
  // The pools hold what create() spawns.
  for (const [C, size] of SceneClass.entities) {
    assert.ok(of(C.name).length <= size, `${C.name}: ${of(C.name).length} spawned, pool of ${size}`);
  }
});

test('the lift swings inside the chasm and the first view holds the cart, the lift and the crane', async () => {
  const { mod, spawns, Camera } = await built();
  const pose = new Float64Array(3);
  const slabs = spawns.filter((s) => s.cls === 'StoneSlab');
  // The two ground slabs meet the chasm at their inner edges.
  const left = slabs.reduce((a, b) => (b.x < a.x ? b : a), slabs[0]);
  const chasmLeft = Math.min(...slabs.filter((s) => s.config.width > 1000).map((s) => s.config.x + s.config.width / 2));
  const chasmRight = Math.max(...slabs.filter((s) => s.config.width > 1000).map((s) => s.config.x - s.config.width / 2));
  assert.ok(left);
  for (let t = 0; t < 30; t += 0.1) {
    mod.liftPose(t, pose);
    assert.ok(pose[0] - 140 >= chasmLeft && pose[0] + 140 <= chasmRight, `t ${t.toFixed(1)}: lift at ${pose[0].toFixed(0)}`);
  }
  const halfW = W / (2 * Camera.zoom);
  const halfH = H / (2 * Camera.zoom);
  for (const cls of ['Cart', 'Lift', 'CraneHub']) {
    const s = spawns.find((e) => e.cls === cls);
    assert.ok(Math.abs(s.config.x - Camera.centerX) < halfW, `${cls} in the first view (x)`);
    assert.ok(Math.abs(s.config.y - Camera.centerY) < halfH, `${cls} in the first view (y)`);
  }
});

test('wrapAngle keeps an offset that turns every frame within (-pi, pi]', async () => {
  const { mod } = await built();
  for (const a of [0, 3, 3.2, -3.2, 7, -7, 100, Math.PI, -Math.PI]) {
    const r = mod.wrapAngle(a);
    assert.ok(r > -Math.PI - 1e-12 && r <= Math.PI + 1e-12, `${a} -> ${r}`);
    assert.ok(Math.abs(Math.cos(r) - Math.cos(a)) < 1e-9 && Math.abs(Math.sin(r) - Math.sin(a)) < 1e-9, `${a}: the same turn`);
  }
});
