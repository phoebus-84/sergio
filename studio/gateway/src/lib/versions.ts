import { createRequire } from "node:module";
import { engineVersion } from "@studio/agent/cli/engine.mjs";

/**
 * What this gateway is, for a client that has to decide whether it can talk
 * to it: the release of Sergio it runs from, and the version of the contracts
 * (`@studio/contracts`: the schemas of everything the gateway serves and the
 * library holds) that release was built against.
 *
 * A client that ships with one engine and meets another — a desktop
 * application whose engine was updated under it, a browser studio pointed at
 * an older gateway — compares `contracts` with the version it was built
 * against, by the package's own policy
 * (studio/contracts/docs/compatibility-policy.md): a breaking change is a new
 * major, an addition a new minor.
 */
export interface EngineVersions {
  engine: { version: string; commit: string | null };
  contracts: string;
}

let cached: EngineVersions | undefined;

export function engineVersions(): EngineVersions {
  if (!cached) {
    const contracts = createRequire(import.meta.url)("@studio/contracts/package.json") as { version: string };
    cached = { engine: engineVersion(), contracts: contracts.version };
  }
  return cached;
}
