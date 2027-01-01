// What the event stream reads of a unit's reviews by itself is read of its journal by
// the careful reader: no longer than one may be, and a regular file.

import { afterEach, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readEvents } from "../src/runtime/reviews.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const REF = { channel: "lessons", series: "physics", episode: "one" };
const at = (): [root: string, journal: string] => {
  const root = mkdtempSync(join(tmpdir(), "gw-records-"));
  roots.push(root);
  const journal = join(root, "lessons/series/physics/episodes/one/journal/events.jsonl");
  mkdirSync(dirname(journal), { recursive: true });
  return [root, journal];
};

it("as long as one may be, and no longer", async () => {
  const [root, journal] = at();
  expect(await readEvents(root, REF)).toEqual([]);
  writeFileSync(journal, '{"type":"approval-granted"}\n');
  expect(await readEvents(root, REF)).toEqual([{ type: "approval-granted" }]);
  truncateSync(journal, 64 * 2 ** 20 + 1);
  await expect(readEvents(root, REF)).rejects.toMatchObject({ code: "FILE_TOO_LARGE" });
});

it.skipIf(process.platform === "win32")("a regular file alone, and nothing is waited for", async () => {
  const [root, journal] = at();
  execFileSync("mkfifo", [journal]);
  await expect(readEvents(root, REF)).rejects.toMatchObject({ code: "NOT_A_REGULAR_FILE" });
});
