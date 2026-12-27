// git in a folder of the library is run in one place, studio/runtime's
// library-git.ts, where nothing the repository's settings name is run
// (ADR-0114). This reads the sources, and fails when another starts git: it
// uses that one, or is named here with the folder it runs git in.

import { strict as assert } from "node:assert";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";

const ROOT = join(import.meta.dirname, "..", "..");
const SKIP = new Set(["node_modules", "dist", "test", "tests", "bindings", "build", ".svelte-kit", "docs", "public", "static"]);

function* sources(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name) || entry.name.startsWith(".")) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* sources(path);
    else if (/\.(ts|mts|mjs|js|cjs|tsx)$/.test(entry.name)) yield path;
  }
}

/** Who runs git, and in which folder. */
const GIT = {
  "studio/runtime/src/library-git.ts": "a channel's: the place itself",
  "packages/render-worker/src/code-sync.ts": "the engine's own checkout, sent to a render machine",
  "packages/render-worker/src/engine.ts": "the engine's own checkout, on a render machine",
  "studio/agent/cli/engine.mjs": "the engine's own folder: which commit it is",
  "studio/agent/cli/update.mjs": "the engine's own checkout",
  "studio/agent/src/issue-report.ts": "the engine's own folder: which commit it is",
};

/**
 * Whether a source starts git: its name as the first argument of a call, or the
 * first word of a line for a shell, or after `env`. It does not see a program
 * held in a variable, a name put together, a line of a shell that does something
 * else first, nor a library or a harness that starts git by itself; and that a
 * file named above goes on running it in the folder said there is for whoever
 * reviews a change of it.
 */
const startsGit = (text) => /\b\w+\(\s*["'`](?:\/usr\/bin\/)?git(?:\.exe)?["'`]\s*[,)]/.test(text)
  || /\b(?:exec|execSync|spawn|spawnSync|run|sh)\w*\(\s*["'`]git\s/.test(text)
  || /["'`](?:\/usr\/bin\/)?env["'`]\s*,\s*\[\s*["'`]git["'`]/.test(text)
  || /["'`](?:\/bin\/)?(?:sh|bash)["'`]\s*,\s*\[\s*["'`]-c["'`]\s*,\s*["'`]git\s/.test(text);

test("it sees git however it is usually started", () => {
  for (const text of ['spawn("git", [a])', 'execFileSync("git", ["-C", dir])', "run('git', args)", 'exec("git status")', "execSync(`git -C ${dir} add -A`)", 'spawn("env", ["git", a])', 'spawn("sh", ["-c", "git log"])', 'spawn("git.exe", [])']) assert.ok(startsGit(text), text);
  for (const text of ['spawn("gitk", [])', '["git", "node"]', 'say("git is not on PATH")']) assert.ok(!startsGit(text), text);
});

test("git in a library is run by library-git.ts alone", () => {
  const found = [];
  for (const top of ["studio", "packages", "integrations"]) {
    for (const file of sources(join(ROOT, top))) {
      if (startsGit(readFileSync(file, "utf-8").replace(/^\s*(\/\/|\*|\/\*).*$/gm, ""))) found.push(relative(ROOT, file).split("\\").join("/"));
    }
  }
  assert.deepEqual(found.sort(), Object.keys(GIT).sort(), "use libraryGit (studio/runtime/src/library-git.ts), or say here whose folder it is, when it is not the library's");
});
