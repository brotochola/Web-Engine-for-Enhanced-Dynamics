/**
 * The physics host (src/box2d/physicsHost.js) started in Node as the physics worker's entry starts it (CR-39): a worker
 * scope (`self` is globalThis here, with the worker's name, postMessage and onmessage), the real weedjsPost.js and the
 * real query modules. Box2D's module comes from `factory` (the glue's default export); by default it never comes, and
 * the host waits for it as it does before the glue is imported. Each call starts a new host: the last one started
 * owns `onmessage`.
 */
import { startPhysicsHost } from '../../src/box2d/physicsHost.js';

/**
 * @param {{ name?: string, factory?: Promise<Function>, Module?: object, marks?: Array }} [options]
 *   name: the worker's name ('physics pages=N mb=M'; 256 pages, 16 MB, by default)
 * @returns {{ Module: object, posted: object[], send: (data: object) => void }}
 */
export function startHostInNode({ name = 'physics pages=256', factory = new Promise(() => {}), Module = {}, marks = [] } = {}) {
  const posted = [];
  globalThis.self = globalThis;
  globalThis.name = name;
  globalThis.postMessage = (message) => posted.push(message);
  startPhysicsHost(factory, Module, marks);
  const onmessage = globalThis.onmessage;
  return { Module, posted, send: (data) => onmessage({ data }) };
}
