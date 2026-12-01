import { describe, expect, it } from 'vite-plus/test';
import { Diff, Markdown, type Runner } from '../src/core/index.js';

describe('Markdown.buildMarker', () => {
  it('sanitizes comment-id so HTML comments cannot be broken', () => {
    expect(Markdown.buildMarker('web-bundles')).toBe('<!-- size-limit-action:id=web-bundles -->');
    expect(Markdown.buildMarker('foo --> <script>')).toBe(
      '<!-- size-limit-action:id=foo - script -->',
    );
    expect(Markdown.buildMarker('a--b')).toBe('<!-- size-limit-action:id=a-b -->');
    expect(Markdown.buildMarker('foo----bar')).toBe('<!-- size-limit-action:id=foo-bar -->');
    expect(Markdown.buildMarker('foo-<-bar')).toBe('<!-- size-limit-action:id=foo-bar -->');
  });
});

describe('Markdown.render', () => {
  it('renders changed, added, removed, and collapsed unchanged packages', () => {
    const base: Runner.Measurement[] = [
      {
        key: '@acme/core',
        displayName: '@acme/core',
        relativePath: 'packages/core',
        entries: [
          { name: 'index', size: 12280, sizeLimit: 15000, passed: true },
          { name: 'actions', size: 4130, sizeLimit: 5000, passed: true },
        ],
      },
      {
        key: '@acme/utils',
        displayName: '@acme/utils',
        relativePath: 'packages/utils',
        entries: [{ name: 'index', size: 5000, sizeLimit: 6000, passed: true }],
      },
      {
        key: '@acme/deprecated',
        displayName: '@acme/deprecated',
        relativePath: 'packages/deprecated',
        entries: [{ name: 'index', size: 1000, sizeLimit: 2000, passed: true }],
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
        ],
      },
      {
        key: '@acme/ui',
        displayName: '@acme/ui',
        relativePath: 'packages/ui',
        entries: [{ name: 'index', size: 3200, sizeLimit: 4000, passed: true }],
      },
      {
        key: '@acme/utils',
        displayName: '@acme/utils',
        relativePath: 'packages/utils',
        entries: [{ name: 'index', size: 5000, sizeLimit: 6000, passed: true }],
      },
    ];

    const report = Diff.compare(head, base, { baseRef: '1234567890abcdef' });
    const md = Markdown.render(report, {
      commentId: 'default',
      includeMarker: true,
    });

    expect(md).toContain('<!-- size-limit-action:id=default -->');
    expect(md).toContain('## 📦 Size Limit Report');
    expect(md).toContain('### `@acme/core`');
    expect(md).toContain('| `index` | 12.4 kB | +120 B (+0.98%) | 15 kB | ✅ |');
    expect(md).toContain('| `actions` | 4.1 kB | -30 B (-0.73%) | 5 kB | ✅ |');
    expect(md).toContain('### `@acme/ui` 🆕');
    expect(md).toContain('| `index` | 3.2 kB | new | 4 kB | ✅ |');
    expect(md).toContain('### `@acme/deprecated` 🗑️');
    expect(md).toContain('| ~~`index`~~ | — | removed | — | — |');
    expect(md).toContain('<summary>Unchanged packages (1): <code>@acme/utils</code></summary>');
  });

  it('never collapses a package that failed its limit even if size is unchanged', () => {
    const base: Runner.Measurement[] = [
      {
        key: '@acme/over',
        displayName: '@acme/over',
        relativePath: 'packages/over',
        entries: [{ name: 'index', size: 6000, sizeLimit: 5000, passed: false }],
      },
      {
        key: '@acme/ok',
        displayName: '@acme/ok',
        relativePath: 'packages/ok',
        entries: [{ name: 'index', size: 1000, sizeLimit: 5000, passed: true }],
      },
    ];

    const report = Diff.compare(base, base);
    const md = Markdown.render(report);

    expect(md).toContain('❌ 1 of 2 entries exceeded limit');
    expect(md).toContain('| `index` | 6 kB | 0 B (0%) | 5 kB | ❌ |');
    expect(md).toContain('<summary>Unchanged packages (1): <code>@acme/ok</code></summary>');
  });

  it('renders single-package unchanged report directly without collapsing into details', () => {
    const measurement: Runner.Measurement[] = [
      {
        key: 'my-lib',
        displayName: 'my-lib',
        relativePath: '.',
        entries: [{ name: 'index', size: 1_250_000, sizeLimit: 2_000_000, passed: true }],
      },
    ];

    const report = Diff.compare(measurement, measurement, { baseRef: 'abcdef123456' });
    const md = Markdown.render(report);

    expect(md).not.toContain('<details>');
    expect(md).toContain('### `my-lib`');
    expect(md).toContain('| `index` | 1.25 MB | 0 B (0%) | 2 MB | ✅ |');
  });

  it('escapes pipe characters in entry names and renders time column when present', () => {
    const head: Runner.Measurement[] = [
      {
        key: 'app',
        displayName: 'app',
        relativePath: '.',
        entries: [
          {
            name: 'client | modern',
            size: 10000,
            running: 0.1,
            loading: 0.4,
            passed: true,
          },
        ],
      },
    ];

    const report = Diff.compare(head, undefined);
    const md = Markdown.render(report);

    expect(md).toContain('| Entry | Size | Time | Limit | Status |');
    expect(md).toContain('| `client \\| modern` | 10 kB | 500 ms | — | ✅ |');
  });

  it('truncates gracefully when exceeding maxLength', () => {
    const head: Runner.Measurement[] = Array.from({ length: 40 }, (_, i) => ({
      key: `@acme/pkg-${i}`,
      displayName: `@acme/pkg-${i}`,
      relativePath: `packages/pkg-${i}`,
      entries: [{ name: 'index', size: 1000 + i, sizeLimit: 5000, passed: true }],
    }));

    const report = Diff.compare(head, undefined);
    const md = Markdown.render(report, { maxLength: 600 });

    expect(md.length).toBeLessThanOrEqual(600);
    expect(md).toContain('Report truncated');
  });
});
