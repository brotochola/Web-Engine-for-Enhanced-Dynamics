// icons.js: the pictures of the panels, cut from the game's own sheets: a data URL for each thing, made once.

import { FLORA } from './crops.js';
import { blend, fruitColour, fruitPicture, portrait } from './flora.js';
import { ASH, AXE, CAN, COMPOST, EGG, GREENS, HOE, LENS, LIME, POUCH, SCARECROW, SCYTHE, SPRINKLER, WOOD, WOOL, isSeed, kindOf } from './items.js';
import { GENES, bodyOf } from './species.js';
import { genesOf } from './strains.js';

const NAMES = {
  [HOE]: 'iHoe', [CAN]: 'iCan', [SCYTHE]: 'iScythe', [AXE]: 'iAxe', [POUCH]: 'iPouch', [LENS]: 'iLens', [WOOD]: 'iWood', [GREENS]: 'iGreens', [COMPOST]: 'iCompost', [ASH]: 'iAsh',
  [LIME]: 'iLime', [SPRINKLER]: 'sprinkler', [SCARECROW]: 'scarecrow', [EGG]: 'iEgg', [WOOL]: 'iWool',
};
const SIDE = 40;

let sheets = null;
/** Loads the sheets; the icons can be asked for after it. */
export async function loadIcons() {
  const load = async (url) => {
    const image = new Image();
    image.src = `${url}.png`;
    const [{ frames }] = await Promise.all([fetch(`${url}.json`).then((r) => r.json()), image.decode()]);
    return { image, frames };
  };
  const here = (path) => new URL(path, import.meta.url).href;
  const [flora, farmstead, people, livestock] = await Promise.all([here('../ecosystemScene/img/flora'), here('./img/farmstead'), here('./img/people'), here('./img/livestock')].map(load));
  sheets = { flora, farmstead, people, livestock };
}

/** A frame in a colour, on its own canvas. */
function cut(sheet, name, tint = 0xffffff) {
  const { image, frames } = sheets[sheet];
  const { x, y, w, h } = frames[name].frame;
  const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
  const g = canvas.getContext('2d');
  g.drawImage(image, x, y, w, h, 0, 0, w, h);
  if (tint === 0xffffff) return canvas;
  g.globalCompositeOperation = 'multiply';
  g.fillStyle = `#${tint.toString(16).padStart(6, '0')}`;
  g.fillRect(0, 0, w, h);
  g.globalCompositeOperation = 'destination-in';
  g.drawImage(image, x, y, w, h, 0, 0, w, h);
  return canvas;
}

/** Draws a picture in a square, as big as whole times of it fit, with its middle at (x, y). */
function put(g, picture, x, y, side) {
  const fits = Math.max(1, Math.floor(side / Math.max(picture.width, picture.height))) * Math.min(1, side / Math.max(picture.width, picture.height, 1) || 1);
  const times = picture.width > side || picture.height > side ? side / Math.max(picture.width, picture.height) : fits;
  g.imageSmoothingEnabled = times < 1;
  g.drawImage(picture, Math.round(x - (picture.width * times) / 2), Math.round(y - (picture.height * times) / 2), Math.round(picture.width * times), Math.round(picture.height * times));
}

const body = {};
/** What a species gives, with the genes of a strain, or a typical one's. */
function fruit(species, strain) {
  const card = FLORA[species];
  bodyOf(card, strain > 0 ? genesOf(strain) : new Uint8Array(GENES).fill(128), 0, body);
  const tint = fruitColour(body);
  if (card.bears === 'fruit') {
    const shape = fruitPicture(body, card);
    return cut('flora', `fruit${shape < 3 ? shape + 6 : shape}4`, tint);
  }
  if (card.bears === 'flower') return cut('flora', card.blossom ?? 'flower', blend(0xffffff, tint, 0.9));
  return cut('flora', portrait(card));
}

const made = new Map();
/** A data URL. `strain`: whose genes it is drawn with. */
export function iconOf(item, strain = 0) {
  const key = `${item}.${strain}`;
  if (made.has(key)) return made.get(key);
  const canvas = Object.assign(document.createElement('canvas'), { width: SIDE, height: SIDE });
  const g = canvas.getContext('2d');
  if (NAMES[item]) put(g, cut('farmstead', NAMES[item]), SIDE / 2, SIDE / 2, SIDE);
  else if (isSeed(item)) {
    put(g, cut('farmstead', 'iPacket'), SIDE / 2, SIDE / 2, SIDE);
    put(g, fruit(kindOf(item), strain), SIDE / 2, SIDE / 2 + 4, 16);
  } else put(g, fruit(kindOf(item), strain), SIDE / 2, SIDE / 2, SIDE - 6);
  made.set(key, canvas.toDataURL());
  return made.get(key);
}
/** A strain's place may be another's now. */
export const forgetIcon = (item, strain) => made.delete(`${item}.${strain}`);

/** Anything else of the sheets. */
export function picture(sheet, name) {
  const key = `${sheet}/${name}`;
  if (!made.has(key)) made.set(key, cut(sheet, name).toDataURL());
  return made.get(key);
}
