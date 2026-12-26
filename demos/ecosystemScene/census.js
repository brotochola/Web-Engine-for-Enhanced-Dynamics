// census.js: the comings and goings, counted as they happen, on whichever worker they do. The panel (hud.js) reads them.

const { SharedResource } = WEED;

const counter = () => ({ type: Int32Array, mailbox: true });

export class Census extends SharedResource {
  static schema = {
    // Plants:
    sprouted: counter(),
    old: counter(), // died of age
    withered: counter(), // of hunger: their soil or their weather did not keep them
    frozen: counter(),
    eaten: counter(), // by an animal, whole
    // Animals:
    born: counter(),
    starved: counter(),
    aged: counter(), // died old
    killed: counter(), // by who eats meat
    bodies: counter(), // of those dead that still lie there (they hold their places in the pool)
    came: counter(), // of a species that was gone, plants and animals
    dropped: counter(), // seeds the animals left in their dung
  };
}
