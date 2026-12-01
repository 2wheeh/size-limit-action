import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { PackageManager, type Logger } from '../src/core/index.js';
import { readPackageJson } from '../src/internal/packageJson.js';

const tempDirs: string[] = [];

async function makeRepo(files: Record<string, string> = {}): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sla-package-manager-test-'));
  tempDirs.push(dir);
  await Promise.all(
    Object.entries(files).map(([file, contents]) => writeFile(path.join(dir, file), contents)),
  );
  return dir;
}

async function writeManifest(dir: string, manifest: Record<string, unknown>): Promise<void> {
  await writeFile(path.join(dir, 'package.json'), JSON.stringify(manifest));
}

function mockLogger() {
  return { info: vi.fn(), debug: vi.fn(), warning: vi.fn() } satisfies Logger;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe('PackageManager.detect', () => {
  it('uses input, manifest packageManager, devEngines, lockfile, config, then npm', async () => {
    const dir = await makeRepo({ 'yarn.lock': '', 'pnpm-workspace.yaml': '' });
    const devEngines = { packageManager: { name: 'npm' } };
    await writeManifest(dir, { packageManager: 'bun@1.3.9', devEngines });

    expect(await PackageManager.detect(dir, { packageManager: 'pnpm' })).toEqual({
      name: 'pnpm',
      source: 'input',
      hasLockfile: false,
    });
    expect(await PackageManager.detect(dir, { packageManager: 'auto' })).toEqual({
      name: 'bun',
      source: 'packageManager',
      hasLockfile: false,
    });

    await writeManifest(dir, { devEngines });
    expect(await PackageManager.detect(dir)).toEqual({
      name: 'npm',
      source: 'devEngines',
      hasLockfile: false,
    });

    await rm(path.join(dir, 'package.json'));
    expect(await PackageManager.detect(dir)).toEqual({
      name: 'yarn',
      source: 'lockfile',
      hasLockfile: true,
      yarnVariant: 'classic',
    });

    await rm(path.join(dir, 'yarn.lock'));
    expect(await PackageManager.detect(dir)).toEqual({
      name: 'pnpm',
      source: 'config',
      hasLockfile: false,
    });

    await rm(path.join(dir, 'pnpm-workspace.yaml'));
    expect(await PackageManager.detect(dir)).toEqual({
      name: 'npm',
      source: 'default',
      hasLockfile: false,
    });
  });

  it.each([
    { value: 'pnpm@10.34.9', name: 'pnpm' },
    { value: '^npm@11.0.0', name: 'npm' },
    { value: 'yarn@4.5.0+sha512.abc', name: 'yarn', yarnVariant: 'berry' },
    { value: 'bun@1.3.9', name: 'bun' },
    { value: '  PNPM@10.34.9  ', name: 'pnpm' },
  ])('recognizes packageManager "$value"', async ({ value, name, yarnVariant }) => {
    const dir = await makeRepo();
    await writeManifest(dir, { packageManager: value });
    expect(await PackageManager.detect(dir)).toEqual({
      name,
      source: 'packageManager',
      hasLockfile: false,
      ...(yarnVariant && { yarnVariant }),
    });
  });

  it.each([
    {
      declaration: 'packageManager',
      manifest: {
        packageManager: 'yarn@4.5.0',
        devEngines: { packageManager: { name: 'yarn', version: '1.22.22' } },
      },
    },
    {
      declaration: 'a devEngines.packageManager object',
      manifest: { devEngines: { packageManager: { name: 'yarn', version: '4.5.0' } } },
    },
    {
      declaration: 'the first matching devEngines.packageManager array entry',
      manifest: {
        packageManager: 'pnpm@10.34.9',
        devEngines: {
          packageManager: [
            { name: 'npm', version: '11.0.0' },
            { name: 'YARN', version: '4.5.0' },
            { name: 'yarn', version: '1.22.22' },
          ],
        },
      },
    },
  ])(
    'preserves the Yarn version hint from $declaration with explicit input',
    async ({ manifest }) => {
      const dir = await makeRepo();
      await writeManifest(dir, manifest);
      expect(await PackageManager.detect(dir, { packageManager: 'yarn' })).toEqual({
        name: 'yarn',
        source: 'input',
        hasLockfile: false,
        yarnVariant: 'berry',
      });
    },
  );

  it.each(['pnpm@10.34.9', 'invalid'])(
    'overrides packageManager "%s" without warnings with explicit input',
    async (packageManager) => {
      const dir = await makeRepo();
      const logger = mockLogger();
      await writeManifest(dir, { packageManager });
      expect(await PackageManager.detect(dir, { packageManager: 'yarn', logger })).toEqual({
        name: 'yarn',
        source: 'input',
        hasLockfile: false,
        yarnVariant: 'classic',
      });
      expect(logger.warning).not.toHaveBeenCalled();
    },
  );

  it.each(['foo@1.0.0', 'invalid', 'npm@'])(
    'warns and falls through for packageManager "%s"',
    async (value) => {
      const dir = await makeRepo({ 'bun.lock': '' });
      const logger = mockLogger();
      await writeManifest(dir, { packageManager: value });
      expect(await PackageManager.detect(dir, { logger })).toEqual({
        name: 'bun',
        source: 'lockfile',
        hasLockfile: true,
      });
      expect(logger.warning).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining(`"packageManager" field: ${value}`),
      );
    },
  );

  it.each([
    { label: 'an object', packageManager: { name: ' Yarn ', version: '^2.0.0' } },
    {
      label: 'an array',
      packageManager: [
        null,
        { name: 'unsupported' },
        { name: ' YARN ', version: ' 4.5.0 ' },
        { name: 'pnpm' },
      ],
    },
  ])(
    'recognizes the first supported devEngines.packageManager in $label',
    async ({ packageManager }) => {
      const dir = await makeRepo();
      const logger = mockLogger();
      await writeManifest(dir, { devEngines: { packageManager, runtime: false } });
      expect(await PackageManager.detect(dir, { logger })).toEqual({
        name: 'yarn',
        source: 'devEngines',
        hasLockfile: false,
        yarnVariant: 'berry',
      });
      expect(logger.warning).not.toHaveBeenCalled();
    },
  );

  it.each([
    { packageManager: { name: 'other' } },
    { packageManager: [{ name: 'other' }, null] },
    { packageManager: [null, false] },
    { packageManager: [] },
  ])(
    'warns and falls through when devEngines.packageManager has no supported entry ($packageManager)',
    async ({ packageManager }) => {
      const dir = await makeRepo({ 'pnpm-workspace.yaml': '' });
      const logger = mockLogger();
      await writeManifest(dir, { devEngines: { packageManager } });
      expect(await PackageManager.detect(dir, { logger })).toMatchObject({
        name: 'pnpm',
        source: 'config',
      });
      expect(logger.warning).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining('"devEngines.packageManager"'),
      );
    },
  );

  it.each([false, { packageManager: 12 }, { packageManager: { name: 'yarn', version: false } }])(
    'preserves workspace fields with malformed package manager metadata (%j)',
    async (devEngines) => {
      const dir = await makeRepo();
      const manifest = {
        name: 'example',
        'size-limit': [],
        workspaces: ['packages/*'],
        scripts: { build: 'bundle' },
      };
      await writeManifest(dir, { ...manifest, packageManager: 42, devEngines });
      expect(await readPackageJson(dir)).toMatchObject({ ...manifest, packageManager: undefined });
    },
  );

  it.each([
    ['pnpm-lock.yaml', 'pnpm'],
    ['bun.lock', 'bun'],
    ['bun.lockb', 'bun'],
    ['yarn.lock', 'yarn'],
    ['package-lock.json', 'npm'],
    ['npm-shrinkwrap.json', 'npm'],
  ])('detects %s as a %s lockfile', async (lockfile, name) => {
    const dir = await makeRepo({ [lockfile]: '' });
    expect(await PackageManager.detect(dir)).toMatchObject({
      name,
      source: 'lockfile',
      hasLockfile: true,
    });
  });

  it.each([
    {
      name: 'pnpm',
      lockfiles: ['npm-shrinkwrap.json', 'yarn.lock', 'bun.lockb', 'pnpm-lock.yaml'],
    },
    { name: 'bun', lockfiles: ['package-lock.json', 'yarn.lock', 'bun.lock'] },
    { name: 'yarn', lockfiles: ['package-lock.json', 'yarn.lock'] },
  ])(
    'selects $name in lockfile order and warns about the competing files',
    async ({ name, lockfiles }) => {
      const dir = await makeRepo(Object.fromEntries(lockfiles.map((file) => [file, ''])));
      const logger = mockLogger();
      expect(await PackageManager.detect(dir, { logger })).toMatchObject({
        name,
        source: 'lockfile',
        hasLockfile: true,
      });
      expect(logger.warning).toHaveBeenCalledTimes(1);
      expect(logger.warning).toHaveBeenCalledWith(expect.stringContaining(`Using ${name}.`));
      for (const file of lockfiles) {
        expect(logger.warning).toHaveBeenCalledWith(expect.stringContaining(file));
      }
    },
  );

  it('allows both lockfile names for the same package manager without warning', async () => {
    const dir = await makeRepo({ 'bun.lock': '', 'bun.lockb': '' });
    const logger = mockLogger();
    expect(await PackageManager.detect(dir, { logger })).toEqual({
      name: 'bun',
      source: 'lockfile',
      hasLockfile: true,
    });
    expect(logger.warning).not.toHaveBeenCalled();
  });

  it.each([
    { config: 'pnpm-workspace.yaml', name: 'pnpm' },
    { config: '.yarnrc.yml', name: 'yarn', yarnVariant: 'berry' },
    { config: '.yarnrc', name: 'yarn', yarnVariant: 'classic' },
    { config: 'bunfig.toml', name: 'bun' },
  ])('detects $name from $config without a lockfile', async ({ config, name, yarnVariant }) => {
    const dir = await makeRepo({ [config]: '' });
    expect(await PackageManager.detect(dir)).toEqual({
      name,
      source: 'config',
      hasLockfile: false,
      ...(yarnVariant && { yarnVariant }),
    });
  });

  it.each([
    {
      source: 'input',
      options: { packageManager: 'npm' },
      manifest: { packageManager: 'pnpm@10.34.9' },
    },
    { source: 'packageManager', options: {}, manifest: { packageManager: 'npm@11.0.0' } },
    {
      source: 'devEngines',
      options: {},
      manifest: { devEngines: { packageManager: { name: 'npm' } } },
    },
  ] as const)(
    'checks the selected lockfile when the source is $source',
    async ({ source, options, manifest }) => {
      const dir = await makeRepo({ 'pnpm-lock.yaml': '' });
      await writeManifest(dir, manifest);
      expect(await PackageManager.detect(dir, options)).toEqual({
        name: 'npm',
        source,
        hasLockfile: false,
      });

      await writeFile(path.join(dir, 'package-lock.json'), '');
      const logger = mockLogger();
      expect(await PackageManager.detect(dir, { ...options, logger })).toEqual({
        name: 'npm',
        source,
        hasLockfile: true,
      });
      if (source === 'input') {
        expect(logger.warning).not.toHaveBeenCalled();
      } else {
        expect(logger.warning).toHaveBeenCalledExactlyOnceWith(
          expect.stringContaining('pnpm-lock.yaml, package-lock.json. Using npm.'),
        );
      }
    },
  );

  it.each([
    ['1.22.22', 'classic'],
    ['^2.0.0', 'berry'],
    ['4.5.0', 'berry'],
    ['Berry', 'berry'],
  ])(
    'uses Yarn version hint %s ahead of conflicting file markers',
    async (version, yarnVariant) => {
      const dir = await makeRepo(
        yarnVariant === 'classic' ? { '.yarnrc.yml': '' } : { 'yarn.lock': '# yarn lockfile v1\n' },
      );
      await writeManifest(dir, { packageManager: `yarn@${version}` });
      expect(await PackageManager.detect(dir)).toMatchObject({ yarnVariant });
    },
  );

  it.each(['.yarnrc.yml', '.pnp.cjs', '.pnp.mjs'])(
    'uses %s as a Yarn Berry marker',
    async (file) => {
      const dir = await makeRepo({ [file]: '', 'yarn.lock': '# yarn lockfile v1\n' });
      await writeManifest(dir, { packageManager: 'yarn@latest' });
      expect(await PackageManager.detect(dir)).toMatchObject({
        name: 'yarn',
        yarnVariant: 'berry',
      });
    },
  );

  it.each([
    ['# Yarn lockfile v1\n', 'classic'],
    ['# Generated by Yarn\n\n__metadata:\n  version: 8\n', 'berry'],
  ])('uses the Yarn lockfile header to detect %s as %s', async (header, yarnVariant) => {
    const dir = await makeRepo({ 'yarn.lock': header });
    await writeManifest(dir, { packageManager: 'yarn@*' });
    expect(await PackageManager.detect(dir)).toMatchObject({ name: 'yarn', yarnVariant });
  });

  it('ignores a Berry marker beyond the first 4096 bytes of a large Yarn lockfile', async () => {
    const header = '# yarn lockfile v1\n'.padEnd(4096, '\n');
    const dir = await makeRepo({ 'yarn.lock': `${header}__metadata:\n${' '.repeat(1024 * 1024)}` });
    expect(await PackageManager.detect(dir)).toMatchObject({
      name: 'yarn',
      yarnVariant: 'classic',
    });
  });
});

describe('PackageManager commands', () => {
  it.each([
    { preferRootBinary: true, prefix: ['run', '--top-level', '--binaries-only'] },
    { preferRootBinary: false, prefix: ['exec'] },
  ])('resolves the Yarn Berry command with preferRootBinary=$preferRootBinary', (options) => {
    const pm: PackageManager.Detected = {
      name: 'yarn',
      yarnVariant: 'berry',
      source: 'input',
      hasLockfile: true,
    };
    const { preferRootBinary, prefix } = options;
    expect(
      PackageManager.resolveSizeLimitCommand(pm, ['--hide-passed'], { preferRootBinary }),
    ).toEqual({
      command: 'yarn',
      args: [...prefix, 'size-limit', '--json', '--hide-passed'],
    });
  });

  it.each([
    {
      name: 'pnpm',
      label: 'pnpm',
      lockedInstall: 'pnpm install --frozen-lockfile',
      unlockedInstall: 'pnpm install --no-frozen-lockfile',
      prefix: ['--silent', 'exec'],
    },
    {
      name: 'npm',
      label: 'npm',
      lockedInstall: 'npm ci',
      unlockedInstall: 'npm install',
      prefix: ['exec', '--no', '--'],
    },
    {
      name: 'yarn',
      label: 'yarn (classic)',
      lockedInstall: 'yarn install --frozen-lockfile',
      unlockedInstall: 'yarn install',
      prefix: ['--silent'],
    },
    {
      name: 'yarn',
      yarnVariant: 'berry',
      label: 'yarn (berry)',
      lockedInstall: 'yarn install --immutable',
      unlockedInstall: 'yarn install --no-immutable',
      prefix: ['exec'],
    },
    {
      name: 'bun',
      label: 'bun',
      lockedInstall: 'bun install --frozen-lockfile',
      unlockedInstall: 'bun install',
      prefix: ['x', '--no-install'],
    },
  ] as const)(
    'formats $label and resolves its commands',
    ({ name, label, lockedInstall, unlockedInstall, prefix, ...variant }) => {
      const pm: PackageManager.Detected = { name, ...variant, source: 'input', hasLockfile: true };
      expect(PackageManager.format(pm)).toBe(label);
      expect(PackageManager.resolveInstallCommand(pm)).toBe(lockedInstall);
      expect(PackageManager.resolveInstallCommand({ ...pm, hasLockfile: false })).toBe(
        unlockedInstall,
      );
      expect(PackageManager.resolveBuildCommand(pm)).toBe(`${name} run build`);
      expect(PackageManager.resolveSizeLimitCommand(pm)).toEqual({
        command: name,
        args: [...prefix, 'size-limit', '--json'],
      });
      expect(
        PackageManager.resolveSizeLimitCommand(pm, [
          '--json',
          '--config',
          '.size-limit custom.json',
          '--json',
        ]),
      ).toEqual({
        command: name,
        args: [...prefix, 'size-limit', '--json', '--config', '.size-limit custom.json'],
      });
    },
  );
});
