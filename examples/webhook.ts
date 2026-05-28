import { fromWebhookServer } from '../src';

async function main(): Promise<void> {
  const port = Number(process.argv[2] ?? 3000);
  const webhook = fromWebhookServer({ port, path: '/webhook' });

  webhook.on('ready', (event) => {
    console.log(`listening at ${event.url}`);
  });

  webhook.on('request', (event) => {
    console.log(event.method, event.url, event.body);
  });

  await webhook.start();
}

void main();