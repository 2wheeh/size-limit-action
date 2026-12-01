import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { Workspace, type Logger } from '../src/core/index.js';

const tempDirs: string[] = [];

async function makeTempRepo(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sla-workspace-test-'));
  tempDirs.push(dir);
  return dir;
}

async function writeJson(filePath: string, data: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function createMockLogger(): { logger: Logger; warnings: string[] } {
  const warnings: string[] = [];
  return {
    warnings,
    logger: {
      info: () => {},
      debug: () => {},
      warning: (msg) => warnings.push(msg),
    },
  };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('Workspace.discover', () => {
  it('supports package.json "size-limit" key in single-package repos', async () => {
    const dir = await makeTempRepo();
    await writeJson(path.join(dir, 'package.json'), {
      name: '@acme/pkg',
      'size-limit': [{ path: 'dist/index.js', limit: '10 kB' }],
    });

    const packages = await Workspace.discover(dir);
    expect(packages).toEqual([
      expect.objectContaining({
        key: '@acme/pkg',
        relativePath: '.',
        configFile: 'package.json',
      }),
    ]);
  });

  it.each(Workspace.CONFIG_FILES)('supports standalone config file %s', async (configFile) => {
    const dir = await makeTempRepo();
    await writeJson(path.join(dir, 'package.json'), { name: '@acme/pkg' });
    await writeFile(path.join(dir, configFile), '[]', 'utf8');

    const packages = await Workspace.discover(dir);
    expect(packages).toHaveLength(1);
    expect(packages[0]?.configFile).toBe(configFile);
  });

  it('returns empty array when no config exists', async () => {
    const dir = await makeTempRepo();
    await writeJson(path.join(dir, 'package.json'), { name: '@acme/no-config' });

    expect(await Workspace.discover(dir)).toEqual([]);
  });

  it('does not inherit parent directory config for child packages', async () => {
    const root = await makeTempRepo();
    await writeFile(
      path.join(root, 'pnpm-workspace.yaml'),
      `packages:\n  - "packages/*"\n`,
      'utf8',
    );
    await writeFile(path.join(root, '.size-limit.json'), '[]', 'utf8');
    await writeJson(path.join(root, 'package.json'), { name: '@acme/root' });
    await writeJson(path.join(root, 'packages/child/package.json'), { name: '@acme/child' });

    const packages = await Workspace.discover(root);
    expect(packages.map((p) => p.key)).toEqual(['@acme/root']);
  });

  it('auto-discovers packages from pnpm-workspace.yaml across all config formats', async () => {
    const root = await makeTempRepo();
    await writeFile(
      path.join(root, 'pnpm-workspace.yaml'),
      `packages:\n  - "packages/*"\n  - "!packages/ignored-*"\n`,
      'utf8',
    );

    await writeJson(path.join(root, 'packages/alpha/package.json'), {
      name: '@acme/alpha',
      'size-limit': [{ path: 'dist/index.js', limit: '5 kB' }],
    });

    await writeJson(path.join(root, 'packages/beta/package.json'), {
      name: '@acme/beta',
    });
    await writeFile(path.join(root, 'packages/beta/.size-limit.ts'), 'export default [];', 'utf8');

    await mkdir(path.join(root, 'packages/gamma'), { recursive: true });
    await writeFile(path.join(root, 'packages/gamma/.size-limit.jsonc'), '// comment\n[]', 'utf8');

    await writeJson(path.join(root, 'packages/no-limit/package.json'), {
      name: '@acme/no-limit',
    });

    await writeJson(path.join(root, 'packages/ignored-pkg/package.json'), {
      name: '@acme/ignored',
      'size-limit': [],
    });

    const packages = await Workspace.discover(root, { packages: 'auto' });
    expect(packages.map((p) => ({ key: p.key, rel: p.relativePath, cfg: p.configFile }))).toEqual([
      { key: '@acme/alpha', rel: 'packages/alpha', cfg: 'package.json' },
      { key: '@acme/beta', rel: 'packages/beta', cfg: '.size-limit.ts' },
      { key: 'packages/gamma', rel: 'packages/gamma', cfg: '.size-limit.jsonc' },
    ]);
  });

  it('includes root package if root has size-limit config in a pnpm monorepo', async () => {
    const root = await makeTempRepo();
    await writeFile(
      path.join(root, 'pnpm-workspace.yaml'),
      `packages:\n  - "packages/*"\n`,
      'utf8',
    );
    await writeJson(path.join(root, 'package.json'), { name: '@acme/root' });
    await writeFile(path.join(root, '.size-limit'), '[]', 'utf8');
    await writeJson(path.join(root, 'packages/sub/package.json'), {
      name: '@acme/sub',
      'size-limit': [],
    });

    const packages = await Workspace.discover(root);
    expect(packages.map((p) => p.key)).toEqual(['@acme/root', '@acme/sub']);
  });

  it('discovers package.json workspace arrays with exclusions', async () => {
    const root = await makeTempRepo();
    await writeJson(path.join(root, 'package.json'), {
      workspaces: [' packages/* ', '!packages/ignored-*', false, ' '],
    });
    await writeJson(path.join(root, 'packages/public/package.json'), { 'size-limit': [] });
    await writeJson(path.join(root, 'packages/ignored-private/package.json'), { 'size-limit': [] });

    const packages = await Workspace.discover(root);
    expect(packages.map((p) => p.relativePath)).toEqual(['packages/public']);
  });

  it('discovers package.json workspace objects and includes the configured root', async () => {
    const root = await makeTempRepo();
    await writeJson(path.join(root, 'package.json'), {
      name: '@acme/root',
      'size-limit': [],
      workspaces: { packages: ['packages/*', 'apps/*'], nohoist: ['**/react-native'] },
    });
    await writeJson(path.join(root, 'packages/react-native/package.json'), { 'size-limit': [] });
    await writeJson(path.join(root, 'apps/web/package.json'), { 'size-limit': [] });

    const packages = await Workspace.discover(root);
    expect(packages.map((p) => [p.key, p.relativePath])).toEqual([
      ['@acme/root', '.'],
      ['apps/web', 'apps/web'],
      ['packages/react-native', 'packages/react-native'],
    ]);
  });

  it.each([
    { label: 'omitted', manifest: {}, expected: ['.', 'modules/lib'] },
    { label: 'malformed', manifest: { workspaces: 'modules/*' }, expected: ['.', 'modules/lib'] },
    { label: 'empty', manifest: { workspaces: [] }, expected: ['.'] },
  ])(
    'uses the expected workspace source when workspaces is $label',
    async ({ manifest, expected }) => {
      const root = await makeTempRepo();
      await writeJson(path.join(root, 'package.json'), {
        ...manifest,
        name: '@acme/root',
        'size-limit': [],
      });
      await writeJson(path.join(root, 'lerna.json'), { packages: ['modules/*'] });
      await writeJson(path.join(root, 'modules/lib/package.json'), { 'size-limit': [] });

      const packages = await Workspace.discover(root);
      expect(packages.map((p) => p.relativePath)).toEqual(expected);
      expect(packages[0]?.key).toBe('@acme/root');
    },
  );

  it.each([
    { label: 'missing packages', lernaJson: '{"version":"independent"}' },
    { label: 'invalid JSON', lernaJson: '{' },
  ])('falls back to the root when lerna.json has $label', async ({ lernaJson }) => {
    const root = await makeTempRepo();
    await writeFile(path.join(root, 'lerna.json'), lernaJson, 'utf8');
    await writeJson(path.join(root, 'package.json'), { 'size-limit': [] });
    await writeJson(path.join(root, 'packages/lib/package.json'), { 'size-limit': [] });

    const packages = await Workspace.discover(root);
    expect(packages.map((p) => p.relativePath)).toEqual(['.']);
  });

  it.each([
    { preferredPackageManager: undefined, hasPnpmLock: false, expected: 'modules/lib' },
    { preferredPackageManager: undefined, hasPnpmLock: true, expected: 'packages/lib' },
    { preferredPackageManager: 'pnpm', hasPnpmLock: false, expected: 'packages/lib' },
    { preferredPackageManager: 'npm', hasPnpmLock: true, expected: 'modules/lib' },
    { preferredPackageManager: 'yarn', hasPnpmLock: true, expected: 'modules/lib' },
    { preferredPackageManager: 'bun', hasPnpmLock: true, expected: 'modules/lib' },
  ] as const)(
    'selects $expected with package manager $preferredPackageManager and pnpm lockfile $hasPnpmLock',
    async ({ preferredPackageManager, hasPnpmLock, expected }) => {
      const root = await makeTempRepo();
      await writeJson(path.join(root, 'package.json'), { workspaces: ['modules/*'] });
      await writeFile(path.join(root, 'pnpm-workspace.yaml'), 'packages: ["packages/*"]\n', 'utf8');
      await writeJson(path.join(root, 'lerna.json'), { packages: ['other/*'] });
      if (hasPnpmLock) {
        await writeFile(path.join(root, 'pnpm-lock.yaml'), '', 'utf8');
      }
      for (const dir of ['modules', 'packages', 'other']) {
        await writeJson(path.join(root, dir, 'lib/package.json'), { 'size-limit': [] });
      }

      const packages = await Workspace.discover(root, { preferredPackageManager });
      expect(packages.map((p) => p.relativePath)).toEqual([expected]);
    },
  );

  it.each([
    { preferredPackageManager: 'pnpm', workspaceFile: 'package.json' },
    { preferredPackageManager: 'npm', workspaceFile: 'pnpm-workspace.yaml' },
  ] as const)(
    'falls back to $workspaceFile when $preferredPackageManager has no workspace definition',
    async ({ preferredPackageManager, workspaceFile }) => {
      const root = await makeTempRepo();
      const workspacePath = path.join(root, workspaceFile);
      if (workspaceFile === 'package.json') {
        await writeJson(workspacePath, { workspaces: ['packages/*'] });
      } else {
        await writeFile(workspacePath, 'packages: ["packages/*"]\n', 'utf8');
      }
      await writeJson(path.join(root, 'lerna.json'), { packages: ['other/*'] });
      await writeJson(path.join(root, 'packages/lib/package.json'), { 'size-limit': [] });
      await writeJson(path.join(root, 'other/lib/package.json'), { 'size-limit': [] });

      const packages = await Workspace.discover(root, { preferredPackageManager });
      expect(packages.map((p) => p.relativePath)).toEqual(['packages/lib']);
    },
  );

  it('normalizes leading ./ and trailing slashes on positive and negative patterns', async () => {
    const root = await makeTempRepo();
    await writeJson(path.join(root, 'package.json'), {
      workspaces: ['./packages/*/', '!./packages/internal/'],
    });
    await writeJson(path.join(root, 'packages/public/package.json'), { 'size-limit': [] });
    await writeJson(path.join(root, 'packages/internal/package.json'), { 'size-limit': [] });

    const packages = await Workspace.discover(root);
    expect(packages.map((p) => p.relativePath)).toEqual(['packages/public']);
  });

  it('ignores Yarn unplugged packages even when explicitly matched by workspace patterns', async () => {
    const root = await makeTempRepo();
    await writeJson(path.join(root, 'package.json'), {
      workspaces: ['packages/*', '.yarn/unplugged/*'],
    });
    await writeJson(path.join(root, 'packages/public/package.json'), { 'size-limit': [] });
    await writeJson(path.join(root, '.yarn/unplugged/foo/package.json'), { 'size-limit': [] });

    const packages = await Workspace.discover(root);
    expect(packages.map((p) => p.relativePath)).toEqual(['packages/public']);
  });

  it('does not auto-expand explicit workspace directories into nested subdirectories', async () => {
    const root = await makeTempRepo();
    await writeFile(path.join(root, 'pnpm-workspace.yaml'), `packages:\n  - "apps/web"\n`, 'utf8');
    await writeJson(path.join(root, 'apps/web/package.json'), {
      name: '@acme/web',
      'size-limit': [],
    });
    await writeJson(path.join(root, 'apps/web/examples/sample/package.json'), {
      name: '@acme/web-example',
      'size-limit': [],
    });

    const packages = await Workspace.discover(root);
    expect(packages.map((p) => p.key)).toEqual(['@acme/web']);
  });

  it('supports explicit multiline glob patterns with negation and warns when config is missing', async () => {
    const root = await makeTempRepo();
    await writeJson(path.join(root, 'packages/web/package.json'), {
      name: '@acme/web',
      'size-limit': [],
    });
    await writeJson(path.join(root, 'packages/web-internal/package.json'), {
      name: '@acme/web-internal',
      'size-limit': [],
    });
    await writeJson(path.join(root, 'packages/web-empty/package.json'), {
      name: '@acme/web-empty',
    });

    const { logger, warnings } = createMockLogger();
    const packages = await Workspace.discover(root, {
      packages: 'packages/web*\n!packages/web-internal\n',
      logger,
    });

    expect(packages.map((p) => p.key)).toEqual(['@acme/web']);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('packages/web-empty');
  });

  it('disambiguates duplicate package names by falling back to relative paths', async () => {
    const root = await makeTempRepo();
    await writeFile(
      path.join(root, 'pnpm-workspace.yaml'),
      `packages:\n  - "packages/*"\n`,
      'utf8',
    );
    await writeJson(path.join(root, 'packages/a/package.json'), {
      name: 'dup-name',
      'size-limit': [],
    });
    await writeJson(path.join(root, 'packages/b/package.json'), {
      name: 'dup-name',
      'size-limit': [],
    });

    const { logger, warnings } = createMockLogger();
    const packages = await Workspace.discover(root, { logger });

    expect(packages.map((p) => p.key)).toEqual(['packages/a', 'packages/b']);
    expect(warnings).toHaveLength(2);
  });
});
