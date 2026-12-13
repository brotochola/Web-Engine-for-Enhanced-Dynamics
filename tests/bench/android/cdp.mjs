/**
 * Raw CDP to the phone's Chrome (DX-ANDROID): one tab's WebSocket, flat sessions for its workers. A closed socket or a
 * call that gets no answer rejects (a pending call on a dead socket otherwise keeps nothing alive, and Node ends the
 * whole sweep with exit code 0 in the middle of a run).
 */
export const REUSABLE_TAB = /^(chrome-native:\/\/newtab|chrome:\/\/newtab|about:blank|http:\/\/localhost:\d+\/tests\/bench\/)/;
const CALL_TIMEOUT_MS = 90000;

/** The tab a run may take: an empty new tab or one already on the bench page; null when Chrome answers nothing. */
export async function findReusableTab(cdpPort) {
  let tabs;
  try {
    tabs = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`, { signal: AbortSignal.timeout(8000) })).json();
  } catch {
    return null; // Chrome in the background answers nothing
  }
  return tabs.find((t) => t.type === 'page' && REUSABLE_TAB.test(t.url)) || { missing: tabs.map((t) => t.url.slice(0, 40)) };
}

/**
 * A session on wsUrl. send(method, params, sessionId) and evaluate(expression, sessionId) reject on a CDP error, a
 * closed socket or no answer within timeoutMs. onEvent(fn) sees every event; log keeps the page's errors and warnings.
 */
export async function openCdp(wsUrl, { timeoutMs = CALL_TIMEOUT_MS } = {}) {
  const ws = new WebSocket(wsUrl);
  const pending = new Map();
  const listeners = [];
  const log = [];
  let nextId = 1;
  let closed = null;
  const failAll = (why) => {
    closed = why;
    for (const { rej, timer } of pending.values()) { clearTimeout(timer); rej(new Error(why)); }
    pending.clear();
  };
  ws.onclose = () => failAll('the CDP socket closed (the tab crashed or Chrome went to the background?)');
  ws.onerror = () => failAll('the CDP socket failed');
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej, timer } = pending.get(msg.id);
      clearTimeout(timer);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(msg.error.message)); else res(msg.result);
      return;
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      log.push(`exception: ${d?.exception?.description || d?.text}`.slice(0, 400));
    } else if (msg.method === 'Runtime.consoleAPICalled' && (msg.params.type === 'error' || msg.params.type === 'warning')) {
      log.push(`${msg.params.type}: ${msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`.slice(0, 400));
    } else if (msg.method === 'Inspector.targetCrashed') {
      log.push('the tab crashed');
      failAll('the tab crashed');
    }
    for (const fn of listeners) fn(msg);
  };
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('CDP socket failed to open')), { once: true });
  });
  const send = (method, params = {}, sessionId = undefined) => new Promise((res, rej) => {
    if (closed) { rej(new Error(closed)); return; }
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      rej(new Error(`${method} got no answer in ${timeoutMs} ms`));
    }, timeoutMs);
    pending.set(id, { res, rej, timer });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  const evaluate = async (expression, sessionId = undefined) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  return { send, evaluate, log, onEvent: (fn) => listeners.push(fn), close: () => ws.close() };
}
