# VFL — Very Fun Listener

VFL is a small, robust, and versatile listener toolkit for Node.js and TypeScript.

It focuses on one job: wiring event sources into a clean lifecycle, typed event surface, and graceful shutdown path.

## Highlights

- reusable `Listener<T>` core with typed custom events
- adapters for intervals, async iterables, Node event emitters, file watching, HTTP webhooks, and WebSockets
- a polling fallback for file watching when native watch support is unavailable
- bounded in-memory history buffer
- retry/backoff helper for reconnect-style workflows
- CLI commands for quick local use

## Install

```bash
npm install very-fun-listener
```

## Library examples

### Interval listener

```ts
import { fromInterval } from 'very-fun-listener';

const listener = fromInterval(1000, (tick) => `tick-${tick}`);

listener.subscribe((value, index) => {
  console.log(index, value);
});

await listener.start();
```

### File system watcher

```ts
import { watchPath } from 'very-fun-listener';

const watcher = watchPath('./src', { recursive: true });

watcher.on('change', (event) => {
  console.log(event.eventType, event.filename, event.path);
});

await watcher.start();
```

### HTTP webhook listener

```ts
import { fromWebhookServer } from 'very-fun-listener';

const webhook = fromWebhookServer({ port: 3000, path: '/webhook' });

webhook.on('request', (event) => {
  console.log(event.method, event.body);
});

await webhook.start();
```

### WebSocket listener with reconnects

```ts
import { fromWebSocketUrl } from 'very-fun-listener';

const socket = fromWebSocketUrl('ws://localhost:8080', {
  reconnect: {
    retries: Number.POSITIVE_INFINITY,
    initialDelayMs: 500
  }
});

socket.on('message', (event) => {
  console.log(event.timestamp.toISOString(), event.data);
});

await socket.start();
```

## CLI

After installing the package globally or linking it locally, use:

- `vfl watch <path>` — watch file-system changes
- `vfl webhook --port 3000 [--path /hook]` — receive HTTP webhooks
- `vfl ws <url>` — stream WebSocket messages with reconnects
- `vfl init [dir] [--name package-name] [--force]` — scaffold a starter project

## Quality checks

- `npm test` runs the adapter coverage and the package smoke test
- `npm run build` compiles the published output

## Development

```bash
npm install
npm test
npm run build
```

## Release prep

Before publishing, run:

```bash
npm test
npm run build
npm pack
npm publish --access public
```

If you publish under a different package name, update the install examples and repository URLs in `package.json` first.

See `CHANGELOG.md` for release history.

## Notes

The package is intentionally small, but the core now supports typed custom events so new adapters can grow without turning into spaghetti. Nobody wants spaghetti listeners.
