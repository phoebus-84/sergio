import { afterEach, beforeEach, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashHeld, MOST_MEDIA_BYTES } from "../src/held-hash.js";

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "held-hash-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("is of the whole file, through a link too, and says its length", async () => {
  const bytes = Buffer.alloc(3 * 1024 * 1024 + 7, "sound");
  writeFileSync(join(root, "a.wav"), bytes);
  symlinkSync(join(root, "a.wav"), join(root, "b.wav"));
  writeFileSync(join(root, "none"), "");
  const said = { hash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, bytes: bytes.length };
  expect([await hashHeld(join(root, "a.wav")), await hashHeld(join(root, "b.wav"), { maxBytes: bytes.length })]).toEqual([said, said]);
  expect((await hashHeld(join(root, "none"))).bytes).toBe(0);
});

it("waits on no pipe, and reads no folder, and nothing over what it may", async () => {
  execFileSync("mkfifo", [join(root, "pipe")]);
  for (const name of ["pipe", "."]) await expect(hashHeld(join(root, name)), name).rejects.toMatchObject({ code: "NOT_A_REGULAR_FILE" });
  writeFileSync(join(root, "large"), "");
  truncateSync(join(root, "large"), MOST_MEDIA_BYTES + 1);
  await expect(hashHeld(join(root, "large"), { maxBytes: MOST_MEDIA_BYTES })).rejects.toMatchObject({ code: "FILE_TOO_LARGE", bytes: MOST_MEDIA_BYTES + 1 });
  await expect(hashHeld(join(root, "missing"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("answers no hash of a file that is written while it is read", async () => {
  const file = join(root, "growing");
  writeFileSync(file, Buffer.alloc(64 * 1024 * 1024));
  const hashing = hashHeld(file);
  const growing = setInterval(() => appendFileSync(file, "more"), 1);
  await expect(hashing.finally(() => clearInterval(growing))).rejects.toMatchObject({ code: "CHANGED_AS_IT_WAS_READ" });
});
