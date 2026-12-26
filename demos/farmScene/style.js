// style.js: how the panels look: the dark green of a garden shed for what is always there, and the paper of a seed catalogue for what
// one opens to read. Sizes are in em, and the root's font follows the window (hud.js).

export const CSS = `
.fm { position: fixed; inset: var(--bar, 0px) 0 0 0; z-index: 40; pointer-events: none; user-select: none; -webkit-user-select: none; overflow: hidden; color: #f4efd9;
  --shed: #1c2b24; --shed2: #2a3f34; --line: #0e1713; --moss: #7fa05a; --gold: #f0b23c; --beet: #c4475a; --paper: #efe7cc; --paper2: #e2d7b2; --ink: #26332a; --faint: #6d7560;
  font-family: Rockwell, 'Rockwell Nova', 'Roboto Slab', 'DejaVu Serif', 'Sitka Text', Georgia, serif; line-height: 1.25; }
.fm [hidden] { display: none !important; }
.fm img { image-rendering: pixelated; }
.fm button, .fm input { font: inherit; color: inherit; }
.fm button { cursor: pointer; pointer-events: auto; touch-action: manipulation; }
.fm-day { position: absolute; left: .8em; top: .8em; padding: .5em .85em .55em; background: var(--shed); border: .16em solid var(--line); border-radius: .35em; min-width: 11.5em; }
.fm-day b { font-size: 1.45em; line-height: 1.1; } .fm-day b small { font-size: .56em; font-weight: 400; color: #b9c4a4; margin-left: .5em; }
.fm-day div { display: flex; align-items: center; gap: .45em; font-variant-numeric: tabular-nums; }
.fm-day .clock { font-size: 1.15em; } .fm-day .clock i { margin-left: auto; font-style: normal; font-size: .8em; color: #b9c4a4; display: flex; align-items: center; gap: .3em; }
.fm-day svg { width: 1.35em; height: 1.35em; } .fm-day .coins { color: var(--gold); font-size: 1.15em; margin-top: .1em; } .fm-day .coins img { width: 1.2em; height: 1.2em; }
.fm-goals { position: absolute; right: .8em; top: .8em; width: 17em; display: grid; gap: .35em; font-size: .95em; }
.fm-goals div { background: #1c2b24d8; border-left: .3em solid var(--gold); border-radius: 0 .3em .3em 0; padding: .4em .7em; display: flex; gap: .6em; justify-content: space-between; }
.fm-goals span { color: var(--gold); font-variant-numeric: tabular-nums; white-space: nowrap; }
.fm-foot { position: absolute; left: 50%; bottom: .7em; transform: translateX(-50%); display: grid; gap: .35em; justify-items: center; }
.fm-hint { font-size: 1em; text-align: center; text-shadow: 0 .08em 0 var(--line), 0 0 .35em var(--line); min-height: 1.3em; transition: opacity .4s; } .fm-hint small { display: block; font-size: .85em; }
.fm-strength { width: 100%; height: .75em; background: var(--line); border-radius: .3em; padding: .14em; box-sizing: border-box; } .fm-strength i { display: block; height: 100%; border-radius: .2em; background: var(--moss); width: 100%; transition: width .2s; }
.fm-strength.low i { background: var(--beet); }
.fm-bar { display: flex; gap: .22em; background: var(--line); padding: .22em; border-radius: .4em; }
.fm-slot { position: relative; width: 3.35em; height: 3.35em; padding: 0; background: var(--shed2); border: .16em solid var(--shed2); border-radius: .25em; display: grid; place-items: center; pointer-events: auto; cursor: pointer; }
.fm-slot img { width: 2.5em; height: 2.5em; pointer-events: none; } .fm-slot.on { border-color: var(--gold); background: #46543a; }
.fm-slot { color: #f4efd9; } .fm-slot b { position: absolute; right: .18em; bottom: .02em; font-size: .92em; text-shadow: 0 0 .25em #000, 0 .08em 0 #000; } .fm-slot u { position: absolute; left: .25em; top: .05em; font-size: .68em; text-decoration: none; color: #a9b694; }
.fm-slot s { position: absolute; left: .25em; bottom: .25em; width: .55em; height: .55em; border-radius: 50%; border: .1em solid #0008; } .fm-slot s.g1 { background: #cfd6da; } .fm-slot s.g2 { background: var(--gold); }
.fm-slot em { position: absolute; left: .3em; right: .3em; bottom: .2em; height: .28em; background: #0008; } .fm-slot em i { display: block; height: 100%; background: #6cc0e0; }
.fm-lens { position: absolute; right: .8em; bottom: .8em; width: 18em; background: var(--paper); color: var(--ink); border: .16em solid var(--line); border-radius: .35em; padding: .6em .8em .7em; font-size: .95em; }
.fm-lens h3 { margin: 0; font-size: 1.15em; } .fm-lens p { margin: .1em 0 .45em; color: var(--faint); } .fm-lens p.bad { color: #9c2f3f; font-weight: 700; }
.fm-gauge { display: grid; grid-template-columns: 5.6em 1fr 2.6em; align-items: center; gap: .5em; margin-top: .24em; font-variant-numeric: tabular-nums; }
.fm-gauge > i { position: relative; height: .7em; background: #cbbf97; border-radius: .15em; display: block; } .fm-gauge > i b { position: absolute; left: 0; top: 0; bottom: 0; border-radius: .15em; }
.fm-gauge > i u { position: absolute; top: -.15em; bottom: -.15em; width: .16em; background: var(--ink); } .fm-gauge > i s { position: absolute; top: 0; bottom: 0; background: #7fa05a88; } .fm-gauge span:last-child { text-align: right; }
.fm-views { display: flex; gap: .25em; margin-top: .6em; } .fm-views button { flex: 1; border: .12em solid var(--ink); background: none; border-radius: .25em; padding: .15em 0; font-size: .85em; } .fm-views button.on { background: var(--ink); color: var(--paper); }
.fm-says { position: absolute; left: .8em; bottom: .8em; width: 19em; display: grid; gap: .3em; justify-items: start; }
.fm-says div { background: var(--shed); border-radius: .3em; padding: .35em .7em; animation: fm-in .2s ease-out; display: flex; gap: .5em; align-items: center; } .fm-says div.bad { background: #6d2733; } .fm-says img { width: 1.5em; height: 1.5em; }
@keyframes fm-in { from { transform: translateY(.6em); opacity: 0; } }
.fm-float { position: absolute; left: 0; top: 0; display: flex; align-items: center; gap: .2em; font-size: 1.15em; font-weight: 700; text-shadow: 0 .08em 0 var(--line), 0 0 .3em var(--line); animation: fm-up 1.1s ease-out forwards; }
.fm-float img { width: 1.7em; height: 1.7em; } .fm-float.g1 { color: #dfe6ea; } .fm-float.g2 { color: var(--gold); } @keyframes fm-up { from { margin-top: 0; } 70% { opacity: 1; } to { margin-top: -2.6em; opacity: 0; } }
.fm-by { position: absolute; left: 0; top: 0; background: var(--shed); border: .14em solid var(--line); border-radius: .3em; padding: .2em .6em; white-space: nowrap; } .fm-by kbd { font: inherit; color: var(--gold); margin-right: .35em; }
.fm-ready img { position: absolute; left: 0; top: 0; width: 1.9em; height: 1.9em; background: #efe7cc; border: .12em solid var(--line); border-radius: .4em; padding: .1em; }
.fm-night { position: absolute; inset: 0; display: grid; place-content: center; text-align: center; background: radial-gradient(#0b122000, #0b1220d0); font-size: 1.3em; } .fm-night b { font-size: 3.4em; font-variant-numeric: tabular-nums; line-height: 1; }
.fm-morning { position: absolute; left: 50%; top: 14%; transform: translateX(-50%); background: var(--paper); color: var(--ink); border: .16em solid var(--line); border-radius: .35em; padding: .8em 1.4em; text-align: center; min-width: 17em; animation: fm-in .3s ease-out; }
.fm-morning b { display: block; font-size: 1.6em; line-height: 1.15; } .fm-morning p { margin: .3em 0 0; }
.fm-veil { position: absolute; inset: 0; background: #0e1713a8; pointer-events: auto; display: grid; place-items: center; padding: 1em; box-sizing: border-box; }
.fm-panel { background: var(--paper); color: var(--ink); border: .2em solid var(--line); border-radius: .45em; width: min(46em, 100%); max-height: 100%; box-sizing: border-box; display: flex; flex-direction: column; overflow: hidden; }
.fm-panel > header { display: flex; align-items: center; gap: .8em; padding: .7em 1em .6em; background: var(--shed); color: #f4efd9; } .fm-panel h2 { margin: 0; font-size: 1.45em; line-height: 1.1; } .fm-panel header p { margin: 0; color: #b9c4a4; }
.fm-panel header .x { margin-left: auto; background: none; border: .12em solid #b9c4a4; border-radius: .3em; width: 2em; height: 2em; } .fm-panel header img { height: 3.4em; }
.fm-body { padding: .9em 1em 1em; overflow: auto; overscroll-behavior: contain; } .fm-body h4 { margin: .9em 0 .35em; font-size: 1.05em; } .fm-body h4:first-child { margin-top: 0; } .fm-body > p { margin: .2em 0 .8em; }
.fm-row { display: grid; grid-template-columns: 2.7em 1fr auto; gap: .8em; align-items: center; padding: .45em 0; border-bottom: .08em solid #cbbf97; } .fm-row:last-child { border: 0; } .fm-row > img { width: 2.5em; height: 2.5em; }
.fm-row b { font-size: 1.08em; } .fm-row small { display: block; color: var(--faint); font-size: .92em; } .fm-row .act { display: flex; gap: .4em; align-items: center; }
.fm .go { background: #3f6b48; color: #fffbe8; border: 0; border-bottom: .18em solid #27472f; border-radius: .3em; padding: .42em .85em .34em; white-space: nowrap; font-variant-numeric: tabular-nums; } .fm .go:hover { background: #4d8057; } .fm .go:active { transform: translateY(.08em); }
.fm .go.big { font-size: 1.2em; padding: .55em 1.4em .45em; } .fm .go.plain { background: #cbbf97; color: var(--ink); border-color: #a89c74; } .fm .go:disabled { background: #cfc6a6; color: #8b8568; border-color: #b8ae8a; cursor: default; }
.fm button:focus-visible, .fm input:focus-visible { outline: .18em solid var(--gold); outline-offset: .1em; }
.fm-tag { display: inline-block; font-size: .82em; border-radius: .25em; padding: .05em .45em; background: #cbbf97; margin-left: .45em; vertical-align: .1em; } .fm-tag.yes { background: #8fb26a; } .fm-tag.no { background: #d99a92; }
.fm-tabs { display: flex; gap: .4em; margin-bottom: .6em; } .fm-tabs button { background: none; border: 0; border-bottom: .2em solid transparent; padding: .2em .5em; color: var(--faint); } .fm-tabs button.on { color: var(--ink); border-color: var(--gold); font-weight: 700; }
.fm-bag { display: grid; grid-template-columns: repeat(10, 1fr); gap: .3em; } .fm-bag .fm-slot { width: auto; height: auto; aspect-ratio: 1; } .fm-bag .fm-slot.from { border-color: var(--beet); } .fm-tell { min-height: 4.6em; margin-top: .8em; display: flex; justify-content: space-between; gap: 1em; align-items: center; }
.fm-traits { display: flex; flex-wrap: wrap; gap: .1em 1em; font-size: .92em; } .fm-traits i { font-style: normal; color: var(--faint); } .fm-traits .up { color: #2f6b3c; font-weight: 700; } .fm-traits .down { color: #9c2f3f; font-weight: 700; }
.fm-body input { background: #fffbe8; border: .12em solid #a89c74; border-radius: .25em; padding: .25em .5em; width: 12em; }
.fm-notice { display: grid; grid-template-columns: 4em 1fr auto; gap: .9em; align-items: center; padding: .7em 0; border-bottom: .08em solid #cbbf97; } .fm-notice img.face { height: 4.4em; justify-self: center; } .fm-notice q { color: var(--faint); font-style: italic; }
.fm-title { position: absolute; inset: 0; pointer-events: auto; display: grid; align-content: center; justify-items: center; gap: 1.1em; text-align: center; background: linear-gradient(#0e171366, #0e171399); }
.fm-title h1 { margin: 0; font-size: 5.2em; line-height: .95; letter-spacing: -.02em; text-shadow: 0 .05em 0 #26432f, 0 .1em .25em #0009; } .fm-title > p { margin: 0; font-size: 1.2em; max-width: 34em; text-shadow: 0 .06em .2em #000a; }
.fm-who { display: flex; gap: 1em; } .fm-who button { background: #1c2b24d0; border: .2em solid var(--line); border-radius: .4em; padding: .6em 1.6em .5em; color: inherit; } .fm-who button.on { border-color: var(--gold); } .fm-who img { display: block; height: 6.2em; margin: 0 auto .2em; }
.fm-buttons { display: flex; gap: .8em; flex-wrap: wrap; justify-content: center; align-items: center; } .fm-buttons small { width: 100%; color: #cfd8bc; }
.fm-touch { position: absolute; inset: 0; } .fm-stick { position: absolute; left: 1.4em; bottom: 6.4em; width: 8.5em; height: 8.5em; border-radius: 50%; background: #0e171355; border: .16em solid #f4efd955; pointer-events: auto; touch-action: none; } .fm-stick i { position: absolute; left: 50%; top: 50%; width: 3.6em; height: 3.6em; margin: -1.8em; border-radius: 50%; background: #f4efd9aa; }
.fm .fm-press { position: absolute; right: 1.6em; bottom: 7em; width: 5.6em; height: 5.6em; border-radius: 50%; background: #3f6b48dd; border: .2em solid #f4efd988; touch-action: none; }
.fm-menu { display: grid; gap: .6em; justify-items: start; } .fm-keys { columns: 2; margin: 0; padding: 0; list-style: none; width: 100%; } .fm-keys li { padding: .16em 0; } .fm-keys kbd { font: inherit; background: #cbbf97; border-radius: .25em; padding: 0 .4em; margin-right: .3em; }
.fm-corner { position: absolute; left: .8em; top: 7.6em; display: flex; gap: .35em; } .fm-corner button { background: var(--shed); color: #d9e0c6; border: .14em solid var(--line); border-radius: .3em; padding: .22em .6em; font-size: .9em; }
.fm-corner button:hover { background: var(--shed2); }
@media (max-width: 760px) { .fm-goals { width: 13em; } .fm-lens { bottom: 7.4em; } .fm-says { bottom: 7.4em; width: 15em; } .fm-keys { columns: 1; } }
@media (prefers-reduced-motion: reduce) { .fm * { animation-duration: .01s !important; } .fm-float { animation-duration: 1.1s !important; animation-name: none; } }
`;
