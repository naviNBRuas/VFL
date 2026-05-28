import { mkdir, readdir, writeFile, access } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export interface ScaffoldOptions {
  targetDir: string;
  name?: string;
  force?: boolean;
}

export interface ScaffoldResult {
  targetDir: string;
  files: string[];
}

const sourcePackageName = 'very-fun-listener';

function toPackageName(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'vfl-project';
}

async function ensureWritableDirectory(targetDir: string, force: boolean): Promise<void> {
  await mkdir(targetDir, { recursive: true });
  const entries = await readdir(targetDir);
  if (entries.length > 0 && !force) {
    throw new Error(`Directory ${targetDir} is not empty. Use --force to overwrite.`);
  }
}

async function writeJson(pathName: string, value: unknown): Promise<void> {
  await writeFile(pathName, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

async function safeWrite(pathName: string, content: string, force: boolean): Promise<void> {
  try {
    await access(pathName);
    if (!force) {
      return;
    }
  } catch {
    // file does not exist
  }

  await writeFile(pathName, content, 'utf8');
}

export async function createVflScaffold(options: ScaffoldOptions): Promise<ScaffoldResult> {
  const targetDir = resolve(options.targetDir);
  const force = options.force ?? false;
  const projectName = toPackageName(options.name ?? targetDir.split('/').pop() ?? 'vfl-project');

  await ensureWritableDirectory(targetDir, force);
  await mkdir(join(targetDir, 'src'), { recursive: true });
  await mkdir(join(targetDir, 'examples'), { recursive: true });

  const packageJson = {
    name: projectName,
    version: '0.1.0',
    private: true,
    description: 'A starter project scaffolded with VFL — Very Fun Listener.',
    type: 'commonjs',
    scripts: {
      build: 'tsc -p tsconfig.json',
      dev: 'node --watch dist/index.js',
      test: 'vitest run'
    },
    dependencies: {
      [sourcePackageName]: '^1.0.0'
    },
    devDependencies: {
      '@types/node': '^22.15.29',
      typescript: '^5.8.3',
      vitest: '^3.2.4'
    }
  };

  const tsconfig = {
    compilerOptions: {
      target: 'ES2022',
      module: 'Node16',
      moduleResolution: 'Node16',
      strict: true,
      esModuleInterop: true,
      forceConsistentCasingInFileNames: true,
      skipLibCheck: true,
      outDir: 'dist',
      rootDir: 'src',
      types: ['node']
    },
    include: ['src/**/*.ts']
  };

  const indexTs = [
    `import { fromInterval } from '${sourcePackageName}';`,
    '',
    'const listener = fromInterval(1000, (tick) => `tick-${tick}`);',
    '',
    "listener.on('start', (startedAt) => {",
    "  console.log('started at', startedAt.toISOString());",
    '});',
    '',
    "listener.subscribe((value, index) => {",
    '  console.log(index, value);',
    '});',
    '',
    "listener.on('error', (error) => {",
    "  console.error('listener error', error);",
    '});',
    '',
    'void listener.start();',
    ''
  ].join('\n');

  const readme = [
    `# ${projectName}`,
    '',
    'Generated with VFL — Very Fun Listener.',
    '',
    '## Quick start',
    '',
    '```bash',
    'npm install',
    'npm run build',
    '```',
    '',
    '## Notes',
    '',
    '- Use `fromInterval` for simple schedules.',
    '- Swap in filesystem, webhook, or WebSocket adapters as your app grows.',
    '- The scaffold is intentionally small so it is easy to extend.',
    ''
  ].join('\n');

  const exampleWatch = [
    `import { watchPath } from '${sourcePackageName}';`,
    '',
    "const watcher = watchPath('.', { recursive: true, fallbackToPolling: true });",
    '',
    "watcher.on('ready', (event) => console.log('watching', event.path));",
    "watcher.on('change', (event) => console.log(event.eventType, event.filename));",
    '',
    'void watcher.start();',
    ''
  ].join('\n');

  const filesToWrite: Array<[string, string | object]> = [
    ['package.json', packageJson],
    ['tsconfig.json', tsconfig],
    ['src/index.ts', indexTs],
    ['examples/watch.ts', exampleWatch],
    ['README.md', readme]
  ];

  const files: string[] = [];
  for (const [relativePath, content] of filesToWrite) {
    const absolutePath = join(targetDir, relativePath);
    if (typeof content === 'string') {
      await safeWrite(absolutePath, content, force);
    } else {
      await writeJson(absolutePath, content);
    }
    files.push(relativePath);
  }

  return { targetDir, files };
}
