// Who writes in a library, and by what
//
// A file of the library is written, renamed or taken away by the history
// function (file-history.mjs) or by guarded-write.mjs, which ask for its place
// (doors.mjs). This walks the sources of the workspaces that work on a library,
// and fails on one that does it another way and is in neither list below, and
// on one of either list that does more of it, or less, than is said there: the
// second list only shrinks.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const STUDIO = fileURLToPath(new URL("../../", import.meta.url));
const TREES = ["gateway/src", "agent/src", "agent/mcp", "style/src", "episode/src", "film/src", "cast/src", "adapters/src", "runtime/src"];
const CALLS = "writeFile appendFile rename rm rmdir unlink copyFile cp link symlink truncate".split(" ").flatMap((name) => [name, `${name}Sync`]).concat("createWriteStream");

/** Those that write no file a level is read by, or write one of the engine's own: why, and each call with how many times it is written. */
const APART = {
  "gateway/src/agent/session-record.ts": ["the engine's record of a unit's session, by its own appender", "appendFile"],
  "gateway/src/auth/token.ts": ["the credentials, outside the library", "writeFileSync"],
  "gateway/src/requests/keys.ts": ["the engine's own .requests", "rename rm×4 writeFile×2"],
  "gateway/src/rpc/claude-manager.ts": ["a session's folder, outside the library", "rmSync×2"],
  "gateway/src/rpc/codex-manager.ts": ["a session's folder, outside the library", "rmSync×3"],
  "gateway/src/rpc/run-choice.ts": ["the gateway's own file, outside the library", "renameSync rmSync writeFileSync"],
  "gateway/src/server.ts": ["the gateway's address, outside the library", "renameSync rmSync unlinkSync writeFileSync"],
  "gateway/src/workspace/media-measures.ts": ["the cache of measures", "rename×3 rm×4 writeFile×2"],
  "agent/src/capability-tools.ts": ["in a run's staging", "writeFileSync×2"],
  "agent/src/comfyui-speech.ts": ["in a temporary folder", "rmSync writeFileSync"],
  "agent/src/issue-report.ts": ["a draft beside the studio's folder, not in a level", "writeFileSync"],
  "agent/src/long-extend-tools.ts": ["in a run's staging", "writeFileSync×3"],
  "agent/src/media-meaning.ts": ["the cache of an index", "renameSync rmSync"],
  "agent/src/motion-tools.ts": ["a temporary folder", "rmSync"],
  "agent/src/paid-work.ts": ["a run's staging", "rm"],
  "agent/src/qwen-rented.ts": ["in a run's staging", "createWriteStream"],
  "agent/src/rented-ledger.ts": ["the library's own .render", "renameSync rmSync×2 writeFileSync"],
  "agent/src/resolve-handoff.mjs": ["a file the person who runs it names", "link rm writeFile"],
  "agent/src/rig-tools.ts": ["a temporary folder", "rmSync"],
  "agent/src/vector-animation.ts": ["in a run's staging", "rm×3 writeFile"],
  "agent/mcp/state.ts": ["the harness's own state, outside the library", "appendFileSync renameSync writeFileSync"],
  "episode/src/local-media.ts": ["in a temporary folder", "writeFileSync"],
  "episode/src/media-derivatives.ts": ["in a temporary folder", "writeFileSync"],
  "episode/src/testing.ts": ["what tests make their libraries with", "cpSync×2 renameSync×2 writeFileSync×6"],
  "film/src/cut-lock.ts": ["a lock", "unlinkSync×2"],
  "film/src/footage.ts": ["a link the person's own file is brought in by, asked for before (placeAsked), and what a stopped making leaves", "rmSync symlinkSync"],
  "film/src/render-lease.ts": ["a lock", "unlinkSync×2"],
  "runtime/src/channel-repo.ts": ["the command line's: a channel's repository", "renameSync×2 writeFileSync×3"],
  "runtime/src/cli.ts": ["the command line's: the pairings Sergio ships", "writeFileSync"],
  "runtime/src/execution/takes.ts": ["the engine's store of takes, and a copy beside its place before it is asked for (putMade)", "copyFile×2 rename rm×3"],
  "runtime/src/media-remote.ts": ["the command line's: a channel's media", "createWriteStream linkSync rmSync×2 symlinkSync"],
  "runtime/src/ports/file-lock.ts": ["a lock", "unlink×2 writeFile×3"],
  "runtime/src/ports/filesystem.ts": ["the port a new workspace is made by, from the command line", "rm rmSync writeFileSync"],
  "runtime/src/references.ts": ["the command line's: a signed reference", "writeFileSync×2"],
  "runtime/src/sheet-review.ts": ["the engine's record of a person's review", "renameSync writeFileSync"],
  "runtime/src/theme-release.ts": ["the command line's: a theme's release", "cpSync renameSync×2 rmSync×2 writeFileSync×2"],
};

/** The names here are ones the code fixes: moved in the next change. */
const NEXT = {
  "gateway/src/routes/library-units.ts": "rmdir unlink",
  "gateway/src/workspace/create-units.ts": "rename rm×2 rmdir unlink writeFile",
  "agent/src/comfyui-workflows.ts": "rmSync writeFileSync",
  "agent/src/job-tools.ts": "renameSync rmSync writeFileSync",
  "agent/src/location-tools.ts": "rmSync×2 writeFile writeFileSync",
  "agent/src/mapillary-tools.ts": "writeFileSync",
  "agent/src/nonverbal-audio.ts": "writeFile",
  "agent/src/release-tools.ts": "copyFileSync×2 renameSync×2 rmSync×6 rmdirSync writeFileSync×3",
  "episode/src/archive-media.ts": "renameSync×2 rmSync×3 writeFileSync×3",
  "episode/src/episode-render.ts": "copyFileSync renameSync rmSync writeFileSync",
  "episode/src/kit-code.ts": "renameSync×2 writeFileSync×2",
  "episode/src/layout-sheet.ts": "rmSync",
  "episode/src/mapillary-produce.ts": "writeFileSync",
  "episode/src/media-output.ts": "linkSync×3 rmSync×3 writeFileSync×2",
  "episode/src/narration-manifest.ts": "renameSync writeFileSync",
  "episode/src/references.ts": "copyFileSync×2 rmSync writeFileSync",
  "episode/src/sheet-review.ts": "renameSync writeFileSync",
  "episode/src/take-align.ts": "renameSync writeFileSync",
  "episode/src/take-register.ts": "rmSync writeFileSync×2",
  "episode/src/take-verify.ts": "renameSync writeFileSync",
  "episode/src/template-code.ts": "renameSync×3 rmSync writeFileSync×4",
  "episode/src/version-compare.ts": "renameSync×4 rmSync×5 writeFileSync×2",
  "film/src/cut-render.ts": "rmSync",
  "cast/src/characters.ts": "renameSync writeFileSync×2",
  "adapters/src/adapters/captions.ts": "writeFileSync",
  "adapters/src/adapters/film.ts": "writeFileSync",
  "adapters/src/adapters/illustrations.ts": "copyFile renameSync rm",
  "adapters/src/adapters/render-qa.ts": "writeFileSync×2",
  "adapters/src/adapters/series.ts": "renameSync writeFileSync",
  "adapters/src/adapters/timing.ts": "writeFileSync",
};

/** The calls of node:fs that write, rename or remove, in a source: `rm×2 writeFile`. */
function callsOf(text) {
  const found = new Map();
  const code = text.replace(/^\s*(\/\/|\/?\*).*$/gm, "");
  for (const [, name] of code.matchAll(new RegExp(`(?:\\b(?:fs|fsp|handle)\\.(?:promises\\.)?|(?<![.\\w]))(${CALLS.join("|")})\\(`, "g"))) found.set(name, (found.get(name) ?? 0) + 1);
  return [...found].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, n]) => (n > 1 ? `${name}×${n}` : name)).join(" ");
}

const sources = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const at = path.join(dir, entry.name);
  if (entry.isDirectory()) return sources(at);
  return /\.(ts|mjs)$/.test(entry.name) && !/\.d\.m?ts$/.test(entry.name) ? [at] : [];
});

test("what writes in a library asks for the place first, or is said here", () => {
  const found = {};
  for (const file of TREES.flatMap((tree) => sources(path.join(STUDIO, tree)))) {
    const calls = callsOf(readFileSync(file, "utf-8"));
    if (calls) found[path.relative(STUDIO, file).split(path.sep).join("/")] = calls;
  }
  const said = { ...Object.fromEntries(Object.entries(APART).map(([file, [, calls]]) => [file, calls])), ...NEXT };
  assert.deepEqual(found, said, "write it by putFile, putCopy, takeAway or the others of guarded-write.mjs, inside atTheDoors");
  assert.deepEqual(Object.keys(APART).filter((file) => file in NEXT), []);
});
