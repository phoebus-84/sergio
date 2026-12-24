// ---------------------------------------------------------------------------
// What a run spent, read from the ledger it is on (ADR-0105)
// ---------------------------------------------------------------------------
// A unit's ledger is its own journal; a film has one purse, and a shot's run
// pays in the journal of the level that declares the budget, the film's when
// none does (budget.mjs). Which level that was when a run paid is not said by
// its lines, and a declaration may have moved since: so a run's lines are
// looked for, by its id, in the unit's journal and in those of the levels above.
// ---------------------------------------------------------------------------

import { join } from "node:path";
import { moneyOfSpends } from "@studio/contracts/src/generation-assets.mjs";
import { JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import { SELF, projectKind } from "@studio/contracts/src/layout.mjs";
import { unitFolder, unitKeyOf, type UnitRef } from "../agent/session-record.js";
import { JournalReader, JournalUnreadable, type JournalEvent, type JournalIndex } from "../journal/reader.js";

/** The units whose journal may hold what a run on `ref` spent: itself, and in a film the levels above it. */
export function ledgersOf(root: string, ref: UnitRef): UnitRef[] {
  if (projectKind(root, ref.channel) !== "film") return [ref];
  const units = [ref, { ...ref, episode: SELF }, { ...ref, series: SELF, episode: SELF }];
  return [...new Map(units.map((unit) => [unitKeyOf(unit), unit])).values()].filter((unit) => unitFolder(root, unit) !== null);
}

/** The lines of a step in a journal, in its order. */
export async function linesOfStep(reader: JournalReader, index: JournalIndex, step: string): Promise<{ offset: number; event: JournalEvent }[]> {
  if (index.indexed) return (await reader.ofStep(index, Array(index.count).keys(), step, Infinity)).map(({ place, event }) => ({ offset: index.offsetAt(place), event }));
  const lines: { offset: number; event: JournalEvent }[] = [];
  for await (const line of reader.backwards(index)) {
    const event = line.isOf(step) ? line.event() : null;
    if (event) lines.push({ offset: line.offset, event });
  }
  return lines.reverse();
}

export const isSpend = (event: JournalEvent): boolean => event.type.startsWith("spend-");

/** What a run put aside and what it cost, once it ended; both null when no ledger can be read. */
export async function moneyOfRun(reader: JournalReader, root: string, ref: UnitRef, run: string): Promise<{ reserved: Money; settled: Money }> {
  const spends: JournalEvent[] = [];
  for (const unit of ledgersOf(root, ref)) {
    try {
      const index = await reader.current(join(unitFolder(root, unit)!, JOURNAL_RELATIVE_PATH));
      if (index) spends.push(...(await linesOfStep(reader, index, run)).map(({ event }) => event).filter(isSpend));
    } catch (error) {
      if (!(error instanceof JournalUnreadable)) throw error;
      return { reserved: null, settled: null };
    }
  }
  const { reserved, settled } = moneyOfSpends(spends);
  return { reserved, settled };
}

type Money = ReturnType<typeof moneyOfSpends>["reserved"];
