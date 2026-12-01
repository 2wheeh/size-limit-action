import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

function run(cmd, args, options = {}) {
  const output = execFileSync(cmd, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  });
  return typeof output === 'string' ? output.trim() : '';
}

function parseSemver(tag) {
  const match = /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareSemver(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function listRemoteSemverTags(majorTag) {
  const output = run('git', [
    'ls-remote',
    '--tags',
    '--refs',
    'origin',
    `refs/tags/${majorTag}.*.*`,
  ]);
  if (output.length === 0) return [];
  return output
    .split(/\r?\n/)
    .map((line) => line.split(/\s+/)[1])
    .filter((ref) => typeof ref === 'string' && ref.startsWith('refs/tags/'))
    .map((ref) => ref.replace('refs/tags/', ''))
    .filter((tagName) => parseSemver(tagName) !== null);
}

function extractChangelogNotes(version) {
  if (!existsSync('CHANGELOG.md')) return null;
  const lines = readFileSync('CHANGELOG.md', 'utf8').split(/\r?\n/);
  const heading = `## ${version}`;
  const start = lines.findIndex((line) => line.trim() === heading);
  if (start === -1) return null;

  const collected = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i].startsWith('## ')) break;
    collected.push(lines[i]);
  }
  const body = collected.join('\n').trim();
  return body.length > 0 ? body : null;
}

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const version = pkg.version;
if (typeof version !== 'string' || version.length === 0) {
  throw new Error('Missing package.json#version');
}

const tag = `v${version}`;
const existingRemoteTag = run('git', ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`]);
if (existingRemoteTag.length > 0) {
  console.log(`Tag ${tag} already exists on origin; skipping release.`);
  process.exit(0);
}

run('git', ['tag', '-a', tag, '-m', tag]);
run('git', ['push', 'origin', `refs/tags/${tag}`]);
console.log(`New tag: ${tag}`);

// Update floating major tag (e.g. v0, v1) only for the latest stable semver release in that major.
const currentSemver = parseSemver(tag);
if (currentSemver) {
  const majorTag = `v${currentSemver[0]}`;
  const allMajorTags = listRemoteSemverTags(majorTag);

  allMajorTags.sort((a, b) => compareSemver(parseSemver(a), parseSemver(b)));
  const latestInMajor = allMajorTags.at(-1);

  if (latestInMajor === tag) {
    run('git', ['tag', '-f', majorTag, tag]);
    run('git', ['push', 'origin', `refs/tags/${majorTag}`, '--force']);
    console.log(`Updated floating major tag ${majorTag} -> ${tag}`);
  } else {
    console.log(`Skipping ${majorTag} update: ${latestInMajor} is newer than ${tag}.`);
  }
} else {
  console.log(`Skipping floating major tag update for prerelease tag ${tag}.`);
}

// Create GitHub Release when running with gh CLI and GH_TOKEN.
if (process.env.GH_TOKEN || process.env.GITHUB_TOKEN) {
  const notes = extractChangelogNotes(version);
  const args = ['release', 'create', tag, '--title', tag];
  if (notes) {
    args.push('--notes', notes);
  } else {
    args.push('--generate-notes');
  }
  if (!currentSemver) {
    args.push('--prerelease');
  }
  run('gh', args, { stdio: 'inherit' });
}
