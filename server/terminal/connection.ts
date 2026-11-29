// The terminal uses the same local, authenticated socket and protocol as a signed-in browser.
import WebSocket from 'ws';
import type { ServerMsgV2 } from '../../shared/protocol-v2.js';
import type { TerminalConnection } from './client.js';

export function connectTerminal(port: number, provenKey: string): Promise<TerminalConnection> {
  const origin = `http://127.0.0.1:${port}`;
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, ['masthead', `key.${provenKey}`], {
    origin,
    handshakeTimeout: 5_000,
    maxPayload: 48 * 1024 * 1024,
    perMessageDeflate: false,
  });

  return new Promise((resolve, reject) => {
    const pending: ServerMsgV2[] = [];
    let closed = false;
    let receive: ((message: ServerMsgV2) => void) | undefined;
    let disconnected: ((reason: string) => void) | undefined;
    const closeMessage = 'Disconnected from the local Masthead service. Run masthead to reconnect.';
    socket.on('error', () => reject(new Error('Could not connect to the local Masthead service.')));
    socket.on('close', () => {
      closed = true;
      reject(new Error(closeMessage));
      disconnected?.(closeMessage);
    });
    socket.on('message', (data) => {
      let message: ServerMsgV2;
      try {
        message = JSON.parse(data.toString());
        if (!message || typeof message.t !== 'string') throw new Error();
      } catch {
        socket.close(1002, 'Invalid Masthead message');
        return;
      }
      if (receive) receive(message);
      else pending.push(message);
    });
    socket.once('open', () => resolve({
      send(message) {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
      },
      subscribe(onEvent, onClose) {
        receive = onEvent;
        disconnected = onClose;
        for (const message of pending.splice(0)) onEvent(message);
        if (closed) onClose(closeMessage);
        return () => { receive = undefined; disconnected = undefined; };
      },
      close() {
        socket.close();
      },
    }));
  });
}
