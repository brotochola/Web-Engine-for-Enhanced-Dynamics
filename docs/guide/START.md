# Start a game by copy and paste

Three files in a folder and one command, and you push 300 balls around with W, A, S and D. You need [Node.js](https://nodejs.org) 20 or newer, a text editor, and Chrome or Edge. Nothing else to install, and nothing to build: the page loads the engine from a CDN.

Make an empty folder, and save each block below in it, whole, under the name in its title. On GitHub, the button at the top right of a block copies it.

## 1. The page: `index.html`

It loads the engine and starts your game.

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>My game</title>
    <link rel="icon" href="data:," />
    <script type="module">
      import WEED from 'https://cdn.jsdelivr.net/npm/@weed.js/engine@0.24.0/dist/weed.bundle.esm.min.js';

      const game = new WEED.GameEngine({ debug: true, hotReload: true });
      await game.loadScene(new URL('./game.js', import.meta.url).href);
    </script>
  </head>
  <body></body>
</html>
```

## 2. The game: `game.js`

Everything in the game is here: a ball, the player (a ball that listens to the keys), the walls, and the scene that puts them in the world.

```js
// Every thread of the engine loads this file. It imports nothing: WEED is already there.
const { Scene, GameObject, RigidBody, Collider, SpriteRenderer, ShapeType, Keyboard, Camera } = WEED;

const WIDTH = 1600;
const HEIGHT = 1000;
const BALLS = 300;

class Ball extends GameObject {
  static components = [RigidBody, Collider, SpriteRenderer]; // it moves, it is solid, it is drawn

  // Runs when a ball appears.
  onSpawned({ x, y, size, color }) {
    this.x = x;
    this.y = y;
    this.setSprite('_whiteCircle'); // a picture that comes with the engine
    this.setAnchor(0.5, 0.5); // x and y are its middle (without this line, its feet)
    this.setDisplaySize(size);
    this.setTint(color);
    this.collider.shapeType = ShapeType.Circle;
    this.collider.fitToSprite();
    this.rigidBody.linearDamping = 4; // it slows down by itself
  }
}

class Player extends Ball {
  // Runs every frame.
  tick() {
    const right = (Keyboard.isDown('d') ? 1 : 0) - (Keyboard.isDown('a') ? 1 : 0);
    const down = (Keyboard.isDown('s') ? 1 : 0) - (Keyboard.isDown('w') ? 1 : 0);
    this.addAcceleration(right * 3000, down * 3000);
  }
}

class Wall extends GameObject {
  static components = [Collider, SpriteRenderer]; // no RigidBody: it never moves

  onSpawned({ x, y, width, height }) {
    this.x = x;
    this.y = y;
    this.setSprite('_white');
    this.setAnchor(0.5, 0.5);
    this.setDisplaySize(width, height);
    this.setTint(0x37474f);
    this.collider.fitToSprite();
  }
}

export class MyGame extends Scene {
  static config = { worldWidth: WIDTH, worldHeight: HEIGHT };

  // How many of each the game can hold.
  static entities = [
    [Ball, BALLS],
    [Player, 1],
    [Wall, 4],
  ];

  // Runs when the game starts.
  create() {
    Wall.spawn({ x: WIDTH / 2, y: 10, width: WIDTH, height: 20 });
    Wall.spawn({ x: WIDTH / 2, y: HEIGHT - 10, width: WIDTH, height: 20 });
    Wall.spawn({ x: 10, y: HEIGHT / 2, width: 20, height: HEIGHT });
    Wall.spawn({ x: WIDTH - 10, y: HEIGHT / 2, width: 20, height: HEIGHT });
  }

  // Runs after create, but not when a saved game is loaded: the save brings these back.
  createNewGame() {
    Player.spawn({ x: WIDTH / 2, y: HEIGHT / 2, size: 40, color: 0x4fc3f7 });
    for (let i = 0; i < BALLS; i++) {
      Ball.spawn({ x: 50 + this.rng() * (WIDTH - 100), y: 50 + this.rng() * (HEIGHT - 100), size: 20, color: 0xffd54f });
    }
  }

  // Runs every frame: the camera follows the player (once is enough; every frame also covers a loaded save).
  update() {
    const player = Player.getFirstActiveIndex();
    if (player !== null) Camera.followEntity(player, 0.1);
  }
}
```

## 3. The server: `server.mjs`

It sends the folder to your browser, with the two headers the engine needs, and tells the running game when you save a file. You never have to open it again.

```js
import { statSync, watch } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname } from 'node:path';

const folder = new URL('.', import.meta.url);
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
};
const games = new Set(); // the open pages, which wait to hear about a saved file

const server = createServer(async (request, response) => {
  // The browser lets the engine's threads share memory only on a page that comes with these two.
  response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  response.setHeader('Cache-Control', 'no-cache');
  try {
    const { pathname } = new URL(request.url, 'http://localhost');
    if (pathname === '/__weed/reload') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' }).flushHeaders();
      games.add(response);
      response.on('close', () => games.delete(response));
      return;
    }
    const file = new URL(pathname === '/' ? 'index.html' : `.${pathname}`, folder);
    const data = await readFile(file);
    response.setHeader('Content-Type', types[extname(file.pathname)] ?? 'application/octet-stream');
    response.end(data);
  } catch {
    response.writeHead(404).end('Not found');
  }
});

let lastSave = Date.now();
watch(folder, { recursive: true }, (event, name) => {
  if (!name || !types[extname(name)]) return;
  // A little later, when the editor has written the whole file.
  setTimeout(() => {
    const time = statSync(new URL(name, folder), { throwIfNoEntry: false })?.mtimeMs ?? 0;
    if (time <= lastSave) return; // the file was only read, or the games know already
    lastSave = time;
    for (const game of games) game.write(`data: ${JSON.stringify({ file: name })}\n\n`);
  }, 100);
});

let port = 8000;
server.on('listening', () => console.log(`Your game: http://127.0.0.1:${port}`));
server.on('error', () => server.listen(++port, '127.0.0.1')); // the port is taken: the next one
server.listen(port, '127.0.0.1');
```

## 4. Run it

In a terminal, in that folder:

```sh
node server.mjs
```

Open the address it prints, `http://127.0.0.1:8000` (another number at the end if 8000 is taken). You see a blue ball among yellow ones: hold W, A, S or D to move it. If the page stays black, press F12: the console says why. Ctrl+C in the terminal stops the server.

## 5. Change something

Leave the game open, change `game.js` and save it:

- **The speed:** in `tick`, both `3000` to `6000`. The running game takes the new code, with no reload.
- **More balls:** `BALLS` to `1500`, then press F5 to start again: `createNewGame` runs only when a game starts.
- **Colors and sizes:** `color` and `size` in `createNewGame`, then F5.

## 6. Put it online

The files go up as they are, after two changes. In `index.html`, change `weed.bundle.esm.min.js` to `weed.prod.bundle.esm.min.js`: the same engine, smaller, without the debug panel. And save one more file beside it, which adds the two headers on a host that does not send them, such as GitHub Pages:

### `weed-sw.js`

```js
importScripts('https://cdn.jsdelivr.net/npm/@weed.js/engine@0.24.0/dist/weed-sw.js');
```

Upload `index.html`, `game.js` and `weed-sw.js` to any host with HTTPS. [DEPLOY.md](./DEPLOY.md) has the hosts one by one (GitHub Pages, Netlify, Vercel, itch.io) and a checklist for when something does not load.

## Next

- [Your first game](./FIRST_GAME.md): coins, enemies, levels and a score, step by step, in this same folder: its code goes in `game.js`.
- [Coming from Unity, Godot or Phaser](./COMING_FROM.md), and the [full reference](./bible_of_weed_js.md).
- To have the engine in your folder instead of on a CDN: `npm install @weed.js/engine`, and import `./node_modules/@weed.js/engine/dist/weed.bundle.esm.min.js` in `index.html`.
