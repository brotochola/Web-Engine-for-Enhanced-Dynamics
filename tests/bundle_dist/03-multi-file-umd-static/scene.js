(function () {
  const { Scene } = WEED;

  class MyScene extends Scene {
    static config = {
      worldWidth: 1000,
      worldHeight: 800,
      physics: { gravity: { x: 0, y: 1800 } },
    };
    static entities = [[window.Ball, 100]];

    create() {
      for (let i = 0; i < 20; i++) {
        window.Ball.spawn({ x: 100 + i * 40, y: 100, r: 12 });
      }
    }
  }

  window.MyScene = MyScene;
})();
