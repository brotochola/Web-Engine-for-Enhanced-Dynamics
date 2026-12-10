/**
 * A LiquidFun group's light (an emit's lightRadius) is kept by group id, and LiquidFun gives a new group the first id
 * that is free. The groups an extraction or a split makes took the light a dead group had left under their id, or none
 * when the group they came from was lit. The physics host's own code (weedjsPost.js, group-light-start/end) over the
 * shipped WASM.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';

const post = readFileSync(new URL('../../src/box2d/weedjsPost.js', import.meta.url), 'utf8');
const FIRE = 100;

function setup() {
  const w = instantiateBox2dWasm(['create_world', 'create_particle_system', 'split_particle_group', 'extract_particles']);
  w.fn('set_particle_sub_steps')(1);
  const worldId = w.fn('create_world')(0, 0, 100, 30, 0.7, 3, 4000, 1);
  assert.ok(w.fn('bind_game_buffers')(16));
  assert.ok(w.fn('create_particle_system')(worldId, 10, 1.0, 4000));
  const world = {
    getParticleGroupSlotCount: () => w.fn('get_particle_group_slot_count')(),
    getParticleGroupAlive: (gid) => w.fn('get_particle_group_alive')(gid),
    splitParticleGroup: (gid) => w.fn('split_particle_group')(gid),
    extractParticles: (gid, count, flags, track) => w.fn('extract_particles')(gid, count, flags, track ? 1 : 0),
    fillExtractIndices(indices, count) {
      new Int32Array(w.memory.buffer, w.fn('get_extract_indices_byte_offset')(), count).set(indices.slice(0, count));
    },
  };
  const groups = { maxGroups: 256, lightIntensity: new Float32Array(256), sqrtLightIntensity: new Float32Array(256) };
  const light = post.slice(post.indexOf('// group-light-start'), post.indexOf('// group-light-end'));
  const from = post.indexOf('  function liquidFunExtract(');
  const extract = post.slice(from, post.indexOf('\n  }', from) + 4);
  assert.ok(light.length > 0 && from > 0, 'the blocks are missing in weedjsPost.js');
  const host = new Function('world', 'liquidFunGroupsViews', 'followLiquidFunReorder',
    `${light}\n${extract}\nreturn { stampGroupLightIntensity, splitLitGroup, liquidFunExtract };`)(world, groups, () => {});
  /** A box of particles from x0 to x1, its light stamped as the create command does. */
  const emit = (x0, x1, intensity, life = 0) => {
    const gid = w.fn('create_particle_group_box')(x0, 0, x1, 60, 0, 0, 0.5, life, life, 0, 1, 1, 0, 0, 0, 0, 0, 0);
    host.stampGroupLightIntensity(gid, intensity);
    return gid;
  };
  return { w, worldId, world, host, emit, light: groups.lightIntensity, sqrt: groups.sqrtLightIntensity };
}

test('what is extracted from a dark group stays dark under a dead fire\'s id', () => {
  const s = setup();
  const fire = s.emit(0, 60, FIRE, 0.1);
  const ice = s.emit(400, 460, 0);
  for (let i = 0; i < 30; i++) s.w.fn('step_world')(s.worldId, 1 / 60, 4);
  assert.equal(s.world.getParticleGroupAlive(fire), 0, 'the fire went out');

  const piece = s.host.liquidFunExtract(ice, [0, 1, 2, 3, 4], 5, 0, true);
  assert.equal(piece, fire, 'the piece has the fire\'s id');
  assert.equal(s.light[piece], 0);
  assert.equal(s.sqrt[piece], 0);
});

test('what is extracted from a fire burns on', () => {
  const s = setup();
  const fire = s.emit(0, 60, FIRE);
  const piece = s.host.liquidFunExtract(fire, [0, 1, 2, 3, 4], 5, 0, true);
  assert.notEqual(piece, fire);
  assert.equal(s.light[piece], FIRE);
  assert.equal(s.sqrt[piece], 10);
  assert.equal(s.light[fire], FIRE);
});

test('the parts of a split fire are lit, and the other groups keep theirs', () => {
  const s = setup();
  const left = s.emit(0, 60, FIRE);
  const right = s.emit(400, 460, FIRE);
  const dark = s.emit(800, 860, 0);
  s.w.fn('join_particle_groups')(left, right);
  assert.equal(s.world.getParticleGroupAlive(right), 0, 'one group in two pieces far apart');
  s.host.stampGroupLightIntensity(right, 4); // what a dead group of another light would have left there
  s.w.fn('step_world')(s.worldId, 1 / 60, 4);

  s.host.splitLitGroup(left);
  assert.equal(s.world.getParticleGroupAlive(right), 1, 'the second piece is a group again');
  assert.equal(s.light[left], FIRE);
  assert.equal(s.light[right], FIRE);
  assert.equal(s.light[dark], 0);
});
