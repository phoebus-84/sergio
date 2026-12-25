// Beside a channel on a disk that does not answer, each of what writes in an
// episode of another is told to ask again when it writes for the agent, and
// writes for a person (contracts look-threads.mjs, ADR-0073). The thread that
// looks is really held (contracts scripts/lib/silent-disk.mjs).

import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askedThrough, atTheDoors } from "@studio/contracts/src/doors.mjs";
import { beginThread, threads } from "@studio/contracts/src/look-threads.mjs";
import { WRITERS } from "./writers.js";

vi.mock("@av/remotion-composer", async (importOriginal) => (await import("./fake-sheet.js")).withFakeSheet(importOriginal));

const HELD = new URL("../../contracts/scripts/lib/silent-disk.mjs", import.meta.url).href;
const was = { ...threads };
const top = realpathSync(mkdtempSync(join(tmpdir(), "episode-silent-")));
beforeAll(() => {
  Object.assign(threads, { silentMs: 300, begin: () => beginThread(["--import", HELD]) });
  mkdirSync(join(top, "silent-disk", "far", "series"), { recursive: true });
  writeFileSync(join(top, "silent"), "");
});
afterAll(() => {
  rmSync(join(top, "silent"), { force: true });
  Object.assign(threads, was);
  rmSync(top, { recursive: true, force: true });
});

it.each(Object.entries(WRITERS))("%s", async (_what, { make, run }) => {
  const root = await make();
  symlinkSync(join(top, "silent-disk", "far"), join(root, "far"));
  const as = (by: "agent" | "human") => askedThrough({ by, entry: "a test", touches: [join(root, "sample")] }, () => atTheDoors(root, () => run(root)));
  const refused = await as("agent").then(() => expect.fail("written"), (error: Error & { code?: string }) => error);
  expect(refused.message).toMatch(/far does not answer: .*try again/s);
  expect(refused.code).toBe("FILE_BUSY");
  await as("human");
}, 60_000);
