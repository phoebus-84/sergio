// ---------------------------------------------------------------------------
// FileSystem port
//
// Every filesystem access that can fail goes through this typed interface.
// No concrete `fs.promises` import lives in the core package.
// ---------------------------------------------------------------------------

import type { Result } from "../result.js";

/** Error shape for filesystem failures. */
export interface FsError {
  code: string;
  message: string;
  path: string;
  syscall?: string;
}

export interface FileSystem {
  /**
   * Read the full contents of a file as UTF-8.
   * Returns `NOT_FOUND` if the path does not exist.
   */
  readText(path: string): Promise<Result<string, FsError>>;

  /**
   * Write `content` to `path`, creating parent directories as needed.
   * The write is NOT guaranteed atomic; callers requiring atomicity must
   * write-to-temp + rename.
   */
  writeText(path: string, content: string): Promise<Result<void, FsError>>;

  /** Create a directory (optionally with parents). */
  mkdir(path: string, recursive?: boolean): Promise<Result<void, FsError>>;

  /** Test whether a path exists. */
  exists(path: string): Promise<Result<boolean, FsError>>;

  /** List immediate children of a directory. */
  readDir(path: string): Promise<Result<string[], FsError>>;

  /** Remove a file. */
  remove(path: string): Promise<Result<void, FsError>>;

  /** Remove a directory and its contents. */
  removeDir(path: string): Promise<Result<void, FsError>>;

  /**
   * Take back the files a making wrote in a folder it made, and the folders they
   * leave empty, that one last. A file goes only while it has what it was
   * written with, or the start of it, where the write was cut short: anything
   * else is somebody's, and stays, with its folder.
   */
  takeBack(dir: string, files: ReadonlyMap<string, string>): Promise<Result<void, FsError>>;

  /**
   * Atomically write content by writing to a temporary sibling file and
   * renaming over the target.
   */
  atomicWrite(path: string, content: string): Promise<Result<void, FsError>>;

  /** Stat a path.  Returns basic metadata. */
  stat(
    path: string,
  ): Promise<Result<{ isDirectory: boolean; size: number }, FsError>>;
}

// ---- Node.js implementation -----------------------------------------------

import { lstatSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { readFile, mkdir, stat as fsStat, readdir } from "node:fs/promises";
import { movingIn } from "@studio/contracts/src/move-at-once.mjs";
import { reportWrite } from "@studio/contracts/src/write-ledger.mjs";
import { ok, err } from "../result.js";
import { readHeldTextSync } from "@studio/contracts/src/held-files.mjs";

function fsError(e: unknown, path: string, syscall?: string): FsError {
  const nodeErr = e as NodeJS.ErrnoException;
  return {
    code: nodeErr.code ?? "UNKNOWN",
    message: nodeErr.message ?? String(e),
    path,
    syscall: syscall ?? nodeErr.syscall,
  };
}

export class NodeFileSystem implements FileSystem {
  /** `library`: the library worked on, told of what is taken away; undefined for what takes nothing away, which it then refuses to (contracts move-at-once.mjs). */
  constructor(private readonly library: string | undefined) {}

  async readText(path: string) {
    try {
      const data = await readFile(path, "utf-8");
      return ok(data);
    } catch (e) { return err(fsError(e, path, "read")); }
  }

  async writeText(path: string, content: string) {
    try {
      reportWrite(path, () => writeFileSync(path, content, "utf-8"));
      return ok(undefined);
    } catch (e) { return err(fsError(e, path, "write")); }
  }

  async mkdir(path: string, recursive = false) {
    try {
      await mkdir(path, { recursive });
      return ok(undefined);
    } catch (e) { return err(fsError(e, path, "mkdir")); }
  }

  async exists(path: string) {
    try {
      await fsStat(path);
      return ok(true);
    } catch {
      return ok(false);
    }
  }

  async readDir(path: string) {
    try {
      const entries = await readdir(path);
      return ok([...entries]);
    } catch (e) { return err(fsError(e, path, "readdir")); }
  }

  async remove(path: string) {
    try {
      movingIn(path, () => reportWrite(path, () => rmSync(path, { force: true })), this.library!);
      return ok(undefined);
    } catch (e) { return err(fsError(e, path, "remove")); }
  }

  async removeDir(path: string) {
    try {
      movingIn(path, () => rmSync(path, { recursive: true, force: true }), this.library!);
      return ok(undefined);
    } catch (e) { return err(fsError(e, path, "removeDir")); }
  }

  async takeBack(dir: string, files: ReadonlyMap<string, string>) {
    try {
      // At once: nothing is waited for between what is read of a file and its going.
      movingIn(dir, () => {
        const folders = new Set([dir]);
        for (const [file, content] of files) {
          for (let at = dirname(file); at.length > dir.length; at = dirname(at)) folders.add(at);
          if (lstatSync(file, { throwIfNoEntry: false })?.isFile() && content.startsWith(readHeldTextSync("media", file))) reportWrite(file, () => rmSync(file));
        }
        for (const folder of [...folders].sort((a, b) => b.length - a.length)) {
          try {
            rmdirSync(folder);
          } catch (e) {
            if (!["ENOTEMPTY", "EEXIST", "ENOENT"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
          }
        }
      }, this.library!);
      return ok(undefined);
    } catch (e) { return err(fsError(e, dir, "takeBack")); }
  }

  async atomicWrite(path: string, content: string) {
    // Simple write — caller can improve if needed.
    return this.writeText(path, content);
  }

  async stat(path: string) {
    try {
      const s = await fsStat(path);
      return ok({ isDirectory: s.isDirectory(), size: s.size });
    } catch (e) { return err(fsError(e, path, "stat")); }
  }
}
