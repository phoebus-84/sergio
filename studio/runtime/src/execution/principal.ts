// ---------------------------------------------------------------------------
// Who the CLI is
// ---------------------------------------------------------------------------
// The CLI has no bearer token to present; what it has is the filesystem. A
// caller that can read the operator key is the operator (avg-qr4.3). One that
// cannot is headless: it may request approval but not grant it.
// ---------------------------------------------------------------------------

import { fileURLToPath } from "node:url";
import * as path from "node:path";
import { readOperatorKey, OPERATOR_KEY_ENV, HEADLESS_ENV } from "@studio/contracts/src/operator-key.mjs";
import type { Principal } from "./types.js";

/** Where the gateway writes the key: studio/gateway/.operator-key. */
export function defaultOperatorKeyPath(): string {
  // dist/src/execution/principal.js or src/execution/principal.ts → studio/runtime
  const here = path.dirname(fileURLToPath(import.meta.url));
  const runtimeRoot = here.includes(`${path.sep}dist${path.sep}`)
    ? path.resolve(here, "..", "..", "..")
    : path.resolve(here, "..", "..");
  return path.resolve(runtimeRoot, "..", "gateway", ".operator-key");
}

/** Whether HEADLESS_ENV says that an agent is the caller: any non-empty value but "0" counts. */
export function isHeadless(env: NodeJS.ProcessEnv = process.env): boolean {
  const headless = env[HEADLESS_ENV];
  return !!headless && headless !== "0";
}

/** The operator key's file, as the gateway and the command line read it. */
export const operatorKeyFile = (env: NodeJS.ProcessEnv = process.env): string => env[OPERATOR_KEY_ENV] || defaultOperatorKeyPath();

export function resolveCliCredential(
  env: NodeJS.ProcessEnv = process.env,
): { principal: Principal; operatorKey: string | null } {
  // avg-qr4.3 final review, I4: Pi's shell runs `vpr` as the operator's own
  // user, and the default key path below made it the operator by accident —
  // `vpr approve` from Pi's bash tool signed a human grant. A headless caller
  // is an agent and the key is not even read. The gateway sets HEADLESS_ENV
  // in Pi's environment (`piSpawnEnv`).
  //
  // This guards against accidents, not against a process that unsets the
  // variable or reads the key file itself: that boundary is avg-qr4.8's OS
  // isolation.
  if (isHeadless(env)) return { principal: "agent", operatorKey: null };
  const operatorKey = readOperatorKey(operatorKeyFile(env));
  return operatorKey ? { principal: "operator", operatorKey } : { principal: "agent", operatorKey: null };
}
