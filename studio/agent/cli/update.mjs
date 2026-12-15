// ---------------------------------------------------------------------------
// sergio update — a person's checkout follows releases, not a branch
// ---------------------------------------------------------------------------
// install.sh leaves the checkout at the newest release tag. This moves it to
// the next one: fetch the tags, check the newest out, reinstall (bun install,
// which composes the plugin again), and say what the releases in between
// changed, from CHANGELOG.md. A checkout on a branch is a developer's, and is
// left to git; a checkout with changes of its own is not touched.
//
//   sergio update [--to=vX.Y.Z]
// ---------------------------------------------------------------------------

import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { enginePackage, engineRoot } from "./engine.mjs";

function git(root, ...args) {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function gitOr(root, fallback, ...args) {
  try {
    return git(root, ...args);
  } catch {
    return fallback;
  }
}

/** Dependencies again, the way install.sh put them: through mise when it is there. */
function install(root) {
  const viaMise = spawnSync("mise", ["--version"], { stdio: "ignore" }).status === 0;
  const [command, args] = viaMise ? ["mise", ["exec", "--", "bun", "install", "--frozen-lockfile"]] : ["bun", ["install", "--frozen-lockfile"]];
  const done = spawnSync(command, args, { cwd: root, stdio: "inherit" });
  if (done.status !== 0) throw new Error(`${command} ${args.join(" ")} failed in ${root}`);
}

/** The changelog's sections newer than `from`, down to it, as the file has them. */
export function changesSince(changelog, from) {
  const sections = changelog.split(/^(?=## )/m).filter((part) => part.startsWith("## "));
  const kept = [];
  for (const section of sections) {
    const version = /^## \[?v?(\d+\.\d+\.\d+)/.exec(section)?.[1];
    if (version === from) break;
    kept.push(section.trimEnd());
  }
  return kept.join("\n\n");
}

/** Whether release tag `a` (vX.Y.Z) comes after `b`. */
function newer(a, b) {
  const parts = (tag) => tag.replace(/^v/, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/**
 * Moves the checkout to the newest release (or `--to=<tag>`). Writes what it
 * did to `out`; returns the exit code.
 */
export function update(args, out = process.stdout, deps = {}) {
  const root = deps.root ?? engineRoot();
  const say = (line) => out.write(`${line}\n`);
  const to = args.find((arg) => arg.startsWith("--to="))?.slice("--to=".length);

  // Before git is asked: a package unpacked inside some repository is inside
  // a work tree, and that repository is not Sergio's to move.
  if (enginePackage(root)) {
    say(`sergio update: ${root} is an engine package, not a checkout; what installed it replaces it`);
    return 1;
  }
  if (gitOr(root, "", "rev-parse", "--is-inside-work-tree") !== "true") {
    say(`sergio update: ${root} is not a git checkout; install a new one with install.sh`);
    return 1;
  }
  const branch = gitOr(root, "", "symbolic-ref", "--quiet", "--short", "HEAD");
  if (branch) {
    say(`sergio update: this checkout follows the branch ${branch}: a developer's. Update it with git pull (then bun install).`);
    return 1;
  }
  if (git(root, "status", "--porcelain", "--untracked-files=no")) {
    say(`sergio update: ${root} has changes of its own; commit or stash them, then run update again.`);
    return 1;
  }

  const current = gitOr(root, null, "describe", "--tags", "--exact-match", "HEAD");
  git(root, "fetch", "--quiet", "--tags", "origin");
  const target = to ?? gitOr(root, "", "tag", "--list", "v*", "--sort=-v:refname").split("\n")[0];
  if (!target) {
    say("sergio update: the repository has no release yet.");
    return 1;
  }
  if (target === current) {
    say(`Sergio is already ${current}, the newest release.`);
    return 0;
  }

  git(root, "-c", "advice.detachedHead=false", "checkout", "--quiet", target);
  (deps.install ?? install)(root);

  const back = current !== null && newer(current, target);
  say(`Sergio ${current ?? git(root, "rev-parse", "--short", "HEAD@{1}")} → ${target}${back ? " (an older release)" : ""}`);
  let changelog = "";
  try {
    changelog = readFileSync(join(root, "CHANGELOG.md"), "utf-8");
  } catch {
    // An archive without its changelog: the versions have to do.
  }
  // Going back, the newer releases' changes are not new: nothing to tell.
  const changes = current && !back ? changesSince(changelog, current.replace(/^v/, "")) : "";
  if (changes) say(`\nWhat changed:\n\n${changes}\n`);
  say("Codex keeps its own copy of the plugin: if you use Codex, run sergio init <studio folder> again.");
  return 0;
}
