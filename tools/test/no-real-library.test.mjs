// The tests never read the library of whoever runs them. Each test here that
// starts a tool with the whole environment runs again with a decoy where a
// real library is found (AVG_LIBRARY_ROOT, and the studio folder in the home),
// and nothing under it may be opened.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const HERE = import.meta.dirname;
const ROOT = join(HERE, "..", "..");
const RECORDER = pathToFileURL(join(HERE, "fixtures", "reads-under.mjs")).href;

/** The tests that start a tool which looks for a library. */
const LOOKS = /doctor\.mjs|check-library-names\.mjs|claude-studio\.mjs|resolve-handoff\.mjs/;
const tests = readdirSync(HERE).filter((name) => name.endsWith(".test.mjs") && name !== "no-real-library.test.mjs" && LOOKS.test(readFileSync(join(HERE, name), "utf-8")));

function decoy(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "decoy-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, "home");
  const log = join(dir, "log");
  writeFileSync(log, "");
  const libraries = [join(home, "named-library"), join(home, "sergio-studio", "library")];
  for (const library of libraries) {
    mkdirSync(join(library, "a", "series", "b"), { recursive: true });
    writeFileSync(join(library, "a", "old.json"), JSON.stringify({ version: 1, palette: {}, scenes: [{ id: "s1", template: "orbit" }] }));
  }
  const env = { ...process.env, HOME: home, USERPROFILE: home, AVG_LIBRARY_ROOT: libraries[0], NODE_OPTIONS: `--import=${RECORDER}`, READS_UNDER: home, READS_LOG: log };
  delete env.SERGIO_STUDIO_DIR;
  delete env.NODE_TEST_CONTEXT; // else the inner run reports to this one
  return { env, opened: () => readFileSync(log, "utf-8").split("\n").filter(Boolean) };
}

test("the decoy is where a tool finds a library, and its reads are seen", { skip: existsSync(join(ROOT, "composed.json")) ? false : "needs composed.json (npm run compose)" }, (t) => {
  const { env, opened } = decoy(t);
  const doctor = (more) => spawnSync(process.execPath, [join(ROOT, "tools", "doctor.mjs")], { encoding: "utf-8", env: { ...env, ...more } });
  assert.match(doctor({}).stdout, /old\.json/);
  assert.ok(opened().some((path) => path.includes("named-library")));
  doctor({ AVG_LIBRARY_ROOT: undefined });
  assert.ok(opened().some((path) => path.includes("sergio-studio")));
});

assert.ok(tests.includes("requirements.test.mjs") && tests.includes("infographic-words.test.mjs"));
for (const name of tests) {
  test(`${name} opens nothing of the library, or the home, of whoever runs it`, (t) => {
    const { env, opened } = decoy(t);
    const run = spawnSync(process.execPath, ["--test", join(HERE, name)], { cwd: ROOT, encoding: "utf-8", env });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.deepEqual(opened(), []);
  });
}
