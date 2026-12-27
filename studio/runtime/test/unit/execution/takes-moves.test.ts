// Beside moves that never end, a take is not put in its place, and nothing
// stops it from being put there later (contracts doors.mjs `inOneGo`).

import { afterAll, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { candidatePath } from "@studio/contracts/src/takes.mjs";
import { refusedBeside } from "../../../../contracts/scripts/lib/moves-beside.mjs";
import { materialize, removeDisplaced } from "../../../src/execution/takes.js";

const roots: string[] = [];
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));
const dir = (root: string) => join(root, "chan/series/s/episodes/e");
const make = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "takes-moves-")));
  roots.push(root);
  for (const [file, says] of [[candidatePath("brief", 1, "artifacts/brief.md"), "the first"], ["artifacts/old.md", "displaced"], ["artifacts/brief.md", "before"]] as const) {
    mkdirSync(dirname(join(dir(root), file)), { recursive: true });
    writeFileSync(join(dir(root), file), says);
  }
  return root;
};

const BY = {
  ref: { channel: "chan", series: "s", episode: "e" }, origin: "agent" as const, kept: [],
  known: [["artifacts/old.md", "displaced"], ["artifacts/brief.md", "before"]].map(([path, says]) => [{ path: path!, sha256: createHash("sha256").update(says!).digest("hex") }]),
};

it.each<[string, (root: string) => Promise<unknown>]>([
  ["put in place", (root) => materialize(dir(root), "brief", 1, [{ path: "artifacts/brief.md", sha256: "x" }] as never, [], BY)],
  ["one it displaces, removed", (root) => removeDisplaced(dir(root), [], ["artifacts/old.md"], BY).then(({ stuck }) => { if (stuck[0]) throw stuck[0].error; })],
])("%s", async (_what, run) => {
  expect(await refusedBeside({ make, run })).toEqual({ code: "FILE_BUSY", left: [], again: null });
  expect(existsSync(join(dir(roots.at(-1)!), "artifacts/old.md"))).toBe(!_what.startsWith("one"));
});
