// ---------------------------------------------------------------------------
// The journal of a channel's and of a series' own files
// ---------------------------------------------------------------------------
// `<channel>/journal/events.jsonl` and `<series>/journal/events.jsonl`: lines
// of the one contract every journal has (journal-event.schema.json), whose
// `episodeRef` names the level itself, `<channel>/_/_` or `<channel>/<series>/_`,
// as a film's names the film and its scenes. Made by the first change of a file
// of the level's own: a level with none has an empty history.
//
// Neither is a unit. So a line is written here by one function, which makes the
// place from the reference it writes in the line, and takes the kinds of line
// that say a file changed and nothing else: no spend, no stage, no run.
//
// Nobody keeps this journal elsewhere: unlike a unit's, whose `journal/` may be
// a link inside the unit, what is no regular file in a real folder is refused,
// before it is opened.
// ---------------------------------------------------------------------------

import * as path from "node:path";
import * as fs from "./disk.mjs";
import { projectKindOf } from "./file-place.mjs";
import { JOURNAL_RELATIVE_PATH, buildJournalEvent, journalLine, takesLine } from "./journal.mjs";
import { historyPathAs, isLevelItself } from "./layout.mjs";

/** The kinds of line a level's journal takes: a file changed, a step undone, dropped or finished, space freed. */
export const LEVEL_EVENTS = Object.freeze(["file-changed", "step-undone", "step-dropped", "step-finished", "space-freed"]);

/** What is in the place of a level's journal is no journal of its own: it was neither opened nor written. `reason` names no path. */
export class LevelJournalRefused extends Error {
  constructor(reason) {
    super(`The level's journal cannot be used: ${reason}`);
    this.name = "LevelJournalRefused";
    this.code = "LEVEL_JOURNAL";
    this.reason = reason;
  }
}

const lookAt = (at) => fs.lstat(at).catch((error) => {
  if (error.code === "ENOENT") return null;
  throw error;
});

/** The journal of the level at `dir`: its path, and whether it is there. Throws LevelJournalRefused for anything but a regular file in a real folder. */
export async function levelJournal(dir) {
  const file = path.join(dir, JOURNAL_RELATIVE_PATH);
  const folder = await lookAt(path.dirname(file));
  if (folder && !folder.isDirectory()) throw new LevelJournalRefused(`its folder is ${folder.isSymbolicLink() ? "a link" : "not a folder"}`);
  const there = folder && await lookAt(file);
  if (there && !there.isFile()) throw new LevelJournalRefused(`it is ${there.isSymbolicLink() ? "a link" : there.isDirectory() ? "a folder" : "a pipe, a socket or a device"}, not a file`);
  return { file, isThere: there !== null };
}

/** The folder of the level itself that a reference names, when it is a channel's or a series' and is there; else null. */
export async function levelItself(root, ref) {
  try {
    const kind = await projectKindOf(root, ref.channel);
    if (!isLevelItself(kind, ref)) return null;
    const dir = historyPathAs(kind, root, ref);
    return (await fs.stat(dir)).isDirectory() ? dir : null;
  } catch (error) {
    fs.goOn();
    return null; // a name that is none, or nothing there
  }
}

/** Append one line to the journal of the level itself that `ref` names. Throws for a kind it does not take, and for a level that is not there; answers null when the disk would not. */
export async function appendLevelEvent(root, ref, { type, actor, data, correlationId }) {
  if (!LEVEL_EVENTS.includes(type)) throw new Error(`a channel's or a series' own journal takes no ${type} line: neither is a unit`);
  const dir = await levelItself(root, ref);
  if (!dir) throw new Error(`there is no channel or series ${ref.channel}/${ref.series}/${ref.episode}`);
  const event = buildJournalEvent({ type, actor, episode: ref, data, correlationId });
  const { file } = await levelJournal(dir);
  try {
    await fs.mkdir(path.dirname(file), { recursive: true });
    // Never through a link put there since, nor waiting for a pipe's other end.
    const { constants } = fs;
    const flag = constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
    const line = journalLine(event);
    if (!takesLine(file, await fs.stat(file).then(({ size }) => size, () => 0), line, event)) return null;
    await fs.appendFile(file, line, { encoding: "utf-8", flag });
    return event;
  } catch {
    return null;
  }
}
