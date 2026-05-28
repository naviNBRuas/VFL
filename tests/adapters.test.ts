import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';

import {
  createListener,
  fromWebhookServer,
  fromWebSocketUrl,
  watchPath
} from '../src';

function waitFor<T>(factory: () => Promise<T>, timeoutMs = 2000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Timed out waiting for event')), timeoutMs);
    factory()
      .then((value) => {
        clearTimeout(timeout);
        resolve(value);
      })
      .catch((error) => {
        clearTimeout(timeout);
        reject(error);
      });
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('VFL adapters', () => {
  it('supports custom typed events', async () => {
    const listener = createListener<number, { ping: [string] }>((emit) => {
      emit('ping', 'ready');
      emit('data', 42, 0);
    });

    const pings: string[] = [];
    const values: number[] = [];

    listener.on('ping', (message) => {
      pings.push(message);
    });

    listener.subscribe((value) => {
      values.push(value);
    });

    await listener.start();

    expect(pings).toEqual(['ready']);
    expect(values).toEqual([42]);
  });

  it('watches filesystem changes', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'vfl-watch-'));
    const targetFile = join(tempDir, 'note.txt');
    writeFileSync(targetFile, 'first');

    const listener = watchPath(tempDir);
    const changes = [] as Array<{ filename: string | null; eventType: string }>;

    listener.on('change', (event) => {
      changes.push({ filename: event.filename, eventType: event.eventType });
    });

    const ready = waitFor(
      () =>
        new Promise<void>((resolve) => {
          listener.once('ready', () => resolve());
        })
    );

    await listener.start();
    await ready;

    const changeSeen = new Promise<void>((resolve) => {
      listener.once('change', () => resolve());
    });

    writeFileSync(targetFile, 'second');
    await changeSeen;

    expect(changes.length).toBeGreaterThan(0);
    expect(changes[0].filename).toBe('note.txt');

    await listener.stop('done');
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('serves webhook requests', async () => {
    const listener = fromWebhookServer({ port: 0, path: '/hook' });
    const requests: Array<{ method: string; body: unknown }> = [];

    listener.on('request', (event) => {
      requests.push({ method: event.method, body: event.body });
    });

    const ready = new Promise<{ host: string; port: number }>((resolve) => {
      listener.once('ready', (event) => resolve({ host: event.host, port: event.port }));
    });

    await listener.start();
    const { host, port } = await ready;

    const response = await fetch(`http://${host}:${port}/hook`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json'
      },
      body: JSON.stringify({ hello: 'world' })
    });

    expect(response.status).toBe(204);
    await waitFor(
      () =>
        new Promise<void>((resolve) => {
          if (requests.length > 0) {
            resolve();
          } else {
            listener.once('request', () => resolve());
          }
        })
    );

    expect(requests).toEqual([
      {
        method: 'POST',
        body: { hello: 'world' }
      }
    ]);

    await listener.stop('done');
  });

  it('streams websocket messages', async () => {
    const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));

    server.on('connection', (socket) => {
      socket.send('hello');
      setTimeout(() => socket.close(1000, 'done'), 20);
    });

    const address = server.address();
    const port = (address as AddressInfo).port;
    const listener = fromWebSocketUrl(`ws://127.0.0.1:${port}`, { reconnect: false });
    const messages: string[] = [];

    const messageSeen = new Promise<void>((resolve) => {
      listener.subscribe((event) => {
        const text = Buffer.isBuffer(event.data) ? event.data.toString('utf8') : String(event.data);
        messages.push(text);
        resolve();
      });
    });

    await listener.start();
    await messageSeen;
    await listener.stop('done');
    await new Promise<void>((resolve) => server.close(() => resolve()));

    expect(messages).toEqual(['hello']);
  });
});
