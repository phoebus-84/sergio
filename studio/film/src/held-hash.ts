// ---------------------------------------------------------------------------
// The hash of a file, from the one that was opened
// ---------------------------------------------------------------------------
// A file looked at and then opened by its name may be two files: a pipe put
// there in between holds whoever opens it. So it is opened once, without
// waiting and through no link that came to its real place, what was opened is
// looked at, and the hash is of that. It is as long as it was then, and no more
// than `maxBytes`: one that is larger is refused unread, however little of it is
// on the disk, so the answer comes in a time that has an end.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";

/**
 * The most that is read of one media file to tell what it is, where nothing
 * says how long it is to be: 2 GiB, the most the engine takes of a file a
 * provider or an archive gives, and that it compiles an episode from.
 */
export const MOST_MEDIA_BYTES = 2 * 1024 ** 3;

export class NotHashed extends Error {
  constructor(readonly code: "NOT_A_REGULAR_FILE" | "FILE_TOO_LARGE" | "CHANGED_AS_IT_WAS_READ", message: string, readonly bytes: number | null = null) {
    super(message);
    this.name = "NotHashed";
  }
}

const PIECE = 1 << 20;

/** `sha256:…` of the file at `file`, and its length. Throws NotHashed, or the system's own error for one that cannot be opened. */
export async function hashHeld(file: string, { maxBytes = Infinity }: { maxBytes?: number } = {}): Promise<{ hash: string; bytes: number }> {
  const notRegular = () => new NotHashed("NOT_A_REGULAR_FILE", "it is a folder, a pipe or a device, and no file");
  const handle = await open(await realpath(file), constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0)).catch((error: NodeJS.ErrnoException) => {
    // A socket, or a device with nothing behind it.
    throw error.code === "ENXIO" || error.code === "EISDIR" ? notRegular() : error;
  });
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile()) throw notRegular();
    const bytes = Number(before.size);
    if (bytes > maxBytes) throw new NotHashed("FILE_TOO_LARGE", `it is ${bytes} bytes, over the ${maxBytes} that are read`, bytes);
    const hash = createHash("sha256");
    const piece = Buffer.allocUnsafe(Math.min(PIECE, Math.max(1, bytes)));
    let at = 0;
    while (at < bytes) {
      const { bytesRead } = await handle.read(piece, 0, Math.min(piece.length, bytes - at), at);
      if (bytesRead === 0) break;
      hash.update(piece.subarray(0, bytesRead));
      at += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    if (at !== bytes || after.size !== before.size || after.mtimeNs !== before.mtimeNs) throw new NotHashed("CHANGED_AS_IT_WAS_READ", "it was written while it was read");
    return { hash: `sha256:${hash.digest("hex")}`, bytes };
  } finally {
    await handle.close();
  }
}
