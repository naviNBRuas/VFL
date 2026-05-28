import { createServer, type IncomingHttpHeaders, type IncomingMessage } from 'node:http';
import { watch as watchFileSystem, stat as statFileSystem, readdir as readdirFileSystem } from 'node:fs';
import { basename, join } from 'node:path';
import type { EventEmitter } from 'node:events';

import WebSocket from 'ws';

import { Listener, type EventMapShape, type ListenerOptions, type ListenerTask } from './listener';
import { backoffDelay, retry, type RetryOptions } from './retry';

export interface FileSystemChangeEvent {
  path: string;
  eventType: 'change' | 'rename';
  filename: string | null;
  timestamp: Date;
}

export interface FileSystemReadyEvent {
  path: string;
  recursive: boolean;
  persistent: boolean;
}

export interface WatchOptions extends ListenerOptions {
  recursive?: boolean;
  persistent?: boolean;
  fallbackToPolling?: boolean;
  pollIntervalMs?: number;
}

export interface WebhookRequestEvent {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  rawBody: string;
  body: unknown;
  timestamp: Date;
}

export interface WebhookReadyEvent {
  url: string;
  host: string;
  port: number;
}

export interface WebhookListenerOptions extends ListenerOptions {
  port: number;
  host?: string;
  path?: string;
}

export interface WebSocketMessageEvent {
  url: string;
  data: WebSocket.RawData;
  isBinary: boolean;
  timestamp: Date;
}

export interface WebSocketOpenEvent {
  url: string;
  attempt: number;
  timestamp: Date;
}

export interface WebSocketCloseEvent {
  url: string;
  code: number;
  reason: string;
  wasClean: boolean;
  timestamp: Date;
}

export interface WebSocketReconnectEvent {
  url: string;
  attempt: number;
  delayMs: number;
  error: unknown;
  timestamp: Date;
}

export interface WebSocketListenerOptions extends ListenerOptions {
  protocols?: string | string[];
  reconnect?: RetryOptions | false;
}

type FileSystemWatchEvents = {
  ready: [FileSystemReadyEvent];
  change: [FileSystemChangeEvent];
};

type FileSnapshot = {
  eventType: 'change' | 'rename';
  mtimeMs: number;
  size: number;
};

type FileSystemEmit = (event: keyof FileSystemWatchEvents, payload: FileSystemChangeEvent) => void;

function statPath(pathName: string): Promise<import('node:fs').Stats> {
  return new Promise((resolve, reject) => {
    statFileSystem(pathName, (error, stats) => {
      if (error) {
        reject(error);
        return;
      }

      resolve(stats);
    });
  });
}

function readDir(pathName: string): Promise<import('node:fs').Dirent[]> {
  return new Promise((resolve, reject) => {
    readdirFileSystem(pathName, { withFileTypes: true }, (error, entries) => {
      if (error) {
        reject(error);
        return;
      }

      resolve(entries);
    });
  });
}

async function snapshotPath(targetPath: string, recursive: boolean): Promise<Map<string, FileSnapshot>> {
  const snapshot = new Map<string, FileSnapshot>();

  try {
    const stats = await statPath(targetPath);
    if (stats.isFile()) {
      snapshot.set(basename(targetPath), {
        eventType: 'change',
        mtimeMs: stats.mtimeMs,
        size: stats.size
      });
      return snapshot;
    }

    if (!stats.isDirectory()) {
      return snapshot;
    }

    const queue: Array<{ absPath: string; relPath: string }> = [{ absPath: targetPath, relPath: '' }];
    while (queue.length > 0) {
      const current = queue.shift();
      if (!current) {
        continue;
      }

      const entries = await readDir(current.absPath);
      for (const entry of entries) {
        const absChild = join(current.absPath, entry.name);
        const relChild = current.relPath ? join(current.relPath, entry.name) : entry.name;

        if (entry.isDirectory() && recursive) {
          queue.push({ absPath: absChild, relPath: relChild });
          continue;
        }

        if (entry.isFile()) {
          const childStats = await statPath(absChild);
          snapshot.set(relChild, {
            eventType: 'change',
            mtimeMs: childStats.mtimeMs,
            size: childStats.size
          });
        }
      }
    }
  } catch {
    return snapshot;
  }

  return snapshot;
}

async function emitSnapshotDiff(
  targetPath: string,
  recursive: boolean,
  previous: Map<string, FileSnapshot>,
  emit: FileSystemEmit
): Promise<Map<string, FileSnapshot>> {
  const current = await snapshotPath(targetPath, recursive);

  for (const [filename, currentSnapshot] of current) {
    const previousSnapshot = previous.get(filename);
    if (!previousSnapshot) {
      emit('change', {
        path: targetPath,
        eventType: 'rename',
        filename,
        timestamp: new Date()
      });
      continue;
    }

    if (previousSnapshot.mtimeMs !== currentSnapshot.mtimeMs || previousSnapshot.size !== currentSnapshot.size) {
      emit('change', {
        path: targetPath,
        eventType: currentSnapshot.eventType,
        filename,
        timestamp: new Date()
      });
    }
  }

  for (const filename of previous.keys()) {
    if (!current.has(filename)) {
      emit('change', {
        path: targetPath,
        eventType: 'rename',
        filename,
        timestamp: new Date()
      });
    }
  }

  return current;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.once('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.once('error', reject);
  });
}

function parseBody(rawBody: string, headers: IncomingHttpHeaders): unknown {
  const contentType = String(headers['content-type'] ?? '').toLowerCase();
  if (contentType.includes('application/json')) {
    try {
      return JSON.parse(rawBody);
    } catch {
      return rawBody;
    }
  }

  return rawBody;
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);

    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      cleanup();
      reject(new Error('Operation aborted'));
    };

    if (signal.aborted) {
      cleanup();
      reject(new Error('Operation aborted'));
      return;
    }

    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function createListener<T, TExtra extends EventMapShape = {}>(
  task: ListenerTask<T, TExtra>,
  options?: ListenerOptions
): Listener<T, TExtra> {
  return new Listener<T, TExtra>(task, options);
}

export function fromInterval<T>(
  intervalMs: number,
  valueFactory: (tick: number) => T,
  options?: ListenerOptions
): Listener<T> {
  return createListener<T>((emit, signal) => {
    let tick = 0;
    const interval = setInterval(() => {
      if (!signal.aborted) {
        emit('data', valueFactory(tick), tick);
        tick += 1;
      }
    }, intervalMs);

    const stop = () => clearInterval(interval);
    signal.addEventListener('abort', stop, { once: true });

    return () => {
      stop();
      signal.removeEventListener('abort', stop);
    };
  }, options);
}

export function fromAsyncIterable<T>(
  source: AsyncIterable<T> | Iterable<T>,
  options?: ListenerOptions
): Listener<T> {
  return createListener<T>(async (emit, signal) => {
    let index = 0;
    for await (const item of source) {
      if (signal.aborted) {
        break;
      }

      emit('data', item, index);
      index += 1;
    }
  }, options);
}

export function fromEventEmitter<T>(
  emitter: Pick<EventEmitter, 'on' | 'off'>,
  eventName: string | symbol,
  options?: ListenerOptions
): Listener<T> {
  return createListener<T>((emit, signal) => {
    let index = 0;
    const handler = (value: T) => {
      emit('data', value, index);
      index += 1;
    };
    emitter.on(eventName as never, handler as never);

    const stop = () => emitter.off(eventName as never, handler as never);
    signal.addEventListener('abort', stop, { once: true });

    return () => {
      stop();
      signal.removeEventListener('abort', stop);
    };
  }, options);
}

export function watchPath(
  targetPath: string,
  options: WatchOptions = {}
): Listener<FileSystemChangeEvent, FileSystemWatchEvents> {
  return createListener<FileSystemChangeEvent, FileSystemWatchEvents>((emit, signal) => {
    const recursive = options.recursive ?? false;
    const persistent = options.persistent ?? true;
    let index = 0;

    try {
      const watcher = watchFileSystem(
        targetPath,
        { recursive, persistent },
        (eventType, filename) => {
          const changeEvent: FileSystemChangeEvent = {
            path: targetPath,
            eventType,
            filename: filename?.toString() ?? null,
            timestamp: new Date()
          };

          emit('data', changeEvent, index);
          index += 1;
          emit('change', changeEvent);
        }
      );

      emit('ready', { path: targetPath, recursive, persistent });

      const stop = () => watcher.close();
      signal.addEventListener('abort', stop, { once: true });

      return () => {
        stop();
        signal.removeEventListener('abort', stop);
      };
    } catch (error) {
      emit('error', error);
      if (options.fallbackToPolling === false) {
        throw error;
      }

      const pollIntervalMs = Math.max(100, options.pollIntervalMs ?? 500);
      let previousSnapshot = new Map<string, FileSnapshot>();
      let timer: NodeJS.Timeout | undefined;

      const stop = () => {
        if (timer) {
          clearInterval(timer);
          timer = undefined;
        }
      };

      void snapshotPath(targetPath, recursive).then((snapshot) => {
        previousSnapshot = snapshot;
      });

      timer = setInterval(() => {
        void emitSnapshotDiff(
          targetPath,
          recursive,
          previousSnapshot,
          ((event: keyof FileSystemWatchEvents, payload: FileSystemChangeEvent) => {
            if (event === 'change') {
              emit('data', payload, index);
              index += 1;
            }
            emit(event, payload);
          }) as FileSystemEmit
        ).then((snapshot) => {
          previousSnapshot = snapshot;
        });
      }, pollIntervalMs);

      emit('ready', { path: targetPath, recursive, persistent });

      signal.addEventListener('abort', stop, { once: true });

      return () => {
        stop();
        signal.removeEventListener('abort', stop);
      };
    }
  }, options);
}

export function pollPath(
  targetPath: string,
  options: WatchOptions = {}
): Listener<FileSystemChangeEvent, FileSystemWatchEvents> {
  return createListener<FileSystemChangeEvent, FileSystemWatchEvents>((emit, signal) => {
    const recursive = options.recursive ?? false;
    const pollIntervalMs = Math.max(100, options.pollIntervalMs ?? 500);
    let index = 0;
    let previousSnapshot = new Map<string, FileSnapshot>();

    emit('ready', { path: targetPath, recursive, persistent: options.persistent ?? true });

    const interval = setInterval(() => {
      void emitSnapshotDiff(
        targetPath,
        recursive,
        previousSnapshot,
        ((event: keyof FileSystemWatchEvents, payload: FileSystemChangeEvent) => {
          if (event === 'change') {
            emit('data', payload, index);
            index += 1;
          }
          emit(event, payload);
        }) as FileSystemEmit
      ).then((snapshot) => {
        previousSnapshot = snapshot;
      });
    }, pollIntervalMs);

    const stop = () => clearInterval(interval);
    signal.addEventListener('abort', stop, { once: true });

    return () => {
      stop();
      signal.removeEventListener('abort', stop);
    };
  }, options);
}

export function fromWebhookServer(
  options: WebhookListenerOptions
): Listener<WebhookRequestEvent, { ready: [WebhookReadyEvent]; request: [WebhookRequestEvent] }> {
  return createListener<WebhookRequestEvent, { ready: [WebhookReadyEvent]; request: [WebhookRequestEvent] }>(
    (emit, signal) => {
      const host = options.host ?? '127.0.0.1';
      const path = options.path ?? '/';
      let index = 0;

      const server = createServer(async (req, res) => {
        if (path !== '/' && req.url !== path) {
          res.statusCode = 404;
          res.end('not found');
          return;
        }

        const rawBody = await readBody(req);
        const requestEvent: WebhookRequestEvent = {
          method: req.method ?? 'GET',
          url: req.url ?? '/',
          headers: req.headers,
          rawBody,
          body: parseBody(rawBody, req.headers),
          timestamp: new Date()
        };

          emit('data', requestEvent, index);
          index += 1;
        emit('request', requestEvent);

        res.statusCode = 204;
        res.end();
      });

      server.once('error', (error) => emit('error', error));
      server.listen(options.port, host, () => {
        const address = server.address();
        const port = typeof address === 'object' && address ? address.port : options.port;
        emit('ready', {
          url: `http://${host}:${port}${path}`,
          host,
          port
        });
      });

      const stop = () => server.close();
      signal.addEventListener('abort', stop, { once: true });

      return () => {
        stop();
        signal.removeEventListener('abort', stop);
      };
    },
    options
  );
}

export function fromWebSocketUrl(
  url: string,
  options: WebSocketListenerOptions = {}
): Listener<WebSocketMessageEvent, { open: [WebSocketOpenEvent]; close: [WebSocketCloseEvent]; reconnect: [WebSocketReconnectEvent] }> {
  return createListener<
    WebSocketMessageEvent,
    { open: [WebSocketOpenEvent]; close: [WebSocketCloseEvent]; reconnect: [WebSocketReconnectEvent] }
  >(async (emit, signal) => {
    const reconnectOptions = options.reconnect === false ? false : options.reconnect ?? {};
    let attempt = 0;
    let lastError: unknown;

    while (!signal.aborted) {
      const socket = new WebSocket(url, options.protocols);
      let messageIndex = 0;

      const closeSocket = () => {
        if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
          socket.close();
        }
      };

      signal.addEventListener('abort', closeSocket, { once: true });

      try {
        await new Promise<void>((resolve) => {
          const cleanup = () => {
            socket.off('open', onOpen);
            socket.off('message', onMessage);
            socket.off('close', onClose);
            socket.off('error', onError);
            signal.removeEventListener('abort', closeSocket);
          };

          const onOpen = () => {
            emit('open', { url, attempt, timestamp: new Date() });
          };

          const onMessage = (data: WebSocket.RawData, isBinary: boolean) => {
            emit('data', { url, data, isBinary, timestamp: new Date() }, messageIndex);
            messageIndex += 1;
          };

          const onClose = (code: number, reason: Buffer) => {
            lastError = new Error(`WebSocket closed with code ${code}`);
            emit('close', {
              url,
              code,
              reason: reason.toString('utf8'),
              wasClean: code === 1000,
              timestamp: new Date()
            });
            cleanup();
            resolve();
          };

          const onError = (error: unknown) => {
            lastError = error;
            emit('error', error);
            cleanup();
            resolve();
          };

          socket.on('open', onOpen);
          socket.on('message', onMessage);
          socket.once('close', onClose);
          socket.once('error', onError);
        });
      } finally {
        closeSocket();
      }

      if (signal.aborted) {
        break;
      }

      if (reconnectOptions === false) {
        break;
      }

      attempt += 1;
      const delayMs = backoffDelay(attempt - 1, reconnectOptions);
      emit('reconnect', {
        url,
        attempt,
        delayMs,
        error: lastError,
        timestamp: new Date()
      });
      await wait(delayMs, signal);
    }
  }, options);
}


