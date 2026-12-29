// params.js: the scene's sizes, its layers and what the page's URL can change.
//
//   ?mode=base|battle  starts at once: a war with bases, or a battle of two armies with none
//   ?mode=bench        how many this machine bears: battles of more and more, and a table (bench.js); up to ?army= a side
//   ?mode=film         a war at dusk, told for the camera (film.js): with ?grass=200000
//   ?mission=<key>     starts that mission of the campaign (missions.js)
//   ?side=blue|red     whom you play
//   ?army=<n>          soldiers a side in the battle (default 5 000, at most 20 000)
//   ?size=<s>          the world, times this as wide and as deep (1 to 4; default 1, or 2 for more than 16 000 soldiers)
//   ?level=0 to 4      how hard the rival is (levels.js); ?truce=<min> how long it attacks nobody at first; ?purse=<n> how much you
//                      start with (levels.js's PURSES)
//   ?bot=1             the machine plays your side too (for watching, and for testing)
//   ?speed=<s>         the scene's clock, times this (0.1 to 4); ?hour=<h> (default 10); ?day=<minutes> a day lasts (default 12)
//   ?rich=1            plenty of everything at the start; ?seed=<n> another map
//   ?bias=<b>          how soft the small copies (mip levels) things are drawn from when far: 0 the GPU's own, -1 the sharpest
//   ?fog=0             no fog of war (a battle has none)
//   ?zoom=<z>          how near a battle is looked at as it starts
//   ?knobs=<key>:<n>,… numbers of the game turned (knobs.js): the debug panel's "Copy link"
//   ?panel=1           the debug panel, open (debug.js; F2 opens it any time)
//   ?substeps=<n>      Box2D's own steps in each of the physics' (2); ?physicsfps=<n>: so many of the physics' a second (30; 0, one a frame), and
//                      what is drawn goes smoothly from one to the next
//   ?compare=1         with ?mode=bench: a fourth, a half and all of ?army=, as it is now, with ?depth=0 and as it is now again, the
//                      page opening itself for each; the renderer draws with no limit of frames; and one table at the end
//   ?maze=1            with ?mode=battle or bench: the field is a maze of walls that stand anything, with no trees nor rocks (maze.js)
//   ?armies=<n>,<n>    with ?mode=bench: the armies it tries, soldiers a side, whether the machine copes or not
//   ?march=1           with ?mode=bench: nobody fights: the blue army crosses to the other side, and with ?march=2 the red one too, the
//                      other way: how many get there, and when
//   ?steel=0           a battle with no tanks
//   ?room=new          a war for two over the network: this page makes a room and plays blue (room.js); ?join=<code>, another's page goes into
//                      it and plays red; ?db=<url> the Firebase database where two computers' pages find each other (play.js)
//   ?depth=0           no pixelDepth in the renderer: whole pictures sorted by their feet, not each pixel by its place on the floor
//   ?grass=<n>         tufts of grass; ?shadows=0; ?backend=webgpu

import { GRASS, numberParam } from '../survivorsScene/params.js';

export { BACKEND, FLOOR_Y, HEIGHT_Y, SHADOWS, numberParam } from '../survivorsScene/params.js';

const param = (name) => globalThis.WEED?.params?.get(name) ?? null;

export const MODE = param('mode');
export const MISSION = param('mission');
export const BENCH = MODE === 'bench';
export const FILM = MODE === 'film';
/** What Box2D bears at 30 steps a second on a good machine (README.md). */
export const MOST_ARMY = 20000;
export const ARMY = Math.round(numberParam('army', BENCH || FILM ? 20000 : 5000, 10, MOST_ARMY));

/** The first world; and how many times as wide and as deep this one is. */
export const FIRST_W = 6400;
export const FIRST_H = 4800;
export const SIZES = Object.freeze([1, 1.5, 2, 3, 4]);
/** The least size with room for two armies of `army`. */
export const sizeFor = (army) => (army > 16000 ? 2 : 1);
export const SIZE = Math.round(numberParam('size', sizeFor(ARMY), 1, 4) * 2) / 2;
export const WORLD_W = FIRST_W * SIZE;
export const WORLD_H = FIRST_H * SIZE;
/** The navigation's cell, px. */
export const CELL = 32;

export const BLUE = 0;
export const RED = 1;
export const SIDE_NAMES = Object.freeze(['blue', 'red']);

export const SIDE = param('side') === 'red' ? RED : BLUE;
export const BOT = param('bot') === '1';
export const RICH = param('rich') === '1';
/** -1: what was picked last, or the first. */
export const LEVEL = Math.round(numberParam('level', -1, -1, 4));
export const TRUCE = numberParam('truce', -1, -1, 60);
export const PURSE = Math.round(numberParam('purse', -1, -1, 3));
export const SPEED = numberParam('speed', 1, 0.1, 4);
export const START_HOUR = numberParam('hour', FILM ? 18.3 : 10, 0, 24);
export const DAY_MINUTES = numberParam('day', FILM ? 0 : 12, 0, 1440);
export const KNOBS_TEXT = param('knobs') ?? '';
/** Box2D's own steps in each of the physics'; and how many of the physics' a second. */
export const SUBSTEPS = Math.round(numberParam('substeps', 2, 1, 8));
export const PHYSICS_FPS = Math.round(numberParam('physicsfps', 30, 0, 120));
export const COMPARE = param('mode') === 'bench' && param('compare') === '1';
export const DEPTH = param('depth') !== '0';
export const MAZE = param('maze') === '1' && (MODE === 'battle' || BENCH);
/** The armies ?mode=bench tries, soldiers a side; none: its own. */
export const ARMIES = Object.freeze((param('armies') ?? '').split(',').map(Number).filter((n) => n > 0 && n <= ARMY));
export const MARCH = BENCH ? Math.round(numberParam('march', 0, 0, 2)) : 0;
/** Two play, each on a page: who joins has the host's parameters, this one too. */
export const FOR_TWO = param('room') === 'new';
export const NO_STEEL = param('steel') === '0';
export const PANEL = param('panel') === '1';
export const ZOOM = numberParam('zoom', 0, 0, 2.6);
export const MIP_BIAS = numberParam('bias', -0.5, -2, 1);
/** ?fog=0: everything is seen. */
export const FOG = param('fog') !== '0';
export const SEED = Math.round(numberParam('seed', 1996, 1, 1e9));
/** Trees of the first world, and the branches one has at most: each is a decoration, as the plants and the grass are. */
export const TREES = 760;
const BRANCHES = 7;
export const MOST_PLANTS = FILM ? 90000 : Math.min(58000, 12000 * SIZE ** 2);
/** Tufts of grass: as thick in any world while there is room in the pool, which is Cops & Crops' (?grass= and 66 000 more). */
export const TUFTS = Math.round(Math.max(0, Math.min(26000 * SIZE ** 2, GRASS, GRASS + 62000 - MOST_PLANTS - TREES * BRANCHES * SIZE ** 2)));
/** The ?grass= a world of `size` asks for. */
export const grassFor = (size) => (size > 2 ? 150000 : 60000);

/** Soldiers a side has room for: the living, and the dying of a few seconds. */
export const MOST_MEN = Math.max(12000, ARMY);
export const MEN_POOL = MOST_MEN + Math.max(1200, Math.round(MOST_MEN * 0.06));
export const MOST_VEHICLES = 420;
export const MOST_BUILDINGS = 220;
/** What is left of the tanks (wreck.js): the hulls that burn and lie about, the turrets in the air and the pieces on fire. */
export const MOST_WRECKS = 400;
export const MOST_THROWN = 90;
export const MOST_PIECES = 320;
/** Pieces of wall. A maze takes a sixth of the floor. */
export const MOST_WALLS = MAZE ? Math.ceil((WORLD_W / CELL) * (WORLD_H / CELL) * 0.2) : 1600;

/**
 * Collision layers (Collider.collisionLayer): a side's soldiers, its vehicles and its buildings; and the wrecks, which are nobody's. The farm's trees and things
 * keep theirs (SOLID, survivorsScene/params.js), and layer 0 is what the grid's queries ask as.
 */
const LAYER = Object.freeze({ MEN: 5, STEEL: 7, BASE: 9, GHOST: 11, WALL: 12, WRECK: 14 });
export const menLayer = (side) => LAYER.MEN + side;
export const steelLayer = (side) => LAYER.STEEL + side;
export const baseLayer = (side) => LAYER.BASE + side;
export const wallLayer = (side) => LAYER.WALL + side;
/** Of whatever nothing hits: the river's banks, the dying. */
export const GHOST_LAYER = LAYER.GHOST;
export const WRECK_LAYER = LAYER.WRECK;
export const WRECK_MASK = 1 << LAYER.WRECK;
/** What stops a bullet. */
export const SOLID_MASK = ~(1 << LAYER.GHOST) >>> 0;
export const MEN_MASK = [1 << LAYER.MEN, 1 << (LAYER.MEN + 1)];
export const STEEL_MASK = [1 << LAYER.STEEL, 1 << (LAYER.STEEL + 1)];
export const BASE_MASK = [1 << LAYER.BASE, 1 << (LAYER.BASE + 1)];
export const WALL_MASK = [1 << LAYER.WALL, 1 << (LAYER.WALL + 1)];
/** Everything of a side that can be hurt. */
export const SIDE_MASK = [0, 1].map((side) => MEN_MASK[side] | STEEL_MASK[side] | BASE_MASK[side] | WALL_MASK[side]);
export const QUERY_BIT = 1;
