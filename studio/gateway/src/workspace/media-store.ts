// ---------------------------------------------------------------------------
// What is written of a project's measures and proxies, in the engine's name
// ---------------------------------------------------------------------------
// `<project>/.cache/media/` is one of the engine's records (contracts
// engine-records.mjs, `media-copies`): its files' measures (media-measures.ts)
// and proxies (media-proxies.ts). A page asks for one with a GET, by either
// credential, and what is made for it is the engine's own whoever asked: each
// write here is one go of its own (contracts doors.mjs, `enginesOwn`), out of
// the request's name, with a look taken for it, and in this store alone. One that is refused is not
// made another way: what it was for is not kept now, and may be asked again.
//
// FFmpeg is another program and waits for nothing: it writes only at a place
// asked for here before, and what it made is given its name here after.
// ---------------------------------------------------------------------------

import { lstatSync } from "node:fs";
import * as path from "node:path";
import { DoorRefused, enginesOwn } from "@studio/contracts/src/doors.mjs";
import { MEDIA_COPIES_DIR } from "@studio/contracts/src/engine-records.mjs";
import { makeFolder, placeAsked, putFile, putMade, takeAway, takeFolder } from "@studio/contracts/src/guarded-write.mjs";
import { unnamed } from "./media-kept.js";

const OWN = { own: "media-copies" } as const;

/** One go in a project's store, for nobody: the look waits for that project, and no other's disk. */
function inStore<T>(root: string, store: string, work: () => T): Promise<T> {
  return enginesOwn(root, { ...OWN, store }, work).catch((error: unknown) => {
    // A refusal names the file it is about: of one being made, that is said and not its name.
    if (error instanceof DoorRefused) {
      error.message = unnamed(error.message);
      Object.assign(error.details, { path: unnamed(error.details.path) });
    }
    throw error;
  });
}

/** Whether a folder is there, one of its own and no link. */
const isFolderNow = (dir: string): boolean => lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false;

const isLinkNow = (at: string): boolean => lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;

/** The folder it goes in went, or was moved, while it was made: nothing is made again in its place. */
export class StoreGone extends Error {}
function stillThere(dir: string): void {
  if (!isFolderNow(dir)) throw new StoreGone("the folder it goes in is not there any more");
}

/** Ask for the place FFmpeg is to write one file at. It writes through a link: what is planted there is taken away first, never its target. */
export const placeForFfmpeg = (root: string, store: string, file: string): Promise<void> => inStore(root, store, () => {
  stillThere(path.dirname(file));
  takeAway(file, OWN);
  placeAsked(file, OWN);
});

/** Make a folder of its own where a measure is made, by FFmpeg and here: refused (EEXIST) when anything is at its name. The store is made with it, in a project that is there. */
export const folderForMeasure = (root: string, store: string, dir: string): Promise<void> => inStore(root, store, () => {
  stillThere(MEDIA_COPIES_DIR.split("/").reduce((at) => path.dirname(at), store));
  makeFolder(dir, OWN);
});

/** Give one file made in the store its name: a link there is replaced, never followed. */
export const putPart = (root: string, store: string, made: string, file: string): Promise<void> => inStore(root, store, () => {
  stillThere(path.dirname(file));
  putMade(made, file, OWN);
});

/** Give a proxy its name, and say beside it, in `proof`, which file it is, by `proofOf` the file at its name. */
export const putProxy = (root: string, store: string, made: string, file: string, proof: string, proofOf: (file: string) => string): Promise<void> => inStore(root, store, () => {
  stillThere(path.dirname(file));
  // A link planted at either name is taken away, never its target; both are asked for before either is made.
  for (const at of [file, proof]) (isLinkNow(at) ? takeAway : placeAsked)(at, OWN);
  putMade(made, file, OWN);
  putFile(proof, proofOf(file), OWN);
});

/** Give a measure, a folder, its name where none is. Throws as the disk does when one is there. */
export const putMeasure = (root: string, store: string, made: string, dir: string): Promise<void> => inStore(root, store, () => {
  stillThere(store);
  putMade(made, dir, OWN);
});

/** The same over what is there: `beside`, what stands without its measure, goes along. */
export const replaceMeasure = (root: string, store: string, made: string, dir: string, beside: readonly string[]): Promise<void> => inStore(root, store, () => {
  stillThere(store);
  if (isFolderNow(dir)) for (const name of beside) if (lstatSync(path.join(dir, name), { throwIfNoEntry: false })?.isFile()) putMade(path.join(dir, name), path.join(made, name), OWN);
  takeFolder(dir, OWN);
  putMade(made, dir, OWN);
});

/** Take away what is half-made at `at`, a file or a folder. One that may not be now is taken by the next sweep. */
export const dropHalfMade = (root: string, store: string, at: string): Promise<void> => inStore(root, store, () => {
  if (isFolderNow(at)) takeFolder(at, OWN);
  else takeAway(at, OWN);
}).catch(() => undefined);
