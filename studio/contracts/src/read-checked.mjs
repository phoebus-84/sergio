// ---------------------------------------------------------------------------
// A file a guard allowed, read as the file that was checked (#280)
// ---------------------------------------------------------------------------
// Between the check of a path and its read, the path can come to lead elsewhere.
// So the file is opened once, what was opened is held to the unit, and the bytes
// are those of that file. The agent's tools read by it (trust-guards.ts), and
// @studio/episode.
// ---------------------------------------------------------------------------

import { closeSync, constants as fsConstants, fstatSync, openSync, readFileSync } from "node:fs";
import { open, readlink, stat } from "node:fs/promises";
import { NotRegularFile } from "./disk.mjs";
import { PATH_LINK_ESCAPE, isWithin, realPlaceWithin } from "./path-guard.mjs";
import { PathRefused } from "./write-place.mjs";

/**
 * Where the kernel says an open file is, by its descriptor: on Linux,
 * /proc/self/fd/<fd>. null where the platform has no such answer (macOS and
 * Windows, with Node's own fs).
 */
async function placeOfOpen(fd) {
  if (process.platform !== "linux") return null;
  const place = await readlink(`/proc/self/fd/${fd}`).catch(() => null);
  return place === null ? null : place.replace(/ \(deleted\)$/, "");
}

/**
 * The bytes of a file a guard allowed, read so that what is read is the file
 * that was checked: the one way to read a unit's file to send it out (#280).
 *
 * `resolved` is the guard's `resolved`, `root` the folder it was checked
 * against. The file is opened without following a link in its last part
 * (O_NOFOLLOW, where the platform has it: not on Windows) and without
 * blocking, and what is not a regular file is refused (a FIFO or a device
 * would hang the tool). Then the open file is held to the root:
 *
 * - On Linux, by the kernel's own path of the open descriptor
 *   (/proc/self/fd): it must be inside the root's real place. A folder on the
 *   way swapped for a link out and back while this runs cannot get through.
 * - Elsewhere (macOS, Windows), by the path: the file now at the checked
 *   place must be the one opened (device and inode). That catches a link
 *   swapped in and left, but not one swapped in before the open and back
 *   before the look. The race is open there: a swap loop got 65 outside
 *   reads through this check in review.
 *
 * With `maxBytes`, a longer file is refused before it is read.
 *
 * Everywhere: a hard link inside the root to a file outside it is a file of
 * the root.
 */
export async function readCheckedFile(root, resolved, options = {}) {
  const refuse = (why) => new PathRefused(`Path "${resolved}" ${why}`, PATH_LINK_ESCAPE);
  const notRegular = () => new Error(`Path "${resolved}" is not a regular file: a folder, a FIFO, a socket or a device is not read`);
  const before = await realPlaceWithin(root, resolved);
  if (!before.inside) throw refuse("escapes its unit through a symbolic link");
  await options.beforeOpen?.();
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0);
  let handle;
  try {
    handle = await open(before.real, flags);
  } catch (error) {
    if (error.code === "ELOOP") throw refuse("became a symbolic link after it was checked");
    if (error.code === "ENXIO") throw notRegular(); // a socket, or a device with nothing behind it
    throw error;
  }
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile()) throw notRegular();
    const kernel = options.kernelPlace === false ? null : await placeOfOpen(handle.fd);
    if (kernel !== null) {
      if (!isWithin(before.realRoot, kernel)) throw refuse("was, when opened, a file outside its unit: a symbolic link on its way changed");
    } else {
      const after = await realPlaceWithin(root, before.real);
      const there = after.inside && after.real === before.real ? await stat(after.real, { bigint: true }).catch(() => null) : null;
      if (!there || there.dev !== opened.dev || there.ino !== opened.ino) {
        throw refuse("was not, when opened, the file checked inside its unit: a symbolic link on its way changed");
      }
    }
    if (options.maxBytes === undefined) return await handle.readFile();
    if (opened.size > BigInt(options.maxBytes)) throw new Error(`Path "${resolved}" is ${opened.size} bytes, over the ${options.maxBytes} that are read`);
    // As long as it was when it was opened: one written to meanwhile does not hold the reader.
    const bytes = Buffer.alloc(Number(opened.size));
    let at = 0;
    while (at < bytes.length) {
      const { bytesRead } = await handle.read(bytes, at, bytes.length - at, at);
      if (bytesRead === 0) break;
      at += bytesRead;
    }
    return bytes.subarray(0, at);
  } finally {
    await handle.close();
  }
}

/**
 * `readFileSync`, of a regular file alone, for code that cannot wait: a pipe
 * there would hold the whole process until somebody wrote to it. It is opened
 * without waiting and what was opened is looked at; a pipe, a socket, a device
 * or a folder throws NotRegularFile, and what is missing or may not be read the
 * system's own error. The path is trusted: whoever asks has held it.
 */
export function readRegularFileSync(file) {
  let fd;
  try {
    fd = openSync(file, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0));
  } catch (error) {
    throw error.code === "ENXIO" ? new NotRegularFile(file) : error;
  }
  try {
    if (!fstatSync(fd).isFile()) throw new NotRegularFile(file);
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}
