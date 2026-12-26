// ---------------------------------------------------------------------------
// What a file's bytes are, read again only when the disk says they may differ
// ---------------------------------------------------------------------------
// A render loads its episode several times, and the media are most of the
// bytes: a file is read once, not every time. What stands for its bytes
// meanwhile is what git's index keeps: which file it is, its size and both its
// times. The change time is the kernel's: a file replaced by another of the
// same name, size and date is another file, and is read. One changed in the
// last seconds is read every time, since a second change within a tick of a
// coarse clock would leave all of them as they were.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { createReadStream, readFileSync, statSync } from "node:fs";

/** Longer than a tick of the coarsest clock of a disk (FAT, SMB: 2 s). */
const SETTLED_NS = 3_000_000_000n;
const REMEMBER = 8192;

const known = new Map<string, { identity: string; hash: string }>();

function identityOf(file: string): { identity: string; settled: boolean } {
  const s = statSync(file, { bigint: true });
  const now = BigInt(Date.now()) * 1_000_000n;
  return { identity: `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`, settled: now - s.mtimeNs >= SETTLED_NS && now - s.ctimeNs >= SETTLED_NS };
}

function remember(file: string, before: ReturnType<typeof identityOf>, hash: string): string {
  if (!before.settled || identityOf(file).identity !== before.identity) return hash;
  if (known.size >= REMEMBER) known.delete(known.keys().next().value!);
  known.set(file, { identity: before.identity, hash });
  return hash;
}

const sha256 = (bytes: Buffer) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/** "sha256:…" of the file at `file`; `bytes`, when the caller has just read them. */
export function hashOfFile(file: string, bytes?: Buffer): string {
  const before = identityOf(file);
  // What was read is what is hashed, whatever is remembered of the file.
  if (bytes) return sha256(bytes);
  const seen = known.get(file);
  if (seen?.identity === before.identity) return seen.hash;
  return remember(file, before, sha256(readFileSync(file)));
}

/** The same for a caller others wait for, and for a file of any size: it is read a piece at a time. */
export async function hashAsItReads(file: string): Promise<string> {
  const before = identityOf(file);
  const seen = known.get(file);
  if (seen?.identity === before.identity) return seen.hash;
  const reading = createHash("sha256");
  for await (const chunk of createReadStream(file, { highWaterMark: 1 << 20 })) reading.update(chunk as Buffer);
  return remember(file, before, `sha256:${reading.digest("hex")}`);
}
