<img src="assets/icon.svg" width="64" height="95" alt="Size Limit logo">

# size-limit-action

Zero-config GitHub Action to track bundle sizes across single-package repos and monorepos with [`size-limit`](https://github.com/ai/size-limit).

> **Beta:** Currently supports **pnpm** only (single repos and monorepos). Support for npm, yarn, and bun is planned.

## Features

- **Zero-config discovery**: reads `pnpm-workspace.yaml` or falls back to the root package
- **All `size-limit` configs**: `package.json#size-limit`, `.size-limit`, `.size-limit.{json,jsonc,js,mjs,cjs,ts,mts,cts}`
- **Per-package execution**: runs in each package directory so catalogs and peer deps resolve cleanly
- **Isolated base comparison**: measures base in a temporary `git worktree` without touching your working tree
- **Matrix-safe PR comments**: marker-based upsert (`comment-id`) + Job Summary fallback on fork PRs (`403`)

## Usage

```yaml
- uses: actions/checkout@v4
- uses: pnpm/action-setup@v4
- uses: actions/setup-node@v4
  with:
    node-version: 24
    cache: pnpm

- uses: 2wheeh/size-limit-action@v0
```

With custom options:

```yaml
- uses: 2wheeh/size-limit-action@v0
  with:
    packages: |
      packages/web*
      !packages/internal-*
    skip-head-setup: true
    build-script: pnpm -r build
    comment-id: web-bundles
    comment-mode: on-change
```

## Inputs

| Input               | Default               | Description                                                                            |
| ------------------- | --------------------- | -------------------------------------------------------------------------------------- |
| `github-token`      | `${{ github.token }}` | Token for PR comments                                                                  |
| `packages`          | `auto`                | `auto` (workspace/root discovery) or newline-separated globs (`!` negation, `.` root)  |
| `install-script`    | `auto`                | Install command (`auto` → `pnpm install --frozen-lockfile`, `false` skips)             |
| `build-script`      | `auto`                | Build command (`auto` → root `pnpm run build` if defined, `false` skips)               |
| `skip-head-setup`   | `false`               | Skip install/build on HEAD when already built earlier (base worktree still runs setup) |
| `size-limit-args`   | `""`                  | Extra CLI args passed to `size-limit --json`                                           |
| `base-ref`          | PR base commit        | Comparison ref/SHA (`false` skips base comparison)                                     |
| `comment-id`        | `default`             | Marker ID for PR comment upsert                                                        |
| `comment-mode`      | `always`              | `always` \| `on-change` \| `none`                                                      |
| `fail-on-limit`     | `true`                | Fail when any entry exceeds its budget                                                 |
| `working-directory` | `.`                   | Repo root directory                                                                    |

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
