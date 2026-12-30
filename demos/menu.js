// The scene picker of demos/index.html. '/src/index.js' is the engine's source, or on GitHub Pages the debug bundle
// (index.html's import map).
import WEED from '/src/index.js';

const { GameEngine } = WEED;
const params = new URLSearchParams(location.search);
const SCENE_BTN_GAP = 8;

const game = new GameEngine({
  autoResize: true,
  debug: params.get('debug') !== '0',
  hotReload: !WEED.BUNDLE_MODE, // npm run dev: a file change reloads the scene with its state
  // The site root's: it covers both pages, and on GitHub Pages it also serves the demos' /demos/… paths.
  isolationServiceWorker: new URL('../weed-sw.js', import.meta.url).href,
});
window.game = game;

/** `game: true`: one of the whole games, listed apart from the technical demos. */
const scenes = [
  { name: '🦴 Adobe Animate', url: '/demos/adobeAnimateScene/adobeAnimateScene.js' },
  { name: '🐜 Ants', url: '/demos/bichosScene/bichosScene.js' },
  { name: '🛡️ APC', url: '/demos/apcScene/apcScene.js', export: 'ApcScene' },
  { name: '🐷 Bad Piggies', url: '/demos/badPiggiesScene/badPiggiesScene.js' },
  { name: '⚽ Balls', url: '/demos/ballsScene/ballsScene.js' },
  { name: '☄️ Big Blast', url: '/demos/bigBlastScene/bigBlastScene.js', export: 'BigBlastScene' },
  { name: '🏘️ Buenos Aires', url: '/demos/buenosAiresScene/buenosAiresScene.js', export: 'BuenosAiresScene' },
  { name: '🔫 Buenos Aires: el juego', url: '/demos/buenosAiresGame/buenosAiresGameScene.js', export: 'BuenosAiresGameScene', game: true },
  { name: '🌽 Cops & Crops', url: '/demos/survivorsScene/survivorsScene.js', export: 'SurvivorsScene', game: true },
  { name: '🚜 Hold the Barn', url: '/demos/towerDefenseScene/towerDefenseScene.js', export: 'TowerDefenseScene', game: true },
  { name: '🪖 Red Harvest', url: '/demos/warScene/warScene.js', export: 'WarScene', game: true },
  { name: '💥 Blastforge', url: '/demos/blastforgeScene/blastforgeScene.js', export: 'BlastforgeScene' },
  { name: '🐦 Boids', url: '/demos/boidsScene/boidsScene.js' },
  { name: 'Box2D QueryAABB', url: '/demos/box2dQueryAabbScene/box2dQueryAabbScene.js' },
  { name: 'Bunny Mark', url: '/demos/bunnyMarkScene/bunnyMarkScene.js' },
  { name: '🔥 Burning Boxes', url: '/demos/burningBoxesScene/burningBoxesScene.js', export: 'BurningBoxesScene' },
  { name: '🚗 Car', url: '/demos/carScene/carScene.js' },
  { name: 'Constraint Boxes', url: '/demos/constraintBoxScene/constraintBoxScene.js' },
  { name: '🧵 Custom workers', url: '/demos/customWorkerScene/customWorkerScene.js', export: 'CustomWorkerScene' },
  { name: '🔗 Constraints', url: '/demos/constraintsTestScene/constraintsTestScene.js' },
  { name: '⛰️ Destructible Terrain', url: '/demos/destructibleTerrainScene/destructibleTerrainScene.js' },
  { name: '🌍 Ecosystem', url: '/demos/ecosystemScene/ecosystemScene.js', export: 'EcosystemScene' },
  { name: '🔦 Floor Relief', url: '/demos/floorReliefScene/floorReliefScene.js', export: 'FloorReliefScene' },
  { name: '⚙️ Gear Chain', url: '/demos/gearChainScene/gearChainScene.js' },
  { name: '🌌 GPU Galaxy', url: '/demos/gpuGalaxyScene/gpuGalaxyScene.js', export: 'GpuGalaxyScene' },
  { name: '🚘 Headlights', url: '/demos/headlightsScene/headlightsScene.js', export: 'HeadlightsScene' },
  { name: '🔦 Isometric Prisms', url: '/demos/isometricPrismScene/isometricPrismScene.js', export: 'IsometricPrismScene' },
  { name: '🌊 LiquidFun Fluid', url: '/demos/liquidFunDemoScene/liquidFunDemoScene.js' },
  { name: '🧪 LiquidFun Stress (bench)', url: '/tests/bench/stressScenes/liquidFunStressScene.js' },
  { name: '💡 Light Bench', url: '/demos/lightBenchScene/lightBenchScene.js', export: 'LightBenchScene' },
  { name: '🏙️ Little City', url: '/demos/littleCity/littleCityScene.js' },
  { name: '💥 LPC Blast', url: '/demos/lpcBlastScene/lpcBlastScene.js', export: 'LpcBlastScene' },
  { name: '🚶 LPC Crowd', url: '/demos/lpcCrowdDemo/lpcCrowdDemo.js', export: 'LpcCrowdDemo' },
  { name: '🐀 LPC Crowd (bench)', url: '/tests/bench/stressScenes/lpcCrowdScene.js', export: 'LpcCrowdScene' },
  { name: '🔦 LPC Light Lab', url: '/demos/lpcLightLabScene/lpcLightLabScene.js', export: 'LpcLightLabScene' },
  { name: '🧱 Mamushka Dig', url: '/demos/mamushkaDigScene/mamushkaDigScene.js' },
  { name: '🔷 Mesh Gallery', url: '/demos/meshGalleryScene/meshGalleryScene.js' },
  { name: '🌫️ Misty Field', url: '/demos/mistyFieldScene/mistyFieldScene.js', export: 'MistyFieldScene' },
  { name: 'Oriented Boxes', url: '/demos/orientedBoxScene/orientedBoxScene.js' },
  { name: '🍆 One Plant', url: '/demos/onePlantScene/onePlantScene.js', export: 'OnePlantScene' },
  { name: '🏗️ Parent Trees', url: '/demos/parentTreeScene/parentTreeScene.js', export: 'ParentTreeScene' },
  { name: '✨ Particle Lab', url: '/demos/particleLabScene/particleLabScene.js' },
  { name: '🪐 Planet', url: '/demos/planetScene/planetScene.js' },
  { name: '🪐 Planet Box2D', url: '/demos/planetPhysicsScene/planetPhysicsScene.js' },
  { name: 'platformer game', url: '/demos/platformerGameScene/platformerGameScene.js' },
  { name: '🐺 Predators', url: '/demos/predatorScene/predatorScene.js' },
  { name: '🐺 Predators LPC', url: '/demos/predatorLpcScene/predatorLpcScene.js', export: 'PredatorLpcScene' },
  { name: '🌳 Tree', url: '/demos/proceduralTreeScene/proceduralTreeScene.js' },
  { name: '🌇 Sun Street', url: '/demos/sunStreetScene/sunStreetScene.js', export: 'SunStreetScene' },
  { name: '🐍 U Chain', url: '/demos/uChainScene/uChainScene.js' },
  { name: '💧 Water & Boxes', url: '/demos/waterAndBoxesScene/waterAndBoxesScene.js' },
  { name: 'Weld Break', url: '/demos/weldBreakScene/weldBreakScene.js' },
  { name: 'Y-sort overlay (cpu / Z / bitonic)', url: '/tests/bench/stressScenes/ySortOverlayScene.js', export: 'YSortOverlayScene' },
  { name: '🔬 Zenithal Particles', url: '/demos/zenithalParticleTestScene/zenithalParticleTestScene.js' },
];
// The games first, then the technical demos, each alphabetical by name, its emoji aside, wherever a new entry goes above:
// the start page and the debug UI's scene row both list them in this order.
const sceneSortName = (entry) => entry.name.replace(/^[^\p{L}\p{N}]+/u, '');
scenes.sort((a, b) => Number(!!b.game) - Number(!!a.game) ||
  sceneSortName(a).localeCompare(sceneSortName(b), 'en', { sensitivity: 'base' }));
/** Demos with a page of their own: the engine there is made with a network, and there is a room to make or to join. */
const MULTIPLAYER = [
  { name: '🌐 Balls multiplayer', page: 'ballsMultiplayerScene/' },
  { name: '🌐 Destructible terrain multiplayer', page: 'destructibleTerrainMultiplayerScene/' },
];
/** The start page's sections, each a heading and a grid of buttons. */
const SECTIONS = [
  { id: 'games_grid', title: 'Games', scenes: scenes.filter((entry) => entry.game) },
  { id: 'multiplayer_grid', title: 'Multiplayer', scenes: MULTIPLAYER },
  { id: 'scene_grid', title: 'Technical demos', scenes: scenes.filter((entry) => !entry.game) },
];

// Every scene load hides the start page and keeps the scene in the URL, so a reload (or a hot reload) comes back to
// it: the list's buttons, the debug bar's Scene menu and game.loadScene from the console all come through here. Only
// the buttons did, and a scene picked from the debug bar ran under the list.
const engineLoadScene = game.loadScene.bind(game);
game.loadScene = (source, options) => {
  document.getElementById('scene_list').style.display = 'none';
  const entry = typeof source === 'string' ? scenes.find((s) => s.url === source) : null;
  const key = entry ? sceneKeys(entry).values().next().value : null;
  if (key && params.get('scene') !== key) {
    params.set('scene', key);
    params.delete('save');
    history.replaceState(null, '', `${location.pathname}?${params}`);
  }
  return engineLoadScene(source, options);
};

async function startScene(entry) {
  await game.loadScene(entry.url, { export: entry.export });
}

function sceneKeys(entry) {
  const parts = entry.url.split('/');
  const file = parts[parts.length - 1].replace(/\.js$/i, '');
  const folder = parts[parts.length - 2] || '';
  const keys = new Set();
  for (const raw of [file, folder]) {
    const lower = raw.toLowerCase();
    if (!lower) continue;
    keys.add(lower);
    if (lower.endsWith('scene')) keys.add(lower.slice(0, -5));
  }
  if (keys.has('predator')) {
    keys.add('predators');
    keys.add('predatorsscene');
  }
  return keys;
}

function findScene(query) {
  const want = query.trim().toLowerCase();
  if (!want) return null;
  for (let i = 0; i < scenes.length; i++) {
    if (sceneKeys(scenes[i]).has(want)) return scenes[i];
  }
  return null;
}

function pickSceneGrid(count, availW, availH) {
  const maxW = 210;
  const targetH = 40;
  const minH = 24;
  let best = null;
  const maxCols = Math.min(count, Math.max(1, Math.floor((availW + SCENE_BTN_GAP) / (72 + SCENE_BTN_GAP))));
  for (let cols = 1; cols <= maxCols; cols++) {
    const rows = Math.ceil(count / cols);
    const w = Math.min(maxW, Math.floor((availW - SCENE_BTN_GAP * (cols - 1)) / cols));
    if (w < 72) continue;
    const slack = availH - SCENE_BTN_GAP * (rows - 1);
    if (slack <= 0) continue;
    const h = Math.min(targetH, Math.floor(slack / rows));
    if (h < minH) continue;
    const gridW = cols * w + SCENE_BTN_GAP * (cols - 1);
    const gridH = rows * h + SCENE_BTN_GAP * (rows - 1);
    const aspect = gridW / gridH;
    const score =
      Math.abs(Math.log(aspect) - Math.log(1.7)) * 36 +
      Math.max(0, 150 - w) * 5 +
      (targetH - h) * 4;
    if (!best || score < best.score) best = { cols, w, h, score };
  }
  if (best) return best;
  const cols = Math.max(1, Math.min(count, Math.floor((availW + SCENE_BTN_GAP) / 64) || 1));
  const rows = Math.ceil(count / cols);
  return {
    cols,
    w: Math.max(1, Math.floor((availW - SCENE_BTN_GAP * (cols - 1)) / cols)),
    h: Math.max(18, Math.floor((availH - SCENE_BTN_GAP * (rows - 1)) / rows)),
  };
}

function layoutSceneList() {
  const list = document.getElementById('scene_list');
  const grid = document.getElementById('scene_grid');
  if (!grid || list.clientWidth < 2 || list.clientHeight < 2) return;

  const bar = document.querySelector('.debug-ui-header');
  const barBottom = bar ? Math.ceil(bar.getBoundingClientRect().bottom) : 0;
  list.style.setProperty('--top-inset', barBottom + 'px');

  const cs = getComputedStyle(list);
  const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
  const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
  // What the demos' grid leaves for itself: the title, the headings and the games take theirs first.
  const rowGap = parseFloat(cs.rowGap || cs.gap) || 0;
  let taken = 0;
  for (const part of list.children) if (part !== grid) taken += part.offsetHeight + parseFloat(getComputedStyle(part).marginTop) + rowGap;
  const availW = Math.max(0, Math.floor(list.clientWidth - padX) - 1);
  const availH = Math.max(0, Math.floor(list.clientHeight - padY - taken) - 1);
  const picked = pickSceneGrid(SECTIONS.find((section) => section.id === 'scene_grid').scenes.length, availW, availH);

  grid.style.gap = SCENE_BTN_GAP + 'px';
  grid.style.width = (picked.cols * picked.w + SCENE_BTN_GAP * (picked.cols - 1)) + 'px';
  grid.style.setProperty('--btn-w', picked.w + 'px');
  grid.style.setProperty('--btn-h', picked.h + 'px');
}

const requested = params.get('scene');
const direct = requested ? findScene(requested) : null;

/** ?scene=<one>&save=<id>: from what was saved of it in this browser; without that save, from its start. */
async function startSaved(entry, slot) {
  try {
    await game.loadScene(entry.url, { export: entry.export, restoreSlot: slot });
  } catch (error) {
    console.error(`The save ${slot} did not open:`, error);
    params.delete('save');
    location.replace(`${location.pathname}?${params}`);
  }
}

// The debug bar's Scene tab: the overlay loads with the first scene, and the engine hands it the list then. The start
// page shows no debug bar and loads no scene.
game.registerScenes(scenes);

if (direct) {
  if (params.has('save')) startSaved(direct, params.get('save'));
  else startScene(direct);
} else {
  const list = document.getElementById('scene_list');
  const title = document.createElement('p');
  title.className = 'scene_list_title';
  title.textContent = 'WeedJS';
  list.appendChild(title);

  for (const section of SECTIONS) {
    const heading = document.createElement('h2');
    heading.className = 'scene_section_title';
    heading.id = `${section.id}_title`;
    heading.textContent = section.title;
    list.appendChild(heading);

    const grid = document.createElement('div');
    grid.id = section.id;
    grid.className = 'scene_section';
    grid.setAttribute('role', 'group');
    grid.setAttribute('aria-labelledby', heading.id);
    list.appendChild(grid);

    for (const scene of section.scenes) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'scene_chooser_button';
      button.textContent = scene.name;
      button.title = scene.name;
      button.onclick = () => {
        if (scene.page) location.href = scene.page;
        else startScene(scene);
      };
      grid.appendChild(button);
    }
  }

  layoutSceneList();
  window.addEventListener('resize', layoutSceneList);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', layoutSceneList);
  const debugBar = document.querySelector('.debug-ui-header');
  if (debugBar && typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(layoutSceneList).observe(debugBar);
  }
}
