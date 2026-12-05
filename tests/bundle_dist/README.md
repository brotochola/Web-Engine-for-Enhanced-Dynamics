# WeedJS - formas de uso / DX

Ejemplos manuales por **forma técnica**. Cuando aplica, usan el mismo mini-juego: `Scene` + `Ball` + spawn. No son una suite automatizada.

## Cómo probar

- Demos estáticas: desde la raíz del repo, ejecuta `npm run dev` y abre `http://localhost:8000/tests/bundle_dist/<carpeta>/`. No abras los HTML con `file://`: el motor necesita workers y `SharedArrayBuffer`.
- Demos con bundle local: ejecuta `npm run make_bundle` y copia el bundle indicado por el HTML desde `dist/` a la carpeta de la demo, junto a su `index.html`.
- Vite: entra en `06-vite-npm/`, ejecuta `npm install` y luego `npm run dev`.

El estado describe la situación actual de cada ejemplo; "objetivo" y "aspiracional" no significan que ya funcione.

| Carpeta | Forma | Formato | Origen | Build de la app | Estado |
|---|---|---|---|---|---|
| `01-single-html-classic-inline` | 1 HTML | clásico/global | bundle local | no | Funciona; verificado en navegador |
| `02-single-html-esm-cdn` | 1 HTML | ESM | bundle local | no | Funciona; entidad en blob para los workers |
| `03-multi-file-umd-static` | varios archivos estáticos | clásico/global | bundle local | no | Funciona; formato legacy |
| `04-multi-file-esm-static` | varios archivos estáticos | ESM | bundle local | no | Funciona; verificado en navegador |
| `05-multi-file-esm-importmap-cdn` | varios archivos estáticos | ESM + import map | bundle local | no | Funciona; verificado en navegador |
| `06-vite-npm` | proyecto con bundler | ESM/npm | npm | sí | Funciona; camino recomendado |
| `07-single-html-classic-blob-workaround` | 1 HTML | clásico + módulo blob | bundle local | no | Funciona; workaround verificado |
| `10-embed-in-existing-app` | integración en app existente | clásico/global | bundle local | no | Funciona; entidad cargada desde `entities.js` |

Notas:
- Global/ESM y CDN/local son variantes técnicas, no formas nuevas.
- Agente, principiante y legacy dev son personas: pueden usar las mismas formas técnicas.
- `10` es una variante de integración en contenedor que puede combinarse con `01`, `03` o `06`.
