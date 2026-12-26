import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashAsItReads, hashOfFile } from "../src/file-hash.js";
import { compileEpisode } from "../src/series-compile.js";
import { sha256, specEpisode } from "../src/testing.js";

/** What a file holds is read again whenever the disk says it may be another, whatever its name, size and date. */

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "file-hash-"));
  // An hour from now: what is written here is then no longer just written, and is remembered.
  const now = Date.now.bind(Date);
  vi.spyOn(Date, "now").mockImplementation(() => now() + 3_600_000);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

/** Another file of the same name, size and date in the place of `file`. */
function swap(file: string): string {
  const { size, atime, mtime } = statSync(file);
  writeFileSync(`${file}.new`, "z".repeat(size));
  utimesSync(`${file}.new`, atime, mtime);
  renameSync(`${file}.new`, file);
  return sha256(readFileSync(file));
}

it("a file replaced by another of its name, size and date is read again", async () => {
  const file = join(root, "a.png");
  writeFileSync(file, "a picture");
  const day = new Date(Date.now() - 90_000_000);
  utimesSync(file, day, day);
  expect([hashOfFile(file), await hashAsItReads(file)]).toEqual([sha256("a picture"), sha256("a picture")]);
  const after = swap(file);
  expect([hashOfFile(file), await hashAsItReads(file)]).toEqual([after, after]);
});

it("so an episode compiled in a process that is up for long is compiled from the pictures that are there", () => {
  const REF = { channel: "sample", series: "poetry", episode: "morning" };
  const dir = join(root, "sample/series/poetry/episodes/morning");
  specEpisode(dir, REF);
  const picture = join(dir, "assets/images/cat.png");
  const day = new Date(Date.now() - 90_000_000);
  utimesSync(picture, day, day);
  const hashNow = () => {
    const compiled = compileEpisode(dir, { episodeRef: REF });
    return compiled.ok ? compiled.timeline.assets["image-cat"]!.hash : JSON.stringify(compiled.problems);
  };
  expect(hashNow()).toBe(sha256("image cat"));
  const after = swap(picture);
  expect(hashNow()).toBe(after);
});
