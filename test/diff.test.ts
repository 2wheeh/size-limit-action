import { describe, expect, it } from 'vite-plus/test';
import { Diff, type Runner } from '../src/core/index.js';

describe('Diff.compare', () => {
  it('computes changed, unchanged, added, and removed packages and entries', () => {
    const base: Runner.Measurement[] = [
      {
        key: '@acme/core',
        displayName: '@acme/core',
        relativePath: 'packages/core',
        entries: [
          { name: 'index', size: 12280, sizeLimit: 15000, passed: true },
          { name: 'actions', size: 4130, sizeLimit: 5000, passed: true },
          { name: 'legacy', size: 1000, sizeLimit: 2000, passed: true },
        ],
      },
      {
        key: '@acme/unchanged',
        displayName: '@acme/unchanged',
        relativePath: 'packages/unchanged',
        entries: [{ name: 'index', size: 2000, sizeLimit: 3000, passed: true }],
      },
      {
        key: '@acme/old-pkg',
        displayName: '@acme/old-pkg',
        relativePath: 'packages/old-pkg',
        entries: [{ name: 'index', size: 1500, sizeLimit: 2000, passed: true }],
      },
    ];

    const head: Runner.Measurement[] = [
      {
        key: '@acme/core',
        displayName: '@acme/core',
        relativePath: 'packages/core',
        entries: [
          { name: 'index', size: 12400, sizeLimit: 15000, passed: true },
          { name: 'actions', size: 4100, sizeLimit: 5000, passed: true },
          { name: 'new-entry', size: 800, sizeLimit: 1000, passed: true },
        ],
      },
      {
        key: '@acme/unchanged',
        displayName: '@acme/unchanged',
        relativePath: 'packages/unchanged',
        entries: [{ name: 'index', size: 2000, sizeLimit: 3000, passed: true }],
      },
      {
        key: '@acme/ui',
        displayName: '@acme/ui',
        relativePath: 'packages/ui',
        entries: [{ name: 'index', size: 3200, sizeLimit: 4000, passed: true }],
      },
    ];

    const report = Diff.compare(head, base, { baseRef: 'abc1234' });

    expect(report.hasBase).toBe(true);
    expect(report.passed).toBe(true);
    expect(report.hasChanges).toBe(true);
    expect(report.totalEntries).toBe(5);
    expect(report.failedEntries).toBe(0);

    const core = report.packages.find((p) => p.key === '@acme/core')!;
    expect(core.status).toBe('changed');
    expect(
      core.entries.map((e) => ({ name: e.name, status: e.status, delta: e.deltaBytes })),
    ).toEqual([
      { name: 'index', status: 'changed', delta: 120 },
      { name: 'actions', status: 'changed', delta: -30 },
      { name: 'new-entry', status: 'added', delta: undefined },
      { name: 'legacy', status: 'removed', delta: undefined },
    ]);

    const unchanged = report.packages.find((p) => p.key === '@acme/unchanged')!;
    expect(unchanged.status).toBe('unchanged');
    expect(unchanged.hasChanges).toBe(false);

    const ui = report.packages.find((p) => p.key === '@acme/ui')!;
    expect(ui.status).toBe('added');
    expect(ui.hasChanges).toBe(true);

    const oldPkg = report.packages.find((p) => p.key === '@acme/old-pkg')!;
    expect(oldPkg.status).toBe('removed');
    expect(oldPkg.hasChanges).toBe(true);
  });

  it('handles base size of 0 without producing NaN or Infinity', () => {
    const base: Runner.Measurement[] = [
      {
        key: 'pkg',
        displayName: 'pkg',
        relativePath: '.',
        entries: [
          { name: 'empty-to-nonempty', size: 0 },
          { name: 'stays-empty', size: 0 },
        ],
      },
    ];
    const head: Runner.Measurement[] = [
      {
        key: 'pkg',
        displayName: 'pkg',
        relativePath: '.',
        entries: [
          { name: 'empty-to-nonempty', size: 500 },
          { name: 'stays-empty', size: 0 },
        ],
      },
    ];

    const report = Diff.compare(head, base);
    const entries = report.packages[0]!.entries;
    expect(entries[0]!.deltaBytes).toBe(500);
    expect(entries[0]!.deltaPercent).toBeNull();
    expect(entries[1]!.deltaBytes).toBe(0);
    expect(entries[1]!.deltaPercent).toBe(0);
    expect(entries[1]!.status).toBe('unchanged');
  });

  it('treats unlimited entries (passed === undefined) as passing and fails only on passed === false', () => {
    const head: Runner.Measurement[] = [
      {
        key: 'pkg',
        displayName: 'pkg',
        relativePath: '.',
        entries: [
          { name: 'no-limit', size: 99999 },
          { name: 'over-limit', size: 6000, sizeLimit: 5000, passed: false },
        ],
      },
    ];

    const report = Diff.compare(head, undefined);
    expect(report.hasBase).toBe(false);
    expect(report.hasChanges).toBe(false);
    expect(report.passed).toBe(false);
    expect(report.failedEntries).toBe(1);
    expect(report.totalEntries).toBe(2);
  });

  it('handles duplicate entry names within a single package without overwriting', () => {
    const base: Runner.Measurement[] = [
      {
        key: 'pkg',
        displayName: 'pkg',
        relativePath: '.',
        entries: [
          { name: 'bundle', size: 1000 },
          { name: 'bundle', size: 2000 },
        ],
      },
    ];
    const head: Runner.Measurement[] = [
      {
        key: 'pkg',
        displayName: 'pkg',
        relativePath: '.',
        entries: [
          { name: 'bundle', size: 1100 },
          { name: 'bundle', size: 2000 },
        ],
      },
    ];

    const report = Diff.compare(head, base);
    expect(report.packages[0]!.entries).toHaveLength(2);
    expect(report.packages[0]!.entries[0]!.deltaBytes).toBe(100);
    expect(report.packages[0]!.entries[1]!.deltaBytes).toBe(0);
  });
});
