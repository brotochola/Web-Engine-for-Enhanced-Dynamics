import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';

import { pageFaults, watchFaults } from '../bench/pageFaults.mjs';

/** A page of Playwright's as far as pageFaults.mjs sees it, and the one worker it starts. */
function fakePage(browserName = 'chromium') {
  const page = new EventEmitter();
  const cdp = new EventEmitter();
  const asked = [];
  cdp.send = async (method, params) => {
    if (method === 'Target.sendMessageToTarget') asked.push(JSON.parse(params.message).method);
  };
  page.context = () => ({ browser: () => ({ browserType: () => ({ name: () => browserName }) }), newCDPSession: async () => cdp });
  const prints = (type, text) => page.emit('console', { type: () => type, text: () => text });
  const workerStarts = () => cdp.emit('Target.attachedToTarget', { sessionId: 'w', targetInfo: { type: 'worker', url: 'http://h/src/workers/pixiWorker.js' } });
  const workerLogs = (source, level, text) => cdp.emit('Target.receivedMessageFromTarget', { sessionId: 'w', message: JSON.stringify({ method: 'Log.entryAdded', params: { entry: { source, level, text } } }) });
  return { page, asked, prints, workerStarts, workerLogs };
}

const LOOP = '[.WebGL-0x7b2800bd5100] GL_INVALID_OPERATION: glDrawArrays: Feedback loop formed between Framebuffer and active Texture.';
const BUFFER = '[Buffer (unlabeled)] usage (BufferUsage::Storage) doesn\'t include BufferUsage::CopyDst.';

test('a check hears what the GPU refuses to a worker, which the page\'s console never shows', async () => {
  const { page, asked, prints, workerStarts, workerLogs } = fakePage();
  const heard = [];
  await watchFaults(page, (kind, text) => heard.push([kind, text]));
  workerStarts();
  assert.deepEqual(asked, ['Log.enable']);
  workerLogs('rendering', 'warning', LOOP);
  workerLogs('rendering', 'warning', BUFFER);
  workerLogs('network', 'error', 'Failed to load resource');
  prints('log', 'a line');
  prints('warning', 'the engine warns');
  page.emit('pageerror', new Error('nobody caught it'));
  assert.deepEqual(heard, [['gpu', LOOP], ['gpu', BUFFER], ['warning', 'the engine warns'], ['page error', 'Error: nobody caught it']]);
});

test('the driver\'s notes on performance are no fault; its errors, under the same prefix, are', async () => {
  const { page, prints, workerStarts, workerLogs } = fakePage();
  const faults = await pageFaults(page);
  workerStarts();
  workerLogs('rendering', 'warning', '[.WebGL-0x7b2800bd5100]GL Driver Message (OpenGL, Performance, GL_CLOSE_PATH_NV, High): GPU stall due to ReadPixels');
  const error = '[.WebGL-0x7b2800bd5100]GL Driver Message (OpenGL, Error, GL_INVALID_VALUE, High): out of range';
  workerLogs('rendering', 'warning', error);
  prints('warning', 'the engine warns');
  prints('error', 'the engine fails');
  assert.deepEqual(faults, [error, 'the engine fails']);
});

test('a browser that is not Chromium is still listened to', async () => {
  const { page, prints, asked } = fakePage('firefox');
  const faults = await pageFaults(page);
  prints('error', 'the engine fails');
  assert.deepEqual([faults, asked], [['the engine fails'], []]);
});
