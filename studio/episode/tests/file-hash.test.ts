import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { closeSync, constants, mkdtempSync, openSync, readFileSync, renameSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashAsItReads, hashedAsItReads, hashOfFile } from "../src/file-hash.js";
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

/** What a disk whose clock is coarse says of a file, when it is given: the same after a second change within a tick. */
let coarse: { size: bigint; mtimeNs: bigint; ctimeNs: bigint } | null = null;
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, statSync: ((file: string, options?: { bigint?: boolean }) => (coarse && options?.bigint ? { dev: 1n, ino: 1n, ...coarse } : actual.statSync(file, options as never))) as typeof actual.statSync };
});
afterEach(() => { coarse = null; });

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

it("a file changed in the last seconds is read every time: a clock that is coarse would say nothing of a second change", async () => {
  const file = join(root, "a.png");
  const now = BigInt(Date.now()) * 1_000_000n;
  const reads = async (age: bigint, which: "mtimeNs" | "ctimeNs") => {
    const old = now - 3_600_000_000_000n;
    writeFileSync(file, "one");
    coarse = { size: 3n, mtimeNs: old + age, ctimeNs: old + age, [which]: now - age };
    const first = [hashOfFile(file), await hashAsItReads(file)];
    writeFileSync(file, "two");
    return [first, [hashOfFile(file), await hashAsItReads(file)]];
  };
  const [one, two] = ["one", "two"].map(sha256);
  // By either time: written, or put in place, just now.
  for (const which of ["mtimeNs", "ctimeNs"] as const) expect(await reads(1_000_000_000n, which), which).toEqual([[one, one], [two, two]]);
  // Settled, it is taken at the disk's word: not read again.
  expect(await reads(60_000_000_000n, "mtimeNs")).toEqual([[one, one], [one, one]]);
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

it("the length is of what was opened and hashed, and not what the look at the name said", async () => {
  const old = BigInt(Date.now()) * 1_000_000n - 3_600_000_000_000n;
  coarse = { size: 3n, mtimeNs: old, ctimeNs: old };
  writeFileSync(join(root, "a.wav"), "longer than three");
  expect(await hashedAsItReads(join(root, "a.wav"))).toEqual({ hash: sha256("longer than three"), bytes: 17 });
});

it("a file that is another by the time it is opened is held to what was opened: a pipe is waited on by nobody, and one too large is not read", async () => {
  // What the look at the name says: a small file, there an hour ago.
  const old = BigInt(Date.now()) * 1_000_000n - 3_600_000_000_000n;
  coarse = { size: 3n, mtimeNs: old, ctimeNs: old };
  const [pipe, large] = [join(root, "pipe"), join(root, "large")];
  execFileSync("mkfifo", [pipe]);
  writeFileSync(large, "");
  truncateSync(large, 60 * 1024 ** 3);
  const said = (file: string) => Promise.race([hashAsItReads(file, { maxBytes: 1024 }).then(() => "a hash", (error) => error.code), new Promise((late) => { setTimeout(() => late("nothing, in 5 seconds"), 5000).unref(); })]);
  try {
    expect([await said(pipe), await said(large)]).toEqual(["NOT_A_REGULAR_FILE", "FILE_TOO_LARGE"]);
  } finally {
    // Whoever waits on it is let go: opened for both, and given an end.
    closeSync(openSync(pipe, constants.O_RDWR | constants.O_NONBLOCK));
  }
});
