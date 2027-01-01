// `vpr` asked of a unit whose journal or pipeline.yaml is not a regular file: it
// says that it cannot be read and ends, and waits for nobody. An episode as a
// film's shot.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Past which an answer is not coming. Nothing here takes a part of it. */
const GUARD_MS = 10_000;
/** A test that waits for the guard ends by it, and not by the suite's limit. */
const LIMIT = { timeout: 2 * GUARD_MS + 5_000 };
const CLI = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));
/** A unit, its folder, and the folder whose journal has what it spends: a shot's is its film's. */
const UNITS = { "an episode": ["lessons/physics/one", "lessons/series/physics/episodes/one", "lessons/series/physics/episodes/one"], "a shot": ["tide/shore/one", "tide/scenes/shore/shots/one", "tide"] } as const;
let library: string;
beforeEach(() => {
  library = realpathSync(mkdtempSync(join(tmpdir(), "vpr-files-")));
  for (const file of ["lessons/channel.md", "tide/film.yaml", "tide/scenes/shore/scene.yaml", ...Object.values(UNITS).flatMap(([, at]) => [`${at}/notes.md`, `${at}/journal/notes.md`])]) {
    mkdirSync(dirname(join(library, file)), { recursive: true });
    writeFileSync(join(library, file), file.endsWith(".yaml") ? "title: One\n" : "");
  }
});
afterEach(() => rmSync(library, { recursive: true, force: true }));

const vpr = (...args: string[]) => new Promise<{ waited: boolean; code: number | null; said: string }>((resolve) => {
  execFile(process.execPath, ["--import", "tsx", CLI, ...args, "--library", library, "--json"], { timeout: GUARD_MS, killSignal: "SIGKILL", env: { ...process.env, AVG_LIBRARY_ROOT: library } },
    (error, stdout, stderr) => resolve({ waited: error?.killed ?? false, code: error ? Number(error.code) : 0, said: stdout + stderr }));
});

describe.skipIf(process.platform === "win32").each(Object.entries(UNITS))("of %s", LIMIT, (_what, [unit, at, pays]) => {
  it.each(["journal/events.jsonl", "pipeline.yaml"])("whose %s is a pipe, `vpr status` says so and ends", async (file) => {
    execFileSync("mkfifo", [join(library, at, file)]);
    const { waited, code, said } = await vpr("status", unit);
    expect(waited, "it was waited for").toBe(false);
    expect(code, said).not.toBe(0);
    expect(said).toMatch(/cannot be read|could not be read|not a (regular )?file/);
  });

  it("whose spending is in a journal that is a pipe, `vpr budget` says so and ends", async () => {
    mkdirSync(join(library, pays, "journal"), { recursive: true });
    execFileSync("mkfifo", [join(library, pays, "journal/events.jsonl")]);
    const { waited, code, said } = await vpr("budget", unit);
    expect(waited, "it was waited for").toBe(false);
    expect(code, said).not.toBe(0);
    expect(said).toMatch(/cannot be read|could not be read|not a (regular )?file/);
  });

  it("whose pipeline.yaml is a pipe is read by a pipeline that whoever asks has named", async () => {
    execFileSync("mkfifo", [join(library, at, "pipeline.yaml")]);
    expect(await vpr("status", unit, "--pipeline", unit.startsWith("tide") ? "film-shot" : "narrated-illustrated-video")).toMatchObject({ waited: false, code: 0 });
  });

  it("with nothing wrong in it, both answer", async () => {
    for (const command of ["status", "budget"]) expect(await vpr(command, unit), command).toMatchObject({ waited: false, code: 0 });
  });
});
