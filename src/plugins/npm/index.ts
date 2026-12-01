import { definePlugin } from '../../internal/plugin.js';

export const npmPlugin = definePlugin({
  name: 'npm',
  lockfiles: ['package-lock.json', 'npm-shrinkwrap.json'],
  isDefault: true,
  resolveInstallCommand(pm) {
    return pm.hasLockfile ? 'npm ci' : 'npm install';
  },
  resolveSizeLimitCommand(_pm, sizeLimitArgs) {
    return { command: 'npm', args: ['exec', '--no', '--', ...sizeLimitArgs] };
  },
});
