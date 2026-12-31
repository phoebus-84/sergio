// Two changes of who decides, of one process or of two, are judged as one after
// the other (ADR-0136). What another process does is done here from inside what
// is waited for, at a place the test chooses, so that nothing turns on the time
// it takes: each guard is held by itself.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { askTheDoors, askedThrough, inOneGo, movedHere } from "../src/doors.mjs";
import { deleteFile, moveFile, writeFiles } from "../src/file-history.mjs";
import { putFile, takeAway } from "../src/guarded-write.mjs";
import { movesFile } from "../src/library-moves.mjs";
import { decidesBy } from "../src/who-decides.mjs";

const roots = [];
const lstat = fsp.lstat;
const waited = Object.fromEntries(Object.entries(fsp).filter(([, call]) => typeof call === "function"));
const appendNow = fs.appendFileSync;
afterEach(() => {
  decidesBy(undefined);
  Object.assign(fsp, waited);
  fs.appendFileSync = appendNow;
  syncBuiltinESMExports();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A film whose manifest another process rewrites: once it did, the judge lets nothing by. */
function film() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "who-together-")));
  roots.push(root);
  const at = (file) => join(root, "tide", file);
  mkdirSync(at("pipelines"), { recursive: true });
  for (const [file, text] of [["film.yaml", "title: Tide\n"], ["pipeline.yaml", "pipeline: mine\n"], ["pipelines/mine.yaml", "as it was\n"]]) writeFileSync(at(file), text);
  /** The other process: it writes the manifest, and tells of it before and after. */
  const other = () => {
    mkdirSync(dirname(movesFile(root)), { recursive: true });
    appendFileSync(movesFile(root), ".");
    writeFileSync(at("pipelines/mine.yaml"), "rewritten\n");
    appendFileSync(movesFile(root), ".");
  };
  const judge = { asked: 0, meanwhile: () => undefined };
  decidesBy(() => {
    judge.asked += 1;
    const less = readFileSync(at("pipelines/mine.yaml"), "utf-8") === "rewritten\n" ? { unit: "tide", why: "it runs less" } : null;
    if (judge.asked === 1) judge.meanwhile();
    return less;
  });
  const agent = (work) => askedThrough({ by: "agent", entry: "a test" }, () => inOneGo(root, work));
  const history = { root, unit: { channel: "tide", series: "_", episode: "_" }, origin: "agent" };
  /** Have `other` at work right after the count of moves is next read, once the judge was asked: the last time it is read before the change is made. */
  const afterTheCountIsRead = () => {
    judge.meanwhile = () => {
      let done = false;
      fsp.lstat = async (file, ...rest) => {
        const seen = await lstat(file, ...rest).then((stat) => ({ stat }), (error) => ({ error }));
        if (!done && file === movesFile(root)) {
          done = true;
          other();
        }
        if (seen.error) throw seen.error;
        return seen.stat;
      };
      syncBuiltinESMExports();
    };
  };
  return { root, at, other, judge, agent, history, afterTheCountIsRead };
}
const less = /it runs less \(ADR-0136\)/;

test("written in one go: what another process wrote while it was judged has it judged again", async () => {
  const { at, other, judge, agent } = film();
  judge.meanwhile = other;
  await assert.rejects(agent(() => putFile(at("pipeline.yaml"), "pipeline: another\n")), less);
  assert.equal(judge.asked, 2);
  assert.equal(readFileSync(at("pipeline.yaml"), "utf-8"), "pipeline: mine\n");
});

test("taken away in one go: the same", async () => {
  const { at, other, judge, agent } = film();
  judge.meanwhile = other;
  await assert.rejects(agent(() => takeAway(at("pipeline.yaml"))), less);
  assert.equal(judge.asked, 2);
  assert.equal(existsSync(at("pipeline.yaml")), true);
});

test("written in one go: what another process wrote after that, and before the name is given, does too", async () => {
  const { at, other, judge, agent } = film();
  const file = at("pipeline.yaml");
  await assert.rejects(agent(() => {
    askTheDoors(file, file, { content: "pipeline: another\n", file: true });
    other();
    movedHere(file, () => writeFileSync(file, "pipeline: another\n"), { judged: true });
  }), less);
  assert.equal(judge.asked, 2);
  assert.equal(readFileSync(file, "utf-8"), "pipeline: mine\n");
});

test("written by putFile: what another process wrote just as this one tells of its own has it judged again", async () => {
  const { root, at, other, judge, agent } = film();
  judge.meanwhile = () => {
    let done = false;
    fs.appendFileSync = (file, ...rest) => {
      if (!done && file === movesFile(root)) {
        done = true;
        other();
      }
      return appendNow(file, ...rest);
    };
    syncBuiltinESMExports();
  };
  await assert.rejects(agent(() => putFile(at("pipeline.yaml"), "pipeline: another\n")), less);
  assert.equal(judge.asked, 2);
  assert.equal(readFileSync(at("pipeline.yaml"), "utf-8"), "pipeline: mine\n");
});

for (const [what, change, isMade] of [
  ["a file written", (history) => writeFiles(history, [{ path: "pipeline.yaml", content: Buffer.from("pipeline: another\n") }]), (at) => readFileSync(at("pipeline.yaml"), "utf-8") === "pipeline: another\n"],
  ["a file moved", (history) => moveFile(history, { from: "ready.yaml", to: "pipelines/ready.yaml" }), (at) => existsSync(at("pipelines/ready.yaml")) && !existsSync(at("ready.yaml"))],
  ["a folder moved", (history) => moveFile(history, { from: "pipelines", to: "kept/pipelines" }), (at) => existsSync(at("kept/pipelines")) && !existsSync(at("pipelines"))],
  ["a file deleted", (history) => deleteFile(history, { path: "pipeline.yaml" }), (at) => !existsSync(at("pipeline.yaml"))],
  ["a folder deleted", (history) => deleteFile(history, { path: "pipelines", recursive: true }), (at) => !existsSync(at("pipelines"))],
]) {
  test(`${what} by the history: nothing is waited for between the telling and the name, so no other process writes there`, async () => {
    const { root, at, history } = film();
    writeFileSync(at("ready.yaml"), "x\n");
    const told = () => statSync(movesFile(root), { throwIfNoEntry: false })?.size ?? 0;
    // Each time the disk is waited for while this change has told once and not twice, whether its name is changed.
    const seen = [];
    for (const [name, call] of Object.entries(waited)) {
      fsp[name] = (...args) => {
        if (told() % 2 === 1) seen.push(`${name}: ${isMade(at)}`);
        return call(...args);
      };
    }
    // Another folder on the way is made by a turn of its own, and changes no name that is read.
    mkdirSync(at("kept"));
    syncBuiltinESMExports();
    const { outcome } = await change(history);
    Object.assign(fsp, waited);
    syncBuiltinESMExports();
    assert.match(outcome, /^(written|moved|deleted)$/);
    assert.equal(isMade(at), true);
    assert.equal(told(), 2);
    assert.deepEqual(seen, []);
  });
}

for (const [what, change] of [
  ["a file written", (history) => writeFiles(history, [{ path: "pipeline.yaml", content: Buffer.from("pipeline: another\n") }])],
  ["a file moved", (history) => moveFile(history, { from: "pipeline.yaml", to: "was.yaml" })],
  ["a file deleted", (history) => deleteFile(history, { path: "pipeline.yaml" })],
]) {
  test(`${what} by the history: what another process wrote while it was judged, or just before the name is given, has it judged again`, async () => {
    for (const when of ["while it is judged", "after the count is read"]) {
      const { at, other, judge, history, afterTheCountIsRead } = film();
      if (when === "while it is judged") judge.meanwhile = other;
      else afterTheCountIsRead();
      // Judged again it is refused; begun again, it is told why.
      await assert.rejects(change(history), less, when);
      assert.ok(judge.asked >= 2, when);
      assert.equal(readFileSync(at("pipeline.yaml"), "utf-8"), "pipeline: mine\n", when);
      assert.equal(existsSync(at("was.yaml")), false, when);
      fsp.lstat = lstat;
      syncBuiltinESMExports();
    }
  });
}

test("a file that says who decides is told of to the library's other processes, whoever writes it and whichever way; another is not", async () => {
  const { root, at, agent, history } = film();
  const told = async (work) => {
    const size = () => statSync(movesFile(root), { throwIfNoEntry: false })?.size ?? 0;
    const was = size();
    await work();
    return size() - was;
  };
  const byPerson = (work) => askedThrough({ by: "human", entry: "a test" }, () => inOneGo(root, work));
  const writes = (file, origin) => () => writeFiles({ ...history, origin }, [{ path: file, content: Buffer.from("pipeline: another\n") }]);
  assert.equal(await told(() => agent(() => putFile(at("pipeline.yaml"), "pipeline: one\n"))), 2);
  assert.equal(await told(() => byPerson(() => putFile(at("pipeline.yaml"), "pipeline: two\n"))), 2);
  for (const origin of ["agent", "human"]) for (const file of ["pipeline.yaml", "pipelines/new.yaml"]) assert.equal(await told(writes(file, origin)), 2, `${origin} ${file}`);
  assert.equal(await told(() => agent(() => putFile(at("notes.md"), "x"))), 0);
  assert.equal(await told(writes("more.md", "agent")), 0);
});
