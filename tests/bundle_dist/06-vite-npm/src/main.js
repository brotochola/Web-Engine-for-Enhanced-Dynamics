import WEED from '@weed.js/engine';

const game = new WEED.GameEngine();

// La escena vive en public/ para que Vite la copie tal cual
// y los workers puedan importarla por URL.
await game.loadScene('/scene.js');
