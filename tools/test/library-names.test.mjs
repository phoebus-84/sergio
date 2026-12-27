import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { scratchEnv } from "./fixtures/scratch-env.mjs";
import { libraryNames, findNames, applicationFiles } from "../check-library-names.mjs";

async function library(t) {
  const root = await mkdtemp(join(tmpdir(), "library-names-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const series = join(root, "harbour-tales", "series", "night-shift");
  await mkdir(join(series, "episodes", "the-lighthouse"), { recursive: true });
  await mkdir(join(series, "templates", "night-shift-short"), { recursive: true });
  await mkdir(join(root, "harbour-tales", "sources", "fog-bell"), { recursive: true });
  await mkdir(join(root, ".render"), { recursive: true });
  await writeFile(join(root, "harbour-tales", "channel.md"), "---\ntitle: Harbour Tales\n---\n");
  await writeFile(join(series, "episodes", "the-lighthouse", "episode.yaml"), "title: \"The Lighthouse Keeper\"\n");
  return root;
}

test("a library gives its channel, series, episode, source and template names, and its titles that are not its slugs", async (t) => {
  const names = libraryNames(await library(t));
  assert.deepEqual(
    names.map((n) => `${n.kind}:${n.name}`).sort(),
    [
      "channel:harbour-tales",
      "episode title:The Lighthouse Keeper",
      "episode:the-lighthouse",
      "series:night-shift",
      "source:fog-bell",
      "template:night-shift-short",
    ],
  );
});

test("a slug is found as written and as words; a longer word containing it is not", async (t) => {
  const names = libraryNames(await library(t));
  const hits = findNames(
    [
      { path: "skills/a.md", text: "Use it for night-shift.\nThe Night Shift episodes.\nnight-shifts are fine" },
      { path: "docs/b.md", text: "nothing here\nOn harbour tales the rule is" },
    ],
    names,
  );
  assert.deepEqual(hits.map((h) => `${h.path}:${h.line}:${h.name}`), [
    "skills/a.md:1:night-shift",
    "skills/a.md:2:night-shift",
    "docs/b.md:2:harbour-tales",
  ]);
});

test("an allowed name is not reported, and structural folder names are never names", async (t) => {
  const root = await library(t);
  await mkdir(join(root, "intro", "series", "series"), { recursive: true });
  const names = libraryNames(root);
  assert.equal(names.some((n) => n.name === "series"), false);
  const hits = findNames([{ path: "docs/c.md", text: "An intro to the studio." }], names, new Set(["intro"]));
  assert.deepEqual(hits, []);
});

test("a vendored tree is never read; tests are read only with --all", () => {
  const listed = [
    "skills/shared/upstream/VENDORED.md",
    "skills/shared/upstream/SKILL.md",
    "skills/shared/upstream/deep/notes.md",
    "skills/shared/ours.md",
    "studio/agent/tests/a.test.ts",
    "library/x.md",
  ];
  assert.deepEqual(applicationFiles(listed), ["skills/shared/ours.md"]);
  assert.deepEqual(applicationFiles(listed, { all: true }), ["skills/shared/ours.md", "studio/agent/tests/a.test.ts"]);
});

test("the check, as `npm run check` runs it: nothing to compare without a library, green on one the application does not name, red on one it does", async (t) => {
  const root = join(import.meta.dirname, "..", "..");
  const { scripts } = JSON.parse(await readFile(join(root, "package.json"), "utf-8"));
  assert.match(scripts.check, /npm run check:library-names/);
  const check = (library) => spawnSync(process.execPath, [join(root, "tools", "check-library-names.mjs")], { encoding: "utf-8", env: scratchEnv(library, { AVG_LIBRARY_ROOT: library }) });
  const dir = await mkdtemp(join(tmpdir(), "library-names-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal(check(join(dir, "none")).status, 0);
  await mkdir(join(dir, "zq-unsaid-channel", "series", "zq-unsaid-series"), { recursive: true });
  const green = check(dir);
  assert.equal(green.status, 0, green.stderr);
  // "ffmpeg" is a word the application cannot do without: as a series' name, it is found, until it is allowed.
  await mkdir(join(dir, "zq-unsaid-channel", "series", "ffmpeg"));
  const red = check(dir);
  assert.equal(red.status, 1);
  assert.match(red.stderr, /series "ffmpeg"/);
  assert.ok(!red.stderr.includes(dir), "where the library is on this machine is not printed");
  await writeFile(join(dir, ".app-names-allowed"), "ffmpeg\n");
  assert.equal(check(dir).status, 0);
});
