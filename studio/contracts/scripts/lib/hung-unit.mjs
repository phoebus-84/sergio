// For unit-space.test.mjs: a disk that stops answering in the unit itself. Every
// call on what is there, by any function of node:fs, takes a file thread of this
// process until the disk is back: it opens a pipe nobody writes to. A call that
// holds the process's own thread dies at once.
//
// Arguments: the library, the pipe, and `assets` (the unit's own assets/ are on
// it: plans and drops, side by side) or `removal` (the third removal of a kept
// version hangs, and then the disk is back).

import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { performance } from "node:perf_hooks";

const [root, pipe, what] = process.argv.slice(2);
const ANSWER_MS = 1_000;
const { open, writeFileSync, writeSync, existsSync } = fs;
let removals = 0, back = false;
const hangs = (name, at) => !back && (what === "assets" ? /\/tides\/assets(\/|$)/.test(String(at))
  : name === "rm" && /__[0-9a-f]{16}$/.test(String(at)) && (removals += 1) === 3);
const wait = () => new Promise((resolve) => open(pipe, "r", resolve));
for (const [name, call] of Object.entries(fs)) {
  if (typeof call !== "function" || !/^[a-z]/.test(name) || /^(close|read|write|fsync|createReadStream|createWriteStream|watch|watchFile|unwatchFile|openAsBlob)$/.test(name)) continue;
  if (name.endsWith("Sync")) {
    fs[name] = (at, ...rest) => {
      if (typeof at === "string" && hangs(name.slice(0, -4), at)) {
        writeSync(2, `${name} of ${at} holds the process: ${new Error().stack}`);
        process.kill(process.pid, "SIGKILL");
      }
      return call(at, ...rest);
    };
    if (call.native) fs[name].native = call.native;
  } else {
    fs[name] = (at, ...rest) => (hangs(name, at) ? void wait().then(() => call(at, ...rest)) : call(at, ...rest));
  }
}
for (const [name, call] of Object.entries(fs.promises)) {
  if (typeof call === "function") fs.promises[name] = (at, ...rest) => (hangs(name, at) ? wait().then(() => call(at, ...rest)) : call(at, ...rest));
}
syncBuiltinESMExports();

const { freeSpace, unitSpace } = await import("../../src/unit-space.mjs");
const { listRevisions } = await import("../../src/file-revisions.mjs");
const TIDES = { channel: "lessons", series: "physics", episode: "tides" };
const MOONS = { channel: "other", series: "physics", episode: "moons" };
const said = {};
const within = (name, work, ms = 8_000) => {
  const from = performance.now();
  const late = new Promise((resolve) => setTimeout(() => resolve({ ended: false }), ms));
  return Promise.race([work.then((value) => ({ ended: true, value }), ({ name: kind, code, message, link, after }) => ({ ended: true, kind, code, message, link, after })), late])
    .then((one) => { said[name] = { ...one, took: performance.now() - from }; });
};
const free = (unit, dryRun) => freeSpace(root, unit, { dryRun, keepLast: 1 }, {
  origin: "human", parseYaml: JSON.parse, answerMs: ANSWER_MS, now: () => Date.now() + 40 * 24 * 60 * 60 * 1000,
}).then((one) => one.keptVersions.count);
const revisions = (unit) => listRevisions([{ levelDir: `${root}/${unit.channel}/${unit.series === "_" ? "" : `series/${unit.series}/episodes/`}${unit.episode}`, key: "a.md" }])
  .then((all) => all.map(({ contentAvailable, droppedAt }) => [contentAvailable, droppedAt !== undefined]));

if (what === "assets") {
  const all = [within("drop", free(TIDES, false)), ...[0, 1, 2, 3].map((i) => within(`plan${i}`, free(TIDES, true)))];
  await new Promise((resolve) => setTimeout(resolve, 300));
  await Promise.all([within("revisions", revisions(MOONS), 700), within("space", unitSpace(root, MOONS).then((one) => one.keptVersions.count), 700)]);
  await Promise.all(all);
  await within("again", free(TIDES, false));
  await within("after", revisions(MOONS), 700);
} else {
  await within("drop", free(TIDES, false));
  await within("held", revisions(TIDES));
  await within("again", free(TIDES, false));
  back = true;
  if (existsSync(pipe)) writeFileSync(pipe, "");
  await new Promise((resolve) => setTimeout(resolve, 300));
  await within("back", revisions(TIDES));
  await within("rest", free(TIDES, false));
}
writeSync(1, JSON.stringify(said));
process.kill(process.pid, "SIGKILL");
