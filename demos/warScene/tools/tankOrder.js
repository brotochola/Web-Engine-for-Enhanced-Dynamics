// For play.mjs: nine tanks, each with a worker 0, 8, 16... 64 px before it: who is drawn over whom. The wheels end 11 px under its point.
//   play.mjs "debug=0&mode=base&fog=0&day=0&hour=12&truce=30&purse=3" wait:2500 run:tankOrder.js wait:1800 shot:order
/* global game */
(async () => {
  const { Vehicle } = await import('/demos/warScene/vehicle.js');
  const { BlueSoldier } = await import('/demos/warScene/soldier.js');
  const { ORDER } = await import('/demos/warScene/unit.js');
  const { controls } = game.currentScene;
  for (let k = 0; k < 9; k++) {
    const x = 2560 + (k % 5) * 112;
    const y = 3300 + Math.floor(k / 5) * 120;
    Vehicle.spawn({ x, y, side: 0, vehicle: 2, facing: 0, order: ORDER.HOLD });
    BlueSoldier.spawn({ x, y: y + k * 8, kind: 0, order: ORDER.HOLD });
  }
  controls.look(2790, 3350);
  controls.want.zoom = 1.8;
  return 'ok';
})();
