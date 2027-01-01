// For disk.test.mjs: a plan and a drop of a library made in the folder given,
// with every function of node:fs noting which module of src/ calls it.

import fs from "node:fs";
import { createHash } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";

const remove = fs.promises.rm;
const [root] = process.argv.slice(2);
const put = (at, text) => {
  fs.mkdirSync(path.dirname(path.join(root, at)), { recursive: true });
  fs.writeFileSync(path.join(root, at), text);
};
const sha = (text) => createHash("sha256").update(text).digest("hex");
const UNIT = "tide/scenes/010-shore/shots/020-close";
put("tide/film.yaml", "title: Tide\n");
put(`${UNIT}/a.md`, "now");
put(`${UNIT}/record.json`, JSON.stringify({ sha256: sha("v1") }));
put(`${UNIT}/journal/events.jsonl`, `${JSON.stringify({ type: "take-selected", data: { stageId: "s", outputs: [{ sha256: sha("v9") }] } })}\n`);
put(`${UNIT}/.cache/previews/frame-000001-r1.jpg`, "x");
put("tide/.cache/media-index/index.json", "{}");
put("tide/characters/ana/character.yaml", JSON.stringify({ forms: [{ releases: [{ path: "releases/r1" }] }] }));
put("tide/characters/ana/releases/r1/a.txt", "x");
put("other/series/s/episodes/e/a.json", "{}");
for (let i = 0; i < 4; i++) put(`${UNIT}/.revisions/a.md/2026-01-01T00-00-0${i}-000Z__${sha(`v${i}`).slice(0, 16)}`, `v${i}`);
fs.mkdirSync(path.join(root, "away"));
fs.symlinkSync(path.join(root, "away"), path.join(root, "other/media"));
fs.symlinkSync(path.join(root, "nowhere"), path.join(root, "other/gone"));

const outside = new Set(), through = new Set();
let on = false;
/** Locks; and a line put in a journal, which is looked at and written in one go, once its folder was asked for through the gate. */
const OWN = ["file-locks.mjs", "lock-file.mjs", "journal-put.mjs"];
const note = (name) => {
  if (!on) return;
  const lines = new Error().stack.split("\n");
  const own = lines.map((line) => /\/contracts\/src\/([\w-]+\.mjs):(\d+)/.exec(line)).find(Boolean);
  if (!own) return; // Node's own, as it loads a module
  if (own[1] === "disk.mjs") through.add(name);
  else if (!OWN.includes(own[1])) outside.add(`${own[1]}:${own[2]}: ${name}`);
};
for (const holder of [fs, fs.promises]) {
  for (const [name, call] of Object.entries(holder)) {
    if (typeof call !== "function" || !/^[a-z]/.test(name) || name === "createReadStream") continue;
    holder[name] = Object.assign((...args) => {
      note(name);
      return call(...args);
    }, call);
  }
}
syncBuiltinESMExports();

const { freeSpace } = await import("../../src/unit-space.mjs");
const run = (dryRun) => freeSpace(root, { channel: "tide", series: "010-shore", episode: "020-close" }, { dryRun, keepLast: 1, previews: true, mediaIndex: true }, {
  origin: "human", parseYaml: (text) => (text.startsWith("{") ? JSON.parse(text) : {}), now: () => Date.now() + 40 * 24 * 60 * 60 * 1000,
  removeMediaIndex: (dir) => new Promise((resolve) => setImmediate(() => resolve(remove(path.join(dir, "index.json"))))), // the caller's own, on a thread of its own
});
on = true;
const plan = await run(true);
const drop = await run(false);
on = false;
process.stdout.write(JSON.stringify({ outside: [...outside], through: [...through], plan: plan.keptVersions.count, drop: drop.keptVersions.count, previews: drop.previews.files, mediaIndex: drop.mediaIndex.files }));
