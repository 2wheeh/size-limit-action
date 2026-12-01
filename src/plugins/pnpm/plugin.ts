import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { safeParse } from 'valibot';
import { parse as parseYaml } from 'yaml';
import { pathExists } from '../../internal/fs.js';
import { definePlugin } from '../../internal/plugin.js';
import { PnpmWorkspaceSchema } from './schema.js';

const WORKSPACE_FILE = 'pnpm-workspace.yaml';

export const pnpmPlugin = definePlugin({
  name: 'pnpm',
  lockfiles: ['pnpm-lock.yaml'],
  configFiles: [WORKSPACE_FILE],
  async readWorkspacePatterns(rootDir) {
    const workspacePath = path.join(rootDir, WORKSPACE_FILE);
    if (!(await pathExists(workspacePath))) return undefined;

    const raw = await readFile(workspacePath, 'utf8');
    const result = safeParse(PnpmWorkspaceSchema, parseYaml(raw));
    return result.success ? (result.output.packages ?? []) : [];
  },
  resolveInstallCommand(pm) {
    return pm.hasLockfile ? 'pnpm install --frozen-lockfile' : 'pnpm install --no-frozen-lockfile';
  },
  resolveSizeLimitCommand(_pm, sizeLimitArgs) {
    return { command: 'pnpm', args: ['--silent', 'exec', ...sizeLimitArgs] };
  },
});
