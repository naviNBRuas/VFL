import { pollPath } from '../src';

const listener = pollPath('.', { recursive: true, pollIntervalMs: 1000 });

listener.on('ready', (event) => {
  console.log(`polling ${event.path}`);
});

listener.on('change', (event) => {
  console.log(event.eventType, event.filename);
});

void listener.start();