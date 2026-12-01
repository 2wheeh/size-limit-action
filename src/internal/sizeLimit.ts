import * as v from 'valibot';

const FiniteNumberSchema = v.pipe(v.number(), v.finite());

const SizeLimitEntrySchema = v.object({
  name: v.string(),
  size: v.optional(FiniteNumberSchema),
  sizeLimit: v.optional(FiniteNumberSchema),
  passed: v.optional(v.boolean()),
  running: v.optional(FiniteNumberSchema),
  loading: v.optional(FiniteNumberSchema),
});

const SizeLimitErrorSchema = v.object({
  error: v.string(),
});

const SizeLimitOutputSchema = v.union([SizeLimitErrorSchema, v.array(SizeLimitEntrySchema)]);

export type SizeLimitEntry = v.InferOutput<typeof SizeLimitEntrySchema>;

/**
 * Splits a CLI argument string into an argv array, supporting single/double quotes
 * and backslash escapes.
 */
export function parseCliArgs(input: string): string[] {
  const args: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let tokenStarted = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === undefined) continue;

    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      } else {
        current += ch;
      }
      continue;
    }

    if (inDouble) {
      if (ch === '"') {
        inDouble = false;
      } else if (ch === '\\' && i + 1 < input.length) {
        const next = input[i + 1];
        if (next === '"' || next === '\\' || next === '$' || next === '`') {
          current += next;
          i += 1;
        } else {
          current += ch;
        }
      } else {
        current += ch;
      }
      continue;
    }

    if (/\s/.test(ch)) {
      if (tokenStarted) {
        args.push(current);
        current = '';
        tokenStarted = false;
      }
      continue;
    }

    if (ch === "'") {
      inSingle = true;
      tokenStarted = true;
      continue;
    }

    if (ch === '"') {
      inDouble = true;
      tokenStarted = true;
      continue;
    }

    if (ch === '\\' && i + 1 < input.length) {
      const next = input[i + 1];
      if (next !== undefined) {
        current += next;
        i += 1;
        tokenStarted = true;
      }
      continue;
    }

    current += ch;
    tokenStarted = true;
  }

  if (inSingle || inDouble) {
    throw new Error(`Unterminated quote in size-limit-args: ${input}`);
  }

  if (tokenStarted) {
    args.push(current);
  }

  return args;
}

function tryExtractTrailingJson(stdout: string): unknown {
  for (let i = stdout.length - 1; i >= 0; i -= 1) {
    const ch = stdout[i];
    if (ch !== '[' && ch !== '{') continue;
    const candidate = stdout.slice(i).trim();
    if (!candidate.endsWith(']') && !candidate.endsWith('}')) continue;
    try {
      return JSON.parse(candidate);
    } catch {
      // Keep scanning earlier brackets
    }
  }
  return undefined;
}

/**
 * Parses `size-limit --json` stdout into normalized entry results.
 *
 * - Budget exceeded: `size-limit --json` exits with code 1 while emitting a valid JSON array (`passed: false`).
 * - Missing files (`config.missed`): `size-limit --json` exits with code 1 while emitting `size: 0, passed: true`;
 *   any non-zero exit code without a `passed: false` entry is treated as a measurement error.
 * - Internal/config error: emits `{ "error": "..." }`.
 * - Stdout noise: recovers trailing JSON payload if leading warnings were printed.
 */
export function parseSizeLimitOutput(stdout: string, exitCode = 0): SizeLimitEntry[] {
  const trimmed = stdout.trim();
  if (trimmed.length === 0) {
    throw new Error('size-limit produced empty output.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    parsed = tryExtractTrailingJson(trimmed);
  }

  if (parsed === undefined) {
    const excerpt = trimmed.slice(0, 500);
    throw new Error(`Failed to parse size-limit JSON output:\n${excerpt}`);
  }

  const result = v.safeParse(SizeLimitOutputSchema, parsed);
  if (!result.success) {
    throw new Error(`Invalid size-limit JSON output: ${v.summarize(result.issues)}`);
  }

  if (!Array.isArray(result.output)) {
    throw new Error(`size-limit reported an error:\n${result.output.error}`);
  }

  if (exitCode !== 0 && !result.output.some((entry) => entry.passed === false)) {
    throw new Error(
      `size-limit exited with code ${exitCode} without any exceeded budget (e.g. missing bundle files matching configured path).`,
    );
  }

  return result.output;
}
