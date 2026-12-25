// A move made by one process of the engine is heard of by the others
// (library-moves.mjs): what the agent changes in a tool's own process is
// judged by the library as it is after it, never by the look taken before.
// The two processes step by messages: nothing here waits for a time.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, fork, spawnSync } from "node:child_process";
import fs, { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DoorRefused, MovedMeanwhile, askedThrough, atTheDoors, inOneGo, looks } from "../src/doors.mjs";
import { deleteFile, moveFile, writeFiles } from "../src/file-history.mjs";
import { placeAsked, putFile, takeAway } from "../src/guarded-write.mjs";
import { movedLater, movesRead } from "../src/library-moves.mjs";
import { movedAt, movesOf, movingIn } from "../src/move-at-once.mjs";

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

/** As another process tells of a move. */
const another = (root) => {
  mkdirSync(join(root, ".locks"), { recursive: true });
  appendFileSync(join(root, ".locks/moves"), ".");
};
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
    // As long, and with the time of its content put back: the time of its last change is not. Written until the clock of the disk has ticked.
    "written over with as much": () => {
      const [was, { atime, mtime, ctimeNs }] = [readFileSync(count), statSync(count, { bigint: true })];
      while (statSync(count, { bigint: true }).ctimeNs === ctimeNs) {
        writeFileSync(count, was);
        fs.utimesSync(count, atime, mtime);
      }
    },
  })) {
    await assert.rejects(as("agent", root, async () => {
      change();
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

/** What can have the count's name and is no file the engine can write: each with how it is put there, answering how it is let go, or null where this machine cannot. */
const NO_COUNT = {
  "a folder": (count) => mkdirSync(count),
  "a link to a file": (count) => {
    writeFileSync(`${count}.other`, "..");
    symlinkSync("moves.other", count);
  },
  "a link to nothing": (count) => symlinkSync("nowhere", count),
  "a pipe": (count) => void execFileSync("mkfifo", [count]),
  "a file that cannot be changed": (count) => {
    writeFileSync(count, "..");
    return spawnSync("chattr", ["+i", count]).status === 0 ? () => spawnSync("chattr", ["-i", count]) : null;
  },
};
for (const [what, put] of Object.entries(NO_COUNT)) {
  test(`${what} at the count's name: the agent changes nothing, a person moves and writes, and nobody waits for it`, async (t) => {
    const { root, history, move } = library(t);
    mkdirSync(join(root, ".locks"));
    const count = join(root, ".locks/moves");
    const letGo = put(count);
    if (letGo === null) return t.skip("chattr is not here, or this disk does not know it");
    try {
      await move("other", "elsewhere");
      await assert.rejects(as("agent", root, () => putFile(join(root, "c/x.md"), "x")), { code: "FILE_BUSY", message: /cannot be told: \.locks\/moves/ });
      await assert.rejects(writeFiles({ ...history, origin: "agent" }, [{ path: "x.md", content: Buffer.from("x") }]).then((answer) => { throw Object.assign(new Error(answer.why), { outcome: answer.outcome }); }), { outcome: "busy", message: /cannot be told: \.locks\/moves/ });
      assert.equal(existsSync(join(root, "c/x.md")), false);
      await as("human", root, () => putFile(join(root, "c/x.md"), "a person's"));
      assert.equal(readFileSync(join(root, "c/x.md"), "utf-8"), "a person's");
      if (what === "a link to a file") assert.equal(readFileSync(`${count}.other`, "utf-8"), "..", "it is never told through a link");
      assert.equal(existsSync(join(root, ".locks/nowhere")), false);
    } finally {
      letGo?.();
    }
  });
}

test("a library whose .locks is no folder: the agent changes nothing, and a person does", async (t) => {
  const { root } = library(t);
  writeFileSync(join(root, ".locks"), "");
  await assert.rejects(as("agent", root, () => putFile(join(root, "c/x.md"), "x")), { code: "FILE_BUSY", message: /cannot be told/ });
  await as("human", root, () => {
    putFile(join(root, "c/x.md"), "x");
    takeAway(join(root, "c/x.md"));
  });
});

test("a move is told before it and after it: a look begun before hears of it though it is never told again, and one begun between hears of it too", async (t) => {
  const { root } = library(t);
  // Whoever moves is stopped once it has told of it, and moved.
  await assert.rejects(as("agent", root, () => {
    another(root);
    putFile(join(root, "c/x.md"), "x");
  }), { code: "FILE_BUSY" });
  const before = await movesRead(root);
  let between;
  await movedLater(root, before, async () => { between = await movesRead(root); }, () => undefined);
  assert.notEqual(between, before);
  assert.notEqual(await movesRead(root), between);
  const at = movesOf(root);
  movedAt(root, at, () => { between = movesOf(root); }, () => undefined);
  assert.notEqual(between, at);
  assert.notEqual(movesOf(root), between);
});

test("whoever moves something goes on by the count as it leaves it, but not over another's move", async (t) => {
  const { root } = library(t);
  const goesOn = async (before, work) => {
    const counts = [];
    movedAt(root, before, work, (count) => counts.push(count));
    return counts[0];
  };
  const mine = await goesOn(await movesRead(root), () => undefined);
  assert.equal(mine, movesOf(root));
  const other = () => another(root);
  assert.equal(await goesOn(mine, other), mine, "one beside it");
  assert.notEqual(movesOf(root), mine);
  assert.equal(await goesOn(mine, () => undefined), mine, "one before it");
  let later;
  const now = await movesRead(root);
  await movedLater(root, now, async () => other(), (count) => { later = count; });
  assert.equal(later, now);
});

test("what is done in one go looks again while something was moved and nothing is written, so often and no more; once it writes, it writes all", async (t) => {
  const { root } = library(t);
  const other = () => another(root);
  const agent = (work) => askedThrough({ by: "agent", entry: "a test" }, () => inOneGo(root, work));
  let taken = 0;
  await agent(() => {
    taken += 1;
    if (taken < 5) other();
    putFile(join(root, "c/a.md"), "a");
  });
  assert.equal(taken, 5);
  // Asked for, a place is not written yet; and what comes after the first file goes by the same look.
  taken = 0;
  await agent(() => {
    taken += 1;
    placeAsked(join(root, "c/b.md"));
    if (taken < 3) other();
    putFile(join(root, "c/b.md"), "b");
    other();
    putFile(join(root, "c/d.md"), "d");
  });
  assert.equal(taken, 3);
  assert.equal(readFileSync(join(root, "c/d.md"), "utf-8"), "d");
  taken = 0;
  const was = { ...looks };
  t.after(() => Object.assign(looks, was));
  looks.most = 4;
  await assert.rejects(agent(() => {
    taken += 1;
    other();
    putFile(join(root, "c/e.md"), "e");
  }), MovedMeanwhile);
  assert.deepEqual([taken, existsSync(join(root, "c/e.md"))], [4, false]);
  // A refusal is no reason to look again, and a work that waits is a fault.
  taken = 0;
  await assert.rejects(agent(() => {
    taken += 1;
    putFile(join(root, ".locks/moves"), "");
  }), { code: "ENGINE_RECORD" });
  assert.equal(taken, 1);
  await assert.rejects(agent(async () => undefined), /waited for something/);
});

test("what moves something and was told of no library tells the one its path names, and no folder outside it", async (t) => {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "library-of-")));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const channel = (at) => {
    mkdirSync(join(at, "series/s/episodes/e/.workspace"), { recursive: true });
    mkdirSync(join(at, "series/s/.workspace"), { recursive: true });
  };
  // Beside a folder of the machine's own that is named as a level's is, one above the library or two; and a channel kept elsewhere, by a link.
  for (const [library, beside, kept] of [["proj/library", "proj/scenes"], ["home/studio/library", "home/series"], ["linked/library", null, "disk/c"]]) {
    const root = join(top, library);
    mkdirSync(root, { recursive: true });
    if (beside) mkdirSync(join(top, beside), { recursive: true });
    if (kept) {
      channel(join(top, kept));
      symlinkSync(join(top, kept), join(root, "c"));
    } else channel(join(root, "c"));
    for (const file of ["c/notes.md", "c/series/s/notes.md", "c/series/s/episodes/e/notes.md"]) {
      writeFileSync(join(root, file), "");
      const before = existsSync(join(root, ".locks/moves")) ? movesOf(root) : "none";
      if (file === "c/notes.md") takeAway(join(root, file));
      else movingIn(join(root, file), () => rmSync(join(root, file)));
      assert.notEqual(movesOf(root), before, file);
    }
    const outside = fs.readdirSync(top, { recursive: true }).map(String).filter((name) => name.endsWith(".locks"));
    assert.deepEqual(outside, [join(library, ".locks")]);
    rmSync(root, { recursive: true });
  }
});
