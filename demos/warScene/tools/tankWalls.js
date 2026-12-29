// For play.mjs: a wall across and one down, tanks of every kind on all their sides, men round one of them, and a bunker: who is
// drawn over whom.
//   play.mjs "debug=0&mode=base&fog=0&day=0&hour=12&truce=30&purse=3" wait:2500 run:tankWalls.js wait:1800 shot:walls
/* global game */
(async () => {
  const { Vehicle } = await import('/demos/warScene/vehicle.js');
  const { BlueSoldier } = await import('/demos/warScene/soldier.js');
  const { ORDER } = await import('/demos/warScene/unit.js');
  const { wallLine } = await import('/demos/warScene/walls.js');
  const { building } = await import('/demos/warScene/buildings.js');
  const { controls, heads } = game.currentScene;
  const [blue] = heads;
  const X = 2800;
  const Y = 3340;
  for (const at of [...wallLine(X - 330, Y, X + 330, Y), ...wallLine(X, Y + 32, X, Y + 190)]) blue.raiseWall(building('wall'), at, 0, 1);
  const quarter = Math.PI / 4;
  // North of the wall, south of it, and on both sides of the one that goes down.
  [[-270, -34, 0, 0], [-150, -40, 1, 1], [-30, -46, 2, 2], [100, -40, 3, 3], [240, -34, 4, 5], [-270, 44, 2, 4], [-150, 52, 3, 1], [150, 50, 1, 7],
    [270, 60, 2, 2], [-52, 100, 2, 2], [54, 110, 4, 6], [-60, 190, 0, 3], [62, 200, 2, 5]]
    .forEach(([dx, dy, vehicle, facing]) => Vehicle.spawn({ x: X + dx, y: Y + dy, side: 0, vehicle, facing: facing * quarter, order: ORDER.HOLD }));
  // A ring of men round one that stands alone.
  Vehicle.spawn({ x: X - 250, y: Y + 160, side: 0, vehicle: 2, facing: quarter * 0.7, order: ORDER.HOLD });
  for (let k = 0; k < 14; k++) BlueSoldier.spawn({ x: X - 250 + Math.cos(k * 0.449) * 74, y: Y + 160 + Math.sin(k * 0.449) * 44, kind: 0, order: ORDER.HOLD });
  blue.raise(building('bunker'), X + 250, Y + 180, -1, 1);
  controls.look(X, Y + 70);
  controls.want.zoom = 1.9;
  return 'ok';
})();
