// ---------------------------------------------------------------------------
// Where the engine's own pipelines are
// ---------------------------------------------------------------------------

import { createRequire } from "node:module";
import * as path from "node:path";

/**
 * The folder of the engine's manifests: `AVG_BUILTIN_PIPELINES` when the
 * operator sets it, else `@studio/pipelines`' own, resolved through the package
 * (ADR-0026). Undefined where neither is.
 */
export function enginesPipelines(): string | undefined {
  if (process.env.AVG_BUILTIN_PIPELINES) return process.env.AVG_BUILTIN_PIPELINES;
  try {
    return path.join(path.dirname(createRequire(import.meta.url).resolve("@studio/pipelines/package.json")), "pipelines");
  } catch {
    return undefined;
  }
}
