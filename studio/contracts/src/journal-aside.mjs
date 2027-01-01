// ---------------------------------------------------------------------------
// A journal as long as one may be, set aside by a person
// ---------------------------------------------------------------------------
// A journal takes no more lines once it is full (journal.mjs), and one that is
// longer still cannot be read. A person gives it another name, and the unit
// begins a new one (ADR-0139). What it says was spent is not lost by that: the
// new one begins with it, as what was spent before there was a ledger is taken
// in (`spend-carried`, older-spend.mjs), and with the line of each reservation
// that is still open, which can then be settled. The old one is read a line at
// a time, whatever its length.
// ---------------------------------------------------------------------------

import * as path from "node:path";
import { createReadStream, stat as statOf, writeFile } from "./disk.mjs";
import { MOST_LINE, buildJournalEvent, journalLine } from "./journal.mjs";
import { isMoney, legacyNow } from "./older-spend.mjs";
import { temporaryFor } from "./write-temporary.mjs";

/** The longest that is read for what was spent: past it a person sets it aside on the disk. */
const MOST_READ = 1024 * 1024 * 1024;

/** The lines of a journal as long as it was, one at a time; of one longer than any the engine writes, its beginning. */
async function* linesOf(file, size) {
  let begun = [], held = 0;
  const take = (piece) => { if (held < 2 * MOST_LINE) begun.push(piece); held += piece.length; };
  for await (const chunk of size > 0 ? createReadStream(file, { end: size - 1 }) : []) {
    let from = 0;
    for (let end = chunk.indexOf(0x0a); end >= 0; end = chunk.indexOf(0x0a, from)) {
      take(chunk.subarray(from, end));
      yield Buffer.concat(begun).toString("utf-8");
      begun = [];
      held = 0;
      from = end + 1;
    }
    if (from < chunk.length) take(chunk.subarray(from));
  }
  if (begun.length > 0) yield Buffer.concat(begun).toString("utf-8");
}

/**
 * What the journal at `file` says was spent, its own earlier sum with it:
 * `byCurrency`, and how many costs are known (`costed`) and are not
 * (`uncosted`); and the events of the reservations still `open`. Null when it
 * says nothing of any. A line that may be of money and does not parse is a
 * cost that is not known.
 */
export async function spentIn(file) {
  const { size } = await statOf(file);
  if (size > MOST_READ) throw new Error(`it is ${size} bytes, over the ${MOST_READ} that are read for what was spent: set it aside on the disk, outside the application`);
  const byCurrency = {}, open = new Map(), known = new Set();
  let costed = 0, uncosted = 0, told;
  const add = (currency, micros) => { byCurrency[currency] = (byCurrency[currency] ?? 0) + micros; };
  for await (const line of linesOf(file, size)) {
    if (!line.includes("spend-")) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      uncosted += 1;
      continue;
    }
    const { type, data } = event ?? {};
    if (type === "spend-carried" && told === undefined) {
      told = true;
      for (const [currency, micros] of Object.entries(data?.byCurrency ?? {})) if (isMoney({ currency, micros })) add(currency, micros);
      costed += Number.isSafeInteger(data?.costed) ? data.costed : 0;
      uncosted += Number.isSafeInteger(data?.uncosted) ? data.uncosted : 0;
    } else if (type === "spend-reserved" && typeof data?.reserveId === "string" && !known.has(data.reserveId) && isMoney(data.estimate)) {
      if (data.older === "none") told ??= true;
      known.add(data.reserveId);
      open.set(data.reserveId, event);
    } else if (type === "spend-settled" && open.has(data?.reserveId) && isMoney(data.cost)) {
      if (open.get(data.reserveId).data.priced === false) uncosted += 1;
      else costed += 1;
      add(data.cost.currency, data.cost.micros);
      open.delete(data.reserveId);
    } else if (type === "spend-released") open.delete(data?.reserveId);
  }
  return told || open.size > 0 || costed + uncosted > 0 ? { told: told === true, byCurrency, costed, uncosted, open: [...open.values()] } : null;
}

/**
 * Make ready the journal that a unit begins with once the one at `file` has
 * another name: beside it, by the name of a save's temporary file, which is
 * answered, with what the old one says was spent. Whoever calls holds the
 * ledger (`underBudgetLock`) until it has the journal's name, so that nothing
 * is paid meanwhile. `called`, what the old one is named from then on.
 */
export async function makeAnew(file, { episode, called }) {
  const spent = await spentIn(file);
  const lines = [];
  if (spent !== null) {
    const { byCurrency } = spent;
    let { costed, uncosted } = spent;
    // Of a journal that never said what was spent before it, where something was since: it says it here, or nobody would ask again.
    const older = !spent.told && costed + uncosted > 0 ? legacyNow(path.dirname(path.dirname(file))) : null;
    for (const [currency, micros] of Object.entries(older?.byCurrency ?? {})) byCurrency[currency] = (byCurrency[currency] ?? 0) + micros;
    costed += older?.costed ?? 0;
    uncosted += older?.uncosted ?? 0;
    if (spent.told || costed + uncosted > 0) lines.push(buildJournalEvent({ type: "spend-carried", actor: "human", episode, data: { from: called, byCurrency, costed, uncosted } }));
    lines.push(...spent.open);
  }
  const made = temporaryFor(file);
  await writeFile(made, lines.map(journalLine).join(""), { flag: "wx" });
  return made;
}
