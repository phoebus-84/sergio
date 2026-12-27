// What is kept of an episode's renders is believed because only the engine
// writes it: what an engine that did not keep others out has left there is
// taken away once, before it is used, and never by who only reads (ADR-0117).

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, promises as fs, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { CACHE_GUARD, CACHE_MARK_PATH, isCacheMarked, MARKED_FOLDERS, markCache } from "../src/cache-mark.mjs";

const MODULE = new URL("../src/cache-mark.mjs", import.meta.url).href;

/** A library with an episode in it, each folder with a file and a folder in it, and beside them what is someone's. */
async function unit(t, files = 1) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "cache-mark-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dir = path.join(root, "lessons/series/physics/episodes/tides");
  const put = async (name, text = "planted") => {
    await fs.mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await fs.writeFile(path.join(dir, name), text);
  };
  for (const folder of MARKED_FOLDERS) {
    for (let i = 0; i < files; i += 1) await put(`${folder}/${i}.mp4`);
    await put(`${folder}/deeper/still.png`);
  }
  for (const name of [".cache/remotion/notes.txt", ".cache/turns/a.json", ".cut/history/1.json", "output/sections/opening.mp4", "journal/events.jsonl", ".locks/YnVkZ2V0.lock"]) await put(name, "kept");
  const read = async () => (await fs.readdir(dir, { recursive: true, withFileTypes: true })).filter((one) => !one.isDirectory()).map((one) => path.relative(dir, path.join(one.parentPath, one.name)).split(path.sep).join("/")).sort();
  return { root, dir, put, read, mark: path.join(dir, CACHE_MARK_PATH) };
}
const KEPT = [".cache/remotion/notes.txt", ".cache/turns/a.json", ".cut/history/1.json", ".locks/YnVkZ2V0.lock", "journal/events.jsonl", "output/sections/opening.mp4"];

test("the eleven folders are emptied once, and nothing beside them; what is kept after stays", async (t) => {
  const { root, dir, put, read } = await unit(t);
  assert.equal(MARKED_FOLDERS.length, 11);
  const before = await read();
  assert.equal(await isCacheMarked(dir), false);
  assert.deepEqual(await read(), before, "asking takes nothing away");
  await markCache(root, dir);
  assert.equal(await isCacheMarked(dir), true);
  assert.deepEqual(await read(), [...KEPT, CACHE_MARK_PATH].sort());
  await put(".cache/remotion/video/new.mp4", "drawn");
  await markCache(root, dir);
  assert.ok((await read()).includes(".cache/remotion/video/new.mp4"));
});

test("a link, a folder, what cannot be read, an earlier guard and another record are no mark: all is emptied, and a mark takes its place", async (t) => {
  const { root, dir, put, read, mark } = await unit(t);
  await markCache(root, dir);
  const good = await fs.readFile(mark, "utf-8");
  const elsewhere = path.join(root, "elsewhere.json");
  await fs.writeFile(elsewhere, good);
  const other = (more) => fs.writeFile(mark, JSON.stringify({ ...JSON.parse(good), ...more }));
  const cases = {
    "a link to a true one": () => fs.symlink(elsewhere, mark),
    "a folder with something in it": async () => { await fs.mkdir(mark); await fs.writeFile(path.join(mark, "a"), "x"); },
    "half a file": () => fs.writeFile(mark, good.slice(0, 20)),
    "nothing in it": () => fs.writeFile(mark, ""),
    "null": () => fs.writeFile(mark, "null"),
    "too large": () => fs.writeFile(mark, `${good}${" ".repeat(5000)}`),
    "an earlier guard": () => other({ guard: CACHE_GUARD - 1 }),
    "a guard that is no number": () => other({ guard: String(CACHE_GUARD) }),
    "another record": () => other({ kind: "SectionRender" }),
  };
  for (const [what, make] of Object.entries(cases)) {
    await fs.rm(mark, { recursive: true, force: true });
    await make();
    await put(".cache/remotion/video/a.mp4");
    assert.equal(await isCacheMarked(dir), false, what);
    await markCache(root, dir);
    assert.ok((await fs.lstat(mark)).isFile(), what);
    assert.deepEqual([await isCacheMarked(dir), (await read()).includes(".cache/remotion/video/a.mp4")], [true, false], what);
  }
  assert.equal(await fs.readFile(elsewhere, "utf-8"), good, "what the link led to is as it was");
  await other({ guard: CACHE_GUARD + 1 });
  assert.equal(await isCacheMarked(dir), true, "one left by a later guard is one");
});

/** The names a mark speaks for, and those on the way to them. */
const PLACES = [...new Set(MARKED_FOLDERS.flatMap((folder) => folder.split("/").map((_, i, names) => names.slice(0, i + 1).join("/"))))];

test("no mark is left while a folder it speaks for, or one on the way, is a link or a file: it is said which, nothing goes, and what is put back is emptied", async (t) => {
  assert.equal(PLACES.length, 15);
  for (const place of PLACES) {
    for (const what of ["a link", "a link to nothing", "a file"]) {
      const { root, dir, read, mark } = await unit(t);
      const [at, aside] = [path.join(dir, place), path.join(root, "aside")];
      await fs.rename(at, aside);
      if (what === "a file") await fs.writeFile(at, "x");
      else await fs.symlink(what === "a link" ? aside : path.join(root, "nowhere"), at);
      const before = [await read(), await fs.readdir(aside, { recursive: true })];
      await assert.rejects(markCache(root, dir), (error) => {
        assert.equal(error.code, "ENGINE_FOLDER", `${place}, ${what}`);
        assert.ok(error.message.startsWith(`${place} is not a folder of its own: it is a link, or a file`), error.message);
        assert.match(error.message, /Nothing was drawn\. Take it away on the disk, and ask again$/);
        return true;
      });
      assert.equal(await isCacheMarked(dir), false, `${place}, ${what}`);
      assert.deepEqual([await read(), await fs.readdir(aside, { recursive: true })], before, `${place}, ${what}`);
      // Put back as it was: what is in it is believed no more than before.
      await fs.rm(at);
      await fs.rename(aside, at);
      await markCache(root, dir);
      assert.deepEqual(await read(), [...KEPT, path.relative(dir, mark).split(path.sep).join("/")].sort(), `${place}, ${what}`);
    }
  }
});

/** Run `then` once, as something of the folder at `place` is about to be taken away. */
function asEmptied(t, dir, place, then) {
  const rm = fs.rm;
  let isDone = false;
  t.mock.method(fs, "rm", async (at, ...rest) => {
    if (!isDone && String(at).startsWith(path.join(dir, place) + path.sep)) {
      isDone = true;
      await then();
    }
    return rm(at, ...rest);
  });
  return () => isDone;
}

test("a folder that is a link when its turn comes is not passed over, though it was none before and is none after", async (t) => {
  const { root, dir, put, read } = await unit(t);
  const [first, second, , , last] = MARKED_FOLDERS;
  const [at, aside] = [path.join(dir, second), path.join(root, "aside")];
  const swapped = asEmptied(t, dir, first, async () => { await fs.rename(at, aside); await fs.symlink(aside, at); });
  const back = asEmptied(t, dir, last, async () => { await fs.unlink(at); await fs.rename(aside, at); });
  await assert.rejects(markCache(root, dir), { code: "ENGINE_FOLDER", message: new RegExp(`^${second} is not a folder of its own`) });
  assert.deepEqual([swapped(), back(), await isCacheMarked(dir)], [true, false, false]);
  t.mock.restoreAll();
  await fs.unlink(at);
  await fs.rename(aside, at);
  await put(`${first}/0.mp4`);
  await markCache(root, dir);
  assert.deepEqual(await read(), [...KEPT, CACHE_MARK_PATH].sort());
});

test("a folder that became a link once it was emptied is seen before the mark is left", async (t) => {
  const { root, dir } = await unit(t);
  const [first, last] = [MARKED_FOLDERS[0], MARKED_FOLDERS.at(-1)];
  const swapped = asEmptied(t, dir, last, async () => { await fs.rmdir(path.join(dir, first)); await fs.symlink(root, path.join(dir, first)); });
  await assert.rejects(markCache(root, dir), { code: "ENGINE_FOLDER", message: new RegExp(`^${first} is not a folder of its own`) });
  assert.deepEqual([swapped(), await isCacheMarked(dir)], [true, false]);
});

test("a link within one of the folders goes, and what it leads to stays", async (t) => {
  const { root, dir, read } = await unit(t);
  const elsewhere = path.join(root, "elsewhere");
  await fs.mkdir(elsewhere);
  await fs.writeFile(path.join(elsewhere, "theirs.mp4"), "theirs");
  await fs.symlink(elsewhere, path.join(dir, ".cache/remotion/segments/within"));
  await markCache(root, dir);
  assert.deepEqual(await fs.readdir(elsewhere), ["theirs.mp4"]);
  assert.deepEqual(await read(), [...KEPT, CACHE_MARK_PATH].sort());
});

test("a `.locks` that is a link holds no mark, and none is left through it: it is named first, with where it is taken away", async (t) => {
  const { root, dir } = await unit(t);
  await markCache(root, dir);
  await fs.rename(path.join(dir, ".locks"), path.join(dir, "kept"));
  await fs.symlink(path.join(dir, "kept"), path.join(dir, ".locks"));
  assert.equal(await isCacheMarked(dir), false, "a mark is not read through a link");
  await assert.rejects(markCache(root, dir), { code: "ENGINE_FOLDER", message: ".locks is not a folder of its own: it is a link, or a file, where the engine keeps its locks. Nothing was drawn. Take it away on the disk, and ask again" });
});

test("what could not all be taken away leaves no mark and says so, and the next goes on from there", async (t) => {
  const { root, dir, read } = await unit(t, 5);
  const left = async () => (await read()).filter((name) => name.endsWith(".mp4") && name !== "output/sections/opening.mp4").length;
  const before = await left();
  await assert.rejects(markCache(root, dir, { files: 20, ms: Infinity }), { code: "RENDER_CACHE", message: /more than is taken away at one time.*Nothing was drawn/ });
  assert.equal(await isCacheMarked(dir), false);
  const after = await left();
  assert.ok(after < before && after > 0, `${after} of ${before}`);
  await assert.rejects(markCache(root, dir, { files: Infinity, ms: 0 }), { code: "RENDER_CACHE" });
  let tries = 0;
  while (!(await isCacheMarked(dir))) {
    assert.ok((tries += 1) < 20);
    await markCache(root, dir, { files: 20, ms: Infinity }).catch((error) => assert.equal(error.code, "RENDER_CACHE"));
  }
  assert.deepEqual(await read(), [...KEPT, CACHE_MARK_PATH].sort());
});

/** A process of its own that runs `code`, `markCache`, `root` and `dir` given. */
function apart(root, dir, code) {
  const child = spawn(process.execPath, ["--input-type=module", "-e", `import fs from "node:fs"; import path from "node:path"; const { markCache } = await import(${JSON.stringify(MODULE)}); const [root, dir] = ${JSON.stringify([root, dir])}; ${code}`], { stdio: ["ignore", "ignore", "inherit"] });
  return once(child, "exit");
}

test("asked by several processes at once, it is emptied once: what each draws after stays", async (t) => {
  const { root, dir, read } = await unit(t, 40);
  const ended = await Promise.all(Array.from({ length: 5 }, (_, i) => apart(root, dir, `await markCache(root, dir); fs.writeFileSync(path.join(dir, ".cache/remotion/video/drawn-${i}.mp4"), "drawn");`)));
  assert.deepEqual(ended.map(([code]) => code), [0, 0, 0, 0, 0]);
  assert.deepEqual((await read()).filter((name) => name.startsWith(".cache/remotion/video/")), Array.from({ length: 5 }, (_, i) => `.cache/remotion/video/drawn-${i}.mp4`));
});

test("a process killed between the emptying and the mark leaves none: it is emptied again, and nothing else is lost", async (t) => {
  const { root, dir, put, read, mark } = await unit(t);
  const [, signal] = await apart(root, dir, `const { rename } = fs.promises; fs.promises.rename = (from, to) => (to.endsWith("render-cache.json") ? process.kill(process.pid, "SIGKILL") : rename(from, to)); await markCache(root, dir);`);
  assert.equal(signal, "SIGKILL");
  assert.deepEqual([await isCacheMarked(dir), (await read()).filter((name) => MARKED_FOLDERS.some((folder) => name.startsWith(`${folder}/`)))], [false, []]);
  // Its lock runs out by itself: here it is taken away, for nobody to wait.
  for (const name of await fs.readdir(path.join(root, ".locks"))) if (name.endsWith(".lock")) await fs.rm(path.join(root, ".locks", name));
  await put(".cut/sections/opening~0123456789abcdef.json");
  await markCache(root, dir);
  assert.equal(await isCacheMarked(dir), true);
  assert.deepEqual((await read()).filter((name) => !name.startsWith(".locks/.")), [...KEPT, path.relative(dir, mark).split(path.sep).join("/")].sort());
});

test("a unit renamed, or set aside and brought back, keeps its mark and what is kept", async (t) => {
  const { root, dir, put, read } = await unit(t);
  await markCache(root, dir);
  await put(".cache/remotion/video/new.mp4", "drawn");
  const aside = path.join(root, "lessons/aside");
  await fs.rename(dir, aside);
  await fs.rename(aside, dir);
  await markCache(root, dir);
  assert.ok((await read()).includes(".cache/remotion/video/new.mp4"));
});
