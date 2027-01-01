// Where a render goes by default is said by settings that may be no regular file:
// that is said, and nobody waits for it. Asked in a process of its own, which is
// ended if it does not answer.

import { afterEach, beforeEach, expect, it } from "vitest";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Past which an answer is not coming. Nothing here takes a part of it. */
const GUARD_MS = 10_000;
let library: string;
beforeEach(() => { library = realpathSync(mkdtempSync(join(tmpdir(), "executors-"))); });
afterEach(() => rmSync(library, { recursive: true, force: true }));

it.skipIf(process.platform === "win32").each([
  ["a channel", "lessons", { channel: "lessons", series: "physics" }], ["a series", "lessons/series/physics", { channel: "lessons", series: "physics" }], ["a film", "tide", { channel: "tide" }],
])("the settings.yaml of %s that is a pipe is said to be unreadable, and is not waited for", async (_what, at, unit) => {
  mkdirSync(join(library, at), { recursive: true });
  execFileSync("mkfifo", [join(library, at, "settings.yaml")]);
  const asks = `const { executorDefault } = await import(${JSON.stringify(new URL("../src/executors.ts", import.meta.url).href)});
    try { executorDefault(${JSON.stringify(library)}, "blender", ${JSON.stringify(unit)}); console.log("none"); } catch (error) { console.log(error.message); }`;
  const { waited, said } = await new Promise<{ waited: boolean; said: string }>((resolve) => execFile(process.execPath, ["--import", "tsx", "--input-type=module", "-e", asks], { timeout: GUARD_MS, killSignal: "SIGKILL" },
    (error, stdout, stderr) => resolve({ waited: error?.killed ?? false, said: stdout + stderr })));
  expect(waited, "it was waited for").toBe(false);
  expect(said).toMatch(/cannot be read/);
}, GUARD_MS + 5_000);
