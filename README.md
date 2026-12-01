<img src="assets/icon.svg" width="64" height="95" alt="Size Limit logo">

# size-limit-action

Zero-config GitHub Action to track bundle sizes across single-package repos and monorepos with [`size-limit`](https://github.com/ai/size-limit).

## Features

- **Zero-config discovery** uses `pnpm-workspace.yaml`, `package.json#workspaces`, or `lerna.json`, with a root package fallback.
- **Automatic package manager detection** selects pnpm, npm, Yarn Classic, Yarn Berry, or Bun independently on HEAD and BASE.
- **All `size-limit` configs**: `package.json#size-limit`, `.size-limit`, `.size-limit.{json,jsonc,js,mjs,cjs,ts,mts,cts}`
- **Per-package execution**: runs in each package directory so catalogs and peer deps resolve cleanly
- **Isolated base comparison**: measures base in a temporary `git worktree` without touching your working tree
- **Matrix-safe PR comments**: marker-based upsert (`comment-id`) + Job Summary fallback on fork PRs (`403`)

## Usage

The default inputs work for npm projects after Node is available.

```yaml
- uses: actions/checkout@v4
- uses: actions/setup-node@v4
  with:
    node-version: 24

- uses: 2wheeh/size-limit-action@v0
```

For pnpm or Yarn projects, set up the corresponding package manager before the action. If the comparison spans a package manager migration, make both executables available in the job.

This Bun monorepo example measures selected workspace packages and explicitly selects Bun for both revisions.

```yaml
- uses: actions/checkout@v4
- uses: actions/setup-node@v4
  with:
    node-version: 24
- uses: oven-sh/setup-bun@v2

- uses: 2wheeh/size-limit-action@v0
  with:
    package-manager: bun
    packages: |
      packages/*
      !packages/internal-*
    comment-mode: on-change
```

## Inputs

| Input               | Default               | Description                                                                                                                                                                   |
| ------------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `github-token`      | `${{ github.token }}` | Token for PR comments                                                                                                                                                         |
| `packages`          | `auto`                | Discover from `pnpm-workspace.yaml`, `package.json#workspaces`, or `lerna.json` with a root fallback, or provide newline-separated globs (`!` negates, `.` selects the root). |
| `package-manager`   | `auto`                | Detect independently on HEAD and BASE, or select `pnpm`, `npm`, `yarn`, or `bun` for both.                                                                                    |
| `install-script`    | `auto`                | Install command. `auto` uses the detected manager's frozen install when a lockfile exists and a regular install otherwise. `false` skips.                                     |
| `build-script`      | `auto`                | Build command. `auto` runs `<pm> run build` if the root manifest defines a build script. `false` skips.                                                                       |
| `skip-head-setup`   | `false`               | Skip install/build on HEAD when already built earlier (base worktree still runs setup)                                                                                        |
| `size-limit-args`   | `""`                  | Extra CLI args passed to `size-limit --json`                                                                                                                                  |
| `base-ref`          | PR base commit        | Comparison ref/SHA (`false` skips base comparison)                                                                                                                            |
| `comment-id`        | `default`             | Marker ID for PR comment upsert                                                                                                                                               |
| `comment-mode`      | `always`              | `always` \| `on-change` \| `none`                                                                                                                                             |
| `fail-on-limit`     | `true`                | Fail when any entry exceeds its budget                                                                                                                                        |
| `working-directory` | `.`                   | Repo root directory                                                                                                                                                           |

## Outputs

| Output          | Description                                    |
| --------------- | ---------------------------------------------- |
| `passed`        | `"true"` if all budgets passed, else `"false"` |
| `has-changes`   | `"true"` if any size changed vs base           |
| `report-json`   | Compact JSON comparison report                 |
| `pr-comment-id` | Created/updated GitHub comment ID              |

## Development

```bash
pnpm install
pnpm check   # vp check
pnpm test    # vp test run
pnpm build   # vp pack -> dist/index.js
```
