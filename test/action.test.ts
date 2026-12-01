import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import * as core from '@actions/core';
import * as github from '@actions/github';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import * as Action from '../src/action/index.js';
import { readInputs } from '../src/action/inputs.js';

vi.mock('@actions/core', async (importOriginal) => ({
  ...(await importOriginal<typeof core>()),
  group: async <T>(_name: string, fn: () => Promise<T>) => fn(),
  info: vi.fn<typeof core.info>(),
  setOutput: vi.fn<typeof core.setOutput>(),
  setFailed: vi.fn<typeof core.setFailed>(),
}));

const execFileAsync = promisify(execFile);
const originalContext = { eventName: github.context.eventName, payload: github.context.payload };
const packageManagerInput = 'INPUT_PACKAGE-MANAGER';

beforeEach(() => {
  for (const key of Object.keys(process.env)) {
    if (key.toUpperCase().startsWith('INPUT_')) vi.stubEnv(key, undefined);
  }
});

afterEach(() => {
  Object.assign(github.context, originalContext);
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('readInputs', () => {
  it.each([undefined, '', '  '])('defaults package-manager %j to auto', (raw) => {
    vi.stubEnv(packageManagerInput, raw);

    expect(readInputs().packageManager).toBe('auto');
  });

  it.each(['pnpm', 'npm', 'yarn', 'bun'])('accepts package-manager %s', (name) => {
    vi.stubEnv(packageManagerInput, name);

    expect(readInputs().packageManager).toBe(name);
  });

  it('normalizes casing and whitespace', () => {
    vi.stubEnv(packageManagerInput, '  YARN  ');

    expect(readInputs().packageManager).toBe('yarn');
  });

  it('rejects unsupported package managers', () => {
    vi.stubEnv(packageManagerInput, 'deno');

    expect(() => readInputs()).toThrow(
      'Invalid package-manager "deno". Expected one of: "auto", "pnpm", "bun", "yarn", "npm".',
    );
  });
});

const packageManagerShim = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs');
const path = require('node:path');

const bin = path.basename(process.argv[1]);
const args = process.argv.slice(2);
appendFileSync(process.env.SIZE_LIMIT_TEST_LOG, JSON.stringify({ bin, args, cwd: process.cwd() }) + '\\n');

if (args.includes('size-limit') && args.includes('--json')) {
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
  const size = Number(manifest.version.split('.')[2]);
  const { name, limit: sizeLimit } = manifest['size-limit'][0];
  const passed = size <= sizeLimit;
  console.log(JSON.stringify([{ name, size, sizeLimit, passed }]));
  process.exitCode = passed ? 0 : 1;
}
`;

type Invocation = { bin: string; args: string[]; cwd: string };

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

async function commit(cwd: string, message: string): Promise<string> {
  await git(cwd, 'add', '.');
  await git(
    cwd,
    '-c',
    'user.name=Test User',
    '-c',
    'user.email=test@example.com',
    'commit',
    '-m',
    message,
  );
  return git(cwd, 'rev-parse', 'HEAD');
}

async function writePackage(repo: string, name: string, size: number, limit = 250): Promise<void> {
  const dir = path.join(repo, 'packages', name);
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name,
      version: `1.0.${size}`,
      'size-limit': [{ name: 'bundle', path: 'dist/index.js', limit }],
    }),
  );
}

describe('Action.run', () => {
  let suiteDir: string;
  let binDir: string;
  let summaryPath: string;

  beforeAll(async () => {
    suiteDir = await mkdtemp(path.join(await realpath(os.tmpdir()), 'sla-action-test-'));
    binDir = path.join(suiteDir, 'bin');
    // The Actions summary helper caches its destination across calls in the same process.
    summaryPath = path.join(suiteDir, 'summary.md');
    await mkdir(binDir);
    await Promise.all(
      ['npm', 'pnpm', 'yarn', 'bun'].map(async (bin) => {
        const shimPath = path.join(binDir, bin);
        await writeFile(shimPath, packageManagerShim);
        await chmod(shimPath, 0o755);
      }),
    );
  });

  afterAll(async () => {
    if (suiteDir) await rm(suiteDir, { recursive: true, force: true });
  });

  async function createRepo(): Promise<string> {
    const fixtureDir = await mkdtemp(path.join(suiteDir, 'repo-'));
    const repo = path.join(fixtureDir, 'head');
    await mkdir(repo);

    for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE']) {
      vi.stubEnv(key, undefined);
    }
    vi.stubEnv('GIT_CONFIG_GLOBAL', os.devNull);
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
    await git(repo, 'init', '-b', 'main');
    return repo;
  }

  async function runAction(repo: string, baseSha: string) {
    const fixtureDir = path.dirname(repo);
    const logPath = path.join(fixtureDir, 'invocations.jsonl');
    vi.stubEnv('PATH', `${binDir}${path.delimiter}${process.env.PATH}`);
    vi.stubEnv('RUNNER_TEMP', fixtureDir);
    vi.stubEnv('SIZE_LIMIT_TEST_LOG', logPath);
    vi.stubEnv('GITHUB_STEP_SUMMARY', summaryPath);
    vi.stubEnv('INPUT_WORKING-DIRECTORY', repo);
    Object.assign(github.context, { eventName: 'push', payload: { before: baseSha } });
    await writeFile(summaryPath, '');

    await Action.run();

    const outputs = Object.fromEntries(vi.mocked(core.setOutput).mock.calls);
    const report: unknown = JSON.parse(outputs['report-json']);
    const summary = await readFile(summaryPath, 'utf8');
    const log = await readFile(logPath, 'utf8');
    const calls: Invocation[] = log
      .trimEnd()
      .split('\n')
      .map((line) => JSON.parse(line));
    const invocations = calls.map(({ cwd, ...call }) => ({
      ...call,
      cwd: path.relative(fixtureDir, cwd).replace(/^size-limit-base-[^/]+/, 'base'),
    }));
    return { outputs, report, summary, invocations };
  }

  it('measures and reports multiple Yarn Berry workspace packages', async () => {
    const repo = await createRepo();
    await writeFile(
      path.join(repo, 'package.json'),
      JSON.stringify({ private: true, workspaces: ['packages/*'] }),
    );
    await writeFile(path.join(repo, 'yarn.lock'), '__metadata:\n  version: 8\n');
    await writePackage(repo, 'alpha', 100);
    await writePackage(repo, 'beta', 200);
    const baseSha = await commit(repo, 'Yarn base');
    await writePackage(repo, 'alpha', 125);
    await writePackage(repo, 'beta', 190);
    await commit(repo, 'Change workspace bundles');

    const { outputs, report, summary, invocations } = await runAction(repo, baseSha);

    expect(invocations).toEqual([
      { bin: 'yarn', args: ['install', '--immutable'], cwd: 'head' },
      { bin: 'yarn', args: ['exec', 'size-limit', '--json'], cwd: 'head/packages/alpha' },
      { bin: 'yarn', args: ['exec', 'size-limit', '--json'], cwd: 'head/packages/beta' },
      { bin: 'yarn', args: ['install', '--immutable'], cwd: 'base' },
      { bin: 'yarn', args: ['exec', 'size-limit', '--json'], cwd: 'base/packages/alpha' },
      { bin: 'yarn', args: ['exec', 'size-limit', '--json'], cwd: 'base/packages/beta' },
    ]);
    expect(outputs).toEqual({
      passed: 'true',
      'has-changes': 'true',
      'report-json': expect.any(String),
      'pr-comment-id': '',
    });
    expect(report).toMatchObject({
      baseRef: baseSha,
      hasBase: true,
      passed: true,
      hasChanges: true,
      totalEntries: 2,
      totalBaseSize: 300,
      totalHeadSize: 315,
      totalDeltaBytes: 15,
      packages: [
        { displayName: 'alpha', entries: [{ baseSize: 100, headSize: 125, deltaBytes: 25 }] },
        { displayName: 'beta', entries: [{ baseSize: 200, headSize: 190, deltaBytes: -10 }] },
      ],
    });
    expect(summary).toContain('## 📦 Size Limit Report');
    expect(summary).toContain(
      `All 2 entries within limit · Total size: **315 B** · Diff: **+15 B** vs \`${baseSha.slice(0, 12)}\``,
    );
    expect(summary).toContain('### `alpha`\n| Entry | Size |');
    expect(summary).toContain('### `beta`\n| Entry | Size |');
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it.each(['false', 'true'])(
    'uses pnpm on HEAD and npm on BASE with skip-head-setup %s',
    async (skipHeadSetup) => {
      const repo = await createRepo();
      const rootManifest = { private: true, scripts: { build: 'node build.js' } };
      await writeFile(
        path.join(repo, 'package.json'),
        JSON.stringify({ ...rootManifest, workspaces: ['packages/*'] }),
      );
      await writeFile(path.join(repo, 'package-lock.json'), '{"lockfileVersion":3}');
      await writePackage(repo, 'app', 100, 120);
      const baseSha = await commit(repo, 'npm base');

      await rm(path.join(repo, 'package-lock.json'));
      await writeFile(path.join(repo, 'package.json'), JSON.stringify(rootManifest));
      await writeFile(path.join(repo, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
      await writeFile(path.join(repo, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
      await writePackage(repo, 'app', 125, 120);
      await commit(repo, 'Migrate to pnpm');
      vi.stubEnv(packageManagerInput, 'auto');
      vi.stubEnv('INPUT_SKIP-HEAD-SETUP', skipHeadSetup);

      const { outputs, report, invocations } = await runAction(repo, baseSha);

      const headSetup = [
        { bin: 'pnpm', args: ['install', '--frozen-lockfile'], cwd: 'head' },
        { bin: 'pnpm', args: ['run', 'build'], cwd: 'head' },
      ];
      expect(invocations).toEqual([
        ...(skipHeadSetup === 'true' ? [] : headSetup),
        {
          bin: 'pnpm',
          args: ['--silent', 'exec', 'size-limit', '--json'],
          cwd: 'head/packages/app',
        },
        { bin: 'npm', args: ['ci'], cwd: 'base' },
        { bin: 'npm', args: ['run', 'build'], cwd: 'base' },
        {
          bin: 'npm',
          args: ['exec', '--no', '--', 'size-limit', '--json'],
          cwd: 'base/packages/app',
        },
      ]);
      expect(core.info).toHaveBeenCalledWith(
        'Using package manager on HEAD: pnpm (source: lockfile)',
      );
      expect(core.info).toHaveBeenCalledWith(
        `Using package manager on BASE (${baseSha.slice(0, 12)}): npm (source: lockfile)`,
      );
      expect(outputs).toMatchObject({
        passed: 'false',
        'has-changes': 'true',
        'pr-comment-id': '',
      });
      expect(report).toMatchObject({
        baseRef: baseSha,
        hasBase: true,
        passed: false,
        hasChanges: true,
        totalEntries: 1,
        failedEntries: 1,
        totalBaseSize: 100,
        totalHeadSize: 125,
        totalDeltaBytes: 25,
        packages: [
          {
            displayName: 'app',
            relativePath: 'packages/app',
            entries: [
              {
                name: 'bundle',
                baseSize: 100,
                headSize: 125,
                deltaBytes: 25,
                sizeLimit: 120,
                passed: false,
              },
            ],
          },
        ],
      });
      expect(core.setFailed).toHaveBeenCalledExactlyOnceWith(
        'Size limit exceeded in 1 of 1 entry.',
      );
    },
  );

  it('overrides package manager detection and workspace preference on both revisions', async () => {
    const repo = await createRepo();
    await writeFile(
      path.join(repo, 'package.json'),
      JSON.stringify({
        private: true,
        packageManager: 'pnpm@10.34.9',
        workspaces: ['packages/*'],
        scripts: { build: 'node build.js' },
      }),
    );
    await writeFile(path.join(repo, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
    await writeFile(path.join(repo, 'pnpm-workspace.yaml'), 'packages:\n  - other/*\n');
    await writePackage(repo, 'app', 90);
    const baseSha = await commit(repo, 'Workspace base');
    await writePackage(repo, 'app', 100);
    await commit(repo, 'Change workspace bundle');
    vi.stubEnv(packageManagerInput, 'bun');

    const { invocations } = await runAction(repo, baseSha);

    expect(invocations).toEqual([
      { bin: 'bun', args: ['install'], cwd: 'head' },
      { bin: 'bun', args: ['run', 'build'], cwd: 'head' },
      { bin: 'bun', args: ['x', '--no-install', 'size-limit', '--json'], cwd: 'head/packages/app' },
      { bin: 'bun', args: ['install'], cwd: 'base' },
      { bin: 'bun', args: ['run', 'build'], cwd: 'base' },
      { bin: 'bun', args: ['x', '--no-install', 'size-limit', '--json'], cwd: 'base/packages/app' },
    ]);
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it('preserves child package manager detection when the root only resolves to default', async () => {
    const repo = await createRepo();
    await writeFile(
      path.join(repo, 'package.json'),
      JSON.stringify({ private: true, workspaces: ['packages/*'] }),
    );
    await writePackage(repo, 'app', 100);
    await writeFile(
      path.join(repo, 'packages/app/package.json'),
      JSON.stringify({
        name: 'app',
        version: '1.0.100',
        packageManager: 'yarn@4.5.0',
        'size-limit': [{ name: 'bundle', path: 'dist/index.js', limit: 250 }],
      }),
    );
    const baseSha = await commit(repo, 'Default root with yarn child');

    await writeFile(
      path.join(repo, 'packages/app/package.json'),
      JSON.stringify({
        name: 'app',
        version: '1.0.110',
        packageManager: 'yarn@4.5.0',
        'size-limit': [{ name: 'bundle', path: 'dist/index.js', limit: 250 }],
      }),
    );
    await commit(repo, 'Bump yarn child');
    vi.stubEnv('INPUT_SKIP-HEAD-SETUP', 'true');

    const { invocations } = await runAction(repo, baseSha);

    expect(invocations).toEqual([
      { bin: 'yarn', args: ['exec', 'size-limit', '--json'], cwd: 'head/packages/app' },
      { bin: 'npm', args: ['install'], cwd: 'base' },
      { bin: 'yarn', args: ['exec', 'size-limit', '--json'], cwd: 'base/packages/app' },
    ]);
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it('preserves Yarn Berry manifest version under package-manager override and resolves root size-limit binary', async () => {
    const repo = await createRepo();
    await writeFile(
      path.join(repo, 'package.json'),
      JSON.stringify({
        private: true,
        packageManager: 'yarn@4.5.0',
        workspaces: ['packages/*'],
        devDependencies: { 'size-limit': '^11.0.0' },
      }),
    );
    await writePackage(repo, 'alpha', 100);
    await mkdir(path.join(repo, 'packages/beta'), { recursive: true });
    await writeFile(
      path.join(repo, 'packages/beta/package.json'),
      JSON.stringify({
        name: 'beta',
        version: '1.0.200',
        devDependencies: { 'size-limit': '^11.0.0' },
        'size-limit': [{ name: 'bundle', path: 'dist/index.js', limit: 250 }],
      }),
    );
    const baseSha = await commit(repo, 'Yarn Berry root without lockfile');

    await writePackage(repo, 'alpha', 110);
    await commit(repo, 'Bump alpha bundle');
    vi.stubEnv(packageManagerInput, 'yarn');

    const { invocations } = await runAction(repo, baseSha);

    expect(invocations).toEqual([
      { bin: 'yarn', args: ['install', '--no-immutable'], cwd: 'head' },
      {
        bin: 'yarn',
        args: ['run', '--top-level', '--binaries-only', 'size-limit', '--json'],
        cwd: 'head/packages/alpha',
      },
      { bin: 'yarn', args: ['exec', 'size-limit', '--json'], cwd: 'head/packages/beta' },
      { bin: 'yarn', args: ['install', '--no-immutable'], cwd: 'base' },
      {
        bin: 'yarn',
        args: ['run', '--top-level', '--binaries-only', 'size-limit', '--json'],
        cwd: 'base/packages/alpha',
      },
      { bin: 'yarn', args: ['exec', 'size-limit', '--json'], cwd: 'base/packages/beta' },
    ]);
    expect(core.setFailed).not.toHaveBeenCalled();
  });
});
