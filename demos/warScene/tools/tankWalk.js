// For play.mjs: 60 riflemen march through four tanks that stand still. INTO() then says how many trod on a hull's floor.
//   play.mjs "debug=0&mode=base&fog=0&day=0&hour=12&truce=30&purse=3" wait:2500 run:tankWalk.js wait:3000 shot:walk1 wait:2500 shot:walk2 wait:10000 "eval:INTO()"
/* global game */
(async () => {
  const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });
  const { Vehicle, Wheels } = await import('/demos/warScene/vehicle.js');
  const { BlueSoldier } = await import('/demos/warScene/soldier.js');
  const { ORDER, tell } = await import('/demos/warScene/unit.js');
  const { Transform } = WEED;
  const { controls } = game.currentScene;
  const had = new Set([...Vehicle.getAllActive(), ...BlueSoldier.getAllActive()]);
  controls.look(2800, 3330);
  controls.want.zoom = 1.7;
  [0, Math.PI / 4, Math.PI / 2, -Math.PI / 4].forEach((facing, k) => Vehicle.spawn({ x: 2560 + k * 170, y: 3330, side: 0, vehicle: 2, facing, order: ORDER.HOLD }));
  for (let k = 0; k < 60; k++) BlueSoldier.spawn({ x: 2430 - (k % 10) * 18, y: 3270 + Math.floor(k / 10) * 22, kind: 1 });
  await wait(1000);
  const tanks = [...Vehicle.getAllActive()].filter((i) => !had.has(i));
  const men = [...BlueSoldier.getAllActive()].filter((i) => !had.has(i));
  men.forEach((i, k) => tell(i, ORDER.MOVE, 3400 + (k % 10) * 18, 3270 + Math.floor(k / 10) * 22));
  const into = new Set();
  setInterval(() => {
    for (const i of men) {
      for (const t of tanks) {
        const c = Math.cos(Wheels.heading[t]);
        const n = Math.sin(Wheels.heading[t]);
        const dx = Transform.x[i] - Transform.x[t];
        const dy = (Transform.y[i] - Transform.y[t]) / 0.62;
        if (Math.abs(dx * c + dy * n) < 42 && Math.abs(dy * c - dx * n) < 17) into.add(i);
      }
    }
  }, 50);
  window.INTO = () => `${into.size} of ${men.length}`;
  return [tanks.length, men.length];
})();
