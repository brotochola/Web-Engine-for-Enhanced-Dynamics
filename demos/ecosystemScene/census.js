// census.js: the comings and goings, counted as they happen, on whichever worker they do. The panel (hud.js) reads them.

const { SharedResource } = WEED;

const counter = () => ({ type: Int32Array, mailbox: true });

export class Census extends SharedResource {
  static schema = {
    born: counter(),
    starved: counter(), // or died of age, which starves them too
    killed: counter(), // by who eats meat
    bodies: counter(), // of those dead that still lie there (they hold their places in the pool)
    dropped: counter(), // seeds the animals left in their dung
    throve: counter(), // those of them that sprouted
    sprouted: counter(), // from any seed
    eaten: counter(), // plants an animal finished
    withered: counter(), // plants their soil could not keep
  };
}
