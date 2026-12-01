import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { PackageManager, Runner, Workspace } from '../src/core/index.js';
import { definePlugin, type AnyPackageManagerPlugin } from '../src/internal/plugin.js';
import { BUILTIN_PLUGINS } from '../src/plugins/index.js';

const configFile = 'deno.workspace';
const denoPlugin = definePlugin<'deno', { versionLabel: string }>({
  name: 'deno',
  lockfiles: ['deno.lock'],
  configFiles: [configFile],
  ignoreGlobs: ['**/private/**'],
  resolveMetadata({ hasLockfile, versionHint }) {
    return { versionLabel: versionHint ?? (hasLockfile ? 'locked' : 'unlocked') };
  },
  async readWorkspacePatterns(rootDir) {
    const pattern = await readFile(path.join(rootDir, configFile), 'utf8').catch(() => undefined);
    return pattern === undefined ? undefined : [pattern.trim()];
  },
  format(pm) {
    return `${pm.name} (${pm.versionLabel ?? 'unknown version'})`;
  },
  resolveInstallCommand(pm) {
    return pm.hasLockfile ? 'deno install --frozen' : 'deno install';
  },
  resolveBuildCommand() {
    return 'deno task compile';
  },
  resolveSizeLimitCommand(_pm, sizeLimitArgs) {
    return { command: 'deno', args: ['task', ...sizeLimitArgs] };
  },
});

const plugins = [
  ...BUILTIN_PLUGINS,
  denoPlugin,
] as const satisfies readonly AnyPackageManagerPlugin[];
const tempDirs: string[] = [];

async function makeRepo(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sla-plugins-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe('package manager plugins', () => {
  it('derives both public package manager schemas from the built-in registry', () => {
    const names = BUILTIN_PLUGINS.map((plugin) => plugin.name);
    expect(PackageManager.NameSchema.options).toEqual(names);
    expect(PackageManager.InputSchema.options).toEqual(['auto', ...names]);
  });

  it('uses registry order when multiple package managers match config files', async () => {
    const root = await makeRepo();
    await writeFile(path.join(root, 'bunfig.toml'), '');
    await writeFile(path.join(root, '.yarnrc.yml'), '');

    expect(await PackageManager.detect(root)).toEqual({
      name: 'bun',
      source: 'config',
      hasLockfile: false,
    });
  });

  it('matches an injected plugin by config, explicit input, and manifest name', async () => {
    const root = await makeRepo();
    await writeFile(path.join(root, configFile), 'apps/*');

    expect(await PackageManager.detect(root, { plugins })).toEqual({
      name: 'deno',
      source: 'config',
      hasLockfile: false,
      versionLabel: 'unlocked',
    });
    expect(await PackageManager.detect(root, { packageManager: 'DENO', plugins })).toMatchObject({
      name: 'deno',
      source: 'input',
    });
    await expect(PackageManager.detect(root, { packageManager: 'deno' })).rejects.toThrow(
      'No package manager plugin registered for "deno".',
    );

    await writeFile(
      path.join(root, 'package.json'),
      JSON.stringify({ packageManager: 'deno@2.5.0' }),
    );
    const pm = await PackageManager.detect(root, { plugins });
    expect(pm).toMatchObject({ name: 'deno', source: 'packageManager', versionLabel: '2.5.0' });
    expect(PackageManager.format(pm, { plugins })).toBe('deno (2.5.0)');
  });

  it('uses an injected plugin for workspace discovery, setup, and measurement', async () => {
    const root = await makeRepo();
    const publicPackage = path.join(root, 'apps', 'web');
    await writeFile(
      path.join(root, 'package.json'),
      JSON.stringify({
        scripts: { build: 'bundle' },
        workspaces: ['packages/*'],
        devDependencies: { 'size-limit': '^11.0.0' },
      }),
    );
    await writeFile(path.join(root, 'deno.lock'), '');
    await writeFile(path.join(root, configFile), 'apps/*');
    for (const dir of [
      publicPackage,
      path.join(root, 'apps', 'private'),
      path.join(root, 'packages', 'fallback'),
    ]) {
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, '.size-limit.json'), '[]');
    }

    const pm = await PackageManager.detect(root, { plugins });
    expect(pm).toEqual({
      name: 'deno',
      source: 'lockfile',
      hasLockfile: true,
      versionLabel: 'locked',
    });

    const packages = await Workspace.discover(root, { plugins, preferredPackageManager: pm.name });
    expect(packages.map((pkg) => pkg.relativePath)).toEqual(['apps/web']);
    expect(await Workspace.discover(root, { plugins })).toEqual(packages);

    const prepareExec = vi
      .fn<Runner.ExecFn>()
      .mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' });
    await Runner.prepare(root, {
      plugins,
      installScript: 'auto',
      buildScript: 'auto',
      exec: prepareExec,
    });
    expect(prepareExec.mock.calls.map(([, args, options]) => [args?.at(-1), options?.cwd])).toEqual(
      [
        ['deno install --frozen', root],
        ['deno task compile', root],
      ],
    );

    const entries = [{ name: 'app', size: 42, passed: true }];
    const measureExec = vi
      .fn<Runner.ExecFn>()
      .mockResolvedValue({ exitCode: 0, stdout: JSON.stringify(entries), stderr: '' });
    const resolveSizeLimitCommand = vi.spyOn(denoPlugin, 'resolveSizeLimitCommand');
    const results = await Runner.measure(packages, {
      plugins,
      extraArgs: ['--json', '--config', '.size-limit.json'],
      exec: measureExec,
    });
    expect(resolveSizeLimitCommand).toHaveBeenCalledExactlyOnceWith(
      pm,
      ['size-limit', '--json', '--config', '.size-limit.json'],
      { preferRootBinary: true },
    );
    expect(measureExec).toHaveBeenCalledExactlyOnceWith(
      'deno',
      ['task', 'size-limit', '--json', '--config', '.size-limit.json'],
      expect.objectContaining({ cwd: publicPackage }),
    );
    expect(results).toEqual([
      { key: 'apps/web', displayName: 'apps/web', relativePath: 'apps/web', entries },
    ]);
  });
});
