// Whose the files of the library's .render are (ADR-0115): by the doors every
// writer of the engine asks (doors.mjs), the prices a person writes are not the
// agent's, and what the engine records of rented machines is nobody else's.

import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reserveSpend } from "../src/budget.mjs";
import { parse } from "yaml";
import { readsSettingsBy } from "../src/budget-said.mjs";
import { writeFiles } from "../src/file-history.mjs";
import { saysSpend } from "../src/older-spend.mjs";
import { askedThrough, atTheDoors } from "../src/doors.mjs";
import { makeFolder, moveFolder, placeAsked, putCopy, putFile, putFiles, putMade, takeAway, takeFolder } from "../src/guarded-write.mjs";
import { decidesBy } from "../src/who-decides.mjs";

// Nothing here is of who decides (ADR-0136), whose judge is the runtime's.
decidesBy(() => null);

// As every process that writes for the agent does.
readsSettingsBy((text) => parse(text));

let root;
const at = (...names) => join(root, ...names);
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "money-files-")));
  mkdirSync(at("chan", "series", "ser", "episodes", "ep1"), { recursive: true });
  mkdirSync(at("film", "scenes", "one", "shots", "a"), { recursive: true });
  writeFileSync(at("film", "film.yaml"), "slug: film\n");
  mkdirSync(at(".render"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const as = (by, work) => askedThrough({ by, entry: "a test" }, () => atTheDoors(root, work));

const PRICES = [".render/machines.json", ".render/worldlabs-atlas.json", ".render/settings.yaml"];
const RENTALS = [
  ".render/leases/gpu-pod1.json", ".render/unsettled/pod1.json", ".render/approvals/gpu.json", ".render/rented-speeds.json", ".render/executor-measurements.json", ".render/images.json",
];
const UNITS = ["chan/series/ser/episodes/ep1/settings.yaml", "film/scenes/one/settings.yaml", "film/scenes/one/shots/a/settings.yaml"];

test("a person's prices, and the settings of every unit, are a person's to write", async () => {
  for (const file of [...PRICES, ...UNITS]) {
    await assert.rejects(as("agent", () => putFile(at(file), "budget: 1\n")), { code: "operator" }, file);
    assert.equal(existsSync(at(file)), false, file);
    await as("human", () => putFile(at(file), "{}"));
    await assert.rejects(as("agent", () => takeAway(at(file))), { code: "operator" }, file);
    assert.equal(readFileSync(at(file), "utf-8"), "{}", file);
  }
});

test("what the engine records of rented machines is written by nobody else", async () => {
  for (const file of RENTALS) for (const by of ["agent", "human"]) {
    await assert.rejects(as(by, () => putFile(at(file), "{}")), { code: "ENGINE_RECORD", details: { path: file, record: "rentals" } }, `${by} ${file}`);
    assert.equal(existsSync(at(file)), false, file);
  }
});

test("they are known where a link has them, by the real place", async () => {
  mkdirSync(at("chan", "kept", "leases"), { recursive: true });
  writeFileSync(at("chan", "kept", "m.json"), "{}");
  symlinkSync(at("chan", "kept", "m.json"), at(".render", "machines.json"));
  symlinkSync(at("chan", "kept", "leases"), at(".render", "leases"));
  await assert.rejects(as("agent", () => putFile(at("chan", "kept", "m.json"), "x")), { code: "operator" });
  await assert.rejects(as("human", () => putFile(at("chan", "kept", "leases", "a.json"), "x")), { code: "ENGINE_RECORD" });
  rmSync(at(".render"), { recursive: true });
  mkdirSync(at("chan", "kept", "all"));
  symlinkSync(at("chan", "kept", "all"), at(".render"));
  await assert.rejects(as("agent", () => putFile(at("chan", "kept", "all", "machines.json"), "x")), { code: "operator" });
  await assert.rejects(as("agent", () => putFile(at("chan", "kept", "all", "unsettled", "p.json"), "x")), { code: "ENGINE_RECORD" });
});

test("what else is in .render, and a job's results there, stay the agent's", async () => {
  for (const file of [".render/render-speeds.json", ".render/job-runs/one/kept/a.png", ".render/comfyui/workflows/mine.json"]) await as("agent", () => putFile(at(file), "{}"));
});

// ── A unit, and what was spent on it (ADR-0115) ─────────────────────────────

const usd = (micros) => ({ currency: "USD", micros });
const spent = (micros) => JSON.stringify({ assets: [{ attempts: [{ cost: usd(micros) }] }] });
const EPISODE = "chan/series/ser/episodes/ep1";
const units = () => {
  mkdirSync(at(EPISODE, "assets"), { recursive: true });
  for (const [dir, file] of [["chan/series/ser", "series.md"], [EPISODE, "episode.json"], ["film/scenes/one", "scene.yaml"], ["film/scenes/one/shots/a", "shot.yaml"]]) writeFileSync(at(dir, file), "{}\n");
};

test("no tool of the agent's moves or takes away a folder that is a unit, or holds one; the engine's own work for a person does", async () => {
  units();
  const folders = [EPISODE, "chan/series/ser/episodes", "chan/series/ser", "chan/series", "film/scenes/one/shots/a", "film/scenes/one/shots", "film/scenes/one", "film/scenes"];
  for (const folder of folders) {
    await assert.rejects(as("agent", () => takeFolder(at(folder))), (error) => error.code === "operator" && error.message.includes(folder) && error.message.includes("ADR-0115"), folder);
    await assert.rejects(as("agent", () => moveFolder(at(folder), at("chan", "aside"), [])), { code: "operator" }, folder);
    assert.equal(existsSync(at(folder)), true, folder);
  }
  for (const folder of ["chan/series/ser/notes", `${EPISODE}/output`]) {
    mkdirSync(at(folder, "a"), { recursive: true });
    await as("agent", () => moveFolder(at(folder), at(`${folder}-old`), []));
    await as("agent", () => takeFolder(at(`${folder}-old`)));
    assert.equal(existsSync(at(`${folder}-old`)), false);
  }
  await as("human", () => moveFolder(at("film/scenes/one/shots/a"), at("film/scenes/one/shots/b"), []));
  await as("human", () => takeFolder(at("film/scenes/one/shots/b")));
});

test("what was spent before the ledger is taken in before a tool of the agent's writes the file it is in, or takes it away", async () => {
  units();
  const file = `${EPISODE}/assets/manifest.json`;
  const envelope = { currency: "USD", limitMicros: 5_000_000, warnAtMicros: null };
  const reserve = (micros) => reserveSpend(at(EPISODE), { episode: { channel: "chan", series: "ser", episode: "ep1" }, capability: "image.generate", provider: "fal", estimate: usd(micros), envelope });
  for (const act of [() => putFile(at(file), spent(9_000_000_000)), () => takeAway(at(file)), () => takeFolder(at(EPISODE, "assets")), () => moveFolder(at(EPISODE, "assets"), at(EPISODE, "old-assets"), [])]) {
    rmSync(at(EPISODE, "journal"), { recursive: true, force: true });
    mkdirSync(at(EPISODE, "assets"), { recursive: true });
    writeFileSync(at(file), spent(4_900_000));
    await as("agent", act);
    assert.equal((await reserve(4_000_000)).code, "BUDGET_EXCEEDED", String(act));
    assert.equal((await reserve(100_000)).ok, true, String(act));
  }
  // An empty folder that goes, as one just made does when its unit is not, brings nothing and leaves nothing.
  rmSync(at(EPISODE, "journal"), { recursive: true });
  rmSync(at(EPISODE, "assets"), { recursive: true, force: true });
  mkdirSync(at(EPISODE, "assets"));
  await as("agent", () => takeFolder(at(EPISODE, "assets"), { empty: true }));
  assert.equal(existsSync(at(EPISODE, "journal")), false);
});

test("a unit that is being made is given no journal by what its making writes, whoever makes it and however", async () => {
  const empty = JSON.stringify({ apiVersion: "v1alpha1", kind: "AssetManifest", assets: [] });
  const file = `${EPISODE}/assets/manifest.json`;
  const beside = at("chan", "beside");
  // What another made of it so far, and a look sees: its folder, and it may be its assets' folder.
  for (const isThere of [[], ["assets"]]) for (const [what, make] of [
    ["asked for", () => placeAsked(at(file), { content: empty })],
    ["written", () => putFile(at(file), empty, { fresh: true })],
    ["written with others", () => putFiles([{ file: at(file), content: empty }])],
    ["copied", () => putCopy(join(beside, "assets", "manifest.json"), at(file))],
    ...(isThere.length > 0 ? [] : [
      ["its folder made", () => makeFolder(at(EPISODE, "assets"))],
      ["given its name whole", () => putMade(beside, at(EPISODE))],
    ]),
  ]) {
    rmSync(at(EPISODE), { recursive: true, force: true });
    mkdirSync(at(EPISODE, ...isThere), { recursive: true });
    mkdirSync(join(beside, "assets"), { recursive: true });
    writeFileSync(join(beside, "assets", "manifest.json"), empty);
    await as("agent", make);
    assert.equal(existsSync(at(EPISODE, "journal")), false, `${what}, with ${isThere} there`);
  }
  // One that brings a cost is no making of a unit: that there was none before is noted first.
  rmSync(at(EPISODE), { recursive: true });
  mkdirSync(at(EPISODE), { recursive: true });
  await as("agent", () => putFile(at(file), spent(9_000_000)));
  assert.match(readFileSync(at(EPISODE, "journal", "events.jsonl"), "utf-8"), /"spend-carried".*"costed":0/);
});

test("a settings.yaml that sets a budget is put by no writer of the engine's for the agent, in any folder of a project", async () => {
  const BUDGET = "budget: { limitMicros: 9 }\n";
  const beside = at("made");
  mkdirSync(join(beside, "deep"), { recursive: true });
  const made = join(beside, "deep", "settings.yaml");
  const history = (dir) => ({ root, levelDir: at(dir), unit: null, origin: "agent", writer: "pi" });
  for (const folder of ["chan/notes/foo", "chan/_a/series/q", "chan/series/_kept/more", "film/scenes/_/deep/er", "film/drafts"]) {
    const file = at(folder, "settings.yaml");
    const WAYS = {
      written: () => putFile(file, BUDGET), "written with others": () => putFiles([{ file, content: BUDGET }]), copied: () => putCopy(made, file),
      "given its name": () => putMade(made, file, { fresh: true }), "in a folder given its name": () => putMade(beside, at(folder, "x")), "asked for, its content not known": () => placeAsked(file),
    };
    for (const [way, work] of Object.entries(WAYS)) {
      mkdirSync(join(beside, "deep"), { recursive: true });
      writeFileSync(made, BUDGET);
      await assert.rejects(as("agent", work), (error) => error.code === "operator" && /budget/.test(error.message) && /ADR-0115/.test(error.message), `${way}: ${folder}`);
      assert.equal(existsSync(file), false, `${way}: ${folder}`);
    }
    mkdirSync(at(folder), { recursive: true });
    for (const put of [{ content: Buffer.from(BUDGET) }, { temporary: made }]) {
      await assert.rejects(writeFiles(history(folder), [{ path: "settings.yaml", ...put }]), { code: "operator" }, folder);
      assert.equal(existsSync(file), false);
    }
    // One that sets none is the agent's; a person's budget there is not, to change or take away.
    await as("agent", () => putFile(file, "notes: mine\n"));
    await as("human", () => putFile(file, BUDGET));
    await assert.rejects(as("agent", () => putFile(file, "notes: mine\n")), { code: "operator" });
    await assert.rejects(as("agent", () => takeAway(file)), { code: "operator" });
    assert.equal(readFileSync(file, "utf-8"), BUDGET);
  }
});

test("a settings.yaml that sets another mode is put by no writer of the engine's for the agent, in any folder of a project", async () => {
  const [FREE, GUARDED] = ["agent:\n  mode: free\n", "agent:\n  mode: guarded\n"];
  const made = at("made", "settings.yaml");
  mkdirSync(at("made"));
  const refused = (error) => error.code === "operator" && /agent\.mode from (guarded to free|free to guarded) \(ADR-0073\)/.test(error.message);
  for (const folder of ["chan/notes/foo", "chan/_a/series/q", "film/drafts"]) {
    const file = at(folder, "settings.yaml");
    const ways = { written: () => putFile(file, FREE), "written with others": () => putFiles([{ file, content: FREE }]), copied: () => putCopy(made, file), "given its name": () => putMade(made, file, { fresh: true }) };
    for (const [way, work] of Object.entries(ways)) {
      writeFileSync(made, FREE);
      await assert.rejects(as("agent", work), refused, `${way}: ${folder}`);
      assert.equal(existsSync(file), false, `${way}: ${folder}`);
    }
    mkdirSync(at(folder), { recursive: true });
    await assert.rejects(writeFiles({ root, levelDir: at(folder), unit: null, origin: "agent", writer: "pi" }, [{ path: "settings.yaml", content: Buffer.from(FREE) }]), refused, folder);
    // What is in force where none says it may be said; what a person set there is theirs.
    await as("agent", () => putFile(file, GUARDED));
    await as("human", () => putFile(file, FREE));
    await as("agent", () => putFile(file, `${FREE}notes: mine\n`));
    await assert.rejects(as("agent", () => putFile(file, GUARDED)), refused);
    await assert.rejects(as("agent", () => takeAway(file)), refused);
  }
});

test("a settings.yaml in a folder that is no level is held to its project's, where it says nothing", async () => {
  const [FREE, GUARDED] = ["agent:\n  mode: free\n", "agent:\n  mode: guarded\n"];
  const refused = { code: "operator", message: /agent\.mode from guarded to free/ };
  writeFileSync(at("chan", "settings.yaml"), FREE);
  const file = at("chan/notes/foo", "settings.yaml");
  await as("human", () => putFile(file, GUARDED));
  await assert.rejects(as("agent", () => takeAway(file)), refused);
  for (const text of ["# none\n", "notes: mine\n", FREE]) await assert.rejects(as("agent", () => putFile(file, text)), refused, text);
  await as("agent", () => putFile(file, `${GUARDED}notes: mine\n`));
});

test("what is said in bytes is read as what is written of them, whatever holds them", async () => {
  const file = at("chan", "notes", "foo", "settings.yaml");
  const manifest = JSON.stringify({ assets: [{ attempts: [{ cost: { currency: "USD", micros: 5 } }] }] });
  const bytes = (text) => {
    const wide = Buffer.from(`xx${text}`);
    return [Buffer.from(text), new Uint8Array(Buffer.from(text)), new Uint8Array(wide.buffer, wide.byteOffset + 2, wide.length - 2), new DataView(new Uint8Array(Buffer.from(text)).buffer)];
  };
  for (const content of bytes("budget: { limitMicros: 9 }\n")) {
    await assert.rejects(as("agent", () => putFile(file, content)), { code: "operator" });
    await assert.rejects(as("agent", () => putFiles([{ file, content }])), { code: "operator" });
    assert.equal(existsSync(file), false);
  }
  for (const content of bytes("notes: mine\n")) {
    await as("agent", () => putFile(file, content));
    assert.equal(readFileSync(file, "utf-8"), "notes: mine\n");
  }
  for (const content of bytes(manifest)) assert.equal(saysSpend(content), true);
  for (const content of bytes('{"assets":[]}')) assert.equal(saysSpend(content), false);
});
