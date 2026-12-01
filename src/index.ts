import * as core from '@actions/core';
import * as Action from './action/index.js';

if (!process.env.VITEST) {
  Action.run().catch((error: unknown) => {
    core.setFailed(error instanceof Error ? error.message : String(error));
  });
}
