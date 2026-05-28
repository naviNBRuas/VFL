import { fromWebSocketUrl } from '../src';

async function main(): Promise<void> {
  const url = process.argv[2];
  if (!url) {
    throw new Error('Usage: websocket.ts <url>');
  }

  const socket = fromWebSocketUrl(url, {
    reconnect: {
      retries: Number.POSITIVE_INFINITY,
      initialDelayMs: 500
    }
  });

  socket.on('open', (event) => {
    console.log(`connected after attempt ${event.attempt + 1}`);
  });

  socket.on('message', (event) => {
    console.log(event.data);
  });

  await socket.start();
}

void main();