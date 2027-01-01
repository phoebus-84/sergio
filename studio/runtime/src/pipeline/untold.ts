// ---------------------------------------------------------------------------
// Whether what a pipeline asks is told by what could be read
// ---------------------------------------------------------------------------
// The nearest manifest of an id is the one that is run. A file in a place of
// manifests that cannot be opened as one (a folder, a link, a pipe, one longer
// than any may be), or a folder of them that cannot be listed, may be of any
// id: so a pipeline found no nearer than it is not known to be the one the
// library says, and nothing is run or judged by it. The engine's own is the
// farthest (ADR-0139). A manifest that is read and does not hold to the schema
// is another matter: every review on record then holds (ADR-0135).
// ---------------------------------------------------------------------------

import { closeSync, lstatSync, readdirSync, type Dirent } from "node:fs";
import * as path from "node:path";
import { mostOf, readHeldTextSync } from "@studio/contracts/src/held-files.mjs";
import { openRegularFileSync, whyNotRead } from "@studio/contracts/src/regular-file.mjs";
import { PipelineDeclarationError, pipelineOf } from "./declared.js";
import { libraryPipelineFolders, manifestIn } from "./fs-loader.js";

/** A file, or a folder, that could not be opened, and why. */
export interface NotOpened { file: string; why: string }
/** One `pipelines/` folder, as far as it was read. */
export interface FolderRead {
  /** The pipelines it defines, by their ids, and the one each extends. */
  extended: Map<string, string | undefined>;
  notOpened: NotOpened[];
}

/** Which of what could not be opened may say what the pipeline `name` is, or one it extends; null when none may. `folders`, from the farthest to the nearest. */
export function untoldBy(name: string, folders: readonly FolderRead[]): NotOpened | null {
  const last = (is: (folder: FolderRead) => boolean): number => folders.reduce((found, folder, i) => (is(folder) ? i : found), -1);
  const nearest = last(({ notOpened }) => notOpened.length > 0);
  if (nearest < 0) return null;
  const seen = new Set<string>();
  for (let id: string | undefined = name; id !== undefined && !seen.has(id);) {
    seen.add(id);
    const at = last(({ extended }) => extended.has(id!));
    if (at <= nearest) return folders[nearest]!.notOpened[0]!;
    id = folders[at]!.extended.get(id);
  }
  return null;
}

/** What is said of it: where it is in the library, why, and what frees the unit. */
export const untoldWords = (libraryRoot: string, name: string, { file, why }: NotOpened): string =>
  `${path.relative(path.resolve(libraryRoot), file).split(path.sep).join("/")} is there and cannot be read: ${why}. Whether it says what "${name}" asks is not known, so nothing is run by it until a person mends it, or takes it away`;

/** What is known of the pipeline a unit runs. */
export interface PipelineTold {
  /** The one the library declares for it, or its level's default; null where what declares it cannot be read, or is no pipeline's id. */
  name: string | null;
  /** Why what is run is not known: the file that declares it, or a manifest that may be its own, is there and cannot be read. Nothing is then run or judged by any. */
  untold: string | null;
}

/**
 * The pipeline a unit runs, and whether what it asks is known. At once, with
 * the unit's declaration read once, and no manifest read where each can be
 * opened. `seen` holds the folders of manifests between the units of one listing.
 */
export function pipelineTold(libraryRoot: string, ref: { channel: string; series: string; episode: string }, seen: FoldersSeen = new Map()): PipelineTold {
  let name: string;
  try {
    name = pipelineOf(libraryRoot, ref);
  } catch (error) {
    if (!(error instanceof PipelineDeclarationError)) throw error;
    return { name: null, untold: error.code === "unreadable" ? error.message : null };
  }
  const folders = libraryPipelineFolders(libraryRoot, ref).map((folder) => {
    if (!seen.has(folder)) seen.set(folder, openedIn(folder));
    return seen.get(folder)!;
  });
  if (folders.every(({ notOpened }) => notOpened.length === 0)) return { name, untold: null };
  const found = untoldBy(name, folders.map((one) => ({ notOpened: one.notOpened, extended: (one.extended ??= extendedIn(one.files)) })));
  return { name, untold: found && untoldWords(libraryRoot, name, found) };
}

interface FolderOpened { files: string[]; notOpened: NotOpened[]; extended?: FolderRead["extended"] }
export type FoldersSeen = Map<string, FolderOpened>;

/** What a folder of manifests holds, as the loader goes through it (fs-loader.ts): each opened, and not read. */
function openedIn(folder: string): FolderOpened {
  const files: string[] = [], notOpened: NotOpened[] = [];
  const walk = (at: string): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(at, { withFileTypes: true });
    } catch (error) {
      if (lstatSync(at, { throwIfNoEntry: false })) notOpened.push({ file: at, why: (error as NodeJS.ErrnoException).code === "ENOTDIR" ? "it is no folder" : whyNotRead(error) });
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const file = path.join(at, entry.name);
      if (isManifestName(entry.name)) {
        const why = entry.isFile() ? whyNotOpened(file) : notOne(entry);
        if (why === null) files.push(file);
        else notOpened.push({ file, why });
      }
      if (entry.isDirectory() && entry.name !== "node_modules") walk(file);
    }
  };
  walk(folder);
  return { files, notOpened };
}

export const isManifestName = (name: string): boolean => name.endsWith(".yaml") || name.endsWith(".yml");
/** What is said of an entry by a manifest's name that is no file: none is read through a link. */
export const notOne = (entry: Dirent): string => (entry.isSymbolicLink() ? "it is a link, and a manifest is read through none" : "it is not a file: a folder, a pipe, a socket or a device");

function whyNotOpened(file: string): string | null {
  try {
    closeSync(openRegularFileSync(file, { maxBytes: mostOf("pipeline") }));
    return null;
  } catch (error) {
    return whyNotRead(error);
  }
}

function extendedIn(files: readonly string[]): FolderRead["extended"] {
  const extended: FolderRead["extended"] = new Map();
  for (const file of files) {
    try {
      const read = manifestIn(readHeldTextSync("pipeline", file));
      if (read && "definition" in read) extended.set(read.definition.name, read.definition.extends?.pipeline);
    } catch { /* gone since, or no longer to be read: it defines nothing */ }
  }
  return extended;
}
