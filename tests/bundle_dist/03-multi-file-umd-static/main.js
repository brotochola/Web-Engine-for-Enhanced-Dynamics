// The page's own script: it starts the game with the scene file's URL (the workers import that file).
const game = new WEED.GameEngine();
await game.loadScene(new URL('./scene.js', import.meta.url).href);
