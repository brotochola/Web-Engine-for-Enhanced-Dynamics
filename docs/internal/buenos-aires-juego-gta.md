# Buenos Aires / Parque Chas: el juego tipo GTA (plan)

14/12/2026 · para facu

Este plan junta tres cosas: el plan del 13/12 ("Buenos Aires: el juego", el Claude Doc de 9 pasos), el barrio de Parque
Chas que ya está en `main` desde el 17/11, y lo que le falta para sentirse GTA: subirse a un auto y manejarlo, plata,
armas y misiones.

**Estado hoy:** no hay nada construido. No existe `demos/buenosAiresGame/` ni una fila en el registro. El plan del 13/12
sigue esperando tu OK y tus respuestas de gusto (abajo, actualizadas).

---

## 1. De qué partimos: la escena Buenos Aires *es* Parque Chas

La demo `demos/buenosAiresScene` (menú "Buenos Aires", `?scene=buenosaires`) carga el paquete que exporta el Editor de
Barrios para Parque Chas (`barrio/parquechas.scene.json`, `meta.js`, los `.bin.gz`). No son dos escenas: es una sola,
y el juego se monta arriba de ese mismo paquete.

Lo que el barrio ya trae, según `meta.js`:

| Qué | Cuánto |
| --- | --- |
| Mundo | 18 540 x 8 550 px (13,5 px por metro) |
| Casas | 8 606, con paredes y techos iluminados como superficies, sombra del sol y de los faroles |
| Árboles | 2 196 |
| Objetos sueltos | 32 285 (3 207 sólidos: frenan un auto) |
| Semáforos | 272, ciclo de 40 s, y una rotonda |
| Autos | 883 lugares de auto, 53 patrulleros con baliza |
| Gente | 5 000 por defecto (`?people=`), caminando por los flowfields de vereda, esperando en el cordón |
| Entidades | 15 167 del barrio; una escena con física aguanta 65 535 en total |

Y la escena ya hace: tránsito que respeta la ley (velocidades por calle, prioridad de la derecha, no frenar en el
cruce, nunca pisar a nadie), luz de día que pasa en 8 minutos, faroles, ventanas que se prenden, balizas que giran,
piso con cordones en relieve.

El editor, además, guarda en `meta.knobs` los números de manejo de un auto (`vmax` 70, `acel` 4, `freno` 8, `agarre`
0,9, `agarreMano` 0,12, `giro` 2,2, `masa` 1200): ya pensaba en un auto manejable.

## 2. Qué se reusa de otras demos

| Lo que hace falta | De dónde sale | Qué falta |
| --- | --- | --- |
| Personaje que camina y dispara | El jugador de Predator (`predatorScene/gameObjects/player.js`: WASD, apunta y dispara con el mouse) y las balas de GPU (`BulletPool`) | Pasarlo a personaje LPC (`.lpc`, con sus animaciones de disparo) y una cámara que lo sigue |
| Bombas | El empujón de Box2D (`Box2d.explode`) que usa LPC Blast | Tirarla en arco, mecha corta, rebote |
| Explosión grande | `bigBlast(x, y, { particles, radius })` de `bigBlastScene/bigBlast.js` | Nada del engine: llamarla con `particles: 1000`, más flash de luz y marca quemada |
| Civiles que se despedazan | `lpcBlastScene/gore.js` (`burstIntoGibs`, `bleedOnHit`, `bleedOnLanding`…) | Los civiles del barrio son las 8 hojas viejas (`civil1`..`civil7`, `poli`), sin partes: pasarlos a los personajes `.lpc` de `demos/img/lpc` |
| Cuerpos que quedan | Predators LPC (`predatorLpcScene/lpcPeople.js`) | Nada |
| Policía a pie | `LpcPolice` de Predators LPC (busca, camina, dispara) | Que apunte al jugador y que aparezca según las estrellas |
| Patrulleros | Los 53 patrulleros con `Baliza` del barrio (`cars.js`) | Que manejen hacia vos y bajen policías |
| **Manejar un auto** | `Auto.applyForces()` en `buenosAiresScene/cars.js` ya maneja con acelerador y volante (−1 a 1) y `keepGrip()` saca el derrape; `carScene/gameObjects/playerCar.js` tiene teclado y cámara que se aleja con la velocidad | Un `AutoJugador` que lea el teclado en lugar de la IA, y subirse / bajarse |
| Plata y armas tiradas | `predatorScene/gameObjects/dropMoney.js`, `dropPistol.js`, `dropShotgun.js`, `dropAk47.js`, `lootable.js` | Traerlas al barrio |
| Sangre y quemaduras en el piso | Las marcas (`Decal`) de LPC Blast | El barrio es grande: hoy las marcas reservan memoria para todo el mapa (unos 630 MB a resolución 1). Cambio de engine, fase 1 |

## 3. El plan por fases

Cada paso es un PR que se puede ver andando. La demo de Buenos Aires de hoy queda igual: el juego es una escena nueva
que importa los módulos de la demo y carga el mismo paquete.

### Fase 1: a pie, caos y policía (el plan del 13/12)

1. **Escena nueva "Buenos Aires: el juego"** (`demos/buenosAiresGame/`). Carga Parque Chas con casas, árboles, autos y
   tránsito importando `barrioLoader.js`, `townObjects.js`, `cars.js`, `walkers.js`. Prende partículas y física para
   el juego. Cámara que sigue al jugador. Arranca en `meta.inicio` (14 274, 5 427).
2. **La gente pasa a personajes LPC nuevos** (`.lpc`, civiles y policías de `demos/img/lpc`). Siguen caminando y
   esperando en el cordón como hoy. Es lo que permite que revienten en partes. Mido cuántos aguanta: hoy son 5 000 con
   las hojas viejas y Predators LPC anda con 400.
3. **El jugador.** Un personaje LPC con WASD, apunta con el mouse, dispara con clic, bomba con clic derecho. Vida,
   muerte y reaparición.
4. **Bombas y explosiones.** La bomba vuela en arco y explota a los 1,5 s: Big Blast con 1 000 partículas, el empujón
   de Box2D, flash de luz y marca quemada.
5. **Civiles que se despedazan.** Según el golpe: caen, vuelan o revientan en partes, como en LPC Blast. Los baleados
   caen con una muerte LPC y quedan en el piso. Los demás huyen del ruido.
6. **La policía.** Nivel de búsqueda de 0 a 5 estrellas: sube con cada tiro y cada muerto, baja si nadie te ve un
   rato. Con más estrellas aparecen más policías fuera de pantalla, y los patrulleros manejan hacia vos con la baliza y
   bajan policías. Te disparan a vos.
7. **Manchas en un mapa grande (engine).** Cada cuadro de marcas de 256 px se crea la primera vez que algo cae ahí, con
   un tope de memoria y los más viejos borrados primero. Sirve para cualquier mapa grande. Va con su test (que la
   memoria se libera) y su medición en LPC Blast, que no tiene que empeorar.
8. **Pantalla del juego (HUD).** Vida, bombas, estrellas y muertos arriba a la izquierda.

### Fase 2: autos (lo GTA)

9. **Subirse a un auto.** Tecla E cerca de un auto: si es estacionado (`AutoEstacionado`) lo arrancás; si lo maneja la
   IA (`AutoIA`), el conductor se baja (o lo bajás) y el auto pasa a ser tuyo. El personaje se esconde y vuelve a
   aparecer al lado de la puerta cuando apretás E de nuevo.
10. **Manejarlo.** Un `AutoJugador` que hereda de `Auto` y usa los mismos `applyForces()` y `keepGrip()`, con W/S de
    acelerador y freno, A/D de volante, espacio de freno de mano (menos agarre: el `agarreMano` 0,12 del editor, para
    derrapar). Cámara que se aleja con la velocidad, como en Car Scene. Faros y, si es patrullero, baliza y sirena
    con la tecla H.
11. **Choques y atropellos.** El auto tiene vida: humo al 30 %, fuego al 10 %, y explota con Big Blast (y el jugador
    adentro pierde vida). Pisar gente usa el gore por impacto (`bleedOnHit`, `burstIntoGibs` según la velocidad) y
    suma estrellas. Los autos de la IA te esquivan como hoy, pero si los chocás se paran y tocan bocina.
12. **Persecución.** Con estrellas, los patrulleros te siguen por las calles (usan el mismo manejo de la IA con destino
    = vos) y tratan de encerrarte. Con 4 o más, ponen el auto cruzado en las esquinas.

### Fase 3: plata, armas y misiones

13. **Plata y armas.** Los muertos tiran plata (`dropMoney`) y a veces un arma; pistola, escopeta y AK con su munición
    (las de Predator). La plata se ve en el HUD.
14. **Lugares del barrio.** Tres o cuatro puntos fijos que salen del paquete: un kiosco que vende munición, un taller
    que repara y repinta el auto (repintar baja las estrellas a 0 si nadie te ve), un hospital o esquina donde
    reaparecés.
15. **Misiones.** Un sistema chico de misiones en código de la demo: un marcador en el mapa, un objetivo y un tiempo.
    Para arrancar, cinco tipos que salen de lo que ya hay:
    - *Llevar algo:* buscar un paquete y llevarlo a otra punta del barrio antes del tiempo.
    - *Robar un auto puntual:* un auto marcado, estacionado o andando, llevarlo al taller sin que lo rompas.
    - *Escapar:* empezás con 3 estrellas y tenés que perderlas.
    - *Ajuste de cuentas:* una persona marcada en el barrio, con guardaespaldas.
    - *Carrera:* una vuelta por la rotonda y las avenidas contra dos autos de la IA.

    Cada misión da plata. Las misiones aparecen como un ícono en el minimapa; vas al punto y apretás E.
16. **Minimapa.** Abajo a la izquierda: calles del barrio (del flowfield de calles `ff_calles.bin` o del piso
    horneado), vos, la misión, la policía cerca. Se dibuja una vez y se mueve; no cuesta nada por cuadro.

### Fase 4: cerrar

17. **Pruebas y medición.** Tests de demos (estrellas, misiones y subir/bajar del auto como funciones puras), una prueba
    en navegador que juega sola un minuto, y una medición en tu PC de cuánto cuesta un minuto de caos: cuántos civiles y
    policías aguanta a 60 fps, a pie y en auto.

Los pasos 1 a 6, 8 a 16 se hacen en la nube. El 7 (las marcas) necesita la medición de GPU en tu PC, y el 17 también.

## 4. Lo que decido yo (sin preguntarte)

- **El jugador, la policía, las estrellas, los autos manejables y las misiones son código de la demo**, con la API
  pública. El engine no gana "jugador", "nivel de búsqueda" ni "misión".
- **El único cambio de engine es el de las marcas en mapas grandes** (paso 7). Si en el camino falta algo más del
  engine (por ejemplo un pedido de "dónde está la calle más cercana" para los patrulleros), lo hago genérico, con su
  test, y te aviso.
- **El gore y la explosión se comparten, no se copian.** `gore.js` y `bigBlast.js` pasan a una carpeta común de las
  demos, y LPC Blast, Big Blast y el juego los importan de ahí.
- **La demo de Buenos Aires no cambia.** Si algún módulo necesita un gancho para el juego (por ejemplo que `AutoIA`
  pueda soltar el volante), es un cambio chico que la demo de hoy no nota.
- **Fuera de este plan:** menú, guardar partida, sonido nuevo, otros barrios. Se suman cuando te guste cómo se juega.

## 5. Preguntas de gusto

Contestá con número y letra (por ejemplo "1a, 2a, 3b"). Lo que no contestes va con la que dice (recomiendo).

1. **Cámara.** a) Cerca, ves una cuadra alrededor del personaje, como LPC Blast, y se aleja al manejar (recomiendo).
   b) Lejos todo el tiempo, tres o cuatro cuadras.
2. **Cuánta gente.** a) Unos 1 500 civiles, para llegar a 60 fps con explosiones (recomiendo). b) Los 5 000 de hoy,
   aunque baje la fluidez.
3. **Gore.** a) Igual que LPC Blast: partes, tripas y sangre que queda (recomiendo). b) Más suave: sangre y cuerpos,
   sin partes.
4. **Cómo termina.** a) No termina: sumás plata, muertos y misiones; si morís, reaparecés sin estrellas y perdés algo
   de plata (recomiendo). b) Una partida de 5 minutos con puntaje. c) Si morís, se acaba.
5. **Hora.** a) Noche, con faroles, ventanas y balizas (recomiendo). b) El día que pasa, como en la demo.
6. **Orden.** a) Fase 1 entera y después autos (recomiendo: ves el caos andando antes). b) Autos primero: subirse y
   manejar por Parque Chas antes que tiros y gore.
7. **Misiones.** a) Las cinco de arriba, sueltas, elegís cuál hacer (recomiendo). b) Una historia corta en orden (tres
   o cuatro misiones que se destraban una tras otra).
