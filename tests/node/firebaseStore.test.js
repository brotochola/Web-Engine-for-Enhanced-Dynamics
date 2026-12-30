import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

import { FirebaseStore } from '../../src/core/network/signalingStore.js';

// The Firebase store's connection (src/core/network/signalingStore.js), with the SDK's two modules, which come from the network,
// played by a double that writes down what it is asked. The page's COEP blocks the SDK's long polling, and the SDK goes to it for good
// in a browser where a page was closed while it connected: on GitHub Pages, where a first visit reloads, 6 of 8 never got into a room.

const APP = `
  const apps = [];
  export const getApps = () => apps;
  export const initializeApp = (options, name) => { const app = { options, name }; apps.push(app); globalThis.firebaseCalls.push('initializeApp'); return app; };`;
const DATABASE = `
  export const forceWebSockets = () => globalThis.firebaseCalls.push('forceWebSockets');
  export const getDatabase = (app) => { globalThis.firebaseCalls.push('getDatabase'); return { app }; };`;
const HOOKS = `
  const doubles = ${JSON.stringify({ 'firebase-app.js': APP, 'firebase-database.js': DATABASE })};
  export async function resolve(specifier, context, next) {
    return specifier.startsWith('https://www.gstatic.com/firebasejs/') ? { url: specifier, shortCircuit: true } : next(specifier, context);
  }
  export async function load(url, context, next) {
    const name = url.startsWith('https://www.gstatic.com/') ? url.split('/').pop() : '';
    return name in doubles ? { format: 'module', source: doubles[name], shortCircuit: true } : next(url, context);
  }`;
register(`data:text/javascript,${encodeURIComponent(HOOKS)}`);

test('the database is opened over WebSockets alone, asked for before it opens', async () => {
  globalThis.firebaseCalls = [];
  const firebase = { databaseURL: 'https://a-game-default-rtdb.firebaseio.com' };
  const store = new FirebaseStore(firebase);
  await store.connect();
  await store.connect(); // a second time does nothing
  assert.deepEqual(globalThis.firebaseCalls, ['forceWebSockets', 'initializeApp', 'getDatabase']);
  assert.equal(store.db.app.options, firebase);

  // Another engine of the same page: the database is open already, and the SDK warns of one who asks late.
  globalThis.firebaseCalls = [];
  await new FirebaseStore(firebase).connect();
  assert.deepEqual(globalThis.firebaseCalls, ['getDatabase']);
});
