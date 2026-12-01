const SECRET_INPUT_ENV_PATTERN = /^INPUT_GITHUB[-_]TOKEN$/i;

/**
 * Returns a copy of `sourceEnv` stripped of GitHub Action token input variables
 * so untrusted install/build/size-limit child processes cannot read comment tokens.
 */
export function createSanitizedChildEnv(
  sourceEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const sanitized: Record<string, string> = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue;
    if (SECRET_INPUT_ENV_PATTERN.test(key)) continue;
    sanitized[key] = value;
  }
  return sanitized;
}

/**
 * Removes GitHub Action token input variables from the current process environment
 * after `readInputs()` has captured them in memory.
 */
export function scrubTokenInputEnv(targetEnv: NodeJS.ProcessEnv = process.env): void {
  for (const key of Object.keys(targetEnv)) {
    if (SECRET_INPUT_ENV_PATTERN.test(key)) {
      delete targetEnv[key];
    }
  }
}
