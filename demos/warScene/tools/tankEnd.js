// For play.mjs: five tanks, one of each kind, each pointing another way, with soldiers about; they blow up two seconds
// later, one after another.
//   play.mjs "debug=0&mode=base&fog=0&day=0&hour=12&truce=30&purse=3" wait:2500 run:tankEnd.js wait:2100 shot:end0 wait:400 shot:end1 wait:900 shot:end2 wait:6000 shot:end3
/* global game */
(async () => {
  const { Vehicle } = await import('/demos/warScene/vehicle.js');
  const { BlueSoldier } = await import('/demos/warScene/soldier.js');
  const { ORDER, Unit } = await import('/demos/warScene/unit.js');
  const { controls } = game.currentScene;
  const tanks = [];
  for (let k = 0; k < 5; k++) {
    const x = 2560 + (k % 3) * 190 + (k > 2 ? 95 : 0);
    const y = 3270 + Math.floor(k / 3) * 150;
    tanks.push(Vehicle.spawnIndex({ x, y, side: k % 2, vehicle: k, facing: k * 1.25, order: ORDER.HOLD }));
    for (let n = 0; n < 6; n++) BlueSoldier.spawn({ x: x - 60 + n * 24, y: y + 55, kind: 1, order: ORDER.HOLD });
  }
  controls.look(2750, 3330);
  controls.want.zoom = 1.6;
  tanks.forEach((i, k) => setTimeout(() => (Unit.health[i] = 0), 2000 + k * 250));
  return tanks.length;
})();
