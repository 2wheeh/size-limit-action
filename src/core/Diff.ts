import type * as Runner from './Runner.js';

export type Status = 'added' | 'removed' | 'changed' | 'unchanged';

export type Entry = {
  name: string;
  status: Status;
  headSize?: number;
  baseSize?: number;
  deltaBytes?: number;
  deltaPercent?: number | null;
  sizeLimit?: number;
  /** undefined when no limit is configured (or entry was removed) */
  passed?: boolean;
  headRunning?: number;
  baseRunning?: number;
  headLoading?: number;
  baseLoading?: number;
};

export type Package = {
  key: string;
  displayName: string;
  relativePath: string;
  status: Status;
  passed: boolean;
  hasChanges: boolean;
  totalHeadSize: number;
  totalBaseSize: number;
  totalDeltaBytes: number;
  entries: Entry[];
};

export type Report = {
  baseRef?: string;
  hasBase: boolean;
  passed: boolean;
  hasChanges: boolean;
  totalEntries: number;
  failedEntries: number;
  totalHeadSize: number;
  totalBaseSize: number;
  totalDeltaBytes: number;
  packages: Package[];
};

type KeyedEntry = {
  key: string;
  entry: Runner.EntryResult;
};

function keyEntries(entries: Runner.EntryResult[]): KeyedEntry[] {
  const seen = new Map<string, number>();
  return entries.map((entry) => {
    const count = (seen.get(entry.name) ?? 0) + 1;
    seen.set(entry.name, count);
    return {
      key: count === 1 ? entry.name : `${entry.name}#${count}`,
      entry,
    };
  });
}

function computeDeltaPercent(headSize: number, baseSize: number): number | null {
  if (baseSize === 0) {
    return headSize === 0 ? 0 : null;
  }
  return ((headSize - baseSize) / baseSize) * 100;
}

function compareEntry(
  head: Runner.EntryResult | undefined,
  base: Runner.EntryResult | undefined,
  hasBase: boolean,
): Entry {
  if (head && !base) {
    return {
      name: head.name,
      status: hasBase ? 'added' : 'unchanged',
      headSize: head.size,
      sizeLimit: head.sizeLimit,
      passed: head.passed,
      headRunning: head.running,
      headLoading: head.loading,
    };
  }

  if (!head && base) {
    return {
      name: base.name,
      status: 'removed',
      baseSize: base.size,
      baseRunning: base.running,
      baseLoading: base.loading,
    };
  }

  const h = head!;
  const b = base!;

  let deltaBytes: number | undefined;
  let deltaPercent: number | null | undefined;
  if (h.size !== undefined && b.size !== undefined) {
    deltaBytes = h.size - b.size;
    deltaPercent = computeDeltaPercent(h.size, b.size);
  }

  const sizeChanged = deltaBytes !== undefined && deltaBytes !== 0;
  const timeChanged =
    deltaBytes === undefined && (h.running !== b.running || h.loading !== b.loading);
  const status: Status = sizeChanged || timeChanged ? 'changed' : 'unchanged';

  return {
    name: h.name,
    status,
    headSize: h.size,
    baseSize: b.size,
    deltaBytes,
    deltaPercent,
    sizeLimit: h.sizeLimit,
    passed: h.passed,
    headRunning: h.running,
    baseRunning: b.running,
    headLoading: h.loading,
    baseLoading: b.loading,
  };
}

function comparePackage(
  headPkg: Runner.Measurement | undefined,
  basePkg: Runner.Measurement | undefined,
  hasBase: boolean,
): Package {
  const headEntries = headPkg ? keyEntries(headPkg.entries) : [];
  const baseEntries = basePkg ? keyEntries(basePkg.entries) : [];

  const baseMap = new Map(baseEntries.map((item) => [item.key, item.entry]));
  const matchedBaseKeys = new Set<string>();
  const entryDiffs: Entry[] = [];

  for (const { key, entry } of headEntries) {
    const baseEntry = baseMap.get(key);
    if (baseEntry) {
      matchedBaseKeys.add(key);
    }
    entryDiffs.push(compareEntry(entry, baseEntry, hasBase));
  }

  for (const { key, entry } of baseEntries) {
    if (!matchedBaseKeys.has(key)) {
      entryDiffs.push(compareEntry(undefined, entry, hasBase));
    }
  }

  let pkgStatus: Status;
  if (headPkg && !basePkg) {
    pkgStatus = hasBase ? 'added' : 'unchanged';
  } else if (!headPkg && basePkg) {
    pkgStatus = 'removed';
  } else {
    const anyChanged = entryDiffs.some((e) => e.status !== 'unchanged');
    pkgStatus = anyChanged ? 'changed' : 'unchanged';
  }

  const totalHeadSize = entryDiffs.reduce((sum, e) => sum + (e.headSize ?? 0), 0);
  const totalBaseSize = entryDiffs.reduce((sum, e) => sum + (e.baseSize ?? 0), 0);
  const totalDeltaBytes = hasBase ? totalHeadSize - totalBaseSize : 0;

  const passed = entryDiffs.every((e) => e.passed !== false);
  const hasChanges = hasBase && pkgStatus !== 'unchanged';

  const meta = headPkg ?? basePkg!;
  return {
    key: meta.key,
    displayName: meta.displayName,
    relativePath: meta.relativePath,
    status: pkgStatus,
    passed,
    hasChanges,
    totalHeadSize,
    totalBaseSize,
    totalDeltaBytes,
    entries: entryDiffs,
  };
}

/**
 * Compares HEAD and BASE package measurements into a unified diff report.
 * Pass `basePackages = undefined` when base comparison is skipped or unavailable.
 */
export function compare(
  headPackages: Runner.Measurement[],
  basePackages: Runner.Measurement[] | undefined,
  options: compare.Options = {},
): Report {
  const hasBase = basePackages !== undefined;
  const baseMap = new Map((basePackages ?? []).map((pkg) => [pkg.key, pkg]));
  const matchedBaseKeys = new Set<string>();
  const packages: Package[] = [];

  for (const headPkg of headPackages) {
    const basePkg = baseMap.get(headPkg.key);
    if (basePkg) {
      matchedBaseKeys.add(headPkg.key);
    }
    packages.push(comparePackage(headPkg, basePkg, hasBase));
  }

  const removedBase = (basePackages ?? [])
    .filter((pkg) => !matchedBaseKeys.has(pkg.key))
    .sort((a, b) => a.relativePath.localeCompare(b.relativePath));

  for (const basePkg of removedBase) {
    packages.push(comparePackage(undefined, basePkg, hasBase));
  }

  let totalEntries = 0;
  let failedEntries = 0;
  let totalHeadSize = 0;
  let totalBaseSize = 0;

  for (const pkg of packages) {
    totalHeadSize += pkg.totalHeadSize;
    totalBaseSize += pkg.totalBaseSize;
    for (const entry of pkg.entries) {
      if (entry.status !== 'removed') {
        totalEntries += 1;
        if (entry.passed === false) {
          failedEntries += 1;
        }
      }
    }
  }

  const totalDeltaBytes = hasBase ? totalHeadSize - totalBaseSize : 0;
  const passed = failedEntries === 0;
  const hasChanges = hasBase && packages.some((pkg) => pkg.hasChanges);

  return {
    baseRef: options.baseRef,
    hasBase,
    passed,
    hasChanges,
    totalEntries,
    failedEntries,
    totalHeadSize,
    totalBaseSize,
    totalDeltaBytes,
    packages,
  };
}

export declare namespace compare {
  type Options = {
    baseRef?: string;
  };
}
