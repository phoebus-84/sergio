// A move made by one process of the engine is heard of by the others
// (library-moves.mjs): what the agent changes in a tool's own process is
// judged by the library as it is after it, never by the look taken before.
// The two processes step by messages: nothing here waits for a time.

import { test } from "node:test";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import fs, { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DoorRefused, askedThrough, atTheDoors } from "../src/doors.mjs";
import { deleteFile, moveFile, writeFiles } from "../src/file-history.mjs";
import { putFile, takeAway } from "../src/guarded-write.mjs";
import { movesOf, movingIn } from "../src/move-at-once.mjs";

const TOOL = fileURLToPath(new URL("../scripts/lib/tool-beside.mjs", import.meta.url));

/** A channel whose series `old`, set aside, keeps its settings in `notes/n.md`: there they are a person's once it is a series. */
function library(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "library-moves-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ["c/aside/old", "c/series", "c/notes", "c/other"]) mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, "c/notes/n.md"), "a person's");
  symlinkSync("../../notes/n.md", join(root, "c/aside/old/settings.yaml"));
  const history = { root, levelDir: join(root, "c"), unit: null, origin: "human", writer: "gateway" };
  const text = () => readFileSync(join(root, "c/notes/n.md"), "utf-8");
  return { root, history, text, move: async (from, to) => assert.equal((await moveFile(history, { from, to })).outcome, "moved") };
}

/** The tool's process: `write` begins a way of writing, up to its look; `go` lets it write, and answers how it ended. */
async function tool(t, root) {
  const child = fork(TOOL, [root]);
  t.after(() => child.kill());
  const said = [];
  let wake = () => undefined;
  child.on("message", (message) => { said.push(message); wake(); });
  const next = async () => {
    while (said.length === 0) await new Promise((resolve) => { wake = resolve; });
    return said.shift();
  };
  assert.equal(await next(), "ready");
  return {
    write: async (way, file, content = "the agent's") => {
      child.send({ way, file, content });
      return next();
    },
    go: async () => {
      child.send({ go: true });
      return (await next()).ended;
    },
  };
}

for (const [way, told] of [["helper", "FILE_BUSY"], ["history", "record"]]) {
  test(`${way}: a move after the look and before the write is heard of, in a process of its own; and one before the look is seen`, async (t) => {
    const { root, text, move } = library(t);
    const beside = await tool(t, root);
    assert.equal(await beside.write(way, "c/notes/n.md"), "looked");
    await move("aside/old", "series/old");
    const ended = await beside.go();
    assert.ok([told, "operator"].includes(ended), ended);
    assert.equal(text(), "a person's");
    // Asked again, it looks at the library as it is now.
    const again = await beside.write(way, "c/notes/n.md");
    const end = again === "looked" ? await beside.go() : again.ended;
    assert.ok(["operator", "refused"].includes(end), end);
    assert.equal(text(), "a person's");
    // And it is the agent's when it is nobody's.
    await move("series/old", "aside/old");
    assert.equal(await beside.write(way, "c/notes/n.md"), "looked");
    assert.equal(await beside.go(), "written");
    assert.equal(text(), "the agent's");
  });
}

test("what works for a while looks again before it writes: a move elsewhere stops nothing, one that makes its place a person's does, and its own place moved is not made again", async (t) => {
  const { root, text, move } = library(t);
  const beside = await tool(t, root);
  assert.equal(await beside.write("worker", "c/notes/n.md"), "looked");
  await move("other", "elsewhere");
  assert.equal(await beside.go(), "written");
  assert.equal(text(), "the agent's");
  assert.equal(await beside.write("worker", "c/notes/n.md", "again"), "looked");
  await move("aside/old", "series/old");
  assert.equal(await beside.go(), "operator");
  assert.equal(text(), "the agent's");
  await move("series/old", "aside/old");
  assert.equal(await beside.write("worker", "c/notes/n.md", "again"), "looked");
  await move("notes", "kept");
  assert.equal(await beside.go(), "FILE_BUSY");
  assert.equal(existsSync(join(root, "c/notes")), false);
});

const as = (by, root, work) => askedThrough({ by, entry: "a test" }, () => atTheDoors(root, work));

test("every move and removal is told, whoever makes it, and what the same request does after its own goes on", async (t) => {
  const { root, history, move } = library(t);
  const isTold = async (work) => {
    const before = movesOf(root);
    await work();
    assert.notEqual(movesOf(root), before);
  };
  await isTold(() => move("other", "elsewhere"));
  await isTold(async () => {
    writeFileSync(join(root, "c/gone.md"), "x");
    assert.equal((await deleteFile(history, { path: "gone.md" })).outcome, "deleted");
  });
  await isTold(() => movingIn(join(root, "c/aside"), () => renameSync(join(root, "c/aside"), join(root, "c/later"))));
  for (const by of ["agent", "human"]) {
    await isTold(() => as(by, root, () => {
      for (const name of ["one", "two"]) {
        putFile(join(root, `c/${name}.md`), "x");
        takeAway(join(root, `c/${name}.md`));
      }
      putFile(join(root, "c/three.md"), by);
    }));
    assert.equal(readFileSync(join(root, "c/three.md"), "utf-8"), by);
  }
  const before = movesOf(root);
  await as("agent", root, () => putFile(join(root, "c/three.md"), "a write is no move"));
  assert.equal(movesOf(root), before);
});

test("a count that is gone, shorter, longer, or another file with as much in it, is not the one that was read", async (t) => {
  const { root, move } = library(t);
  await move("other", "elsewhere");
  const count = join(root, ".locks/moves");
  for (const [what, change] of Object.entries({
    gone: () => rmSync(count), "made again": () => writeFileSync(count, "...."), shorter: () => truncateSync(count, 1), longer: () => appendFileSync(count, "."),
    "another file": () => { copyFileSync(count, `${count}.other`); renameSync(`${count}.other`, count); },
    "written over with as much": () => { const was = readFileSync(count); const { atime, mtime } = statSync(count); writeFileSync(count, was); fs.utimesSync(count, atime, mtime); },
  })) {
    await assert.rejects(as("agent", root, async () => {
      // The clock a file system stamps by may be coarse: changed until it is told.
      const before = movesOf(root);
      do change(); while (movesOf(root) === before);
      putFile(join(root, "c/x.md"), what);
    }), { code: "FILE_BUSY" }, what);
    assert.equal(existsSync(join(root, "c/x.md")), false, what);
  }
  // A person is not stopped by it.
  await as("human", root, () => {
    rmSync(count);
    putFile(join(root, "c/x.md"), "a person's");
  });
  assert.equal(readFileSync(join(root, "c/x.md"), "utf-8"), "a person's");
});

test("the count is the engine's own record: written by nobody, by its name or through a link", async (t) => {
  const { root, history, move } = library(t);
  await move("other", "elsewhere");
  const count = join(root, ".locks/moves");
  symlinkSync("../.locks/moves", join(root, "c/count.md"));
  symlinkSync("../.locks", join(root, "c/locks"));
  const was = readFileSync(count, "utf-8");
  for (const by of ["agent", "human"]) {
    for (const name of [".locks/moves", "c/count.md", "c/locks/moves", "c/locks/other"]) {
      await assert.rejects(as(by, root, () => putFile(join(root, name), "")), (error) => error instanceof DoorRefused && error.code === "ENGINE_RECORD", `${by} ${name}`);
    }
    await assert.rejects(as(by, root, () => takeAway(count)), { code: "ENGINE_RECORD" });
    for (const path of ["count.md", "locks/moves"]) {
      const answer = await writeFiles({ ...history, origin: by }, [{ path, content: Buffer.from("") }]);
      assert.ok(["record", "outside"].includes(answer.outcome), `${by} ${path}: ${answer.outcome}`);
    }
  }
  assert.equal(readFileSync(count, "utf-8"), was);
});

test("where the library's .locks cannot be written, what is asked for goes on by the moves of its own process", async (t) => {
  const { root } = library(t);
  // A file where the folder would be: as good as read only, for whoever runs the test.
  writeFileSync(join(root, ".locks"), "");
  await as("agent", root, () => {
    putFile(join(root, "c/x.md"), "x");
    takeAway(join(root, "c/x.md"));
    putFile(join(root, "c/y.md"), "y");
  });
  assert.equal(readFileSync(join(root, "c/y.md"), "utf-8"), "y");
  await assert.rejects(as("agent", root, async () => {
    await as("human", root, () => takeAway(join(root, "c/y.md")));
    putFile(join(root, "c/z.md"), "z");
  }), { code: "FILE_BUSY" });
});
