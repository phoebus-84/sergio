// A result put in place and a step undone, each one step made whole or not at
// all (ADR-0106): on a series' episode and on a film's shot, by the journal and
// what the history keeps alone, with no gateway.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import fsp, { appendFile, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { StepNotPutBack, changeTogether, keepContents, revisionOf, writeFiles } from "../src/file-history.mjs";
import { RecordNotKept, putWithRecord } from "../src/guarded-write.mjs";
import { FilesBusyError, withLibraryLocks, withNameHeld } from "../src/file-locks.mjs";
import { runName } from "../src/generation-assets.mjs";
import { chooseResult, dropStep, finishStep, readSteps, resultsOfRun, undoStep, whyNot } from "../src/generation-results.mjs";
import { validateGenerations } from "../src/generations.mjs";
import { isJournalEvent } from "../src/journal-answers.mjs";
import { buildJournalEvent, parseJournal, ulid } from "../src/journal.mjs";
import { placeIn } from "../src/file-place.mjs";
import { episodePath } from "../src/layout.mjs";
import { LOCK_TTL_MS } from "../src/lock-file.mjs";
import { MOST_LEFT, stepsLock, unfinishedSteps } from "../src/step-record.mjs";
import { freeSpace } from "../src/unit-space.mjs";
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

  test(`a step stands or falls with the records the engine keeps of its files, made, undone and finished: ${what}`, async (t) => {
    const { root, dir, history, run, all } = await unitOf(t, unit);
    const kept = () => (existsSync(path.join(dir, "kept")) ? readFileSync(path.join(dir, "kept"), "utf-8") : null);
    const fails = { asked: false, record: false, back: false };
    const recordOf = ({ target }) => (target !== path.join(dir, PICTURE) ? null : {
      ask: () => { if (fails.asked) throw new FilesBusyError(); },
      keep: (bytes, how) => {
        const was = kept();
        putWithRecord({ ...how, back: () => { if (fails.back) throw new Error("EIO"); how.back(); }, record: () => { if (fails.record) throw new Error("ENOSPC"); writeFileSync(path.join(dir, "kept"), bytes); } });
        return () => (was === null ? rmSync(path.join(dir, "kept")) : writeFileSync(path.join(dir, "kept"), was));
      },
    });
    const by = { ...history, recordOf };
    const first = await run(picture(1));
    const second = await run(picture(2));
    fails.asked = true;
    assert.equal((await undoStep(by, second)).outcome, "busy");
    assert.deepEqual([await all(), kept()], [now(2), null]);
    Object.assign(fails, { asked: false, record: true });
    await assert.rejects(undoStep(by, second), (error) => error instanceof RecordNotKept && !error.isWritten);
    assert.deepEqual([await all(), kept(), await unfinishedSteps(root, dir)], [now(2), null, []]);
    fails.record = false;
    // Another file of the step that cannot be put in place, whichever it is, puts the record back with its file.
    for (const each of [RECORD, PROMPT]) {
      const back = failing(t, "rename", (from, to) => to === path.join(dir, each));
      await assert.rejects(undoStep(by, second), { code: "ENOSPC" });
      back();
      assert.deepEqual([await all(), kept(), await unfinishedSteps(root, dir)], [now(2), null, []], each);
    }
    assert.equal((await undoStep(by, second)).outcome, "undone");
    assert.deepEqual([await all(), kept()], [now(1), "picture 1"]);
    assert.equal((await chooseResult(by, { asset: ASSET, run: second, expected: revisionOf("picture 1"), makes: none })).outcome, "chosen");
    assert.equal(kept(), "picture 2");
    // One stopped, before any of its files: finished, the record is that of what is there.
    for (const [n, chosen] of [[1, first], [1, second], [2, first], [2, second]]) {
      const killed = spawnSync(process.execPath, [KILLED, root, JSON.stringify(unit), JSON.stringify({ asset: ASSET, run: chosen }), String(n)], { encoding: "utf-8" });
      assert.equal(killed.signal, "SIGKILL", killed.stderr);
      const [left] = await unfinishedSteps(root, dir);
      const [before, had] = [await all(), kept()];
      fails.record = true;
      await assert.rejects(finishStep(by, left.step), (error) => error instanceof RecordNotKept, String(n));
      assert.deepEqual([await all(), kept(), (await unfinishedSteps(root, dir)).length], [before, had, 1], String(n));
      fails.record = false;
      assert.equal((await finishStep(by, left.step)).outcome, "finished");
      assert.equal(kept(), (await all())[PICTURE], String(n));
    }
    // What could not be put back is said, and is there still to be finished.
    Object.assign(fails, { record: true, back: true });
    const last = await run(picture(3));
    await assert.rejects(undoStep(by, last), (error) => error instanceof StepNotPutBack && error.message.includes(PICTURE));
    assert.deepEqual([(await readdir(path.join(dir, "journal/steps"))).length, await all()], [1, { ...now(3), [PICTURE]: "picture 2" }]);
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
      const [left, ...others] = await unfinishedSteps(root, dir);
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
      assert.deepEqual(said.map(({ type }) => type), ["file-changed", "file-changed", "file-changed", "step-undone", "step-finished"]);
      for (const line of said) assert.ok(isJournalEvent(line));
      assert.deepEqual(said.at(-1).data, { origin: "human", step: left.step });
      assert.deepEqual([await unfinishedSteps(root, dir), await readdir(path.join(dir, "journal/steps")), (await finishStep(history, left.step)).outcome], [[], [], "no-step"]);
      // As any step, it is undone: the run is made again.
      assert.equal((await undoStep(history, left.step)).outcome, "undone");
      assert.deepEqual(await all(), now(2));
    }
  });

  test(`a step finished says who finished it, once, and not that they began it: ${what}`, async (t) => {
    const { root, dir, history, run, step, lines } = await unitOf(t, unit);
    await run(picture(1));
    const put = Object.entries(picture(2)).map(([name, content]) => ({ path: name, put: { content } }));
    assert.equal(spawnSync(process.execPath, [KILLED, root, JSON.stringify(unit), JSON.stringify({ dir, put }), "2"]).signal, "SIGKILL");
    // Stopped again once it had said it, with its record there still: a second time says nothing more.
    const failed = failing(t, "rm", (file) => /[\\/]journal[\\/]steps[\\/]/.test(String(file)));
    await assert.rejects(finishStep(history, "run_killed"), /ENOSPC/);
    failed();
    assert.equal((await unfinishedSteps(root, dir)).length, 1);
    assert.equal((await finishStep(history, "run_killed")).outcome, "finished");
    assert.deepEqual(await unfinishedSteps(root, dir), []);
    const said = await step("run_killed");
    assert.deepEqual(said.map(({ type, actor, data }) => [type, actor, data.origin]), [...put.map(() => ["file-changed", "pi", "agent"]), ["step-finished", "human", "human"]]);
    assert.equal((await lines()).filter(({ type }) => type === "step-finished").length, 1);
    // The run is undone as any other.
    assert.equal((await undoStep(history, "run_killed")).outcome, "undone");
  });

  test(`a step left undone that something changed since is finished no more, and makes way for the next: ${what}`, async (t) => {
    const { root, dir, history, run, all, lines } = await unitOf(t, unit);
    const first = await run(picture(1));
    const second = await run(picture(2));
    const killed = spawnSync(process.execPath, [KILLED, root, JSON.stringify(unit), JSON.stringify({ asset: ASSET, run: first }), "2"], { encoding: "utf-8" });
    assert.equal(killed.signal, "SIGKILL", killed.stderr);
    const [left] = await unfinishedSteps(root, dir);
    assert.deepEqual([left.what, left.files], ["choice", [{ path: PICTURE, state: "done" }, { path: RECORD, state: "owed" }]]);
    await writeFiles({ ...history, origin: "agent", correlationId: "edit_1" }, [{ path: RECORD, content: Buffer.from('{"n":"mine"}') }]);
    const [stuck] = await unfinishedSteps(root, dir);
    assert.equal(stuck.finishable, false);
    assert.match(stuck.message, /as it was to leave them: assets\/images\/s1\.jpg; changed by something else since: assets\/images\/s1\.provenance\.json\. It can be finished no more.*dropped when a person says so, or by the next result chosen/);
    const refused = await finishStep(history, left.step);
    assert.deepEqual([refused.outcome, refused.path, refused.by.step, refused.by.origin, whyNot(refused)], ["stale", RECORD, "edit_1", "agent", stuck.message]);
    assert.equal((await all())[RECORD], '{"n":"mine"}');
    // The next step over them goes on, and what the one before had made is said first.
    const chosen = await chooseResult(history, { asset: ASSET, run: second, makes: none });
    assert.equal(chosen.outcome, "chosen");
    assert.deepEqual([await all(), await unfinishedSteps(root, dir)], [now(2), []]);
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

  test(`choices made at once by several processes leave one result whole, each a whole step: ${what}`, async (t) => {
    const { root, run, all, lines } = await unitOf(t, unit);
    const ids = [await run(picture(1)), await run(picture(2)), await run(picture(3))];
    const ends = await Promise.all([0, 1, 2, 0, 1, 2].map((n) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [KILLED, root, JSON.stringify(unit), JSON.stringify({ asset: ASSET, run: ids[n] }), "0"], { stdio: ["ignore", "pipe", "inherit"] });
      let out = "";
      child.stdout.on("data", (chunk) => { out += chunk; });
      child.on("error", reject).on("close", () => resolve(out));
    })));
    const outcomes = ends.map((out) => JSON.parse(out).outcome);
    assert.deepEqual(outcomes.filter((one) => !["chosen", "in-place", "stale"].includes(one)), []);
    const files = await all();
    assert.equal(files[RECORD], `{"n":${/^picture (\d)$/.exec(files[PICTURE])[1]}}`);
    const steps = Map.groupBy((await lines()).filter(({ correlationId }) => correlationId.startsWith("choice_")), (line) => line.correlationId);
    assert.equal(steps.size, outcomes.filter((one) => one === "chosen").length);
    for (const of of steps.values()) assert.deepEqual(of.map(({ data }) => data.path).sort(), [PICTURE, PICTURE, RECORD].sort());
  });

  test(`a choice another caller made meanwhile is in place, with no second step: ${what}`, async (t) => {
    const { history, run, all, lines } = await unitOf(t, unit);
    const first = await run(picture(1));
    await run(picture(2));
    const ask = { asset: ASSET, run: first, expected: revisionOf("picture 2"), makes: none };
    const second = await chooseResult(history, { ...ask, alongside: async () => { assert.equal((await chooseResult(history, ask)).outcome, "chosen"); return null; } });
    assert.equal(second.outcome, "in-place");
    assert.deepEqual([await all(), (await lines()).filter(({ type }) => type === "result-chosen").length], [now(1, 2), 1]);
  });

  test(`a choice asked while another caller is making the same is in place once theirs is made: ${what}`, async (t) => {
    const { root, dir, history, run, all, lines } = await unitOf(t, unit);
    const first = await run(picture(1));
    await run(picture(2));
    // The other is between its two renames, its locks held: the picture is there and its record is not yet.
    const ask = { asset: ASSET, run: first, expected: revisionOf("picture 2"), makes: none };
    let read, second;
    const isRead = new Promise((resolve) => { read = resolve; });
    // A change asks for its signal as it comes to the locks: the second has then judged what it read.
    const waiting = { ...history, get signal() { read(); return undefined; } };
    await withLibraryLocks(root, [await stepsLock(dir)], async () => {
      await writeFile(path.join(dir, PICTURE), "picture 1");
      second = chooseResult(waiting, ask);
      await isRead;
      await writeFile(path.join(dir, RECORD), '{"n":1}');
    });
    assert.equal((await second).outcome, "in-place");
    assert.deepEqual([await all(), (await lines()).filter(({ type }) => type === "result-chosen")], [now(1, 2), []]);
    // One that moved for another reason is refused as ever.
    await run(picture(3));
    assert.deepEqual(await chooseResult(history, ask).then(({ outcome, path: at }) => [outcome, at]), ["stale", PICTURE]);
  });

  test(`an undo refused over the unit's takes names those that changed since, and no other: ${what}`, async (t) => {
    const { history, run, dir } = await unitOf(t, unit);
    const TAKES = "artifacts/narration/takes.json";
    const LINE = "artifacts/narration/n1.wav";
    const hash = (text) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
    const doc = (takes) => JSON.stringify({ takes });
    const t1 = { id: "t1", audio: { hash: hash("line 2") } };
    await run({ [LINE]: "line 1", [TAKES]: doc([{ id: "t1", audio: { hash: hash("line 1") } }]) });
    const spoken = await run({ [LINE]: "line 2", [TAKES]: doc([t1]) });
    // Another take is registered: the one the step made is as it was.
    await run({ [TAKES]: doc([t1, { id: "t2", audio: { hash: hash("other") } }]) });
    const refused = await undoStep(history, spoken);
    assert.deepEqual([refused.outcome, refused.path, refused.takes, refused.aligned], ["stale", TAKES, ["t2"], false]);
    assert.match(whyNot(refused), /changed since: t2 \(/);
    assert.doesNotMatch(whyNot(refused), /t1|aligned \(/);
    // Aligned, by a write that keeps nothing: what the step left is not there to compare, and the take's own mark says it.
    const next = await run({ [LINE]: "line 3", [TAKES]: doc([{ id: "t1", audio: { hash: hash("line 3") } }, { id: "t2", audio: { hash: hash("other") } }]) });
    await writeFile(path.join(dir, TAKES), doc([{ id: "t1", audio: { hash: hash("line 3") }, timing: {} }, { id: "t2", audio: { hash: hash("other") } }]));
    const aligned = await undoStep(history, next);
    assert.deepEqual([aligned.takes, aligned.aligned], [["t1"], true]);
    assert.match(whyNot(aligned), /changed since: t1, aligned \(.*choose its earlier result/);
  });

  test(`freeing space keeps what a step left undone names, and says so; one whose bytes are gone all the same is dropped by its own request: ${what}`, async (t) => {
    const { root, dir, history, run, all, lines } = await unitOf(t, unit);
    const first = await run(picture(1));
    const second = await run(picture(2));
    const kill = () => assert.equal(spawnSync(process.execPath, [KILLED, root, JSON.stringify(unit), JSON.stringify({ asset: ASSET, run: first }), "2"]).signal, "SIGKILL");
    kill();
    const free = (dryRun) => freeSpace(root, unit, { olderThanDays: 1, keepLast: 1, dryRun }, { origin: "human", parseYaml: () => ({}), now: () => Date.now() + 3 * 86_400_000 });
    const plan = await free(true);
    // The record it owes, and what the picture was before, which undoing it puts back.
    assert.deepEqual(plan.spared.filter(({ why }) => why === "step").map(({ count }) => count), [2], JSON.stringify(plan.spared));
    await free(false);
    const [left] = await unfinishedSteps(root, dir);
    assert.equal(left.finishable, true);
    assert.equal((await dropStep(history, left.step)).outcome, "unfinished");
    assert.equal((await finishStep(history, left.step)).outcome, "finished");
    assert.deepEqual(await all(), now(1, 2));
    assert.equal((await undoStep(history, left.step)).outcome, "undone");
    assert.deepEqual(await all(), now(2));

    kill();
    const store = path.join(dir, ".revisions", RECORD);
    for (const kept of (await readdir(store)).filter((name) => name.endsWith(revisionOf('{"n":1}')))) await writeFile(path.join(store, kept), "damaged");
    const [stuck] = await unfinishedSteps(root, dir);
    assert.deepEqual([stuck.finishable, stuck.files.map(({ state }) => state)], [false, ["done", "lost"]]);
    assert.match(stuck.message, /no longer kept: assets\/images\/s1\.provenance\.json\. It can be finished no more/);
    const refused = await finishStep(history, stuck.step);
    assert.deepEqual([refused.outcome, refused.path, whyNot(refused)], ["not-kept", RECORD, stuck.message]);
    const count = (await lines()).length;
    const dropped = await dropStep(history, stuck.step);
    assert.deepEqual([dropped.outcome, dropped.files], ["dropped", stuck.files]);
    assert.deepEqual([await unfinishedSteps(root, dir), (await dropStep(history, stuck.step)).outcome], [[], "no-step"]);
    // Nothing was changed, and what the step had made is said.
    assert.deepEqual([(await all())[PICTURE], (await all())[RECORD]], ["picture 1", '{"n":2}']);
    const [made, gone, ...more] = (await lines()).slice(count);
    assert.deepEqual([[made.correlationId, made.data.path], [gone.type, gone.data], more], [[stuck.step, PICTURE], ["step-dropped", { origin: "human", step: stuck.step }], []]);
    assert.equal((await chooseResult(history, { asset: ASSET, run: second, makes: none })).outcome, "chosen");
  });

  test(`a step's record that does not hold is told by its name alone, is no step to finish, and is dropped: ${what}`, async (t) => {
    const { root, dir, history, run, all } = await unitOf(t, unit);
    const first = await run(picture(1));
    const second = await run(picture(2));
    assert.equal(spawnSync(process.execPath, [KILLED, root, JSON.stringify(unit), JSON.stringify({ step: second }), "2"]).signal, "SIGKILL");
    const folder = path.join(dir, "journal/steps");
    const [file] = (await readdir(folder)).filter((name) => name.endsWith(".json"));
    const whole = JSON.parse(await readFile(path.join(folder, file), "utf-8"));
    const outside = path.join(root, "outside.txt");
    await writeFile(outside, "not the unit's");
    const with0 = (more) => ({ ...whole, files: [{ ...whole.files[0], ...more }, ...whole.files.slice(1)] });
    const wrong = [
      { step: whole.step, files: whole.files.map(({ path, from, to }) => ({ path, from, to })) }, with0({ path: "../../../../../outside.txt" }), with0({ path: "journal/events.jsonl" }), with0({ path: ".requests/key.json" }), with0({ path: "/etc/hostname" }),
      with0({ content: "../../secret" }), { ...whole, step: "another" }, { ...whole, more: 1 }, { ...whole, files: [whole.files[0], whole.files[0]] }, [], null, "{ half",
    ];
    const called = file.slice(0, -5);
    for (const doc of wrong) {
      await writeFile(path.join(folder, file), typeof doc === "string" ? doc : JSON.stringify(doc));
      const [told, ...others] = await unfinishedSteps(root, dir);
      assert.deepEqual([others, told.step, told.what, told.by, told.at, told.files, told.finishable], [[], called, "unreadable", null, null, [], false], JSON.stringify(doc));
      assert.equal((await finishStep(history, whole.step)).outcome, "no-step");
    }
    // It stops nothing, and goes when it is asked.
    assert.equal((await chooseResult(history, { asset: ASSET, run: first, makes: none })).outcome, "chosen");
    assert.deepEqual(await all().then((files) => [files[PICTURE], files[RECORD]]), ["picture 1", '{"n":1}']);
    assert.equal((await dropStep(history, called)).outcome, "dropped");
    assert.deepEqual([await unfinishedSteps(root, dir), await readdir(folder)], [[], []]);
    assert.equal(await readFile(outside, "utf-8"), "not the unit's");
  });

  test(`what is written down of steps is bounded, and what is no record of one is cleared by the next: ${what}`, async (t) => {
    const { root, dir, history, run } = await unitOf(t, unit);
    const [first, second] = [await run(picture(1)), await run(picture(2))];
    const folder = path.join(dir, "journal/steps");
    await mkdir(folder, { recursive: true });
    const hex = (n) => n.toString(16).padStart(32, "0");
    // Contents whose record never came, a half written record, and records nobody can read, more than are kept.
    for (const name of [`${hex(1)}.0`, `${hex(1)}.1`, ".abc.sergio-write", "notes.txt"]) await writeFile(path.join(folder, name), "left");
    for (let n = 2; n < MOST_LEFT + 10; n += 1) await writeFile(path.join(folder, `${hex(n)}.json`), "{}");
    for (const id of [first, second, first]) assert.equal((await chooseResult(history, { asset: ASSET, run: id, makes: none })).outcome, "chosen");
    const left = await readdir(folder);
    assert.ok(left.length < MOST_LEFT, String(left.length));
    assert.deepEqual(left.filter((name) => !name.endsWith(".json")), []);
    assert.equal((await unfinishedSteps(root, dir)).length, left.length);
  });

  test(`a journal's folder that is a link in the unit holds its steps, and one that leads out makes none: ${what}`, async (t) => {
    const { root, dir, history, run, all } = await unitOf(t, unit);
    const [first, second] = [await run(picture(1)), await run(picture(2))];
    await rename(path.join(dir, "journal"), path.join(dir, "history"));
    await symlink("history", path.join(dir, "journal"));
    const chosen = await chooseResult(history, { asset: ASSET, run: first, makes: none });
    assert.equal(chosen.outcome, "chosen");
    assert.equal(spawnSync(process.execPath, [KILLED, root, JSON.stringify(unit), JSON.stringify({ step: chosen.step }), "2"]).signal, "SIGKILL");
    const [left] = await unfinishedSteps(root, dir);
    assert.equal((await finishStep(history, left.step)).outcome, "finished");
    assert.deepEqual(await all(), now(2));

    await rm(path.join(dir, "journal"));
    await rename(path.join(dir, "history"), path.join(root, "away"));
    await symlink(path.join(root, "away"), path.join(dir, "journal"));
    for (const refused of [await chooseResult(history, { asset: ASSET, run: first, makes: none }), await undoStep(history, second), await finishStep(history, second), await dropStep(history, second)]) {
      assert.deepEqual([refused.outcome, refused.path], ["outside", "journal"]);
    }
    assert.deepEqual([await all(), (await readdir(path.join(root, "away", "steps")))], [now(2), []]);
  });

  test(`a step made whole as it is read, by a process that then ended, is not told as left: ${what}`, async (t) => {
    const { root, dir, history, run } = await unitOf(t, unit);
    const first = await run(picture(1));
    await run(picture(2));
    const killed = spawnSync(process.execPath, [KILLED, root, JSON.stringify(unit), JSON.stringify({ asset: ASSET, run: first }), "2"]);
    assert.equal(killed.signal, "SIGKILL");
    const folder = path.join(dir, "journal/steps");
    // Its record goes between the reading of it and the question whether its process is there.
    const kill = process.kill;
    t.after(() => { process.kill = kill; });
    let asked = 0;
    process.kill = (pid, signal) => {
      if (pid === killed.pid) {
        asked += 1;
        for (const name of readdirSync(folder)) rmSync(path.join(folder, name));
      }
      return kill.call(process, pid, signal);
    };
    assert.deepEqual([await unfinishedSteps(root, dir), asked], [[], 1]);
    assert.equal((await chooseResult(history, { asset: ASSET, run: first, makes: none })).outcome, "chosen");
  });

  test(`a step made whole between the look at a file and at its bytes is not told as lost: ${what}`, async (t) => {
    const { root, dir, run } = await unitOf(t, unit);
    const first = await run(picture(1));
    await run(picture(2));
    assert.equal(spawnSync(process.execPath, [KILLED, root, JSON.stringify(unit), JSON.stringify({ asset: ASSET, run: first }), "2"]).signal, "SIGKILL");
    const folder = path.join(dir, "journal/steps");
    const lstat = fsp.lstat;
    t.after(() => { fsp.lstat = lstat; syncBuiltinESMExports(); });
    let asked = 0;
    fsp.lstat = async (at, ...more) => {
      // The bytes it owes: gone, and its record with them, as the finish of another process and a freeing leave them.
      if (String(at).includes(`.revisions/${RECORD}`)) {
        asked += 1;
        for (const name of readdirSync(folder)) rmSync(path.join(folder, name));
        rmSync(path.join(dir, ".revisions", RECORD), { recursive: true, force: true });
      }
      return lstat(at, ...more);
    };
    syncBuiltinESMExports();
    assert.deepEqual(await unfinishedSteps(root, dir), []);
    assert.ok(asked > 0);
  });

  test(`past the most steps a unit keeps to be finished, the oldest is named, and that it is not over the same files: ${what}`, async (t) => {
    const { root, dir, history, run, all } = await unitOf(t, unit);
    const first = await run(picture(1));
    await run(picture(2));
    const folder = path.join(dir, "journal/steps");
    await mkdir(folder, { recursive: true });
    // The oldest is not the first by its name in the folder.
    const names = Array.from({ length: MOST_LEFT }, (_, n) => `result_${n}`).map((step) => [step, createHash("sha256").update(step).digest("hex").slice(0, 32)]).sort((a, b) => (a[1] < b[1] ? 1 : -1));
    for (const [n, [step, called]] of names.entries()) {
      const at = new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
      const file = { path: `assets/${called}.txt`, from: null, to: revisionOf(step), previous: null, restored: null, mode: null, content: `${called}.0` };
      await writeFile(path.join(folder, `${called}.0`), step);
      await writeFile(path.join(folder, `${called}.json`), JSON.stringify({ step, what: "result", unit, origin: "human", writer: "human", lines: [], at, owner: "0@elsewhere", files: [file] }));
    }
    assert.equal((await unfinishedSteps(root, dir)).filter(({ finishable }) => finishable).length, MOST_LEFT);
    const refused = await chooseResult(history, { asset: ASSET, run: first, makes: none });
    assert.deepEqual([refused.outcome, refused.step, refused.waiting], ["unfinished", names[0][0], MOST_LEFT]);
    assert.match(whyNot(refused), new RegExp(`^${MOST_LEFT} steps .* the oldest, ${names[0][0]}, first`));
    assert.doesNotMatch(whyNot(refused), /same files|this one/);
    assert.deepEqual(await all(), now(2));
    assert.equal((await finishStep(history, refused.step)).outcome, "finished");
    assert.equal((await chooseResult(history, { asset: ASSET, run: first, makes: none })).outcome, "chosen");
  });

  test(`a step given up is said under the locks of its files, and that it was dropped, by whom: ${what}`, async (t) => {
    const { root, dir, history, run, lines } = await unitOf(t, unit);
    const first = await run(picture(1));
    const askChoice = (by) => chooseResult(by, { asset: ASSET, run: first, makes: none });
    for (const [n, [giveUp, outcome]] of [[(by, step) => dropStep(by, step), "dropped"], [askChoice, "chosen"]].entries()) {
      const whole = await run(picture(2 + n));
      assert.equal(spawnSync(process.execPath, [KILLED, root, JSON.stringify(unit), JSON.stringify({ step: whole }), "2"]).signal, "SIGKILL");
      const [left] = await unfinishedSteps(root, dir);
      // It had put the prompt back, which is no file of a choice.
      assert.deepEqual(left.files.filter(({ state }) => state === "done").map((file) => file.path), [PROMPT]);
      await writeFile(path.join(dir, PICTURE), `by hand ${n}`);
      const count = (await lines()).length;
      // While a write of that file is under way, nothing is said of it, and the step is there still.
      const { lock } = await placeIn(root, dir, path.join(dir, PROMPT));
      await withLibraryLocks(root, [lock], async () => assert.equal((await giveUp({ ...history, waitMs: 0 }, left.step)).outcome, "busy"));
      assert.deepEqual([(await lines()).length, (await unfinishedSteps(root, dir)).length], [count, 1]);
      assert.equal((await giveUp(history, left.step)).outcome, outcome);
      const said = (await lines()).slice(count);
      const line = said.findIndex(({ type }) => type === "step-dropped");
      assert.deepEqual([said[line].data, said[line].actor, isJournalEvent(said[line])], [{ origin: "human", step: left.step }, "human", true]);
      assert.deepEqual(said.slice(0, line).map(({ correlationId, data }) => [correlationId, data.path]), [[left.step, PROMPT]]);
      assert.notEqual(said[line].correlationId, left.step);
    }
  });

  test(`a choice is read again when what goes along with it moved: ${what}`, async (t) => {
    const { history, run, text } = await unitOf(t, unit);
    const first = await run(picture(1));
    await run(picture(2));
    const ALONG = "artifacts/along.json";
    let asked = 0;
    const chosen = await chooseResult(history, { asset: ASSET, run: first, makes: none, alongside: async () => {
      asked += 1;
      if (asked > 1) return { changes: [{ path: ALONG, put: { content: Buffer.from("followed") }, expected: revisionOf("new") }], said: "followed" };
      await writeFiles(history, [{ path: ALONG, content: Buffer.from("new") }]);
      return { changes: [{ path: ALONG, put: null, expected: null }], said: "none" };
    } });
    assert.deepEqual([chosen.outcome, chosen.said, asked, await text(ALONG), await text(PICTURE)], ["chosen", "followed", 2, "followed", "picture 1"]);
  });

  test(`a step waits out the locks of a process that was killed, and is then made: ${what}`, async (t) => {
    const { root, dir, history, run, all } = await unitOf(t, unit);
    const first = await run(picture(1));
    const second = await run(picture(2));
    assert.equal(spawnSync(process.execPath, [KILLED, root, JSON.stringify(unit), JSON.stringify({ asset: ASSET, run: first }), "2", "locked"]).signal, "SIGKILL");
    assert.ok((await readdir(path.join(root, ".locks"))).some((name) => name.endsWith(".lock")));
    const [left] = await unfinishedSteps(root, dir);
    // With no time to wait it is refused, and nothing is changed.
    assert.equal((await finishStep({ ...history, waitMs: 0 }, left.step)).outcome, "busy");
    // It is let go once its lease is over by the clock, which a waiter asks at each look: here, it passes the lease at the tenth.
    let asked = 0;
    const clock = () => Date.now() + ((asked += 1) < 10 ? 0 : LOCK_TTL_MS + 1_000);
    assert.equal((await finishStep({ ...history, lockClock: { now: clock } }, left.step)).outcome, "finished");
    assert.ok(asked >= 10);
    assert.deepEqual(await all(), now(1, 2));
    assert.ok(second);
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

test("a run whose end no line says reads on the schema as one that says it: `afterStop` is optional, and so is the line of a step finished", async () => {
  const read = async (name) => JSON.parse(await readFile(new URL(`../fixtures/generations/${name}.json`, import.meta.url), "utf-8"));
  const { Generations: [page] } = await read("valid");
  const told = page.generations.filter((one) => one.afterStop);
  assert.equal(told.length, 1);
  assert.deepEqual(validateGenerations("Generations", page), []);
  // As an engine before it answered.
  assert.deepEqual(validateGenerations("Generations", { ...page, generations: page.generations.map(({ afterStop: _, ...one }) => one) }), []);
});

test("the line of a step finished says of which step, and who finished it, or is not made", () => {
  const [, unit] = UNITS[0];
  const line = (data) => buildJournalEvent({ type: "step-finished", actor: "human", episode: unit, correlationId: "run_1", data });
  assert.ok(isJournalEvent(line({ origin: "human", step: "run_1" })));
  assert.throws(() => line({ origin: "human" }), /must carry step/);
  assert.throws(() => line({ step: "run_1" }), /must carry origin/);
});
