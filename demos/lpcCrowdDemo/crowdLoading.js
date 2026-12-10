// crowdLoading.js – the LPC Crowd demo's loading screen: a spinner over the canvas until the first frame, saying what the
// load is doing. Main thread only (the scene makes it where there is a document).
//
// The engine says when each load step ends (Scene.onLoadProgress). The long ones give no news while they run, so the screen
// shows the seconds going by: 'atlas' (the baked sprite atlas downloaded and read) and, with ?baked=0, 'adobe' (every .lpc
// file downloaded and unzipped) before it, its 'atlas' being their pieces trimmed and packed.

const SCREEN_ID = 'lpc-crowd-loading';

const CSS = `
#${SCREEN_ID} {
  position: fixed; inset: 0; z-index: 960; display: flex; flex-direction: column; align-items: center;
  justify-content: center; gap: 14px; background: #141a16; color: #e8efe6;
  font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif;
}
#${SCREEN_ID} .spinner {
  width: 42px; height: 42px; border-radius: 50%; border: 4px solid rgba(255, 255, 255, 0.12);
  border-top-color: #5aa469; animation: ${SCREEN_ID}-turn 0.9s linear infinite;
}
@keyframes ${SCREEN_ID}-turn { to { transform: rotate(360deg); } }
#${SCREEN_ID} .title { font-size: 18px; letter-spacing: 0.02em; }
#${SCREEN_ID} .doing { min-height: 1.45em; }
#${SCREEN_ID} .note { color: #9fb0a3; font-size: 12px; max-width: min(460px, 86vw); text-align: center; }
#${SCREEN_ID} .time { color: #9fb0a3; font-size: 12px; font-variant-numeric: tabular-nums; }
`;

const NOTES = {
  downloading: 'Each character is a .lpc file of about 1 MB: its pieces (body, hair, clothes, weapons) in every action.',
  packing: 'About 1 400 pieces a character, each one placed in the atlas. The browser keeps it for the next visit.',
  baked: "Every character's pieces and animations, put together beforehand (baked/): two files, 12 MB.",
};

function el(tag, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

export class CrowdLoading {
  /**
   * @param {number} characters how many .lpc files the scene loads
   * @param {boolean} baked whether the atlas comes baked (loaded, not packed)
   */
  constructor(characters, baked) {
    this.characters = characters;
    this.baked = baked;
    this.t0 = performance.now();
    /** The engine's load steps ended so far (they end in any order: the workers start beside the assets). */
    this.done = new Set();
    this.style = el('style');
    this.style.textContent = CSS;
    this.screen = el('div');
    this.screen.id = SCREEN_ID;
    const title = el('div', 'title');
    title.textContent = 'LPC Crowd';
    this.doing = el('div', 'doing');
    this.note = el('div', 'note');
    this.time = el('div', 'time');
    this.screen.append(el('div', 'spinner'), title, this.doing, this.note, this.time);
    document.head.append(this.style);
    document.body.append(this.screen);
    this.showWhatIsLeft();
    // The seconds go by even while a step gives no news.
    this.timer = setInterval(() => this.showTime(), 100);
  }

  showTime() {
    this.time.textContent = `${((performance.now() - this.t0) / 1000).toFixed(1)} s`;
  }

  /** One of the engine's load steps ended (Scene.onLoadProgress): the screen says what is left. */
  stepDone(stage) {
    this.done.add(stage);
    this.showWhatIsLeft();
  }

  showWhatIsLeft() {
    const [doing, note] = this.whatIsLeft();
    this.doing.textContent = doing;
    this.note.textContent = note;
  }

  whatIsLeft() {
    if (this.done.has('atlas')) return [this.done.has('world') ? 'Drawing the first frame…' : 'Starting the workers and spawning the crowd…', ''];
    if (this.baked) return ['Loading the baked sprite atlas…', NOTES.baked];
    if (!this.done.has('adobe')) return [`Downloading the ${this.characters} characters…`, NOTES.downloading];
    return [`Packing the ${this.characters} characters' pieces into the sprite atlas…`, NOTES.packing];
  }

  remove() {
    clearInterval(this.timer);
    this.screen.remove();
    this.style.remove();
  }
}
