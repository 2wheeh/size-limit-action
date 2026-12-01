import * as v from 'valibot';
import { WorkspacePatternsSchema } from '../../internal/packageJson.js';

export const PnpmWorkspaceSchema = v.object({
  packages: v.optional(v.fallback(WorkspacePatternsSchema, [])),
});
