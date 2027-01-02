// What a level holds is read by the careful reader alone: a regular file, opened
// without waiting, looked at after it is opened, and no longer than its kind may be
// (regular-file.mjs). Held here by the source of every module that reads a library
// in the gateway's process: each call that opens a file to read it, or copies one,
// is in the list below with its reason, or is found.
//
// What it cannot see: a path handed to a package or to another program, and a
// function of node:fs handed about under another name.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const STUDIO = fileURLToPath(new URL("../../", import.meta.url));
const ROOTS = ["gateway/src", "runtime/src", "contracts/src", "film/src", "cast/src", "style/src", "adapters/src", "episode/src", "agent/src", "agent/mcp", "agent/extensions"];
/** What opens a file to read it, by the names node:fs and disk.mjs have for it. */
const OPENS = ["readFileSync", "readFile", "createReadStream", "openSync", "open", "openAsBlob", "copyFileSync", "copyFile", "cpSync", "cp"];

/** Modules that open a file themselves, and why each may; and how many times each call is written in it. One more is looked at here before it is there. */
const APART = {
  // The reader itself, and the gate it is asked through.
  "contracts/src/regular-file.mjs": ["the reader", "copyFile copyFileSync openSync"],
  "contracts/src/read-checked.mjs": ["the reader, of a path held to its level", "open openSync"],
  "contracts/src/disk.mjs": ["the gate: what it opens, it opens as the reader does", "createReadStream×2 open×2"],
  // What opens without waiting and looks at what it opened, with a rule of its own besides.
  "contracts/src/people.mjs": ["who decides: through no link", "openSync"],
  "runtime/src/channel-files.ts": ["a file of a channel that travels: through no link, and the folder it is in", "openSync×2 readFileSync"],
  "film/src/held-hash.ts": ["a hash of a file held to be the one that was opened", "open"],
  "contracts/src/journal-aside.mjs": ["a unit's full journal, held open and read a piece at a time while another is made of it: through no link", "copyFileSync open×3"],
  "contracts/src/journal-put.mjs": ["who adds a line to a journal, and looks at what it ends with", "openSync×2"],
  // What no level holds.
  "contracts/src/file-locks.mjs": ["the system's own /proc", "readFileSync"],
  "contracts/src/operator-key.mjs": ["the operator's key, outside every library", "readFileSync"],
  "gateway/src/config/index.ts": ["the gateway's own configuration", "readFileSync"],
  "gateway/src/auth/token.ts": ["the gateway's own token", "readFileSync"],
  "gateway/src/rpc/installed-pi.ts": ["a program's own manifest", "readFileSync"],
  "gateway/src/rpc/run-choice.ts": ["the agent's choice, beside the operator's key", "readFileSync"],
  "gateway/src/server.ts": ["the address file the gateway wrote", "readFileSync"],
  "gateway/src/previews/previews.ts": ["the gateway's own folder of previews", "readFile×2"],
  "runtime/src/person.ts": ["the operator's keys, beside each other", "copyFileSync readFileSync×4"],
  "runtime/src/pipeline/fs-loader.ts": ["the engine's own schema", "readFileSync"],
  // What makes the file it names, or copies one it has just made.
  "film/src/cut-lock.ts": ["a lock it has just written, given its name", "copyFileSync"],
  "film/src/render-lease.ts": ["a lease, made and never read by it", "openSync"],
  // A person's own commands, asked in a process of their own and never by the gateway.
  "runtime/src/cli.ts": ["the list of models the engine ships", "readFileSync"],
  "runtime/src/library-git.ts": ["what git keeps of a channel, and not its files", "copyFileSync readFileSync×6"],
  "runtime/src/media-remote.ts": ["a channel's media, sent and taken", "createReadStream openSync readFileSync"],
  "runtime/src/media-s3.ts": ["the same", "createReadStream open"],
  "runtime/src/theme-release.ts": ["a release copied whole, where the copy refuses a pipe", "cpSync"],
  // Of the agent's package, what no level holds.
  "agent/src/model-pairings.ts": ["the list the engine ships", "readFileSync"],
  "agent/src/model-list.ts": ["the voices the engine ships", "readFileSync"],
  "agent/mcp/credentials.ts": ["the operator's credentials, outside every library", "readFileSync"],
  "agent/mcp/process-tree.mjs": ["the system's own /proc", "readFileSync"],
  "agent/mcp/run.ts": ["a command's own parameters", "readFileSync"],
};
/**
 * Modules that still open, for code that waits, what they read: no more than
 * these, and none of them at once. Each leaves this list as it takes the reader,
 * in the step after this one (ADR-0139).
 */
const WAITED = {
  "gateway/src/agent/session-record.ts": "open×2",
  "gateway/src/events/journal-feed.ts": "open",
  "gateway/src/generations/unit-files.ts": "readFile×2",
  "gateway/src/journal/operator-files.ts": "open",
  "gateway/src/journal/reader.ts": "open",
  "gateway/src/requests/keys.ts": "open readFile×2",
  "gateway/src/routes/assets.ts": "readFile",
  "gateway/src/routes/editor.ts": "createReadStream×2 open readFile",
  "gateway/src/routes/reviews.ts": "readFile×2",
  "gateway/src/routes/workspace-files.ts": "open",
  "gateway/src/runtime/series-waiting.ts": "readFile",
  "gateway/src/workspace/character-changes.ts": "createReadStream",
  "gateway/src/workspace/filesystem-service.ts": "readFile×4",
  "gateway/src/workspace/held-reading.ts": "copyFile",
  "gateway/src/workspace/made-style.ts": "readFile",
  "gateway/src/workspace/media-kept.ts": "open",
  "gateway/src/workspace/media-measures.ts": "createReadStream",
  "gateway/src/workspace/media-proxies.ts": "createReadStream",
  "gateway/src/workspace/scene-spine.ts": "readFile",
  "gateway/src/workspace/uiignore.ts": "readFile",
  "runtime/src/execution/declared-outputs.ts": "readFile",
  "runtime/src/execution/journal-review-gate.ts": "readFile",
  "runtime/src/execution/pairings.ts": "readFile×3",
  "runtime/src/execution/pins.ts": "readFile×3",
  "runtime/src/execution/takes.ts": "copyFile×2 createReadStream",
  "runtime/src/ports/file-lock.ts": "readFile",
  "runtime/src/ports/filesystem.ts": "readFile",
  "contracts/src/cache-mark.mjs": "readFile",
  "contracts/src/cited-by-cut.mjs": "readFile",
  "contracts/src/file-history.mjs": "copyFile×4 open readFile×5",
  "contracts/src/file-place.mjs": "readFile",
  "contracts/src/file-revisions.mjs": "copyFile×2 createReadStream readFile×2",
  "contracts/src/gate-review.mjs": "createReadStream",
  "contracts/src/generation-results.mjs": "createReadStream×2 readFile×3",
  "contracts/src/kept-pointers.mjs": "createReadStream×2 readFile",
  "contracts/src/lock-file.mjs": "open readFile",
  "contracts/src/recovered.mjs": "copyFile",
  "contracts/src/research.mjs": "readFile",
  "contracts/src/source-pins.mjs": "createReadStream readFile",
  "contracts/src/step-record.mjs": "copyFile readFile",
  "contracts/src/turn-files.mjs": "open×2 readFile×10",
  "contracts/src/unit-space.mjs": "createReadStream readFile×3",
  "film/src/footage.ts": "createReadStream",
  "adapters/src/adapters/captions.ts": "readFile",
  "adapters/src/narration-manifest.ts": "readFile",
  "episode/src/channel-sources.ts": "open",
  "episode/src/media-integrity.ts": "createReadStream",
  "episode/src/section-draw.ts": "copyFile",
  "episode/src/speech-align.ts": "open×3",
};

/**
 * Modules of the tools, which the agent runs in a process of its own and a
 * person in the gateway's (ADR-0085): not done yet, counted as they are. Each
 * leaves this list as it takes the reader.
 */
const TOOLS = {
  "agent/src/archive-tools.ts": "readFileSync",
  "agent/src/atlas-settings.ts": "readFileSync",
  "agent/src/avatar-tools.ts": "readFileSync",
  "agent/src/blender-place.ts": "readFileSync×2",
  "agent/src/blender-tools.ts": "readFile×2 readFileSync",
  "agent/src/capability-tools.ts": "readFileSync×5",
  "agent/src/comfyui-speech.ts": "readFileSync×4",
  "agent/src/comfyui-workflows.ts": "readFileSync×2",
  "agent/src/config.ts": "readFile×2",
  "agent/src/context.ts": "readFileSync",
  "agent/src/face-shots.ts": "readFileSync×2",
  "agent/src/face-tools.ts": "readFileSync×2",
  "agent/src/issue-report.ts": "readFileSync×2",
  "agent/src/job-tools.ts": "copyFile readFileSync×2",
  "agent/src/long-extend-tools.ts": "readFileSync×3",
  "agent/src/media-meaning.ts": "createReadStream readFileSync",
  "agent/src/motion-tools.ts": "readFileSync×2",
  "agent/src/multitrack-compose.ts": "readFile",
  "agent/src/narration-put.ts": "readFileSync",
  "agent/src/qwen-rented.ts": "readFileSync×6",
  "agent/src/reference-door.ts": "openSync readFileSync",
  "agent/src/release-tools.ts": "copyFileSync×2 readFileSync×8",
  "agent/src/rented-estimates.ts": "readFileSync×2",
  "agent/src/rented-records.ts": "readFileSync",
  "agent/src/research-tools.ts": "readFile×3",
  "agent/src/resolve-handoff.mjs": "createReadStream readFile",
  "agent/src/rig-sheet-tools.ts": "readFileSync×3",
  "agent/src/rig-shot-tools.ts": "readFileSync×3",
  "agent/src/rig-tools.ts": "readFileSync",
  "agent/src/rpc-hardening.ts": "readFileSync",
  "agent/src/shot-frames.ts": "readFileSync",
  "agent/src/skills.ts": "readFile×2",
  "agent/src/stage-shot-tools.ts": "readFileSync×2",
  "agent/src/vector-animation.ts": "readFile",
  "agent/src/workspace-authoring.ts": "readFile",
  "agent/extensions/index.ts": "readFile",
  "episode/src/local-media.ts": "readFileSync",
  "episode/src/mapillary-produce.ts": "readFileSync",
  "episode/src/media-derivatives.ts": "readFileSync",
  "episode/src/media-output.ts": "readFileSync×4",
  "episode/src/references.ts": "readFileSync×6",
  "episode/src/spec-init.ts": "readFileSync×3",
  "episode/src/take-verify.ts": "readFileSync×3",
  "episode/src/version-compare.ts": "createReadStream readFileSync×5",
};

/** Modules that add to a file as it is, and how often. What adds a line to a journal is not here: journal-put.mjs does, for journal.mjs alone. */
const ADDS = {
  "agent/mcp/state.ts": 1,
  // The new journal as it is made, before it has its name.
  "contracts/src/journal-aside.mjs": 1,
  "contracts/src/library-moves.mjs": 1,
  "contracts/src/move-at-once.mjs": 2,
  "contracts/src/recovered.mjs": 1,
  "gateway/src/agent/session-record.ts": 1,
};

/** The calls that open a file in a source, by `fs.`, by a handle or by an imported name: `open×2 readFile`. */
function opensOf(text) {
  const imported = [...text.matchAll(/import (?:\w+, )?\{([^}]*)\} from ["'](?:node:fs(?:\/promises)?|fs(?:\/promises)?|\.\/disk\.mjs|@studio\/contracts\/src\/disk\.mjs)["']/g)]
    .flatMap(([, names]) => names.split(",").map((one) => one.trim().split(/\s+as\s+/)).filter(([name]) => OPENS.includes(name)).map(([name, as]) => [as ?? name, name]));
  const code = text.replace(/^\s*(\/\/|\/?\*).*$/gm, "");
  const found = [];
  for (const [, name] of code.matchAll(/\b(?:fs|fsp|fsPromises)\.(?:promises\.)?(\w+)\(/g)) if (OPENS.includes(name)) found.push(name);
  for (const [as, name] of imported) for (const _ of code.matchAll(new RegExp(`(?<![.\\w])${as}\\(`, "g"))) found.push(name);
  const counts = new Map();
  for (const name of found) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, n]) => (n > 1 ? `${name}×${n}` : name)).join(" ");
}

const modules = ROOTS.flatMap((root) => readdirSync(path.join(STUDIO, root), { recursive: true }).map(String)
  .filter((name) => /\.(ts|mjs)$/.test(name) && !/\.d\.m?ts$/.test(name) && !/(^|\/)testing\.ts$/.test(name)).map((name) => path.posix.join(root, name.split(path.sep).join("/")))).sort();

const listed = (name) => APART[name]?.[1] ?? WAITED[name] ?? TOOLS[name] ?? "";

test("no module that reads a library opens a file of a level but by the careful reader", () => {
  const found = modules.flatMap((name) => {
    const opens = opensOf(readFileSync(path.join(STUDIO, name), "utf-8"));
    return opens === listed(name) ? [] : [`${name}: ${opens || "nothing"}${listed(name) ? `, where ${listed(name)} is listed` : ""}`];
  });
  assert.deepEqual(found, []);
});

test("what is still to take it is asked by who waits, and never at once", () => {
  for (const [name, calls] of Object.entries(WAITED)) assert.doesNotMatch(calls, /Sync/, name);
});

test("whoever reads at once says how long the file may be", () => {
  const found = modules.filter((name) => !["contracts/src/regular-file.mjs", "contracts/src/held-files.mjs", "contracts/src/sheet-reviews.mjs"].includes(name)).flatMap((name) =>
    [...readFileSync(path.join(STUDIO, name), "utf-8").replace(/^\s*(\/\/|\/?\*).*$/gm, "").matchAll(/(?<!\w)readRegularFile(?:Sync)?\((.*)/g)].filter(([, rest]) => !rest.includes("maxBytes")).map(([all]) => `${name}: ${all}`));
  assert.deepEqual(found, []);
});

test("each module in the lists is there, and in one of them", () => {
  const all = [APART, WAITED, TOOLS].flatMap((list) => Object.keys(list));
  for (const name of all) assert.ok(modules.includes(name), name);
  assert.equal(new Set(all).size, all.length);
});

test("whoever adds to a file is known", () => {
  const found = Object.fromEntries(modules.flatMap((name) => {
    const calls = [...readFileSync(path.join(STUDIO, name), "utf-8").replace(/^\s*(\/\/|\/?\*).*$/gm, "").matchAll(/\bappendFile(?:Sync)?\(/g)].length;
    return calls > 0 ? [[name, calls]] : [];
  }));
  assert.deepEqual(found, ADDS);
  assert.deepEqual(modules.filter((name) => /\bputLine\(/.test(readFileSync(path.join(STUDIO, name), "utf-8"))), ["contracts/src/journal-put.mjs", "contracts/src/journal.mjs"]);
});
