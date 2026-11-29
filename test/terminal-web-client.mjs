// A small browser-protocol peer for isolated end-to-end tests. It uses only the public wire protocol.
import WebSocket from 'ws';

export async function connectWeb(base, secret) {
  const origin = new URL(base).origin;
  const url = new URL('/ws', origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(url, ['masthead', `key.${secret}`], { origin, handshakeTimeout: 10_000 });
  const messages = [];
  const waiters = new Set();
  let failure;

  function fail(error) {
    failure ??= error;
    for (const waiter of [...waiters]) waiter.reject(failure);
  }

  ws.on('message', (data) => {
    let message;
    try {
      message = JSON.parse(data.toString());
    } catch (error) {
      fail(error);
      ws.terminate();
      return;
    }
    messages.push(message);
    for (const waiter of [...waiters]) waiter.check(message, messages.length - 1);
  });
  ws.on('error', fail);
  ws.on('close', (code, reason) => fail(new Error(`WebSocket closed (${code}): ${reason}`)));

  // To wait for a new response, capture messages.length before sending and pass it as `since`.
  function waitFor(predicate, { since = 0, timeoutMs = 10_000 } = {}) {
    return new Promise((resolve, reject) => {
      let timer;
      let settled = false;
      const waiter = {
        reject(error) { settled = true; clearTimeout(timer); waiters.delete(waiter); reject(error); },
        check(message, index) {
          if (index < since) return;
          try {
            if (predicate(message)) {
              settled = true;
              clearTimeout(timer);
              waiters.delete(waiter);
              resolve(message);
            }
          } catch (error) { waiter.reject(error); }
        },
      };
      for (let i = since; i < messages.length; i++) {
        waiter.check(messages[i], i);
        if (settled) return;
      }
      // Register before yielding, so a message cannot arrive between the scan and the wait.
      if (failure) return reject(failure);
      waiters.add(waiter);
      timer = setTimeout(() => waiter.reject(new Error(`Timed out waiting for browser protocol message after ${timeoutMs}ms`)), timeoutMs);
    });
  }

  const client = {
    messages,
    send(message) {
      if (failure) throw failure;
      if (ws.readyState !== WebSocket.OPEN) throw new Error('WebSocket is not open');
      ws.send(JSON.stringify(message));
    },
    subscribe(convId) { client.send({ t: 'subscribe', convId }); },
    items(convId, agentId, options = {}) { client.send({ ...options, t: 'items', convId, agentId }); },
    message(convId, text, options = {}) { client.send({ ...options, t: 'send', convId, text }); },
    answer(requestId, decision, options = {}) { client.send({ ...options, t: 'permission', requestId, decision }); },
    waitFor,
    async close() {
      if (ws.readyState === WebSocket.CLOSED) return;
      await new Promise((resolve) => {
        const timer = setTimeout(() => { ws.terminate(); resolve(); }, 1000);
        ws.once('close', () => { clearTimeout(timer); resolve(); });
        if (ws.readyState === WebSocket.CONNECTING) ws.terminate();
        else if (ws.readyState === WebSocket.OPEN) ws.close();
      });
    },
  };

  try {
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
      ws.once('close', () => reject(failure));
    });
    if (ws.protocol !== 'masthead') throw new Error('Server did not select the masthead subprotocol');
    client.send({ t: 'hello', protocol: 2, caps: ['drafts-delta', 'items-paging', 'blobs', 'resync', 'folder-check'] });
    await waitFor((m) => m.t === 'state' && m.protocol === 2);
    return client;
  } catch (error) {
    ws.terminate();
    throw error;
  }
}
