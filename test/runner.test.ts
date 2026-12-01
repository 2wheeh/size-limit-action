import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { Runner } from '../src/core/index.js';
import { createSanitizedChildEnv, scrubTokenInputEnv } from '../src/internal/env.js';
import { hasRootBuildScript } from '../src/internal/packageJson.js';
import { parseCliArgs, parseSizeLimitOutput } from '../src/internal/sizeLimit.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('parseCliArgs', () => {
  it('parses whitespace-separated and quoted arguments', () => {
    expect(parseCliArgs('')).toEqual([]);
    expect(parseCliArgs('  --hide-passed   --config ".size-limit custom.json" ')).toEqual([
      '--hide-passed',
      '--config',
      '.size-limit custom.json',
    ]);
    expect(parseCliArgs("--foo 'bar baz' qux\\ quux")).toEqual(['--foo', 'bar baz', 'qux quux']);
  });

  it('throws on unterminated quotes', () => {
    expect(() => parseCliArgs('--config "unterminated')).toThrow(/Unterminated quote/);
  });
});

describe('parseSizeLimitOutput', () => {
  it('parses standard passing and failing size-limit JSON arrays', () => {
    const raw = JSON.stringify([
      { name: 'index', passed: true, size: 12400, sizeLimit: 15000 },
      { name: 'actions', passed: false, size: 5200, sizeLimit: 5000 },
      { name: 'unlimited', size: 1024 },
    ]);

    expect(parseSizeLimitOutput(raw)).toEqual([
      { name: 'index', passed: true, size: 12400, sizeLimit: 15000 },
      { name: 'actions', passed: false, size: 5200, sizeLimit: 5000 },
      { name: 'unlimited', size: 1024 },
    ]);
  });

  it('parses time metrics when present', () => {
    const raw = JSON.stringify([
      { name: 'app', passed: true, size: 42000, running: 0.12, loading: 0.85 },
    ]);

    expect(parseSizeLimitOutput(raw)).toEqual([
      { name: 'app', passed: true, size: 42000, running: 0.12, loading: 0.85 },
    ]);
  });

  it('recovers trailing JSON array when stdout contains leading log noise', () => {
    const noisy = [
      'WARN  Ignoring something in workspace',
      'Bundling dist/index.js...',
      '[{"name":"index","passed":true,"size":3200,"sizeLimit":4000}]',
    ].join('\n');

    expect(parseSizeLimitOutput(noisy)).toEqual([
      { name: 'index', passed: true, size: 3200, sizeLimit: 4000 },
    ]);
  });

  it('throws a clear error when size-limit emits an error JSON object', () => {
    const raw = JSON.stringify({ error: 'SizeLimitError: Can not find config' });
    expect(() => parseSizeLimitOutput(raw)).toThrow(/size-limit reported an error/);
    expect(() => parseSizeLimitOutput(raw)).toThrow(/Can not find config/);
  });

  it('allows non-zero exit code when at least one entry failed its budget', () => {
    const raw = JSON.stringify([
      { name: 'index', passed: true, size: 1000, sizeLimit: 2000 },
      { name: 'actions', passed: false, size: 5200, sizeLimit: 5000 },
    ]);

    expect(parseSizeLimitOutput(raw, 1)).toEqual([
      { name: 'index', passed: true, size: 1000, sizeLimit: 2000 },
      { name: 'actions', passed: false, size: 5200, sizeLimit: 5000 },
    ]);
  });

  it('throws when size-limit exits non-zero without a budget failure (e.g. missing bundle files)', () => {
    const missingFilesOutput = JSON.stringify([
      { name: 'dist/*.js', passed: true, size: 0, sizeLimit: 5000 },
    ]);

    expect(() => parseSizeLimitOutput(missingFilesOutput, 1)).toThrow(
      /exited with code 1 without any exceeded budget/,
    );
  });

  it('throws when output is empty or non-JSON', () => {
    expect(() => parseSizeLimitOutput('   ')).toThrow(/empty output/);
    expect(() => parseSizeLimitOutput('not json at all')).toThrow(/Failed to parse/);
  });
});

describe('hasRootBuildScript', () => {
  it('returns true only when package.json defines a non-empty scripts.build', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sla-runner-test-'));
    tempDirs.push(dir);

    expect(await hasRootBuildScript(dir)).toBe(false);

    await writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({ scripts: { test: 'vp test' } }),
    );
    expect(await hasRootBuildScript(dir)).toBe(false);

    await writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({ scripts: { build: 'pnpm -r build' } }),
    );
    expect(await hasRootBuildScript(dir)).toBe(true);
  });
});

describe('child process token isolation', () => {
  it('strips INPUT_GITHUB-TOKEN from sanitized child env and process env scrubbing', () => {
    const rawEnv: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      'INPUT_GITHUB-TOKEN': 'ghp_secret_pat',
      INPUT_GITHUB_TOKEN: 'ghp_secret_pat_2',
      'INPUT_COMMENT-ID': 'default',
    };

    const childEnv = createSanitizedChildEnv(rawEnv);
    expect(childEnv['INPUT_GITHUB-TOKEN']).toBeUndefined();
    expect(childEnv.INPUT_GITHUB_TOKEN).toBeUndefined();
    expect(childEnv.PATH).toBe('/usr/bin');
    expect(childEnv['INPUT_COMMENT-ID']).toBe('default');

    scrubTokenInputEnv(rawEnv);
    expect(rawEnv['INPUT_GITHUB-TOKEN']).toBeUndefined();
    expect(rawEnv.INPUT_GITHUB_TOKEN).toBeUndefined();
    expect(rawEnv['INPUT_COMMENT-ID']).toBe('default');
  });

  it('does not leak INPUT_GITHUB-TOKEN to shell scripts executed by Runner.prepare', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sla-env-test-'));
    tempDirs.push(dir);
    const outFile = path.join(dir, 'leaked.txt');

    const prevToken = process.env['INPUT_GITHUB-TOKEN'];
    process.env['INPUT_GITHUB-TOKEN'] = 'ghp_should_not_leak';
    try {
      await Runner.prepare(dir, {
        installScript: `node -e "require('node:fs').writeFileSync('leaked.txt', process.env['INPUT_GITHUB-TOKEN'] ?? 'REDACTED')"`,
        buildScript: 'false',
      });
    } finally {
      if (prevToken === undefined) {
        delete process.env['INPUT_GITHUB-TOKEN'];
      } else {
        process.env['INPUT_GITHUB-TOKEN'] = prevToken;
      }
    }

    expect(await readFile(outFile, 'utf8')).toBe('REDACTED');
  });
});
