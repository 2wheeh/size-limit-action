import type * as Diff from './Diff.js';

export const MAX_COMMENT_LENGTH = 65_000;

function sanitizeCommentId(commentId: string): string {
  const cleaned = commentId
    .replaceAll('<', '')
    .replaceAll('>', '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/-{2,}/g, '-')
    .trim();
  return cleaned.length > 0 ? cleaned : 'default';
}

export function buildMarker(commentId: string): string {
  return `<!-- size-limit-action:id=${sanitizeCommentId(commentId)} -->`;
}

function formatBytes(bytes: number): string {
  const abs = Math.abs(bytes);
  const sign = bytes < 0 ? '-' : '';

  if (abs < 1000) {
    return `${sign}${abs} B`;
  }

  const units = ['kB', 'MB', 'GB'];
  let value = abs;
  let unitIndex = -1;
  while (value >= 1000 && unitIndex < units.length - 1) {
    value /= 1000;
    unitIndex += 1;
  }

  const formatted = Number(value.toFixed(2)).toString();
  return `${sign}${formatted} ${units[unitIndex]}`;
}

function formatSignedBytes(bytes: number): string {
  if (bytes > 0) {
    return `+${formatBytes(bytes)}`;
  }
  return formatBytes(bytes);
}

function formatTime(seconds: number): string {
  if (seconds >= 1) {
    return `${(Math.ceil(seconds * 10) / 10).toFixed(1)} s`;
  }
  return `${Math.ceil(seconds * 1000)} ms`;
}

function escapeTableCell(value: string): string {
  return value.replaceAll('|', '\\|').replace(/[\r\n]+/g, ' ');
}

function formatCodeSpan(value: string): string {
  const escaped = escapeTableCell(value);
  if (!escaped.includes('`')) {
    return `\`${escaped}\``;
  }
  return `\`\` ${escaped} \`\``;
}

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function formatDiffCell(entry: Diff.Entry): string {
  if (entry.status === 'added') {
    return 'new';
  }
  if (entry.status === 'removed') {
    return 'removed';
  }
  if (entry.deltaBytes === undefined) {
    return '—';
  }
  if (entry.deltaBytes === 0) {
    return '0 B (0%)';
  }
  const bytesPart = formatSignedBytes(entry.deltaBytes);
  if (entry.deltaPercent === null || entry.deltaPercent === undefined) {
    return bytesPart;
  }
  const sign = entry.deltaPercent > 0 ? '+' : '';
  return `${bytesPart} (${sign}${entry.deltaPercent.toFixed(2)}%)`;
}

function formatStatusCell(entry: Diff.Entry): string {
  if (entry.status === 'removed') {
    return '—';
  }
  if (entry.passed === true) {
    return '✅';
  }
  if (entry.passed === false) {
    return '❌';
  }
  return '—';
}

function formatTimeCell(entry: Diff.Entry): string {
  const total =
    entry.headRunning !== undefined || entry.headLoading !== undefined
      ? (entry.headRunning ?? 0) + (entry.headLoading ?? 0)
      : undefined;
  if (total === undefined) {
    return '—';
  }
  return formatTime(total);
}

function hasAnyTimeMetric(pkg: Diff.Package): boolean {
  return pkg.entries.some(
    (e) =>
      e.headRunning !== undefined ||
      e.headLoading !== undefined ||
      e.baseRunning !== undefined ||
      e.baseLoading !== undefined,
  );
}

function renderPackageSection(pkg: Diff.Package, hasBase: boolean): string {
  const badge = pkg.status === 'added' ? ' 🆕' : pkg.status === 'removed' ? ' 🗑️' : '';
  const showTime = hasAnyTimeMetric(pkg);

  const headers = ['Entry', 'Size'];
  if (hasBase) headers.push('Diff');
  if (showTime) headers.push('Time');
  headers.push('Limit', 'Status');

  const lines: string[] = [
    `### ${formatCodeSpan(pkg.displayName)}${badge}`,
    `| ${headers.join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
  ];

  for (const entry of pkg.entries) {
    const entryName =
      entry.status === 'removed' ? `~~${formatCodeSpan(entry.name)}~~` : formatCodeSpan(entry.name);
    const sizeText = entry.headSize !== undefined ? formatBytes(entry.headSize) : '—';
    const limitText = entry.sizeLimit !== undefined ? formatBytes(entry.sizeLimit) : '—';

    const row = [entryName, sizeText];
    if (hasBase) row.push(formatDiffCell(entry));
    if (showTime) row.push(formatTimeCell(entry));
    row.push(limitText, formatStatusCell(entry));

    lines.push(`| ${row.join(' | ')} |`);
  }

  return lines.join('\n');
}

function renderSummaryLine(report: Diff.Report): string {
  if (report.packages.length === 0) {
    return 'No packages with `size-limit` configuration were found.';
  }

  const statusPart = report.passed
    ? `✅ All ${report.totalEntries} entr${report.totalEntries === 1 ? 'y' : 'ies'} within limit`
    : `❌ ${report.failedEntries} of ${report.totalEntries} entr${report.totalEntries === 1 ? 'y' : 'ies'} exceeded limit`;

  const parts = [statusPart, `Total size: **${formatBytes(report.totalHeadSize)}**`];

  if (report.hasBase) {
    const deltaText =
      report.totalDeltaBytes === 0 ? 'no change' : formatSignedBytes(report.totalDeltaBytes);
    const baseLabel = report.baseRef ? ` vs \`${report.baseRef.slice(0, 12)}\`` : '';
    parts.push(`Diff: **${deltaText}**${baseLabel}`);
  }

  return parts.join(' · ');
}

function buildDocument(
  report: Diff.Report,
  options: render.Options,
  omitCollapsedDetailsBody: boolean,
): string {
  const sections: string[] = [];

  if (options.includeMarker) {
    sections.push(buildMarker(options.commentId ?? 'default'));
  }

  sections.push('## 📦 Size Limit Report');
  sections.push(renderSummaryLine(report));

  if (report.packages.length === 0) {
    return sections.join('\n\n');
  }

  // Only collapse unchanged passing packages in multi-package reports.
  const canCollapseAny = report.packages.length > 1 && report.hasBase;
  const activePackages: Diff.Package[] = [];
  const unchangedPackages: Diff.Package[] = [];

  for (const pkg of report.packages) {
    if (canCollapseAny && !pkg.hasChanges && pkg.passed) {
      unchangedPackages.push(pkg);
    } else {
      activePackages.push(pkg);
    }
  }

  for (const pkg of activePackages) {
    sections.push(renderPackageSection(pkg, report.hasBase));
  }

  if (unchangedPackages.length > 0) {
    const namesPreview = unchangedPackages
      .map((p) => `<code>${escapeHtml(p.displayName)}</code>`)
      .join(', ');
    if (omitCollapsedDetailsBody) {
      sections.push(
        `<details>\n<summary>Unchanged packages (${unchangedPackages.length}): ${namesPreview}</summary>\n\n_Tables omitted to fit GitHub comment length limits. See the workflow Job Summary for full details._\n</details>`,
      );
    } else {
      const inner = unchangedPackages
        .map((pkg) => renderPackageSection(pkg, report.hasBase))
        .join('\n\n');
      sections.push(
        `<details>\n<summary>Unchanged packages (${unchangedPackages.length}): ${namesPreview}</summary>\n\n${inner}\n\n</details>`,
      );
    }
  }

  return sections.join('\n\n');
}

/**
 * Renders the Markdown report for PR comments and GitHub Step Summaries.
 */
export function render(report: Diff.Report, options: render.Options = {}): string {
  const maxLength = options.maxLength;
  const full = buildDocument(report, options, false);

  if (maxLength === undefined || full.length <= maxLength) {
    return full;
  }

  const compact = buildDocument(report, options, true);
  if (compact.length <= maxLength) {
    return compact;
  }

  const notice =
    '\n\n---\n_Report truncated to fit GitHub comment size limits. View the full report in the Actions Job Summary._';
  const sliceBudget = Math.max(0, maxLength - notice.length);
  return compact.slice(0, sliceBudget).trimEnd() + notice;
}

export declare namespace render {
  type Options = {
    commentId?: string;
    includeMarker?: boolean;
    maxLength?: number;
  };
}
