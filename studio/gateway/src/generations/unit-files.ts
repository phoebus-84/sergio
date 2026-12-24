// ---------------------------------------------------------------------------
// The files a listing of generations opens, each where it really is (ADR-0105)
// ---------------------------------------------------------------------------
// Every path comes from a line, a record or a plan: from the unit's own files,
// which anyone may write. So each is found as the file routes find one: where
// its links lead (placeIn), refused when that is out of the unit, or among
// what a unit does not show. Asked once for a page, however many runs name it.
// ---------------------------------------------------------------------------

import { readFile, readdir, stat } from "node:fs/promises";
import { join, posix, relative, sep } from "node:path";
import type { KeptState } from "@studio/contracts/bindings/ts/generations.ts";
import { EngineFolderRefused } from "@studio/contracts/src/engine-folder.mjs";
import { placeIn, realPathOf } from "@studio/contracts/src/file-place.mjs";
import { keptIdsOf, revisionFile } from "@studio/contracts/src/file-revisions.mjs";
import { MAX_LINE_TEXT, assetOfFile } from "@studio/contracts/src/generation-assets.mjs";

/** A text said in an answer: itself, unless it is too long for one, and its length. */
export interface SaidText {
  text: string | null;
  bytes: number | null;
  leftOut: boolean;
}

export const said = (text: string): SaidText => {
  const bytes = Buffer.byteLength(text);
  return bytes > MAX_LINE_TEXT ? { text: null, bytes, leftOut: true } : { text, bytes, leftOut: false };
};
/** A path a unit does not show: the engine's records, and any name that begins with a dot. */
const hidden = (key: string): boolean => key.split("/").some((name) => name.startsWith("."));
const NOTHING: SaidText = { text: null, bytes: null, leftOut: false };

/** Where the library's mount serves a file (routes/library.ts); null for one that is not the library's. */
export function libraryAddress(realRoot: string, file: string): string | null {
  const below = relative(realRoot, file);
  return below === "" || below.startsWith("..") ? null : `/library/${below.split(sep).map(encodeURIComponent).join("/")}`;
}

/** What there is at a path of the unit, and what is kept of it. */
interface Found {
  /** The revision of the file there; null when none is. */
  revision: string | null;
  /** The kept contents, each id by its revision. */
  ids: Map<string, string>;
  store: Parameters<typeof revisionFile>[0];
  real: string;
}

export class UnitFiles {
  private readonly places = new Map<string, Promise<Found | null>>();
  private readonly folders = new Map<string, Promise<string[]>>();
  private realRoot: Promise<string> | undefined;

  constructor(private readonly root: string, private readonly dir: string, private readonly hashOf: (file: string) => Promise<string>, /** Whether a step can be made in the unit: its journal does not lead out of it. */ readonly canChange = true) {}

  /** Where a path of the unit really is; null when that is out of it, or is not shown. */
  private async place(path: string) {
    if (path === "" || posix.isAbsolute(path) || path.includes("\0")) return null;
    const place = await placeIn(this.root, this.dir, join(this.dir, path)).catch(() => null);
    return place?.key && !hidden(place.key) ? place : null;
  }

  private at(path: string): Promise<Found | null> {
    let found = this.places.get(path);
    if (!found) this.places.set(path, found = this.look(path));
    return found;
  }

  private async look(path: string): Promise<Found | null> {
    const place = await this.place(path);
    if (!place) return null;
    const file = await stat(place.real).catch(() => null);
    const revision = file?.isFile() ? (await this.hashOf(place.real).catch(() => null))?.slice(0, 16) ?? null : null;
    const ids = await keptIdsOf(place.store).catch((error: unknown) => {
      if (error instanceof EngineFolderRefused) return new Map<string, string>();
      throw error;
    });
    return { revision, ids, store: place.store, real: place.real };
  }

  /** Where the bytes a file held at `revision` are now. */
  async state(path: string, revision: string | null): Promise<KeptState> {
    const now = await this.at(path);
    const inPlace = revision !== null && now?.revision === revision;
    const keptId = inPlace || revision === null ? null : now?.ids.get(revision) ?? null;
    const file = inPlace ? now!.real : keptId === null ? null : (await revisionFile(now!.store, keptId).catch(() => null))?.file ?? null;
    return { path, revision, keptId, available: inPlace || keptId !== null, inPlace, address: file === null ? null : libraryAddress(await (this.realRoot ??= realPathOf(this.root)), file) };
  }

  async revision(path: string): Promise<string | null> {
    return (await this.at(path))?.revision ?? null;
  }

  /** The text a file held at `revision`, when it is no longer than `most` bytes. */
  async read(path: string, revision: string, most = MAX_LINE_TEXT): Promise<SaidText> {
    const now = await this.at(path);
    if (!now) return NOTHING;
    const id = now.ids.get(revision);
    const file = now.revision === revision ? now.real : id === undefined ? null : (await revisionFile(now.store, id).catch(() => null))?.file ?? null;
    if (file === null) return NOTHING;
    try {
      const { size } = await stat(file);
      return size > most ? { text: null, bytes: size, leftOut: true } : { text: await readFile(file, "utf-8"), bytes: size, leftOut: false };
    } catch {
      return NOTHING; // it went meanwhile
    }
  }

  /** The document a file of the unit is now; null when there is none, or none that can be read as one of `most` bytes. */
  async json(path: string, most = 8 * 1024 * 1024): Promise<unknown> {
    const place = await this.place(path);
    try {
      const file = place && await stat(place.real);
      return file?.isFile() && file.size <= most ? JSON.parse(await readFile(place!.real, "utf-8")) : null;
    } catch {
      return null; // the stage that reads it says what is wrong with it
    }
  }

  /** The files of an asset there are now: those of its name in its folder, whatever their extension, and no text or record. */
  async of(asset: string): Promise<string[]> {
    const folder = posix.dirname(asset);
    let names = this.folders.get(folder);
    if (!names) {
      this.folders.set(folder, names = this.place(folder).then((place) => (place ? readdir(place.real, { withFileTypes: true }) : []))
        .then((entries) => entries.filter((entry) => !entry.isDirectory() && !entry.name.startsWith(".")).map((entry) => entry.name).sort(), () => []));
    }
    return (await names).map((name) => `${folder}/${name}`).filter((path) => assetOfFile(path) === asset && !/\.(?:json|txt|md|strudel)$/i.test(path));
  }
}
