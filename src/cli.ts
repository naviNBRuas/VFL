#!/usr/bin/env node

import { fromWebhookServer, fromWebSocketUrl, watchPath } from './adapters';
import { createVflScaffold } from './scaffold';

type Command = 'watch' | 'webhook' | 'ws' | 'init' | 'help';

interface ParsedArgs {
  command: Command;
  positional: string[];
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const [first, ...rest] = argv;
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};

  let command: Command = 'help';
  if (first && !first.startsWith('-')) {
    command = first as Command;
  }

  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (arg.startsWith('--')) {
      const [key, inlineValue] = arg.slice(2).split('=', 2);
      if (inlineValue !== undefined) {
        flags[key] = inlineValue;
        continue;
      }

      const next = rest[index + 1];
      if (next && !next.startsWith('-')) {
        flags[key] = next;
        index += 1;
      } else {
        flags[key] = true;
      }
      continue;
    }

    positional.push(arg);
  }

  return { command, positional, flags };
}

function numberFlag(flags: Record<string, string | boolean>, key: string, fallback: number): number {
  const value = flags[key];
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }

  return fallback;
}

async function runListener(
  listener: {
    start(): Promise<unknown>;
    stop(reason?: string): Promise<void>;
    on(event: string, handler: (...args: unknown[]) => void): () => void;
  },
  label: string
): Promise<void> {
  const onSignal = async () => {
    await listener.stop('SIGINT');
    process.exit(0);
  };

  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  listener.on('error', (error: unknown) => {
    console.error(`[${label}] error`, error);
  });

  listener.on('stop', (...args: unknown[]) => {
    const reason = args[0] as string | undefined;
    console.log(`[${label}] stopped${reason ? `: ${reason}` : ''}`);
  });

  await listener.start();
}

async function main(argv = process.argv.slice(2)): Promise<void> {
  const { command, positional, flags } = parseArgs(argv);

  switch (command) {
    case 'watch': {
      const targetPath = positional[0];
      if (!targetPath) {
        throw new Error('Usage: vfl watch <path>');
      }

      const listener = watchPath(targetPath, {
        recursive: Boolean(flags.recursive)
      });

      listener.on('ready', (event) => {
        console.log(`[watch] watching ${event.path}`);
      });

      listener.on('change', (event) => {
        console.log(JSON.stringify(event));
      });

      await runListener(listener, 'watch');
      return;
    }

    case 'webhook': {
      const port = numberFlag(flags, 'port', 3000);
      const path = typeof flags.path === 'string' ? flags.path : '/';
      const listener = fromWebhookServer({ port, path });

      listener.on('ready', (event) => {
        console.log(`[webhook] listening on ${event.url}`);
      });

      listener.on('request', (event) => {
        console.log(`[webhook] ${event.method} ${event.url}`);
      });

      await runListener(listener, 'webhook');
      return;
    }

    case 'ws': {
      const url = positional[0];
      if (!url) {
        throw new Error('Usage: vfl ws <url>');
      }

      const listener = fromWebSocketUrl(url, {
        reconnect: {
          retries: Number.POSITIVE_INFINITY,
          initialDelayMs: numberFlag(flags, 'delay', 500)
        }
      });

      listener.on('open', (event) => {
        console.log(`[ws] connected to ${event.url} (attempt ${event.attempt + 1})`);
      });

      listener.subscribe((event) => {
        const text = typeof event.data === 'string' ? event.data : Buffer.from(event.data as never).toString('utf8');
        console.log(`[ws] ${text}`);
      });

      await runListener(listener, 'ws');
      return;
    }

    case 'init': {
      const targetDir = positional[0] ?? process.cwd();
      const name = typeof flags.name === 'string' ? flags.name : undefined;
      const force = Boolean(flags.force);

      const result = await createVflScaffold({ targetDir, name, force });
      console.log(`Scaffold created in ${result.targetDir}`);
      for (const file of result.files) {
        console.log(`  - ${file}`);
      }
      return;
    }

    default:
      console.log(`VFL — Very Fun Listener\n\nCommands:\n  vfl watch <path>\n  vfl webhook --port 3000 [--path /hook]\n  vfl ws <url>\n  vfl init [dir] [--name package-name] [--force]`);
  }
}

if (require.main === module) {
  void main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}

export { main };
