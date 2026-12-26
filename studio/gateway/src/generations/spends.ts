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
import { JournalUnreadable, begunAgain, stepMark, stepOfEvent, type JournalEvent, type JournalIndex, type JournalReader } from "../journal/reader.js";

/** The units whose journal may hold what a run on `ref` spent: itself, and in a film the levels above it. */
export function ledgersOf(root: string, ref: UnitRef): UnitRef[] {
  const units = projectKind(root, ref.channel) !== "film" ? [ref] : [ref, { ...ref, episode: SELF }, { ...ref, series: SELF, episode: SELF }];
  return [...new Map(units.map((unit) => [unitKeyOf(unit), unit])).values()].filter((unit) => unitFolder(root, unit) !== null);
}

/** A line of a journal, with where it starts. */
export interface Line { offset: number; event: JournalEvent }

/** How many marks are looked at with nothing else let through. */
const MARKS = 200_000;

/** The lines of each of these steps in a journal, in its order: one pass over the marks of its lines, whatever their number. */
export async function linesOfSteps(reader: JournalReader, index: JournalIndex, steps: readonly string[]): Promise<Map<string, Line[]>> {
  const found = new Map<string, Line[]>(steps.map((step) => [step, []]));
  if (steps.length === 0) return found;
  if (index.indexed) {
    const marks = new Set(steps.map(stepMark));
    const places: number[] = [];
    for (let place = 0; place < index.count; place += 1) {
      if (marks.has(index.stepAt(place))) places.push(place);
      if (place % MARKS === MARKS - 1) await new Promise((resolve) => setImmediate(resolve));
    }
    const offsets = places.map((place) => index.offsetAt(place));
    // Two steps may have one mark: each line is read before it is said to be of one.
    (await reader.eventsNear(index, places)).forEach((event, i) => found.get(stepOfEvent(event) ?? "")?.push({ offset: offsets[i]!, event }));
    return found;
  }
  for await (const line of reader.backwards(index)) {
    const event = steps.some((step) => line.isOf(step)) ? line.event() : null;
    if (event) found.get(stepOfEvent(event)!)!.unshift({ offset: line.offset, event });
  }
  return found;
}

export const isSpend = (event: JournalEvent): boolean => event.type.startsWith("spend-");

/** What a run put aside and what it cost, once it ended; both null when no ledger can be read. */
export async function moneyOfRun(reader: JournalReader, root: string, ref: UnitRef, run: string): Promise<{ reserved: Money; settled: Money }> {
  const spends: JournalEvent[] = [];
  for (const file of ledgersOf(root, ref).map((unit) => join(unitFolder(root, unit)!, JOURNAL_RELATIVE_PATH))) {
    try {
      const lines = await begunAgain(async () => {
        const index = await reader.current(file);
        return index ? (await linesOfSteps(reader, index, [run])).get(run)! : [];
      });
      spends.push(...lines.map(({ event }) => event).filter(isSpend));
    } catch (error) {
      if (!(error instanceof JournalUnreadable)) throw error;
      return { reserved: null, settled: null };
    }
  }
  const { reserved, settled } = moneyOfSpends(spends);
  return { reserved, settled };
}

type Money = ReturnType<typeof moneyOfSpends>["reserved"];
