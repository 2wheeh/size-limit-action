import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { PackageManager, Runner } from '../src/core/index.js';
import type { Logger, Workspace } from '../src/core/index.js';
import { createSanitizedChildEnv, scrubTokenInputEnv } from '../src/internal/env.js';
import * as PackageJson from '../src/internal/packageJson.js';
import { parseCliArgs, parseSizeLimitOutput } from '../src/internal/sizeLimit.js';

const tempDirs: string[] = [];

async function makeTempRepo(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sla-runner-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

const packageManagerCases = [
  {
    label: 'pnpm',
    name: 'pnpm',
    version: '10.34.9',
    lockfile: 'pnpm-lock.yaml',
    lockedInstall: 'pnpm install --frozen-lockfile',
    unlockedInstall: 'pnpm install --no-frozen-lockfile',
    execPrefix: ['--silent', 'exec'],
  },
  {
    label: 'npm',
    name: 'npm',
    version: '11.0.0',
    lockfile: 'package-lock.json',
    lockedInstall: 'npm ci',
    unlockedInstall: 'npm install',
    execPrefix: ['exec', '--no', '--'],
  },
  {
    label: 'Yarn Classic',
    name: 'yarn',
    yarnVariant: 'classic',
    version: '1.22.22',
    lockfile: 'yarn.lock',
    lockedInstall: 'yarn install --frozen-lockfile',
    unlockedInstall: 'yarn install',
    execPrefix: ['--silent'],
  },
  {
    label: 'Yarn Berry',
    name: 'yarn',
    yarnVariant: 'berry',
    version: '4.5.0',
    lockfile: 'yarn.lock',
    lockedInstall: 'yarn install --immutable',
    unlockedInstall: 'yarn install --no-immutable',
    execPrefix: ['exec'],
  },
  {
    label: 'Bun',
    name: 'bun',
    version: '1.3.9',
    lockfile: 'bun.lock',
    lockedInstall: 'bun install --frozen-lockfile',
    unlockedInstall: 'bun install',
    execPrefix: ['x', '--no-install'],
  },
] as const;

const isWin = process.platform === 'win32';
const shell = isWin ? 'cmd' : 'sh';
const shellArgs = isWin ? ['/d', '/s', '/c'] : ['-c'];
const success = { exitCode: 0, stdout: '', stderr: '' };

describe('Runner.prepare', () => {
  describe.each([
    { mode: 'auto-detection', preDetected: false },
    { mode: 'a pre-detected package manager', preDetected: true },
  ])('with $mode', ({ preDetected }) => {
    describe.each([
      { scenario: 'with a lockfile', hasLockfile: true },
      { scenario: 'without a lockfile', hasLockfile: false },
    ])('$scenario', ({ hasLockfile }) => {
      it.each(packageManagerCases)('runs $label install and build', async (entry) => {
        const { name, version, lockfile, lockedInstall, unlockedInstall } = entry;
        const dir = await makeTempRepo();
        await writeFile(
          path.join(dir, 'package.json'),
          JSON.stringify({
            packageManager: preDetected ? 'pnpm@10.34.9' : `${name}@${version}`,
            scripts: { build: 'bundle' },
          }),
        );
        if (hasLockfile) await writeFile(path.join(dir, lockfile), '');
        const packageManager: PackageManager.Detected | undefined = preDetected
          ? {
              name,
              hasLockfile,
              source: 'input',
              yarnVariant: 'yarnVariant' in entry ? entry.yarnVariant : undefined,
            }
          : undefined;
        const exec = vi.fn<Runner.ExecFn>().mockResolvedValue(success);
        await Runner.prepare(dir, { installScript: 'auto', buildScript: '', packageManager, exec });

        const execOptions = { cwd: dir, env: createSanitizedChildEnv(), ignoreReturnCode: true };
        expect(exec).toHaveBeenCalledTimes(2);
        expect(exec).toHaveBeenNthCalledWith(
          1,
          shell,
          [...shellArgs, hasLockfile ? lockedInstall : unlockedInstall],
          execOptions,
        );
        expect(exec).toHaveBeenNthCalledWith(
          2,
          shell,
          [...shellArgs, `${name} run build`],
          execOptions,
        );
      });
    });
  });

  it('skips automatic build when the root has no build script', async () => {
    const dir = await makeTempRepo();
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'test' } }));
    const exec = vi.fn<Runner.ExecFn>().mockResolvedValue(success);
    await Runner.prepare(dir, { installScript: '', buildScript: 'auto', exec });
    expect(exec).toHaveBeenCalledExactlyOnceWith(
      shell,
      [...shellArgs, 'npm install'],
      expect.objectContaining({ cwd: dir }),
    );
  });

  it('runs custom scripts without detecting a package manager', async () => {
    const dir = await makeTempRepo();
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ packageManager: 'invalid' }));
    const logger = { info: vi.fn(), warning: vi.fn(), debug: vi.fn() } satisfies Logger;
    const exec = vi.fn<Runner.ExecFn>().mockResolvedValue(success);
    await Runner.prepare(dir, {
      installScript: '  ./custom-install.sh ',
      buildScript: './custom-build.sh --flag',
      exec,
      logger,
    });
    expect(exec.mock.calls.map(([, args]) => args)).toEqual([
      [...shellArgs, './custom-install.sh'],
      [...shellArgs, './custom-build.sh --flag'],
    ]);
    expect(logger.warning).not.toHaveBeenCalled();
  });

  it('skips install and build when the inputs are false', async () => {
    const dir = await makeTempRepo();
    await writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({ scripts: { build: 'bundle' } }),
    );
    const exec = vi.fn<Runner.ExecFn>();
    await Runner.prepare(dir, { installScript: ' false ', buildScript: 'FALSE', exec });
    expect(exec).not.toHaveBeenCalled();
  });

  it('reuses detection for build after install updates the manifest', async () => {
    const dir = await makeTempRepo();
    const manifest = path.join(dir, 'package.json');
    await writeFile(
      manifest,
      JSON.stringify({ packageManager: 'yarn@4.5.0', scripts: { build: 'bundle' } }),
    );
    const exec = vi
      .fn<Runner.ExecFn>()
      .mockImplementationOnce(async () => {
        await writeFile(
          manifest,
          JSON.stringify({ packageManager: 'bun@1.3.9', scripts: { build: 'bundle' } }),
        );
        return success;
      })
      .mockResolvedValue(success);
    await Runner.prepare(dir, { installScript: 'auto', buildScript: 'auto', exec });
    expect(exec.mock.calls.map(([, args]) => args)).toEqual([
      [...shellArgs, 'yarn install --no-immutable'],
      [...shellArgs, 'yarn run build'],
    ]);
  });

  it('reports the install command, exit code, and stderr and stops before build', async () => {
    const dir = await makeTempRepo();
    const exec = vi
      .fn<Runner.ExecFn>()
      .mockResolvedValue({ exitCode: 7, stdout: 'fallback', stderr: 'install failed\n' });
    await expect(
      Runner.prepare(dir, { installScript: 'auto', buildScript: './build.sh', exec }),
    ).rejects.toThrow('Command "npm install" failed with exit code 7:\ninstall failed');
    expect(exec).toHaveBeenCalledTimes(1);
  });

  it('reports build failure with stdout when stderr is empty', async () => {
    const dir = await makeTempRepo();
    const exec = vi
      .fn<Runner.ExecFn>()
      .mockResolvedValue({ exitCode: 2, stdout: 'build failed\n', stderr: '' });
    await expect(
      Runner.prepare(dir, { installScript: 'false', buildScript: './build.sh', exec }),
    ).rejects.toThrow('Command "./build.sh" failed with exit code 2:\nbuild failed');
  });
});

async function makePackage(
  root: string,
  name: string,
  packageManager?: string,
): Promise<Workspace.Package> {
  const relativePath = `packages/${name}`;
  const dir = path.join(root, relativePath);
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, 'package.json'),
    JSON.stringify({ name, packageManager, 'size-limit': [] }),
  );
  return { key: name, displayName: name, relativePath, dir, configFile: 'package.json' };
}

describe('Runner.measure', () => {
  it.each(packageManagerCases)(
    'falls back to the child package declaration for $label when the root has no manager metadata',
    async ({ name, version, execPrefix }) => {
      const root = await makeTempRepo();
      await writeFile(
        path.join(root, 'package.json'),
        JSON.stringify({ workspaces: ['packages/*'] }),
      );
      const pkg = await makePackage(root, 'bundle', `${name}@${version}`);
      const entries = [{ name: 'index', passed: true, size: 1024 }];
      const exec = vi
        .fn<Runner.ExecFn>()
        .mockResolvedValue({ ...success, stdout: JSON.stringify(entries) });
      vi.stubEnv('INPUT_GITHUB-TOKEN', 'test-token');
      vi.stubEnv('INPUT_GITHUB_TOKEN', 'test-token');
      vi.stubEnv('SLA_TEST_ENV', 'preserved');

      expect(
        await Runner.measure([pkg], {
          exec,
          extraArgs: ['--json', '--config', '.size-limit custom.json', '--json'],
        }),
      ).toEqual([
        { key: 'bundle', displayName: 'bundle', relativePath: 'packages/bundle', entries },
      ]);
      expect(exec).toHaveBeenCalledExactlyOnceWith(
        name,
        [...execPrefix, 'size-limit', '--json', '--config', '.size-limit custom.json'],
        {
          cwd: pkg.dir,
          env: expect.objectContaining({ SLA_TEST_ENV: 'preserved' }),
          silent: true,
          ignoreReturnCode: true,
        },
      );
      const env = exec.mock.calls[0]?.[2]?.env;
      expect(env).not.toHaveProperty('INPUT_GITHUB-TOKEN');
      expect(env).not.toHaveProperty('INPUT_GITHUB_TOKEN');
    },
  );

  it.each([
    {
      name: 'yarn',
      lockfile: 'yarn.lock',
      contents: '__metadata:\n  version: 8\n',
      execPrefix: ['exec'],
    },
    {
      name: 'pnpm',
      lockfile: 'pnpm-lock.yaml',
      contents: "lockfileVersion: '9.0'\n",
      execPrefix: ['--silent', 'exec'],
    },
  ])('inherits $lockfile and detects the workspace root once', async (entry) => {
    const root = await makeTempRepo();
    await writeFile(path.join(root, entry.lockfile), entry.contents);
    const packages = await Promise.all([makePackage(root, 'alpha'), makePackage(root, 'beta')]);
    const detect = vi.spyOn(PackageManager, 'detect');
    const exec = vi.fn<Runner.ExecFn>().mockResolvedValue({ ...success, stdout: '[]' });

    await Runner.measure(packages, { exec });

    expect(
      exec.mock.calls.map(([command, args, options]) => [command, args, options?.cwd]),
    ).toEqual(
      packages.map(({ dir }) => [entry.name, [...entry.execPrefix, 'size-limit', '--json'], dir]),
    );
    expect(detect).toHaveBeenCalledExactlyOnceWith(root, {
      logger: undefined,
      plugins: undefined,
    });
  });

  it.each([
    { mode: 'auto-detection', preDetected: false },
    { mode: 'a pre-detected package manager', preDetected: true },
  ])(
    'uses the root Yarn Berry binary when the child has no dependency with $mode',
    async ({ preDetected }) => {
      const root = await makeTempRepo();
      const devDependencies = { 'size-limit': '^11.0.0' };
      await Promise.all([
        writeFile(path.join(root, 'yarn.lock'), '__metadata:\n  version: 8\n'),
        writeFile(
          path.join(root, 'package.json'),
          JSON.stringify({
            workspaces: ['packages/*'],
            devDependencies,
            optionalDependencies: false,
          }),
        ),
      ]);
      const [alpha, beta] = await Promise.all([
        makePackage(root, 'alpha'),
        makePackage(root, 'beta'),
      ]);
      await writeFile(
        path.join(beta.dir, 'package.json'),
        JSON.stringify({ name: 'beta', 'size-limit': [], devDependencies, dependencies: [] }),
      );
      const packageManager = preDetected ? await PackageManager.detect(root) : undefined;
      const readPackageJson = vi.spyOn(PackageJson, 'readPackageJson');
      const exec = vi.fn<Runner.ExecFn>().mockResolvedValue({ ...success, stdout: '[]' });

      await Runner.measure([alpha, beta], { exec, packageManager });

      expect(
        exec.mock.calls.map(([command, args, options]) => [command, args, options?.cwd]),
      ).toEqual([
        ['yarn', ['run', '--top-level', '--binaries-only', 'size-limit', '--json'], alpha.dir],
        ['yarn', ['exec', 'size-limit', '--json'], beta.dir],
      ]);
      if (preDetected) {
        expect(readPackageJson.mock.calls.filter(([dir]) => dir === root)).toEqual([[root]]);
      }
    },
  );

  it('uses the supplied package manager for every package', async () => {
    const root = await makeTempRepo();
    const packages = await Promise.all([
      makePackage(root, 'web', 'pnpm@10.34.9'),
      makePackage(root, 'api', 'npm@11.0.0'),
    ]);
    const exec = vi.fn<Runner.ExecFn>().mockResolvedValue({ ...success, stdout: '[]' });
    const results = await Runner.measure(packages, {
      exec,
      packageManager: { name: 'yarn', yarnVariant: 'berry', source: 'input', hasLockfile: false },
    });

    expect(results.map(({ key }) => key)).toEqual(['web', 'api']);
    expect(
      exec.mock.calls.map(([command, args, options]) => [command, args, options?.cwd]),
    ).toEqual(packages.map(({ dir }) => ['yarn', ['exec', 'size-limit', '--json'], dir]));
  });

  it('reports the package, exit code, and stderr when measurement output is invalid', async () => {
    const pkg = await makePackage(await makeTempRepo(), 'bundle');
    const exec = vi
      .fn<Runner.ExecFn>()
      .mockResolvedValue({ exitCode: 3, stdout: '', stderr: 'binary missing\n' });
    await expect(Runner.measure([pkg], { exec })).rejects.toThrow(
      'Failed to measure package "bundle" (packages/bundle, exit 3): size-limit produced empty output.\nstderr:\nbinary missing',
    );
  });

  it('reports the package when the measurement command cannot start', async () => {
    const pkg = await makePackage(await makeTempRepo(), 'bundle', 'bun@1.3.9');
    const cause = new Error('Unable to locate executable file: bun');
    const exec = vi.fn<Runner.ExecFn>().mockRejectedValue(cause);
    await expect(Runner.measure([pkg], { exec })).rejects.toMatchObject({
      message:
        'Failed to measure package "bundle" (packages/bundle): Unable to locate executable file: bun',
      cause,
    });
  });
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

    expect(await PackageJson.hasRootBuildScript(dir)).toBe(false);

    await writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({ scripts: { test: 'vp test' } }),
    );
    expect(await PackageJson.hasRootBuildScript(dir)).toBe(false);

    await writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({ scripts: { build: 'pnpm -r build' } }),
    );
    expect(await PackageJson.hasRootBuildScript(dir)).toBe(true);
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
