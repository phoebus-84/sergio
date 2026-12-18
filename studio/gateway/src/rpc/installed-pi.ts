// ---------------------------------------------------------------------------
// The Pi installed with the repository
// ---------------------------------------------------------------------------
// `npm install` at the repository's root installs Pi
// (@earendil-works/pi-coding-agent, a dependency of the studio's agent): the
// version the gateway's client is tested against. Its package exports no
// path a resolver may ask for, so it is found by the folders Node would look
// in.
// ---------------------------------------------------------------------------

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const PACKAGE = "@earendil-works/pi-coding-agent";

/** The installed Pi's entry point (`node <cli>` starts it) and version, or null when none is installed. */
export function installedPi(from: string = import.meta.url): { cli: string; version: string } | null {
  const require = createRequire(from);
  for (const folder of require.resolve.paths(PACKAGE) ?? []) {
    const manifest = join(folder, PACKAGE, "package.json");
    if (!existsSync(manifest)) continue;
    try {
      const pkg = JSON.parse(readFileSync(manifest, "utf-8")) as { version?: string; bin?: { pi?: string } };
      if (!pkg.bin?.pi) continue;
      const cli = join(dirname(manifest), pkg.bin.pi);
      if (existsSync(cli)) return { cli, version: pkg.version ?? "unknown" };
    } catch {
      continue;
    }
  }
  return null;
}
