// ---------------------------------------------------------------------------
// Whose journal is read: a unit's, or a channel's or a series' own files'
// ---------------------------------------------------------------------------
// A channel itself is `<channel>/_/_` and a series itself `<channel>/<series>/_`,
// as a film and a scene are, and neither is a unit: the routes of a unit refuse
// both, and theirs are the level's own. So what reads a history asks here for its
// folder, its journal and its address, and whatever else of a unit is asked
// for (session-record.ts `unitFolder`) goes on finding none.
// ---------------------------------------------------------------------------

import { statSync } from "node:fs";
import { join } from "node:path";
import { JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import { SELF, historyPathAs, isLevelItself, projectKind, unitLevelAs } from "@studio/contracts/src/layout.mjs";
import { LevelJournalRefused, levelJournal } from "@studio/contracts/src/level-journal.mjs";
import type { JournalLevel } from "@studio/contracts/bindings/ts/journal-answers.ts";
import { unitFolder, type UnitRef } from "../agent/session-record.js";
import { JournalUnreadable } from "./reader.js";

const segment = encodeURIComponent;

/** What a reference names in the library. */
export function levelNamed(root: string, ref: UnitRef): JournalLevel {
  const kind = projectKind(root, ref.channel);
  if (isLevelItself(kind, ref)) return ref.series === SELF ? "channel" : "series";
  return unitLevelAs(kind, ref);
}

export const isOwnLevel = (level: JournalLevel): boolean => level === "channel" || level === "series";

/** The folder whose journal it is, when it is in the library, else null. */
export function historyFolder(root: string, ref: UnitRef): string | null {
  const unit = unitFolder(root, ref);
  if (unit !== null) return unit;
  try {
    const kind = projectKind(root, ref.channel);
    if (!isLevelItself(kind, ref)) return null;
    const dir = historyPathAs(kind, root, ref);
    return statSync(dir).isDirectory() ? dir : null;
  } catch {
    return null; // a name that is none, or nothing there
  }
}

/** The journal's file; null when the unit or the level is not there. Throws JournalUnreadable for what is no journal in the place of a level's own, which is not opened. */
export async function journalFile(root: string, ref: UnitRef): Promise<string | null> {
  const dir = historyFolder(root, ref);
  if (dir === null) return null;
  if (!isOwnLevel(levelNamed(root, ref))) return join(dir, JOURNAL_RELATIVE_PATH);
  try {
    return (await levelJournal(dir)).file;
  } catch (error) {
    if (error instanceof LevelJournalRefused) throw new JournalUnreadable(error.reason);
    throw error;
  }
}

/** Where its routes are: `/api/channels/…`, down to the episode for a unit. */
export function addressOf(root: string, ref: UnitRef): string {
  const channel = `/api/channels/${segment(ref.channel)}`;
  const level = levelNamed(root, ref);
  if (level === "channel") return channel;
  const series = `${channel}/series/${segment(ref.series)}`;
  return level === "series" ? series : `${series}/episodes/${segment(ref.episode)}`;
}
