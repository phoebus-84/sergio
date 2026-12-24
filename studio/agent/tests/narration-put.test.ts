import { afterEach, beforeEach, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { putNarration } from "../src/narration-put.js";

/** A line put in place by the speech tools, and the takes that are it (ADR-0106). */

let root: string;
let dir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "narration-put-"));
  dir = join(root, "kitchen", "series", "basics", "episodes", "one");
  for (const folder of ["artifacts/narration", "assets/takes"]) mkdirSync(join(dir, folder), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const sha256 = (bytes: Buffer) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

it("a take registered as its line is being spoken again is the new line too", async () => {
  const [old, next] = [Buffer.from("RIFF old"), Buffer.from("RIFF next")];
  const line = join(dir, "artifacts/narration/n1.wav");
  writeFileSync(line, old);
  const path = `assets/takes/t1.${sha256(old).slice(7, 15)}.wav`;
  let read = 0;
  const file = {
    path: line,
    // Read once to know what follows, and again to be put: the take is registered between the two.
    get content() {
      read += 1;
      if (read === 2) {
        writeFileSync(join(dir, path), old);
        writeFileSync(join(dir, "artifacts/narration/takes.json"), JSON.stringify({ apiVersion: "studio.video/v1alpha1", kind: "NarrationTakes", takes: [{ id: "t1", audio: { path, hash: sha256(old), durationSeconds: 1 }, text: "Old.", voice: { provider: "a" }, registeredFrom: "artifacts/narration/n1.wav" }], units: [] }));
      }
      return next;
    },
  };
  const said = await putNarration(root, dir, [{ audioPath: line, files: [file], record: { provider: "a", text: "Next.", durationSeconds: 2 } }]);
  expect(said).toMatch(/t1 in .* is now this/);
  const { takes: [take] } = JSON.parse(readFileSync(join(dir, "artifacts/narration/takes.json"), "utf-8"));
  expect([take.audio.hash, take.text, readFileSync(line)]).toEqual([sha256(next), "Next.", next]);
  expect(readdirSync(join(dir, "assets/takes"))).toEqual([take.audio.path.split("/").at(-1)]);
});
