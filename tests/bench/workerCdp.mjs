// The DevTools protocol inside a page's dedicated workers. Playwright gives them no CDP session, so they are reached
// through the page's auto-attach and Target.sendMessageToTarget. Only workers the page itself starts are attached: a
// worker started by another worker does not show up. Attach before the page loads its scene.

/**
 * @param {import('playwright').CDPSession} cdp the page's session
 * @param {object} [o]
 * @param {(url: string) => boolean} [o.wants] which workers to keep (default: every one)
 * @param {(sessionId: string) => void} [o.onAttach] called for each of them as it starts
 * @param {(sessionId: string, method: string, params: any) => void} [o.onEvent] called with each event one sends
 * @returns {Promise<{ sessions: Map<string, string>, sendTo: (sessionId: string, method: string, params?: object) => Promise<any> }>}
 *   sessions: the live workers, session id -> file name (a worker that ends leaves it); sendTo: a protocol command to one
 */
export async function attachWorkers(cdp, { wants = () => true, onAttach = () => {}, onEvent = () => {} } = {}) {
  let nextId = 1;
  const pending = new Map();
  const sessions = new Map();
  cdp.on('Target.receivedMessageFromTarget', ({ sessionId, message }) => {
    const m = JSON.parse(message);
    if (m.method) return onEvent(sessionId, m.method, m.params);
    const p = m.id && pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.error) p.reject(new Error(m.error.message));
    else p.resolve(m.result);
  });
  const sendTo = (sessionId, method, params = {}) => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject, sessionId });
      cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params }) }).catch(reject);
    });
  };
  cdp.on('Target.attachedToTarget', ({ sessionId, targetInfo }) => {
    if (targetInfo.type === 'worker' && wants(targetInfo.url)) {
      sessions.set(sessionId, targetInfo.url.split('/').pop().split('?')[0]);
      onAttach(sessionId);
    }
  });
  // A worker that ends answers nothing more: what was asked of it fails now instead of never.
  cdp.on('Target.detachedFromTarget', ({ sessionId }) => {
    sessions.delete(sessionId);
    for (const [id, p] of pending) {
      if (p.sessionId !== sessionId) continue;
      pending.delete(id);
      p.reject(new Error('the worker ended'));
    }
  });
  await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: false });
  return { sessions, sendTo };
}
