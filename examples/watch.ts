import { watchPath } from '../src';

async function main(): Promise<void> {
  const targetPath = process.argv[2] ?? '.';
  const watcher = watchPath(targetPath, { recursive: true });

  watcher.on('ready', (event) => {
    console.log(`watching ${event.path}`);
  });

  watcher.on('change', (event) => {
    console.log(event.eventType, event.filename ?? '-', event.path);
  });

  await watcher.start();
}

void main();