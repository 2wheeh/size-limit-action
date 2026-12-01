import { readFile } from 'node:fs/promises';
import path from 'node:path';
import * as v from 'valibot';
import { PackageJsonSchema, type PackageJson } from '../schemas/index.js';

export type { PackageJson };

export async function readPackageJson(dir: string): Promise<PackageJson | undefined> {
  const pkgJsonPath = path.join(dir, 'package.json');
  try {
    const raw = await readFile(pkgJsonPath, 'utf8');
    const result = v.safeParse(PackageJsonSchema, JSON.parse(raw));
    return result.success ? result.output : undefined;
  } catch {
    return undefined;
  }
}

export function hasPackageDependency(
  pkgJson: PackageJson | undefined,
  dependencyName: string,
): boolean {
  return [pkgJson?.dependencies, pkgJson?.devDependencies, pkgJson?.optionalDependencies].some(
    (dependencies) => dependencies !== undefined && Object.hasOwn(dependencies, dependencyName),
  );
}

export async function hasRootBuildScript(dir: string): Promise<boolean> {
  const pkgJson = await readPackageJson(dir);
  return pkgJson?.scripts?.build !== undefined;
}
