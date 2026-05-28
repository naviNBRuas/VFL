import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

import { describe, expect, it } from 'vitest';

describe('npm package smoke test', () => {
  it('packs, installs, and executes the published package', () => {
    const repoDir = process.cwd();
    const packOutput = execFileSync('npm', ['pack', '--json', '--silent'], {
      cwd: repoDir,
      encoding: 'utf8'
    });
    const parsed = JSON.parse(packOutput) as Array<{ filename: string }>;
    const tarball = parsed[0]?.filename;
    if (!tarball) {
      throw new Error('npm pack did not return a tarball filename');
    }

    const tempDir = mkdtempSync(join(tmpdir(), 'vfl-smoke-'));
    try {
      execFileSync('npm', ['init', '-y', '--silent'], { cwd: tempDir, stdio: 'ignore' });
      execFileSync('npm', ['install', '--silent', join(repoDir, tarball)], {
        cwd: tempDir,
        stdio: 'ignore'
      });

      const script = `
        const vfl = require('very-fun-listener');
        if (typeof vfl.fromInterval !== 'function') throw new Error('fromInterval missing');
        if (typeof vfl.watchPath !== 'function') throw new Error('watchPath missing');
        if (typeof vfl.createVflScaffold !== 'function') throw new Error('createVflScaffold missing');
        const bin = require('node:child_process').execFileSync('node', ['node_modules/very-fun-listener/dist/cli.js', '--help'], { encoding: 'utf8' });
        if (!bin.includes('Very Fun Listener')) throw new Error('CLI help output missing');
        console.log('smoke-ok');
      `;

      const result = execFileSync('node', ['-e', script], {
        cwd: tempDir,
        encoding: 'utf8'
      });

      expect(result).toContain('smoke-ok');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
      rmSync(join(repoDir, tarball), { force: true });
    }
  });
});