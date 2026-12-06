// ---------------------------------------------------------------------------
// The engine: this checkout, wherever it is, seen from Sergio's command.
// ---------------------------------------------------------------------------
// A plugin or a package installed into a harness is a thin thing; the studio
// itself (runtimes, node_modules, the voice's Python) stays in the checkout
// a person cloned and installed. Everything that hands a harness a command to
// run asks this module where that checkout is, so nothing depends on the
// directory the harness was started in.
// ---------------------------------------------------------------------------

import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The repository root this file belongs to, with symbolic links resolved. */
export function engineRoot() {
  return realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", ".."));
}

/** The command a harness runs: `bin/sergio` in this checkout. */
export function engineCommand(root = engineRoot()) {
  return join(root, "bin", "sergio");
}

/**
 * The manifest of the engine package this code is in, or null in a checkout.
 * A package (tools/package-engine.mjs, ADR-0062) keeps the code in `app/` and
 * says what it is in `engine.json` beside it.
 */
export function enginePackage(root = engineRoot()) {
  try {
    const manifest = JSON.parse(readFileSync(join(root, "..", "engine.json"), "utf-8"));
    return manifest && manifest.name === "sergio-engine" ? manifest : null;
  } catch {
    return null;
  }
}

/** The commit a package was built from; null when its manifest is of another release than the code. */
function packagedCommit(root, version) {
  const manifest = enginePackage(root);
  if (!manifest || manifest.version !== version) return null;
  return typeof manifest.commit === "string" && manifest.commit ? manifest.commit : null;
}

/** The release this checkout is, and the commit, when the package's manifest or git can say. */
export function engineVersion(root = engineRoot()) {
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf-8"));
  // The manifest first: a package unpacked inside some repository is not at
  // that repository's commit.
  let commit = packagedCommit(root, version);
  if (commit) return { version, commit };
  try {
    commit = execFileSync("git", ["-C", root, "rev-parse", "--short=12", "HEAD"], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    // Neither a package nor a git checkout: the version alone has to do.
  }
  return { version, commit };
}
