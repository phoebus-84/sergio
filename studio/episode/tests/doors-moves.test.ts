// Beside moves that never end, what writes in an episode is refused, and leaves
// nothing that stops it from being done later (contracts doors.mjs `inOneGo`).

import { describe, expect, it, vi } from "vitest";
import { inOneGo } from "@studio/contracts/src/doors.mjs";
import { refusedBeside } from "../../contracts/scripts/lib/moves-beside.mjs";
import { WRITERS } from "./writers.js";
import { decidesBy } from "@studio/contracts/src/who-decides.mjs";

// Nothing here is of who decides (ADR-0136), whose judge is the runtime's.
decidesBy(() => null);

vi.mock("@av/remotion-composer", async (importOriginal) => (await import("./fake-sheet.js")).withFakeSheet(importOriginal));

/** Done at once, by a look its caller takes for it. */
const AT_ONCE = ["the edit timeline", "the edit timeline, over another", "a reference's proposal", "the reading of a sheet", "a fixture kept", "a manifest of the narration"];
/** What stays of one that is refused in the end: the folder its medium was fetched or made in, empty; the pictures of a sheet, which the history function had placed. */
const STAYS: Record<string, RegExp> = {
  "an archive's file": /^assets(\/images)?$/, "media made here": /^assets(\/images)?$/,
  "the review of a sheet made again, taken away": /^artifacts\/layout-sheet\/(frames(\/\d+\.jpg)?|sheet\.(jpg|json))$|^journal(\/|$)/,
};
describe("each, refused for moves that never end, leaves nothing that holds its name, and is done when it is asked for again", () => {
  it.each(Object.entries(WRITERS))("%s", async (what, { make, run }) => {
    const { code, left, again } = await refusedBeside({ make, run: AT_ONCE.includes(what) ? (root) => inOneGo(root, () => run(root)) : run });
    const inEpisode = left.map((name) => name.replace("sample/series/poetry/episodes/morning/", ""));
    expect({ code, again, left: inEpisode.filter((name) => !STAYS[what]?.test(name)) }).toEqual({ code: "FILE_BUSY", again: null, left: [] });
  }, 60_000);
});
