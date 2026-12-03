# WeedJS - formas de uso / DX

Ejemplos mínimos por **forma técnica** de uso. Mismo mini-juego cuando aplica: Scene + `Ball` + spawn.

> WeedJS corre lógica de entidades en workers. Para que los workers tengan las clases, hoy necesitan código por URL/módulo; los casos inline son el objetivo de esta branch.

| Carpeta | Forma | Formato | Origen | Build | Estado |
|---|---|---|---|---|---|
| `01-single-html-classic-inline` | 1 HTML, sin build | clásico/global | CDN | no | objetivo DX |
| `02-single-html-esm-inline` | 1 HTML, sin build | ESM | CDN | no | objetivo DX |
| `03-multi-file-classic-static` | varios archivos estáticos | clásico/global | local `dist/` | no | objetivo DX |
| `04-multi-file-esm-static` | varios archivos estáticos | ESM | local `dist/` | no | soportado/cercano |
| `05-multi-file-esm-importmap-cdn` | varios archivos estáticos | ESM + import map | CDN | no | soportado/cercano |
| `06-vite-npm` | proyecto con bundler | ESM/npm | npm | sí | recomendado para apps reales |
| `07-single-html-classic-blob-workaround` | 1 HTML, workaround actual | clásico + blob ESM | CDN | no | funciona hoy |
| `10-embed-in-existing-app` | integrar en app existente | clásico/global | CDN | no | objetivo DX (mount en contenedor) |

Notas:
- **Global vs ESM, CDN vs local** son variantes de estas formas, no formas nuevas.
- **Agente, principiante, legacy dev** son personas: misma forma técnica, distinta presentación.
- `10` es una variante de integración (contenedor) que puede combinarse con 01/03/06.
