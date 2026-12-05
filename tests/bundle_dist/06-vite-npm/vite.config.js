import { defineConfig } from 'vite';

// WeedJS necesita SharedArrayBuffer => COOP/COEP.
// Ajustar según docs/guide/DEPLOY.md
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  server: { headers: isolation },
  preview: { headers: isolation },
});
