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
import { lstatSync, mkdirSync, readFileSync, realpathSync, rmdirSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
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

/** A path the manifest names, when it stays inside the package's folder. */
function inPackage(dir, path) {
  if (typeof path !== "string" || !path) return null;
  const full = resolve(dir, path);
  return full.startsWith(dir + sep) ? full : null;
}

function leadsTo(path, target) {
  try {
    return realpathSync.native(path) === realpathSync.native(target);
  } catch {
    return false;
  }
}

/**
 * Remove a link that leads elsewhere. A junction is removed as a directory.
 * Gone already is removed: another `sergio` starting in the same folder may
 * have removed it between our look and our removal.
 */
function removeLink(path) {
  try {
    unlinkSync(path);
  } catch (error) {
    if (error?.code === "ENOENT") return;
    try {
      rmdirSync(path);
    } catch (again) {
      if (again?.code !== "ENOENT") throw again;
    }
  }
}

/**
 * Make the link; false when another `sergio` starting in the same folder made
 * it first, which is only so if it leads where this one would have.
 */
function makeLink(target, path) {
  try {
    symlinkSync(target, path, "junction");
    return true;
  } catch (error) {
    if (error?.code === "EEXIST" && leadsTo(path, target)) return false;
    throw error;
  }
}

/**
 * Make the links a package's manifest lists and its archive does not carry.
 *
 * On Windows a package manager links a workspace into node_modules with a
 * junction, which holds an absolute path: an archive would carry the path of
 * the machine that built it. So a Windows package is packed without them,
 * `engine.json` lists them (`links`: `path` and `target`, relative to the
 * package's folder), and they are made here, where the folder is: at the first
 * start, and again when the folder was moved and they lead to where it was.
 * Elsewhere the archive carries its links and the manifest lists none.
 *
 * Returns how many were made. Nothing is done in a checkout.
 */
export function ensurePackageLinks(root = engineRoot()) {
  const manifest = enginePackage(root);
  if (!manifest || !Array.isArray(manifest.links)) return 0;
  const dir = resolve(root, "..");
  let made = 0;
  for (const link of manifest.links) {
    const path = inPackage(dir, link?.path);
    const target = inPackage(dir, link?.target);
    if (!path || !target || leadsTo(path, target)) continue;
    try {
      // A link that leads elsewhere is replaced; a folder of files is not ours to remove.
      let info = null;
      try {
        info = lstatSync(path);
      } catch {
        // Nothing there yet.
      }
      if (info && !info.isSymbolicLink()) continue;
      if (info) removeLink(path);
      mkdirSync(dirname(path), { recursive: true });
      if (makeLink(target, path)) made += 1;
    } catch (error) {
      // Another `sergio` starting at the same moment may have made it since.
      if (leadsTo(path, target)) continue;
      throw new Error(`${path} could not be linked to ${target} (${error instanceof Error ? error.message : String(error)}). The engine's folder has to be writable.`);
    }
  }
  return made;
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
