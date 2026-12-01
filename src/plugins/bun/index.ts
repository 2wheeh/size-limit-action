import { definePlugin } from '../../internal/plugin.js';

export const bunPlugin = definePlugin({
  name: 'bun',
  lockfiles: ['bun.lock', 'bun.lockb'],
  configFiles: ['bunfig.toml'],
  resolveInstallCommand(pm) {
    return pm.hasLockfile ? 'bun install --frozen-lockfile' : 'bun install';
  },
  resolveSizeLimitCommand(_pm, sizeLimitArgs) {
    return { command: 'bun', args: ['x', '--no-install', ...sizeLimitArgs] };
  },
});
