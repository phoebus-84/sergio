// ---------------------------------------------------------------------------
// The files of a unit that its cut cites
// ---------------------------------------------------------------------------
// A clip names a file of its unit by its path (`source.path`). Whoever would
// have such a file go, or says what stands there, asks here whether the cut
// has it: an episode's sections (ADR-0117) by its cut (ADR-0116). A clip that
// is turned off cites its file all the same: it is there to be turned on.
//
// Read as anyone reads the cut, by the document alone; and through the gate of
// disk.mjs, for a plan of freeing space.
// ---------------------------------------------------------------------------

import * as path from "node:path";
import * as fs from "./disk.mjs";
import { CUT_TIMELINE_PATH } from "./cut-timeline.mjs";

/** The paths that the clips of the cut at `file` name; none when it is not there, null when it is and cannot be read. */
async function namedIn(file) {
  try {
    // No pipe is opened: it would hold whoever did.
    if (!(await fs.stat(file)).isFile()) return null;
    const { tracks } = JSON.parse(await fs.readFile(file, "utf-8"));
    return tracks.flatMap(({ clips }) => clips.flatMap(({ source }) => (typeof source?.path === "string" ? [source.path] : [])));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    if (fs.failed()) throw error;
    return null;
  }
}

/** How to tell whether the cut of the unit at `dir` cites a file of it, by its path in the unit, there or not; null when that is not known. */
export async function citedInCut(dir) {
  const named = await namedIn(path.join(dir, CUT_TIMELINE_PATH));
  if (named === null) return null;
  const real = (at) => fs.realpath(at).catch(() => {
    fs.goOn(); // not answered: nothing is told of it
    return null;
  });
  const [plain, led] = [new Set(named.map((one) => path.posix.normalize(one))), new Set()];
  for (const one of new Set(named)) led.add(await real(path.join(dir, one)));
  led.delete(null);
  return async (file) => plain.has(path.posix.normalize(file)) || led.has(await real(path.join(dir, file)));
}
