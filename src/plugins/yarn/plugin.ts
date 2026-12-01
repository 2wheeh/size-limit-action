import { definePlugin } from '../../internal/plugin.js';
import { detectYarnVariant, type YarnVariant } from './variant.js';

export const yarnPlugin = definePlugin<'yarn', { yarnVariant: YarnVariant }>({
  name: 'yarn',
  lockfiles: ['yarn.lock'],
  configFiles: ['.yarnrc.yml', '.yarnrc'],
  ignoreGlobs: ['**/.yarn/**'],
  async resolveMetadata({ dir, files, versionHint }) {
    return { yarnVariant: await detectYarnVariant(dir, files, versionHint) };
  },
  format(pm) {
    return `yarn (${pm.yarnVariant ?? 'classic'})`;
  },
  resolveInstallCommand(pm) {
    if (!pm.hasLockfile)
      return pm.yarnVariant === 'berry' ? 'yarn install --no-immutable' : 'yarn install';
    return pm.yarnVariant === 'berry'
      ? 'yarn install --immutable'
      : 'yarn install --frozen-lockfile';
  },
  resolveSizeLimitCommand(pm, sizeLimitArgs, context) {
    if (pm.yarnVariant === 'berry') {
      const prefix = context?.preferRootBinary
        ? ['run', '--top-level', '--binaries-only']
        : ['exec'];
      return { command: 'yarn', args: [...prefix, ...sizeLimitArgs] };
    }
    return { command: 'yarn', args: ['--silent', ...sizeLimitArgs] };
  },
});
