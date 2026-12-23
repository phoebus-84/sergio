// For unit-space.test.mjs: plans on a library where some folders are on a disk
// that never answers. Each call on one takes a file thread of this process for
// good, as such a disk does: it opens a pipe nobody writes to. Says what came of
// each plan, of a drop and of what else is asked meanwhile, then dies.
//
// Arguments: the library, the pipe, what hangs (`readdir`, `realpath`, `stat`).

import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { performance } from "node:perf_hooks";

const [root, pipe, call] = process.argv.slice(2);
const ANSWER_MS = 1_000;
const hangs = (at) => String(at).includes("hung-");
const open = fs.open;
const never = () => new Promise(() => open(pipe, "r", () => undefined));
if (call === "readdir") {
  const real = fs.readdir;
  fs.readdir = (at, ...rest) => (hangs(at) ? void never() : real(at, ...rest));
}
const promised = fs.promises[call];
fs.promises[call] = (at, ...rest) => (hangs(at) ? never() : promised(at, ...rest));
syncBuiltinESMExports();

const { freeSpace, unitSpace } = await import("../../src/unit-space.mjs");
const { listRevisions } = await import("../../src/file-revisions.mjs");
const TIDES = { channel: "lessons", series: "physics", episode: "tides" };
const MOONS = { channel: "other", series: "physics", episode: "moons" };
const start = performance.now();
const said = {};
const within = (name, work, ms) => {
  const from = performance.now();
  const late = new Promise((resolve) => setTimeout(() => resolve({ ended: false }), ms));
  return Promise.race([work.then((value) => ({ ended: true, value }), ({ name: kind, code, message, link, unit }) => ({ ended: true, kind, code, message, link, unit })), late])
    .then((one) => { said[name] = { ...one, took: performance.now() - from, at: from - start }; });
};
const plan = (unit, more = {}) => freeSpace(root, unit, { dryRun: true, keepLast: 1 }, {
  parseYaml: JSON.parse, answerMs: ANSWER_MS, now: () => Date.now() + 40 * 24 * 60 * 60 * 1000, ...more,
}).then((one) => one.keptVersions.count);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const gone = new AbortController();
const first = within("first", plan(TIDES), 6_000);
await wait(100);
const second = within("second", plan(MOONS), 6_000);
const left = within("left", plan(MOONS, { signal: gone.signal }), 6_000);
await wait(100);
gone.abort();
await within("revisions", listRevisions([{ levelDir: `${root}/lessons/series/physics/episodes/tides`, key: "a.md" }]).then((all) => all.length), 3_000);
await within("space", unitSpace(root, TIDES).then((space) => space.keptVersions.count), 3_000);
await Promise.all([first, second, left]);
// Again, as a person who was refused does: never one thread more.
for (let i = 0; i < 5; i++) await within(`again${i}`, plan(i % 2 ? TIDES : MOONS), 3_000);
await within("drop", freeSpace(root, TIDES, { dryRun: false, keepLast: 1 }, {
  origin: "human", parseYaml: JSON.parse, answerMs: ANSWER_MS, now: () => Date.now() + 40 * 24 * 60 * 60 * 1000,
}), 3_000);
await within("after", listRevisions([{ levelDir: `${root}/lessons/series/physics/episodes/tides`, key: "a.md" }]).then((all) => all.length), 3_000);
fs.writeSync(1, JSON.stringify(said));
process.kill(process.pid, "SIGKILL");
