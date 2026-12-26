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
import { DoorRefused, LibraryGone, MovedMeanwhile, askedThrough, atTheDoors, inOneGo, looks, reasonOf } from "../src/doors.mjs";
import { deleteFile, moveFile, writeFiles } from "../src/file-history.mjs";
import { makeFolder, moveFolder, placeAsked, putFile, putMade, takeAway, takeFolder } from "../src/guarded-write.mjs";
import { FilesBusyError } from "../src/file-locks.mjs";
import { NotAnsweringYet } from "../src/guarded-names.mjs";
import { UNCOUNTED, movedLater, movesRead } from "../src/library-moves.mjs";
import { Silent } from "../src/look-threads.mjs";
import { TurnBusy } from "../src/one-at-a-time.mjs";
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
  await isTold(() => movingIn(join(root, "c/aside"), () => renameSync(join(root, "c/aside"), join(root, "c/later")), root));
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
    // Told in a process of its own first: one that waits for a reader holds the whole process, and is stopped.
    if (what === "a pipe") {
      const alone = library(t);
      mkdirSync(join(alone.root, ".locks"));
      put(join(alone.root, ".locks/moves"));
      const told = spawnSync(process.execPath, ["--input-type=module", "-e", `
        const { movingIn } = await import(${JSON.stringify(new URL("../src/move-at-once.mjs", import.meta.url).href)});
        const { movedLater } = await import(${JSON.stringify(new URL("../src/library-moves.mjs", import.meta.url).href)});
        const root = ${JSON.stringify(alone.root)};
        movingIn(root, () => undefined, root);
        await movedLater(root, "none", async () => undefined, () => undefined);
        process.stdout.write("went on");
        process.exit(0);
      `], { encoding: "utf-8", timeout: 20_000, killSignal: "SIGKILL" });
      assert.equal(told.stdout, "went on", `it waits for whoever would read the pipe: ${told.signal ?? told.stderr}`);
    }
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

test("a library that is not there yet is made by the first thing the agent makes in it", async (t) => {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "library-new-")));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const root = join(top, "studio/library");
  await as("agent", root, () => putFile(join(root, "c/README.md"), "the first"));
  assert.equal(readFileSync(join(root, "c/README.md"), "utf-8"), "the first");
});

for (const counted of [true, false]) {
  test(`a library that was there at the look and is not there at the write is not made again, ${counted ? "with" : "without"} a count of moves: by no way of writing, for no one`, async (t) => {
    const top = realpathSync(mkdtempSync(join(tmpdir(), "library-gone-")));
    t.after(() => rmSync(top, { recursive: true, force: true }));
    const root = join(top, "library");
    const begin = () => {
      rmSync(root, { recursive: true, force: true });
      mkdirSync(join(root, "c"), { recursive: true });
      if (counted) movingIn(join(root, "c"), () => undefined, root);
      assert.equal(existsSync(join(root, ".locks/moves")), counted);
    };
    const goes = [["it is gone", () => rmSync(root, { recursive: true }), () => existsSync(root)],
      // As a disk taken out leaves the folder it was mounted on.
      ["another folder has its name", () => { renameSync(root, join(top, "away")); mkdirSync(root); }, () => existsSync(join(root, "c"))]];
    for (const [how, go, isMade] of goes) {
      for (const by of ["agent", "human"]) {
        const ways = {
          "a look, then a write": () => as(by, root, () => { go(); putFile(join(root, "c/a.md"), "x"); }),
          "in one go, begun again": () => as(by, root, () => inOneGo(root, () => { if (existsSync(join(root, "c"))) go(); placeAsked(join(root, "c/a.md")); putFile(join(root, "c/a.md"), "x"); })),
          "a folder": () => as(by, root, () => { go(); makeFolder(join(root, "c/new")); }),
        };
        for (const [what, write] of Object.entries(ways)) {
          begin();
          await assert.rejects(write(), { code: "FILE_BUSY", message: /library is not where it was/ }, `${how}, ${by}, ${what}`);
          assert.equal(isMade(), false, `${how}, ${by}, ${what}`);
          rmSync(join(top, "away"), { recursive: true, force: true });
        }
      }
    }
    // By the history: once the change is judged, before the folder it goes in is made.
    for (const [how, go, isMade] of goes) {
      for (const origin of ["agent", "human"]) {
        begin();
        let gone = false;
        const { outcome } = await writeFiles({ root, levelDir: join(root, "c"), unit: null, origin, writer: "gateway" }, [{ path: "new/deep/a.md", content: Buffer.from("x") }], {
          allow: async () => { if (!gone) go(); gone = true; return null; },
        });
        assert.notEqual(outcome, "written", `${how}, ${origin}`);
        assert.equal(isMade(), false, `${how}, ${origin}, by the history`);
        rmSync(join(top, "away"), { recursive: true, force: true });
      }
    }
    // And in a process of its own.
    begin();
    const beside = await tool(t, root);
    assert.equal(await beside.write("history", "c/a.md"), "looked");
    rmSync(root, { recursive: true });
    assert.notEqual(await beside.go(), "written");
    assert.equal(existsSync(join(root, "c")), false);
  });
}

test("a library that is, or is under, a link that leads nowhere is made for a person, and never for the agent", async (t) => {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "library-link-")));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  symlinkSync(join(top, "gone"), join(top, "link"));
  mkdirSync(join(top, "kept"));
  symlinkSync(join(top, "kept"), join(top, "real"));
  for (const root of [join(top, "link"), join(top, "link/library")]) {
    for (const make of [atTheDoors, inOneGo]) {
      await assert.rejects(askedThrough({ by: "agent", entry: "a test" }, () => make(root, () => putFile(join(root, "c/a.md"), "x"))), { code: "FILE_BUSY", message: /cannot be told/ });
    }
    assert.equal(existsSync(join(top, "gone")), false);
  }
  // One that leads somewhere is a library as any, and so is one to be made under it.
  for (const root of [join(top, "real"), join(top, "real/library")]) await as("agent", root, () => putFile(join(root, "c/a.md"), "x"));
  assert.deepEqual([existsSync(join(top, "kept/c/a.md")), existsSync(join(top, "kept/library/c/a.md"))], [true, true]);
  await as("human", join(top, "link"), () => putFile(join(top, "link/c/a.md"), "a person's"));
  assert.equal(readFileSync(join(top, "gone/c/a.md"), "utf-8"), "a person's");
});

/** What .locks can be where the count cannot be told: by the error the disk answers, none of which needs a right that is missing. */
const UNTOLD = [
  ["a link that leads nowhere", (root) => symlinkSync(join(root, "nowhere"), join(root, ".locks"))],
  ["a link that leads out of the library to nothing", (root) => symlinkSync(join(root, "..", "nowhere", "at", "all"), join(root, ".locks"))],
  ["a link to itself", (root) => symlinkSync(".locks", join(root, ".locks"))],
  ["a file (ENOTDIR)", (root) => writeFileSync(join(root, ".locks"), "")],
  ["a link to a file (ENOTDIR)", (root) => { writeFileSync(join(root, "a-file"), ""); symlinkSync("a-file", join(root, ".locks")); }],
  ["a folder whose count is a folder", (root) => mkdirSync(join(root, ".locks/moves"), { recursive: true })],
  ["a folder whose count is a link", (root) => { mkdirSync(join(root, ".locks")); symlinkSync(join(root, "nowhere"), join(root, ".locks/moves")); }],
];
for (const [what, put] of UNTOLD) {
  test(`.locks ${what}: the count cannot be told, which is not that there is none; the agent changes nothing, and a person does`, async (t) => {
    const { root, history, text } = library(t);
    // Looked at while there was none yet: a move that is not told, since, is not missed.
    await assert.rejects(as("agent", root, async () => {
      put(root);
      renameSync(join(root, "c/aside/old"), join(root, "c/series/old"));
      putFile(join(root, "c/notes/n.md"), "the agent's");
    }), { code: "FILE_BUSY" });
    assert.equal(text(), "a person's");
    renameSync(join(root, "c/series/old"), join(root, "c/aside/old"));
    for (const read of [movesRead, movesOf]) {
      const [one, two] = [await read(root), await read(root)];
      assert.match(one, /^unknown /, read.name);
      assert.notEqual(one, two, read.name);
    }
    await assert.rejects(as("agent", root, () => putFile(join(root, "c/x.md"), "x")), { code: "FILE_BUSY", message: /cannot be told/ });
    await as("human", root, () => { putFile(join(root, "c/x.md"), "x"); takeAway(join(root, "c/x.md")); });
    // A person's move is told, or it is not made.
    const moved = await moveFile(history, { from: "aside/old", to: "series/old" }).then(({ outcome }) => outcome, (error) => error.code ?? error.name);
    if (moved === "moved") assert.match(await movesRead(root), /^unknown /);
    else assert.equal(existsSync(join(root, "c/aside/old")), true, moved);
    assert.deepEqual([existsSync(join(root, "nowhere")), existsSync(join(root, "../nowhere"))], [false, false]);
  });
}

test("a library whose place is under a file, or cannot be asked for, has no count that can be told", async (t) => {
  const { root } = library(t);
  for (const at of [join(root, "c/notes/n.md"), join(root, "c/notes/n.md/library")]) {
    assert.match(await movesRead(at), /^unknown /, at);
    assert.match(movesOf(at), /^unknown /, at);
  }
  // One that is only not there yet has none.
  assert.deepEqual([await movesRead(join(root, "new/library")), movesOf(join(root, "new/library")), await movesRead(root), movesOf(root)], Array(4).fill("none 0 0"));
});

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
  // One that wrote is not done again, whatever stops it then.
  taken = 0;
  await assert.rejects(agent(() => {
    taken += 1;
    putFile(join(root, "c/f.md"), "f");
    throw new MovedMeanwhile();
  }), MovedMeanwhile);
  assert.deepEqual([taken, readFileSync(join(root, "c/f.md"), "utf-8")], [1, "f"]);
  // A refusal is no reason to look again, and a work that waits is a fault.
  taken = 0;
  await assert.rejects(agent(() => {
    taken += 1;
    putFile(join(root, ".locks/moves"), "");
  }), { code: "ENGINE_RECORD" });
  assert.equal(taken, 1);
  await assert.rejects(agent(async () => undefined), /waited for something/);
});

test("what moves something is told its library, and none is looked for: with none it refuses, and nothing is moved or made", (t) => {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "library-of-")));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  // Named as a level's folders are, and with a channel in a channel: no name says where a library is.
  const root = join(top, "series/episodes");
  for (const dir of ["c/series/s/episodes/e/old/.workspace", "c/copy/series"]) mkdirSync(join(root, dir), { recursive: true });
  const everything = () => fs.readdirSync(top, { recursive: true }).map(String).sort();
  for (const file of ["c/notes.md", "c/copy/notes.md", "c/series/s/episodes/e/old/notes.md"]) {
    const at = join(root, file);
    writeFileSync(at, "x");
    const before = everything();
    for (const none of [undefined, null, ""]) assert.throws(() => movingIn(at, () => rmSync(at), none), /was not moved or taken away: .*library/);
    for (const by of [
      () => takeAway(at), () => takeFolder(join(at, "..")), () => putMade(at, `${at}.other`), () => moveFolder(join(at, ".."), join(at, "../../elsewhere"), []),
    ]) assert.throws(by, /was not moved or taken away: .*library/);
    assert.deepEqual(everything(), before);
    movingIn(at, () => rmSync(at), root);
    assert.deepEqual(everything().filter((name) => name.endsWith("moves")), [join("series/episodes/.locks/moves")]);
    rmSync(join(root, ".locks"), { recursive: true });
  }
});

test("why something was refused, said of what was made all the same, says neither that nothing was changed nor to ask again", () => {
  const messages = [new MovedMeanwhile(), new LibraryGone(), new FilesBusyError(), new FilesBusyError(UNCOUNTED), new TurnBusy(), new Silent(), new NotAnsweringYet(["far"], []), new NotAnsweringYet(["far", "off"], [])].map(({ message }) => message);
  for (const message of [...messages, "x/settings.yaml is where a person's settings are read (ADR-0073): it is a person's to change, not the agent's. Nothing was written"]) {
    const why = reasonOf(message);
    assert.doesNotMatch(why, /nothing (more )?was|again|  |[.,;:\s]$/i, why);
    assert.ok(why.length > 20 && message.startsWith(why.slice(0, 20)), why);
  }
  assert.equal(reasonOf(UNCOUNTED), "What was moved in the library cannot be told: .locks/moves, where the engine counts it, is no file it can write. A person looks at what is there, takes it away or lets it be written");
});
