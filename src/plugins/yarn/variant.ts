import { open } from 'node:fs/promises';
import path from 'node:path';

export type YarnVariant = 'classic' | 'berry';

async function readYarnLockHeader(dir: string): Promise<string> {
  try {
    const handle = await open(path.join(dir, 'yarn.lock'), 'r');
    try {
      const buffer = Buffer.alloc(4096);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      return buffer.toString('utf8', 0, bytesRead);
    } finally {
      await handle.close();
    }
  } catch {
    return '';
  }
}

export async function detectYarnVariant(
  dir: string,
  files: ReadonlySet<string>,
  versionHint?: string,
): Promise<YarnVariant> {
  if (versionHint !== undefined) {
    const major = Number(/^[~^>=v\s]*(\d+)(?:\.|$|\+)/.exec(versionHint)?.[1]);
    if (major >= 2 || versionHint.trim().toLowerCase().startsWith('berry')) return 'berry';
    if (major === 1) return 'classic';
  }

  if (['.yarnrc.yml', '.pnp.cjs', '.pnp.mjs'].some((file) => files.has(file))) return 'berry';

  if (files.has('yarn.lock')) {
    const header = await readYarnLockHeader(dir);
    if (/^__metadata:/m.test(header)) return 'berry';
  }

  return 'classic';
}
