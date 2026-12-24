// A result put in place and a step undone, each one step made whole or not at
// all (ADR-0106): on a series' episode and on a film's shot, by the journal and
// what the history keeps alone, with no gateway.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import fsp, { appendFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { changeTogether, keepContents, revisionOf, writeFiles } from "../src/file-history.mjs";
import { withNameHeld } from "../src/file-locks.mjs";
import { runName } from "../src/generation-assets.mjs";
import { chooseResult, finishStep, readSteps, resultsOfRun, undoStep, whyNot } from "../src/generation-results.mjs";
import { isJournalEvent } from "../src/journal-answers.mjs";
import { buildJournalEvent, parseJournal, ulid } from "../src/journal.mjs";
import { episodePath } from "../src/layout.mjs";
import { unfinishedSteps } from "../src/step-record.mjs";
import { reconcileTurn, takeBaseline } from "../src/turn-files.mjs";

const UNITS = [["a series' episode", { channel: "lessons", series: "physics", episode: "tides" }], ["a film's shot", { channel: "tide", series: "010-shore", episode: "010-sky" }]];
const ASSET = "assets/images/s1";
const PICTURE = `${ASSET}.jpg`;
const RECORD = `${ASSET}.provenance.json`;
const PROMPT = `prompts/${ASSET}.txt`;

async function unitOf(t, unit) {
  const root = await mkdtemp(path.join(tmpdir(), "results-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  if (unit.channel === "tide") {
    await mkdir(path.join(root, "tide"), { recursive: true });
    await writeFile(path.join(root, "tide", "film.yaml"), "title: Tide\n");
  }
  const dir = episodePath(root, unit.channel, unit.series, unit.episode);
  await mkdir(dir, { recursive: true });
  const history = { root, unit, origin: "human" };
  const lines = async () => parseJournal(await readFile(path.join(dir, "journal", "events.jsonl"), "utf-8").catch(() => ""), { strict: true });
  const text = (name) => readFile(path.join(dir, name), "utf-8").catch(() => null);
  const say = async (type, correlationId, data) => {
    await mkdir(path.join(dir, "journal"), { recursive: true });
    await appendFile(path.join(dir, "journal", "events.jsonl"), `${JSON.stringify(buildJournalEvent({ type, actor: "human", episode: unit, correlationId, data }))}\n`);
  };
  /** A run that puts these files, by their paths. */
  const run = async (files) => {
    const id = `run_${ulid()}`;
    const put = await writeFiles({ ...history, correlationId: id }, Object.entries(files).map(([name, content]) => ({ path: name, content: Buffer.from(content) })));
    assert.equal(put.outcome, "written");
    return id;
  };
  const all = async () => Object.fromEntries(await Promise.all([PICTURE, `${ASSET}.png`, RECORD, PROMPT].map(async (name) => [name, await text(name)])));
  const step = async (id) => (await lines()).filter((line) => line.correlationId === id);
  return { root, dir, history, lines, text, say, run, all, step };
}

/** A process that is killed just before the nth of a step's files is put in place. */
const KILLED = fileURLToPath(new URL("../scripts/lib/killed-step.mjs", import.meta.url));
const none = () => false;
const picture = (n) => ({ [PROMPT]: `prompt ${n}`, [PICTURE]: `picture ${n}`, [RECORD]: `{"n":${n}}` });
const now = (n, prompt = n) => ({ [PICTURE]: `picture ${n}`, [`${ASSET}.png`]: null, [RECORD]: `{"n":${n}}`, [PROMPT]: `prompt ${prompt}` });

/** Have a call of the file system fail, once for the first that `when` says; put back at the test's end. */
function failing(t, name, when) {
  const call = fsp[name];
  let failed = false;
  fsp[name] = async (...args) => {
    if (!failed && when(...args)) {
      failed = true;
      throw Object.assign(new Error(`ENOSPC: ${name}`), { code: "ENOSPC", syscall: name });
    }
    return call(...args);
  };
  syncBuiltinESMExports();
  const back = () => { fsp[name] = call; syncBuiltinESMExports(); };
  t.after(back);
  return back;
}

for (const [what, unit] of UNITS) {
  test(`a result is put in place with its record, as one step, and back by undoing it: ${what}`, async (t) => {
    const { history, run, all, step, lines } = await unitOf(t, unit);
    const [first, second] = [await run(picture(1)), await run(picture(2))];
    const stale = await chooseResult(history, { asset: ASSET, run: first, expected: revisionOf("picture 1"), makes: none });
    assert.deepEqual([stale.outcome, stale.stale.currentRevision], ["stale", revisionOf("picture 2")]);
    assert.equal((await chooseResult(history, { asset: ASSET, run: first, expected: null, makes: none })).outcome, "stale");
    const before = (await lines()).length;

    const chosen = await chooseResult(history, { asset: ASSET, run: first, expected: revisionOf("picture 2"), makes: none });
    assert.equal(chosen.outcome, "chosen");
    // The prompt stays the one being written.
    assert.deepEqual(await all(), now(1, 2));
    const said = await step(chosen.step);
    assert.equal(said.length, (await lines()).length - before);
    assert.deepEqual(said.map(({ type, data }) => [type, data.change ?? data.run, data.path]), [["file-changed", "restored", PICTURE], ["file-changed", "restored", RECORD], ["result-chosen", first, PICTURE]]);
    for (const line of said) assert.ok(isJournalEvent(line), JSON.stringify(line));

    assert.equal((await chooseResult(history, { asset: ASSET, run: first, expected: revisionOf("picture 1"), makes: none })).outcome, "in-place");
    const undone = await undoStep(history, chosen.step);
    assert.equal(undone.outcome, "undone");
    assert.deepEqual(await all(), now(2));
    assert.deepEqual((await step(undone.step)).at(-1).data, { step: chosen.step, origin: "human" });
    // Undone in turn, it is made again.
    assert.equal((await undoStep(history, undone.step)).outcome, "undone");
    assert.deepEqual(await all(), now(1, 2));
    assert.equal((await chooseResult(history, { asset: ASSET, run: second, makes: none })).outcome, "chosen");
    assert.deepEqual(await all(), now(2));
  });

  test(`a run is undone as one step, its prompt too, and made again: ${what}`, async (t) => {
    const { history, run, all, step } = await unitOf(t, unit);
    const [first, second] = [await run(picture(1)), await run(picture(2))];
    const undone = await undoStep(history, second);
    assert.equal(undone.outcome, "undone");
    assert.deepEqual(await all(), now(1));
    assert.deepEqual(undone.files.map((one) => one.path).sort(), [PICTURE, RECORD, PROMPT].sort());
    assert.deepEqual((await step(undone.step)).map(({ type }) => type), ["file-changed", "file-changed", "file-changed", "step-undone"]);
    assert.equal((await undoStep(history, second)).outcome, "nothing");
    const redone = await undoStep(history, undone.step);
    assert.deepEqual(await all(), now(2));
    await undoStep(history, redone.step);
    // The first made them where nothing was: they go, and come back.
    const gone = await undoStep(history, first);
    assert.deepEqual(await all(), { [PICTURE]: null, [`${ASSET}.png`]: null, [RECORD]: null, [PROMPT]: null });
    assert.deepEqual((await step(gone.step)).slice(0, 3).map(({ data }) => data.change), ["deleted", "deleted", "deleted"]);
    await undoStep(history, gone.step);
    assert.deepEqual(await all(), now(1));
  });

  test(`a step is undone whole or not at all: work made since, what is no longer kept, and a disk that fails: ${what}`, async (t) => {
    const { dir, history, run, all, lines } = await unitOf(t, unit);
    await run(picture(1));
    const second = await run(picture(2));
    // The prompt was written since: nothing of the run goes back.
    await writeFiles(history, [{ path: PROMPT, content: Buffer.from("mine") }]);
    const refused = await undoStep(history, second);
    assert.deepEqual([refused.outcome, refused.path], ["stale", PROMPT]);
    assert.deepEqual(await all(), { ...now(2), [PROMPT]: "mine" });
    await writeFiles(history, [{ path: PROMPT, content: Buffer.from("prompt 2") }]);

    // Each rename in turn fails: those before it are put back, and nothing is said.
    const count = (await lines()).length;
    for (const name of [PROMPT, PICTURE, RECORD]) {
      const target = path.join(dir, name);
      const back = failing(t, "rename", (_from, to) => to === target);
      await assert.rejects(undoStep(history, second), /ENOSPC/, name);
      back();
      assert.deepEqual(await all(), now(2), name);
      assert.equal((await lines()).length, count);
    }
    const left = (await readdir(dir, { recursive: true })).filter((name) => /sergio-(?:write|remov)/.test(name));
    assert.deepEqual(left, []);

    // A record whose bytes were freed.
    const store = path.join(dir, ".revisions", RECORD);
    const [kept] = (await readdir(store)).filter((name) => name.endsWith(revisionOf('{"n":1}')));
    await rm(path.join(store, kept));
    assert.deepEqual([(await undoStep(history, second)).outcome, await all()], ["not-kept", now(2)]);
  });

  test(`a choice refused changes nothing: freed, unknown, at work, through a link: ${what}`, async (t) => {
    const { root, dir, history, run, all, say } = await unitOf(t, unit);
    const [first] = [await run(picture(1)), await run(picture(2))];
    const choose = (more = {}) => chooseResult(history, { asset: ASSET, run: first, makes: none, ...more });
    assert.deepEqual(await choose({ result: 2 }), { outcome: "no-result", results: 1 });
    assert.deepEqual(await choose({ run: "run_none" }), { outcome: "no-result", results: 0 });
    assert.deepEqual(await choose({ asset: "assets/images/s2" }), { outcome: "no-result", results: 0 });

    const other = `run_${ulid()}`;
    await say("tool-run-started", other, { tool: "pva_generate_image", origin: "agent", params: { sceneId: "s1" } });
    const makes = ({ params }) => params.sceneId === "s1";
    await withNameHeld(root, runName(other), async () => {
      assert.deepEqual(await choose({ makes }), { outcome: "making", run: other });
      assert.deepEqual(await undoStep(history, other), { outcome: "making", run: other });
    }, () => new Error("held"));
    assert.deepEqual(await all(), now(2));

    const store = path.join(dir, ".revisions", PICTURE);
    const [kept] = (await readdir(store)).filter((name) => name.endsWith(revisionOf("picture 1")));
    const bytes = await readFile(path.join(store, kept));
    await writeFile(path.join(store, kept), "something else");
    assert.equal((await choose()).outcome, "damaged");
    await rm(path.join(store, kept));
    assert.deepEqual(await choose(), { outcome: "not-kept", path: PICTURE });
    await writeFile(path.join(store, kept), bytes);

    // Whoever made that one is gone: its lease is over, and the asset is free. But a folder that leads out is not followed.
    const away = path.join(root, "away");
    await mkdir(away);
    await fsp.rename(path.join(dir, "assets/images"), path.join(away, "images"));
    await symlink(path.join(away, "images"), path.join(dir, "assets/images"));
    assert.notEqual((await choose({ makes })).outcome, "chosen");
    assert.equal(await readFile(path.join(away, "images/s1.jpg"), "utf-8"), "picture 2");
  });

  test(`several results are kept apart, none in place, and each can be chosen: ${what}`, async (t) => {
    const { dir, history, run, all, lines, step } = await unitOf(t, unit);
    await run(picture(9));
    const id = `run_${ulid()}`;
    for (const n of [1, 2, 3]) {
      const made = await keepContents({ ...history, correlationId: id }, [{ path: PICTURE, content: Buffer.from(`picture ${n}`) }, { path: RECORD, content: Buffer.from(`{"n":${n}}`) }]);
      assert.equal(made.outcome, "kept");
    }
    assert.deepEqual(await all(), now(9));
    for (const line of await step(id)) assert.ok(isJournalEvent(line));
    const results = resultsOfRun((await readSteps(dir, id)).lines, ASSET);
    assert.deepEqual(results.map(({ files, record }) => [files[0].revision, record.revision]), [1, 2, 3].map((n) => [revisionOf(`picture ${n}`), revisionOf(`{"n":${n}}`)]));
    assert.equal((await chooseResult(history, { asset: ASSET, run: id, result: 3, expected: revisionOf("picture 9"), makes: none })).outcome, "chosen");
    assert.deepEqual(await all(), now(3, 9));
    // It changed no file of its own: there is nothing to put back, whatever was chosen of it.
    assert.equal((await undoStep(history, id)).outcome, "nothing");
    assert.equal((await lines()).at(-1).type, "result-chosen");
  });

  test(`another format, and a record that is not the result's, make way for it: ${what}`, async (t) => {
    const { history, run, all } = await unitOf(t, unit);
    const bare = await run({ [`${ASSET}.png`]: "drawn by hand" });
    await undoStep(history, bare);
    const first = await run(picture(1));
    const chosen = await chooseResult(history, { asset: ASSET, run: bare, expected: revisionOf("picture 1"), makes: none });
    assert.equal(chosen.outcome, "chosen");
    assert.deepEqual(await all(), { [PICTURE]: null, [`${ASSET}.png`]: "drawn by hand", [RECORD]: null, [PROMPT]: "prompt 1" });
    await undoStep(history, chosen.step);
    assert.deepEqual(await all(), now(1));
    assert.ok(first);
  });

  test(`a step a process was killed in, at any file, says what it owes, is finished, and is undone: ${what}`, async (t) => {
    const { root, dir, history, run, all, step, lines } = await unitOf(t, unit);
    await run(picture(1));
    const second = await run(picture(2));
    for (const n of [1, 2, 3]) {
      const count = (await lines()).length;
      const killed = spawnSync(process.execPath, [KILLED, root, JSON.stringify(unit), JSON.stringify({ step: second }), String(n)], { encoding: "utf-8" });
      assert.deepEqual([killed.signal, killed.stdout], ["SIGKILL", ""], killed.stderr);
      // No line says it, and it is told all the same, with each file as it is.
      assert.equal((await lines()).length, count);
      const [left, ...others] = await unfinishedSteps(dir);
      assert.deepEqual(others, []);
      assert.deepEqual([left.what, left.by, left.finishable, left.files.map(({ state }) => state)], ["undo", "human", true, [0, 1, 2].map((i) => (i < n - 1 ? "done" : "owed"))]);
      // Nothing is made over it, nor is it asked again as another: the engine names the step to finish.
      assert.deepEqual([(await undoStep(history, second)).outcome, (await undoStep(history, second)).step], ["unfinished", left.step]);
      assert.equal((await chooseResult(history, { asset: ASSET, run: second, makes: none })).step, left.step);
      assert.equal((await undoStep(history, left.step)).outcome, "unfinished");

      const finished = await finishStep(history, left.step);
      assert.equal(finished.outcome, "finished");
      assert.deepEqual(await all(), now(1));
      const said = await step(left.step);
      assert.deepEqual(said.map(({ type }) => type), ["file-changed", "file-changed", "file-changed", "step-undone"]);
      for (const line of said) assert.ok(isJournalEvent(line));
      assert.deepEqual([await unfinishedSteps(dir), await readdir(path.join(dir, "journal/steps")), (await finishStep(history, left.step)).outcome], [[], [], "no-step"]);
      // As any step, it is undone: the run is made again.
      assert.equal((await undoStep(history, left.step)).outcome, "undone");
      assert.deepEqual(await all(), now(2));
    }
  });

  test(`a step left undone that something changed since is finished no more, and makes way for the next: ${what}`, async (t) => {
    const { root, dir, history, run, all, lines } = await unitOf(t, unit);
    const first = await run(picture(1));
    const second = await run(picture(2));
    const killed = spawnSync(process.execPath, [KILLED, root, JSON.stringify(unit), JSON.stringify({ asset: ASSET, run: first }), "2"], { encoding: "utf-8" });
    assert.equal(killed.signal, "SIGKILL", killed.stderr);
    const [left] = await unfinishedSteps(dir);
    assert.deepEqual([left.what, left.files], ["choice", [{ path: PICTURE, state: "done" }, { path: RECORD, state: "owed" }]]);
    await writeFiles({ ...history, origin: "agent", correlationId: "edit_1" }, [{ path: RECORD, content: Buffer.from('{"n":"mine"}') }]);
    const [stuck] = await unfinishedSteps(dir);
    assert.equal(stuck.finishable, false);
    assert.match(stuck.message, /as it was to leave them: assets\/images\/s1\.jpg; changed by something else since: assets\/images\/s1\.provenance\.json\. It can be finished no more.*dropped by the next result chosen/);
    const refused = await finishStep(history, left.step);
    assert.deepEqual([refused.outcome, refused.path, refused.by.step, refused.by.origin, whyNot(refused)], ["stale", RECORD, "edit_1", "agent", stuck.message]);
    assert.equal((await all())[RECORD], '{"n":"mine"}');
    // The next step over them goes on, and what the one before had made is said first.
    const chosen = await chooseResult(history, { asset: ASSET, run: second, makes: none });
    assert.equal(chosen.outcome, "chosen");
    assert.deepEqual([await all(), await unfinishedSteps(dir)], [now(2), []]);
    assert.deepEqual((await lines()).filter((line) => line.correlationId === left.step).map(({ data }) => [data.change, data.path]), [["restored", PICTURE]]);
  });

  test(`an undo over a file changed since is refused whole, and says which and by what: ${what}`, async (t) => {
    const { dir, history, run, all } = await unitOf(t, unit);
    await run(picture(1));
    const second = await run(picture(2));
    const mine = await writeFiles({ ...history, origin: "agent", correlationId: "edit_1" }, [{ path: RECORD, content: Buffer.from('{"n":3}') }]);
    assert.equal(mine.outcome, "written");
    const refused = await undoStep(history, second);
    assert.deepEqual([refused.outcome, refused.path, refused.stale.currentRevision, refused.by.step, refused.by.origin], ["stale", RECORD, revisionOf('{"n":3}'), "edit_1", "agent"]);
    assert.match(whyNot(refused), /s1\.provenance\.json was changed since, by the agent \(edit_1\) at /);
    assert.deepEqual(await all(), { ...now(2), [RECORD]: '{"n":3}' });
    // By a hand no line says: that is said too.
    await writeFile(path.join(dir, RECORD), "by hand");
    const other = await undoStep(history, second);
    assert.deepEqual([other.outcome, other.path, other.by], ["stale", RECORD, null]);
    assert.match(whyNot(other), /outside the unit's history/);
    assert.deepEqual(await all(), { ...now(2), [RECORD]: "by hand" });
  });

  test(`a choice whose files move between its reading and its locks is refused, and never made in part: ${what}`, async (t) => {
    const { history, run, all, lines } = await unitOf(t, unit);
    const first = await run(picture(1));
    await run(picture(2));
    // As a reader sees it between another step's two renames: picture 2 beside record 1. Then the other writes record 2.
    await writeFiles(history, [{ path: RECORD, content: Buffer.from('{"n":1}') }]);
    const count = async () => (await lines()).filter(({ type }) => type === "result-chosen").length;
    const chosen = await chooseResult(history, {
      asset: ASSET, run: first, makes: none,
      alongside: async () => { await writeFiles(history, [{ path: RECORD, content: Buffer.from('{"n":2}') }]); return null; },
    });
    assert.deepEqual([chosen.outcome, chosen.path], ["stale", RECORD]);
    assert.deepEqual([await all(), await count()], [now(2), 0]);
    assert.equal((await chooseResult(history, { asset: ASSET, run: first, makes: none })).outcome, "chosen");
    assert.deepEqual(await all(), now(1, 2));
  });

}

test("a content kept and not put in place is not taken for what the file holds when the agent's turn ends", async (t) => {
  const { root, dir, history, run, lines } = await unitOf(t, UNITS[0][1]);
  await run(picture(1));
  const turn = "turn_00000000-0000-4000-8000-000000000001";
  const { lease } = await takeBaseline(root, history.unit, turn) ?? {};
  await keepContents({ ...history, correlationId: `run_${ulid()}` }, [{ path: PICTURE, content: Buffer.from("picture 2") }]);
  // The agent copies it there by itself: no line but the turn's own says that the file holds it.
  await writeFile(path.join(dir, PICTURE), "picture 2");
  await reconcileTurn(root, history.unit, turn);
  lease?.letGo?.();
  const last = (await lines()).at(-1);
  assert.equal(last.data.origin, "agent");
  assert.ok(JSON.stringify(last.data).includes(PICTURE), JSON.stringify(last));
});

test("what was not kept cannot be undone, and says which", async (t) => {
  const { dir, history, say, text } = await unitOf(t, UNITS[0][1]);
  await mkdir(path.join(dir, "notes"), { recursive: true });
  await writeFile(path.join(dir, "notes/a.png"), "b");
  await say("file-changed", "turn_1", { change: "written", path: "notes/a.png", kind: "file", revision: revisionOf("b"), previous: null, notKept: true, origin: "agent" });
  assert.deepEqual([(await undoStep(history, "turn_1")).outcome, (await undoStep(history, "turn_1")).path], ["not-undoable", "notes/a.png"]);
  await say("manifest-changed", "edit_1", { document: "episode.yaml", keys: ["title"], origin: "human" });
  assert.equal((await undoStep(history, "edit_1")).outcome, "not-undoable");
  assert.equal((await undoStep(history, "edit_2")).outcome, "no-step");
  assert.equal(await text("notes/a.png"), "b");
});

test("files given twice, or a record of the engine's, are refused before anything is touched", async (t) => {
  const { dir, history } = await unitOf(t, UNITS[0][1]);
  const content = Buffer.from("x");
  assert.equal((await changeTogether(history, [{ path: "a.txt", put: { content } }, { path: "./a.txt", put: { content } }])).outcome, "overlap");
  assert.equal((await changeTogether(history, [{ path: "a.txt", put: { content } }, { path: "journal/events.jsonl", put: { content } }])).outcome, "record");
  assert.equal((await changeTogether(history, [{ path: "a.txt", put: { content } }, { path: "../../b.txt", put: { content } }])).outcome, "outside");
  assert.equal(existsSync(path.join(dir, "a.txt")), false);
});
