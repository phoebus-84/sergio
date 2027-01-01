// ---------------------------------------------------------------------------
// A file kept before it is replaced, for a caller that cannot wait
// ---------------------------------------------------------------------------
// `recordRevision` of file-revisions.mjs, at once: the same store, the same
// names, the same record. For what is written in one go beside the history
// (kept-in-one-go.mjs): documents and pictures. It holds the thread for as long
// as the disk takes, so freeing space never uses it.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { makeEngineFolderSync } from "./engine-folder-now.mjs";
import { REVISIONS_DIR } from "./engine-records.mjs";
import { makeId } from "./file-revisions.mjs";
import { copyRegularFileSync, openRegularFileSync } from "./regular-file.mjs";
import { temporaryFor } from "./write-temporary.mjs";

/** `revisionOfFile`, at once, of a file of the engine's own making. */
function hashOf(file) {
  const hash = createHash("sha256");
  const fd = openRegularFileSync(file);
  try {
    const buffer = Buffer.alloc(1 << 20);
    // As long as it was when it was opened, and no more.
    for (let left = fstatSync(fd).size, read; left > 0 && (read = readSync(fd, buffer, 0, Math.min(buffer.length, left), null)) > 0; left -= read) hash.update(buffer.subarray(0, read));
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex").slice(0, 16);
}

/** Keep what the regular file `file` holds, in the store of the level at `levelDir`, as its file `key`. Answers its record. */
export function recordRevisionNow(levelDir, key, file, reason = "edit") {
  const stat = statSync(file);
  const store = makeEngineFolderSync(levelDir, REVISIONS_DIR, ...key.split("/"));
  const copy = temporaryFor(path.join(store, "keeping"));
  try {
    copyRegularFileSync(file, copy, constants.COPYFILE_FICLONE);
    const revision = hashOf(copy);
    const id = makeId(stat.mtime, revision);
    const meta = { id, createdAt: stat.mtime.toISOString(), size: statSync(copy).size, revision, contentAvailable: true, reason };
    renameSync(copy, path.join(store, id));
    try {
      writeFileSync(path.join(store, `${id}.meta.json`), JSON.stringify(meta, null, 2), { flag: "wx" });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    return meta;
  } finally {
    rmSync(copy, { force: true });
  }
}
